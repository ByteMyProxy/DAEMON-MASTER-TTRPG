import { readMissionStep, type MissionStep } from '@shared/rules/missions';
import { MAX_BEATS } from '@shared/rules/beatChart';
import { withoutFacedownCalls } from '@shared/combat/facedown';
import { withoutEncounterFences } from '@shared/combat/encounterRoll';
import { withoutSaleOffers } from '@shared/rules/selling';
import { readNpcRole } from '@shared/data/npcRole';
import { roleOfAbility, type CyberpunkRole } from '@shared/types/character';
import { IMPACT_ROLE, readGmImpact, readImpactBlock } from '@shared/rules/charismaticImpact';
import { withoutMarketOffers } from '@shared/rules/nightMarket';
import { withoutServiceOffers } from '@shared/rules/services';
import { isIpPlaystyle, isIpStep, type IpStep } from '@shared/rules/ipAward';
import { withoutHarvestFences } from '@shared/rules/harvest';
import { withoutHumanityLossFences } from '@shared/rules/trauma';
import type { MechanicsBlock, StateMutation, PlayerRollBlock, RollRequestBlock, IpMomentFencePayload } from '@shared/types/chat';
import { NET_RATINGS, type NetRating } from '@shared/types/netrun';
import { MODIFIER_LIMITS, ROLL_MODIFIER_SOURCES, sanitizeGmModifiers, sumModifiers } from '@shared/dice/modifiers';
import { withoutConsequenceFences } from '@shared/rules/consequences';
import { fenceBodies, withoutFences } from '@shared/utils/chatFence';
import { capCodePoints, stripInvisible } from '@shared/utils/displayText';
import type { RollModifier } from '@shared/dice/modifiers';
import { playerWinsOpposed, readGmOpposed, readOpposedBlock } from '@shared/dice/opposed';
import { INVOLVES } from '@shared/combat/injuryEffects';
import { CPR_STATS } from '@shared/combat/combatants';
import { MAX_SPECIALISED_NAME } from '@shared/rules/improvement';

/** `campaignId` is the committed message's own campaign (#472), never the active one read later. */
type MutationHandler = (mutations: StateMutation[], campaignId: string) => void;
const handlers = new Map<string, MutationHandler>();

// Browser-safe prototype-pollution check (no Ajv / new Function required).
// Recursive — catches nested __proto__ inside rez, effects, or other nested objects.
// Must stay local: cannot import from shared/schemas/chat due to CSP (no new Function).
// Runs during render on model text, so nesting past MAX_BLOCK_DEPTH counts as dangerous instead of overflowing the stack.
const MAX_BLOCK_DEPTH = 32;
function hasDangerousKeys(obj: unknown, depth = 0): boolean {
  if (typeof obj !== 'object' || obj === null) return false;
  if (depth > MAX_BLOCK_DEPTH) return true;
  const keys = Object.keys(obj);
  if (keys.includes('__proto__') || keys.includes('constructor') || keys.includes('prototype')) return true;
  return Object.values(obj as Record<string, unknown>).some(v => hasDangerousKeys(v, depth + 1));
}

// Browser-safe MechanicsBlock validator.
// Ajv is server-only — it calls new Function() which is blocked by the app's
// script-src 'self' CSP. This manual check replaces it in the renderer.
// #472: exported for GM chat dispatch; it also refuses dangerous keys anywhere, and `damage.armor_remaining` is
// optional (finite when present). `damage.attack_kind` is optional and any string here: planGmCombat sends it only
// when it is one of ATTACK_KINDS, else derives the kind (epic #478 review).
export function isValidMechanicsBlock(block: unknown): block is MechanicsBlock {
  if (typeof block !== 'object' || block === null || Array.isArray(block)) return false;
  if (hasDangerousKeys(block)) return false;
  const b = block as Record<string, unknown>;
  const allowed = new Set(['roll', 'damage', 'state_mutations']);
  if (Object.keys(b).some((k) => !allowed.has(k))) return false;
  if (b.roll !== undefined) {
    if (typeof b.roll !== 'object' || b.roll === null) return false;
    const r = b.roll as Record<string, unknown>;
    if (typeof r.skill !== 'string' || typeof r.base !== 'number' || typeof r.dv !== 'number') return false;
    if (typeof r.result !== 'string' || !['HIT', 'MISS', 'CRITICAL'].includes(r.result)) return false;
  }
  if (b.damage !== undefined) {
    if (typeof b.damage !== 'object' || b.damage === null) return false;
    if (hasDangerousKeys(b.damage)) return false;
    const d = b.damage as Record<string, unknown>;
    if (typeof d.amount !== 'number' || !Number.isFinite(d.amount)) return false;
    if (typeof d.location !== 'string') return false;
    if (d.armor_remaining !== undefined && (typeof d.armor_remaining !== 'number' || !Number.isFinite(d.armor_remaining))) return false;
    if (d.attack_kind !== undefined && typeof d.attack_kind !== 'string') return false;
  }
  if (b.state_mutations !== undefined) {
    if (!Array.isArray(b.state_mutations)) return false;
    for (const m of b.state_mutations) {
      if (typeof m !== 'object' || m === null) return false;
      if (hasDangerousKeys(m)) return false;
      const mut = m as Record<string, unknown>;
      if (typeof mut.field !== 'string') return false;
      // #498: a bad item, award, place, Facedown, hazard or fall is refused by itself, so it does not cost the message its other changes
      if (mut.field === 'inventory.add' || mut.field === 'reputation.award' || mut.field === 'location.current' || /^(?:facedown|hazard|fall|dose)\./i.test(mut.field)) continue;
      if (mut.delta !== undefined && (typeof mut.delta !== 'number' || !Number.isFinite(mut.delta as number))) return false;
      if (mut.value !== undefined && !['string', 'number', 'boolean'].includes(typeof mut.value) && mut.value !== null) return false;
    }
  }
  return true;
}

export const mechanicsDispatcher = {
  register: (namespace: string, handler: MutationHandler) => handlers.set(namespace, handler),

  dispatch: (block: MechanicsBlock, campaignId: string) => {
    // Two-layer defense: dangerous key check first, then structural validation
    if (hasDangerousKeys(block)) {
      console.warn('[mechanicsDispatcher] Rejected block with dangerous keys');
      return;
    }
    if (!isValidMechanicsBlock(block)) {
      console.warn('[mechanicsDispatcher] Invalid MechanicsBlock schema');
      return;
    }

    const mutations = block.state_mutations ?? [];

    // Deduplicate by namespace — each handler called once per namespace
    const seen = new Set<string>();
    for (const mutation of mutations) {
      const ns = mutation.field.split('.')[0];
      if (!ns || seen.has(ns)) continue;
      seen.add(ns);
      handlers.get(ns)?.(mutations.filter((m) => m.field.startsWith(ns + '.')), campaignId);
    }
  },

  /** Parse a mechanics fence from LLM response text. Returns null if not present or malformed. */
  parseFence: (text: string): MechanicsBlock | null => {
    const [body] = fenceBodies(text, 'MECHANICS');
    if (body === undefined) return null;
    try {
      return JSON.parse(body) as MechanicsBlock;
    } catch {
      return null;
    }
  },

  /** Strip the mechanics fence from display text. */
  stripFence: (text: string): string =>
    withoutFences(text, 'MECHANICS'),
};


/**
 * #468: a PLAYER_ROLL fence's `modifiers` go through sanitizeGmModifiers term by term (value, label), then each kept
 * term gets back its own source when that is one of ROLL_MODIFIER_SOURCES (display only), else `gm`. The list is a
 * server-built applied list (request terms plus provider terms), so it takes the applied bounds (epic #478 review).
 */
function playerRollTerms(raw: unknown): RollModifier[] {
  if (!Array.isArray(raw)) return [];
  const out: RollModifier[] = [];
  for (const entry of raw.slice(0, MODIFIER_LIMITS.appliedCount)) {
    const [term] = sanitizeGmModifiers([entry]);
    if (term === undefined) continue;
    const src = Object.hasOwn(entry as object, 'source') ? (entry as Record<string, unknown>).source : undefined;
    out.push({ source: ROLL_MODIFIER_SOURCES.find(s => s === src) ?? 'gm', label: term.label, value: term.value });
  }
  const sum = sumModifiers(out);
  return sum >= MODIFIER_LIMITS.appliedSum[0] && sum <= MODIFIER_LIMITS.appliedSum[1] ? out : [];
}

const isDigit = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v) && v >= 0 && v <= 9;

/**
 * #471 (S2): a PLAYER_ROLL `percentile` is kept only as a plain object whose own `tens`/`ones` are integers 0-9,
 * rebuilt as exactly `{tens, ones}` (no spread); anything else -> null (the key is deleted).
 */
function percentileDigits(raw: unknown): { tens: number; ones: number } | null {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return null;
  const o = raw as Record<string, unknown>;
  const tens = Object.hasOwn(o, 'tens') ? o.tens : undefined;
  const ones = Object.hasOwn(o, 'ones') ? o.ones : undefined;
  return isDigit(tens) && isDigit(ones) ? { tens, ones } : null;
}

const PLAYER_ROLL_PLAIN_FIELDS = [
  'label', 'expression', 'd10', 'stat', 'skill', 'modifier', 'total', 'dv', 'hit', 'crit', 'fumble', 'explodingD10', 'penaltyD10',
];

export function parsePlayerRollFence(text: string): PlayerRollBlock | null {
  const [body] = fenceBodies(text, 'PLAYER_ROLL');
  if (body === undefined) return null;
  try {
    const parsed = JSON.parse(body);
    if (hasDangerousKeys(parsed)) return null;
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return null;
    // The card shows these as they are: an object there would break the whole window
    if (PLAYER_ROLL_PLAIN_FIELDS.some((k) => Object.hasOwn(parsed, k) && typeof parsed[k] === 'object' && parsed[k] !== null)) return null;
    const block = parsed as PlayerRollBlock;
    if (Object.hasOwn(parsed, 'modifiers')) {
      const terms = playerRollTerms((parsed as Record<string, unknown>).modifiers);
      if (terms.length > 0) block.modifiers = terms;
      else delete block.modifiers;
    }
    if (Object.hasOwn(parsed, 'percentile')) {
      const pct = percentileDigits((parsed as Record<string, unknown>).percentile);
      if (pct !== null) block.percentile = pct;
      else delete block.percentile;
    }
    if (Object.hasOwn(parsed, 'opposed')) {
      // #493: both rolls stand in the fence, so who won follows from them
      const opposed = readOpposedBlock((parsed as Record<string, unknown>).opposed);
      if (opposed !== null && Number.isFinite(block.total)) {
        block.opposed = opposed;
        block.hit = playerWinsOpposed(opposed.side, block.total, opposed.total);
        delete block.dv;
      } else delete block.opposed;
    }
    if (Object.hasOwn(parsed, 'impact')) { // #504
      const impact = readImpactBlock((parsed as Record<string, unknown>).impact);
      if (impact !== null) block.impact = impact;
      else delete block.impact;
    }
    return block;
  } catch { return null; }
}

export function stripPlayerRollFence(text: string): string {
  return withoutFences(text, 'PLAYER_ROLL');
}

const ROLL_REQUEST_LABEL_MAX = 100;
/** #471: `[N]dM` or `[N]d%`; a missing count is 1, `%` is 100. */
const ROLL_REQUEST_DICE_RE = /^(\d{1,2})?d(\d{1,3}|%)$/i;

/** GM dice normalised to `NdM` (lowercase): `d%`/`D100` -> `1d100`, `d6` -> `1d6`; absent or malformed -> `1d10`. */
function normaliseRollRequestDice(raw: unknown): string {
  if (typeof raw !== 'string') return '1d10';
  const m = ROLL_REQUEST_DICE_RE.exec(raw);
  if (!m) return '1d10';
  const count = m[1] === undefined ? 1 : Number(m[1]);
  const sides = m[2] === '%' ? 100 : Number(m[2]);
  return `${count}d${sides}`;
}

/**
 * GM ROLL_REQUEST (LLM output, untrusted; #468). Every field is validated and rebuilt: `label` cleaned and capped at
 * 100 (the only field whose failure returns null); `dice` normalised to `NdM` (#471: missing count 1, `%` 100),
 * absent or malformed -> '1d10'; `stat`
 * kept only when its uppercase form is a CPR_STATS key (S2); `skill` a string as long as a named specialty can be; `dv` an integer 1-99; `modifiers`
 * through sanitizeGmModifiers (source 'gm'; bad entries dropped, all dropped when the sum leaves -20..20); `opposed`
 * (#493) through readGmOpposed; it goes before `dv` (planRollNow).
 */
export function parseRollRequestFence(text: string): RollRequestBlock | null {
  const [body] = fenceBodies(text, 'ROLL_REQUEST');
  if (body === undefined) return null;
  try {
    const parsed: unknown = JSON.parse(body);
    if (hasDangerousKeys(parsed)) return null;
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return null;
    const p = parsed as Record<string, unknown>;
    const own = (k: string): unknown => (Object.hasOwn(p, k) ? p[k] : undefined);
    const rawLabel = own('label');
    if (typeof rawLabel !== 'string') return null;
    const cleaned = capCodePoints(stripInvisible(rawLabel.slice(0, 2000)).trim(), ROLL_REQUEST_LABEL_MAX).trim();
    if (cleaned === '') return null;
    const dice = normaliseRollRequestDice(own('dice'));
    const block: RollRequestBlock = { label: cleaned, dice };
    const rawStat = own('stat');
    if (typeof rawStat === 'string') {
      const upper = rawStat.toUpperCase();
      const stat = CPR_STATS.find(s => s === upper);
      if (stat !== undefined) block.stat = stat;
    }
    const rawSkill = own('skill');
    if (typeof rawSkill === 'string' && rawSkill.trim() !== '' && rawSkill.length <= MAX_SPECIALISED_NAME) {
      block.skill = rawSkill.trim();
    }
    const rawDv = own('dv');
    if (typeof rawDv === 'number' && Number.isInteger(rawDv) && rawDv >= 1 && rawDv <= 99) block.dv = rawDv;
    block.modifiers = sanitizeGmModifiers(own('modifiers'));
    const opposed = readGmOpposed(own('opposed'));
    if (opposed !== null) block.opposed = opposed;
    const said = own('involves');
    const involves = Array.isArray(said) ? INVOLVES.filter((i) => said.includes(i)) : [];
    if (involves.length > 0) block.involves = involves;
    const impact = roleOfAbility(block.skill) === IMPACT_ROLE ? readGmImpact(own('impact')) : null; // #504
    if (impact !== null) block.impact = impact;
    return block;
  } catch { return null; }
}

export function stripRollRequestFence(text: string): string {
  return withoutFences(text, 'ROLL_REQUEST');
}

/** Every action of a NETRUN_ACTION fence: the one list, for the parser and for `dispatchNetrunAction`. */
export const NETRUN_ACTIONS = ['move_floor', 'encounter_ice', 'end_turn', 'jack_out', 'program_update', 'ice_combat', 'interface_ability', 'password_known', 'virus_offer', 'virus_removed', 'operate_node', 'netrunner_enters', 'netrunner_leaves', 'defense_state'] as const;
export type NetrunActionType = typeof NETRUN_ACTIONS[number];

export function parseNetrunActionFence(text: string): { action: string; payload: Record<string, unknown> } | null {
  const [body] = fenceBodies(text, 'NETRUN_ACTION');
  if (body === undefined) return null;
  try {
    const parsed = JSON.parse(body);
    if (hasDangerousKeys(parsed)) return null;
    if (typeof parsed.action !== 'string') return null;
    if (!NETRUN_ACTIONS.includes(parsed.action as NetrunActionType)) return null;
    return parsed as { action: string; payload: Record<string, unknown> };
  } catch { return null; }
}

/** Parse ALL NETRUN_ACTION fences from a GM response — for batched multi-action turns. */
export function parseAllNetrunActionFences(text: string): Array<{ action: string; payload: Record<string, unknown> }> {
  const results: Array<{ action: string; payload: Record<string, unknown> }> = [];
  for (const body of fenceBodies(text, 'NETRUN_ACTION')) {
    try {
      const parsed = JSON.parse(body);
      if (hasDangerousKeys(parsed)) continue;
      if (typeof parsed.action !== 'string') continue;
      if (!NETRUN_ACTIONS.includes(parsed.action as NetrunActionType)) continue;
      results.push(parsed as { action: string; payload: Record<string, unknown> });
    } catch { /* skip malformed fence */ }
  }
  return results;
}

export function stripNetrunActionFence(text: string): string {
  return withoutFences(text, 'NETRUN_ACTION');
}

export interface DiveLogFencePayload {
  type: string;
  floor: string;
  turn: number;
  detail: string;
  success: boolean;
  dv?: number;
}

export function parseAllDiveLogFences(text: string): DiveLogFencePayload[] {
  const results: DiveLogFencePayload[] = [];
  for (const body of fenceBodies(text, 'DIVE_LOG')) {
    try {
      const parsed = JSON.parse(body) as Record<string, unknown>;
      if (hasDangerousKeys(parsed)) continue;
      if (typeof parsed['type'] !== 'string') continue;
      results.push(parsed as unknown as DiveLogFencePayload);
    } catch { /* skip malformed */ }
  }
  return results;
}

export function stripDiveLogFence(text: string): string {
  return withoutFences(text, 'DIVE_LOG');
}

export interface LootLogFencePayload {
  type: string;
  floor: string;
  turn: number;
  target: string;
  summary: string;
  value_tier: string | null;
  hot: boolean;
}

export function parseAllLootLogFences(text: string): LootLogFencePayload[] {
  const results: LootLogFencePayload[] = [];
  for (const body of fenceBodies(text, 'LOOT_LOG')) {
    try {
      const parsed = JSON.parse(body) as Record<string, unknown>;
      if (hasDangerousKeys(parsed)) continue;
      if (typeof parsed['type'] !== 'string') continue;
      if (typeof parsed['target'] !== 'string') continue;
      results.push(parsed as unknown as LootLogFencePayload);
    } catch { /* skip malformed */ }
  }
  return results;
}

export function stripLootLogFence(text: string): string {
  return withoutFences(text, 'LOOT_LOG');
}

export interface NpcMentionFencePayload {
  name: string;
  /** The job in words. */
  role?: string;
  /** #615: one of the ten Roles, with the rank of its Role Ability; both cleaned by `readNpcRole`. */
  cpr_role?: CyberpunkRole;
  role_ability_rank?: number;
  /** #504: whether they are a fan of the character. */
  fan?: boolean;
  organization?: string;
  relationship?: 'friendly' | 'neutral' | 'hostile' | 'allied' | 'enemy';
}

// S2: allowlist prevents extra keys from leaking through (defense against prototype pollution + unexpected fields)
const ALLOWED_MENTION_KEYS = new Set(['name', 'role', 'organization', 'relationship', 'cpr_role', 'role_ability_rank', 'fan']);
const VALID_MENTION_RELATIONSHIPS = new Set(['friendly', 'neutral', 'hostile', 'allied', 'enemy']);

/** #615: the Role part of an NPC fence; a wrong one is left out and never costs the fence its other fields. */
function npcRoleOf(role: unknown, rank: unknown): Pick<NpcMentionFencePayload, 'cpr_role' | 'role_ability_rank'> {
  const read = readNpcRole(role, rank);
  return { ...(read.role ? { cpr_role: read.role } : {}), ...(read.role_ability_rank !== null ? { role_ability_rank: read.role_ability_rank } : {}) };
}

export function parseAllNpcMentionFences(text: string): NpcMentionFencePayload[] {
  const results: NpcMentionFencePayload[] = [];
  for (const body of fenceBodies(text, 'NPC_MENTION')) {
    try {
      const parsed = JSON.parse(body) as Record<string, unknown>;
      if (hasDangerousKeys(parsed)) continue;
      if (Object.keys(parsed).some((k) => !ALLOWED_MENTION_KEYS.has(k))) continue;
      if (typeof parsed['name'] !== 'string' || !parsed['name'].trim()) continue;
      if (parsed['relationship'] && !VALID_MENTION_RELATIONSHIPS.has(parsed['relationship'] as string)) continue;
      const { cpr_role, role_ability_rank, fan, ...mention } = parsed;
      results.push({ ...mention, ...npcRoleOf(cpr_role, role_ability_rank), ...(typeof fan === 'boolean' ? { fan } : {}) } as NpcMentionFencePayload);
    } catch { /* skip malformed */ }
  }
  return results;
}

export function stripNpcMentionFence(text: string): string {
  return withoutFences(text, 'NPC_MENTION');
}

// ── NPC_UPDATE fence ───────────────────────────────────────────────────────
// GM emits this to update an existing NPC's relationship/attitude and log
// an interaction summary after a meaningful scene involving that NPC.

export interface NpcUpdateFencePayload {
  name: string;
  cpr_role?: CyberpunkRole;
  role_ability_rank?: number;
  fan?: boolean;
  relationship?: 'friendly' | 'neutral' | 'hostile' | 'allied' | 'enemy';
  attitude_delta?: number;
  interaction?: string;
  notes?: string;
  backstory?: string;
  add_hooks?: string[];
  resolve_hooks?: string[];
  add_relation?: { target_label: string; relation_type: string; description?: string };
  add_intel?: { description: string; hot?: boolean };
}

const ALLOWED_UPDATE_KEYS = new Set([
  'name', 'relationship', 'attitude_delta', 'interaction',
  'notes', 'backstory', 'add_hooks', 'resolve_hooks', 'add_relation', 'add_intel',
  'cpr_role', 'role_ability_rank', 'fan',
]);
const VALID_UPDATE_RELATIONSHIPS = new Set(['friendly', 'neutral', 'hostile', 'allied', 'enemy']);

export function parseAllNpcUpdateFences(text: string): NpcUpdateFencePayload[] {
  const results: NpcUpdateFencePayload[] = [];
  for (const body of fenceBodies(text, 'NPC_UPDATE')) {
    try {
      const parsed = JSON.parse(body) as Record<string, unknown>;
      if (hasDangerousKeys(parsed)) continue;
      if (Object.keys(parsed).some((k) => !ALLOWED_UPDATE_KEYS.has(k))) continue;
      if (typeof parsed['name'] !== 'string' || !parsed['name'].trim()) continue;
      // Strip markdown entity links: [Name](entity://npc/Name) → Name
      const rawName = parsed['name'].trim().replace(/^\[([^\]]+)\]\(entity:\/\/[^)]+\)$/, '$1').trim();
      if (!rawName) continue;
      const payload: NpcUpdateFencePayload = { name: rawName, ...npcRoleOf(parsed['cpr_role'], parsed['role_ability_rank']) };
      if (typeof parsed['relationship'] === 'string' && VALID_UPDATE_RELATIONSHIPS.has(parsed['relationship'])) {
        payload.relationship = parsed['relationship'] as NpcUpdateFencePayload['relationship'];
      }
      if (typeof parsed['fan'] === 'boolean') payload.fan = parsed['fan'];
      if (typeof parsed['attitude_delta'] === 'number' && Number.isInteger(parsed['attitude_delta'])) {
        payload.attitude_delta = Math.max(-5, Math.min(5, parsed['attitude_delta']));
      }
      if (typeof parsed['interaction'] === 'string' && parsed['interaction'].trim()) {
        payload.interaction = parsed['interaction'].trim().slice(0, 500);
      }
      if (typeof parsed['notes'] === 'string' && parsed['notes'].trim()) {
        payload.notes = parsed['notes'].trim().slice(0, 500);
      }
      if (typeof parsed['backstory'] === 'string' && parsed['backstory'].trim()) {
        payload.backstory = parsed['backstory'].trim().slice(0, 2000);
      }
      if (Array.isArray(parsed['add_hooks'])) {
        const hooks = (parsed['add_hooks'] as unknown[])
          .filter((h): h is string => typeof h === 'string' && h.trim().length > 0)
          .map((h) => h.trim().slice(0, 200))
          .slice(0, 5);
        if (hooks.length > 0) payload.add_hooks = hooks;
      }
      if (Array.isArray(parsed['resolve_hooks'])) {
        const hooks = (parsed['resolve_hooks'] as unknown[])
          .filter((h): h is string => typeof h === 'string' && h.trim().length > 0)
          .map((h) => h.trim().slice(0, 200))
          .slice(0, 5);
        if (hooks.length > 0) payload.resolve_hooks = hooks;
      }
      if (parsed['add_relation'] !== undefined) {
        const rel = parsed['add_relation'];
        if (typeof rel === 'object' && rel !== null && !Array.isArray(rel) && !hasDangerousKeys(rel)) {
          const r = rel as Record<string, unknown>;
          if (typeof r['target_label'] === 'string' && r['target_label'].trim() &&
              typeof r['relation_type'] === 'string' && r['relation_type'].trim()) {
            payload.add_relation = {
              target_label: r['target_label'].trim().slice(0, 120),
              relation_type: r['relation_type'].trim().slice(0, 80),
              ...(typeof r['description'] === 'string' && r['description'].trim()
                ? { description: r['description'].trim().slice(0, 500) }
                : {}),
            };
          }
        }
      }
      if (parsed['add_intel'] !== undefined) {
        const intel = parsed['add_intel'];
        if (typeof intel === 'object' && intel !== null && !Array.isArray(intel) && !hasDangerousKeys(intel)) {
          const i = intel as Record<string, unknown>;
          if (typeof i['description'] === 'string' && i['description'].trim()) {
            payload.add_intel = {
              description: i['description'].trim().slice(0, 500),
              ...(typeof i['hot'] === 'boolean' ? { hot: i['hot'] } : {}),
            };
          }
        }
      }
      // Only push if there's something to actually update
      if (
        payload.relationship || payload.attitude_delta !== undefined || payload.interaction ||
        payload.notes !== undefined || payload.backstory !== undefined ||
        payload.add_hooks || payload.resolve_hooks || payload.add_relation || payload.add_intel || payload.cpr_role || payload.fan !== undefined
      ) {
        results.push(payload);
      }
    } catch { /* skip malformed */ }
  }
  return results;
}

export function stripNpcUpdateFence(text: string): string {
  return withoutFences(text, 'NPC_UPDATE');
}

// --- GENERATE_ARCHITECTURE fence ---
/**
 * A Difficulty Rating word, or the 1-10 number older GM messages in the conversation still use (the numbers the generator
 * window sent for the four words until #573).
 */
export function ratingFrom(value: unknown): NetRating | undefined {
  if (typeof value === 'string') return NET_RATINGS.find((r) => r === value.trim().toLowerCase());
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 1 || value > 10) return undefined;
  return value <= 3 ? 'basic' : value <= 5 ? 'standard' : value <= 7 ? 'uncommon' : 'advanced';
}

export interface GenerateArchitectureFencePayload {
  name: string;
  difficulty: NetRating;
  context?: string;
  floor_count?: number;
  /** Display label separate from the slug — shown in UI, stored in file meta */
  node_name?: string;
  /** NPC owner, entity link stripped to plain name — GM world-state only, not shown to player */
  associated_npc?: string;
  /** Narrative location — stored passively in file meta */
  location?: string;
  /** GM-authored floors — if present, triggers import path (skips LLM generation) */
  floors?: unknown[];
}

/** Invented cap: Architectures built from one GM message; the rest are dropped. */
const MAX_ARCHITECTURES_PER_MESSAGE = 3;

export function parseAllGenerateArchitectureFences(
  text: string,
): GenerateArchitectureFencePayload[] {
  const results: GenerateArchitectureFencePayload[] = [];
  for (const body of fenceBodies(text, 'GENERATE_ARCHITECTURE')) {
    if (results.length >= MAX_ARCHITECTURES_PER_MESSAGE) break;
    try {
      const parsed = JSON.parse(body) as Record<string, unknown>;
      if (hasDangerousKeys(parsed)) continue;
      // Accept canonical fields or common GM aliases (node_name, security_tier).
      // Only canonical fields are forwarded to generateArchitecture(); extra keys are ignored.
      const rawName = parsed['name'] ?? parsed['node_name'];
      const difficulty = ratingFrom(parsed['difficulty'] ?? parsed['security_tier']);
      if (typeof rawName !== 'string' || !rawName.trim()) continue;
      // Sanitize name: spaces → underscores, strip chars invalid for architecture names
      const sanitizedName = rawName.trim().replace(/\s+/g, '_').replace(/[^a-zA-Z0-9_-]/g, '');
      if (!sanitizedName || sanitizedName.length > 100) continue;
      if (difficulty === undefined) continue;
      // Fold owner into context (prepended) so Files and Control Nodes are fitted to them
      const rawOwner = typeof parsed['owner'] === 'string' ? parsed['owner'].slice(0, 200) : null;
      const rawContext = parsed['context'];
      const baseContext = typeof rawContext === 'string' ? rawContext.slice(0, 800) : null;
      const contextParts = [rawOwner, baseContext].filter(Boolean);
      const context = contextParts.length > 0 ? contextParts.join('. ') : undefined;

      // floor_count: explicit GM-authored floor count override (1-20)
      const rawFloorCount = parsed['floor_count'];
      const floor_count =
        typeof rawFloorCount === 'number' &&
        Number.isInteger(rawFloorCount) &&
        rawFloorCount >= 1 &&
        rawFloorCount <= 20
          ? rawFloorCount
          : undefined;

      // node_name: display label (kept separate from sanitizedName slug)
      // A fence with only node_name (no name) uses node_name as both slug and display label.
      const node_name = typeof parsed['node_name'] === 'string'
        ? parsed['node_name'].trim().slice(0, 100) || undefined
        : undefined;

      // associated_npc: strip entity link [Name](entity://npc/Name) → plain name
      const rawNpc = typeof parsed['associated_npc'] === 'string' ? parsed['associated_npc'] : null;
      const associated_npc = rawNpc
        ? rawNpc.replace(/\[([^\]]+)\]\(entity:\/\/[^)]+\)/g, '$1').trim().slice(0, 100) || undefined
        : undefined;

      // location: narrative location — passive storage only
      const location = typeof parsed['location'] === 'string'
        ? parsed['location'].trim().slice(0, 200) || undefined
        : undefined;

      // floors: GM-authored layout — validate structure (deep validation happens in service)
      const rawFloors = Array.isArray(parsed['floors']) && parsed['floors'].length === 0 ? undefined : parsed['floors'] ?? undefined;
      const usable = Array.isArray(rawFloors) && rawFloors.length <= 20
        && !(rawFloors as unknown[]).some(f => hasDangerousKeys(f));
      // Never rolled in place of a layout that cannot be used: that could replace a saved Architecture (#577)
      if (rawFloors !== undefined && !usable) continue;
      const floors = usable ? rawFloors as unknown[] : undefined;

      results.push({
        name: sanitizedName,
        difficulty,
        ...(context !== undefined ? { context } : {}),
        ...(floor_count !== undefined ? { floor_count } : {}),
        ...(node_name !== undefined ? { node_name } : {}),
        ...(associated_npc !== undefined ? { associated_npc } : {}),
        ...(location !== undefined ? { location } : {}),
        ...(floors !== undefined ? { floors } : {}),
      });
    } catch { /* skip malformed */ }
  }
  return results;
}

export function stripGenerateArchitectureFence(text: string): string {
  return withoutFences(text, 'GENERATE_ARCHITECTURE');
}

/** The fences a button of the player answers, the street encounter's (#638) and what the GM plans (#849, also when it is never closed): never shown as text. */
export function stripOfferFences(text: string): string {
  return withoutConsequenceFences(withoutEncounterFences(withoutFacedownCalls(withoutSaleOffers(withoutServiceOffers(withoutMarketOffers(withoutHarvestFences(withoutHumanityLossFences(text))))))));
}

// -- IP_MOMENT fence -------------------------------------------------------
const ALLOWED_IP_MOMENT_KEYS = new Set(['playstyle', 'tier', 'note']);

export function parseAllIpMomentFences(text: string): IpMomentFencePayload[] {
  const results: IpMomentFencePayload[] = [];
  for (const body of fenceBodies(text, 'IP_MOMENT')) {
    try {
      const parsed = JSON.parse(body) as Record<string, unknown>;

      // Security: reject objects with dangerous prototype keys
      if (hasDangerousKeys(parsed)) continue;

      // Security: reject objects with keys outside the allowlist
      if (Object.keys(parsed).some(k => !ALLOWED_IP_MOMENT_KEYS.has(k))) continue;

      if (!isIpPlaystyle(parsed.playstyle)) continue;
      if (!isIpStep(parsed.tier)) continue;

      // Security: validate and truncate note
      if (typeof parsed.note !== 'string' || !parsed.note.trim()) continue;
      const note = (parsed.note as string).trim().slice(0, 500);

      results.push({
        playstyle: parsed.playstyle,
        tier: parsed.tier,
        note,
      });
    } catch { continue; }
  }
  return results;
}

export function stripIpMomentFences(text: string): string {
  return withoutFences(text, 'IP_MOMENT');
}

// -- SESSION_BEAT fence -----------------------------------------------------

export interface SessionBeatFencePayload {
  type: 'goal_set' | 'goal_shift' | 'beat_resolved';
  description: string;
  outcome?: 'success' | 'partial' | 'failure';
}

const VALID_BEAT_TYPES = new Set(['goal_set', 'goal_shift', 'beat_resolved']);
const VALID_BEAT_OUTCOMES = new Set(['success', 'partial', 'failure']);
const ALLOWED_BEAT_KEYS = new Set(['type', 'description', 'outcome']);

export function parseAllSessionBeatFences(text: string): SessionBeatFencePayload[] {
  const results: SessionBeatFencePayload[] = [];
  for (const body of fenceBodies(text, 'SESSION_BEAT')) {
    try {
      const parsed = JSON.parse(body) as Record<string, unknown>;
      if (hasDangerousKeys(parsed)) continue;
      if (Object.keys(parsed).some(k => !ALLOWED_BEAT_KEYS.has(k))) continue;
      if (!VALID_BEAT_TYPES.has(parsed.type as string)) continue;
      if (typeof parsed.description !== 'string' || !parsed.description.trim()) continue;
      const description = (parsed.description as string).trim().slice(0, 200);
      const payload: SessionBeatFencePayload = { type: parsed.type as SessionBeatFencePayload['type'], description };
      if (parsed.outcome !== undefined) {
        if (!VALID_BEAT_OUTCOMES.has(parsed.outcome as string)) continue;
        payload.outcome = parsed.outcome as SessionBeatFencePayload['outcome'];
      }
      results.push(payload);
    } catch { /* skip malformed */ }
  }
  return results;
}

export function stripSessionBeatFences(text: string): string {
  return withoutFences(text, 'SESSION_BEAT');
}

// -- BEAT_ADVANCE fence -----------------------------------------------------

/** #632: the beat of the Beat Chart the GM goes on to, from the first fence of a message; the server checks the step. Null: none, or a wrong one. */
export function parseBeatAdvanceFence(text: string): number | null {
  const [body] = fenceBodies(text, 'BEAT_ADVANCE');
  if (body === undefined) return null;
  try {
    const parsed: unknown = JSON.parse(body);
    if (typeof parsed !== 'object' || parsed === null || Object.keys(parsed).join() !== 'to') return null;
    const { to } = parsed as { to: unknown };
    return typeof to === 'number' && Number.isInteger(to) && to >= 1 && to < MAX_BEATS ? to : null;
  } catch {
    return null;
  }
}

export function stripBeatAdvanceFences(text: string): string {
  return withoutFences(text, 'BEAT_ADVANCE');
}

// -- MISSION fence ----------------------------------------------------------

/** Invented: how many jobs one message can move on. */
const MISSION_FENCES_MAX = 2;

/** #24: what the story did to the jobs under way, one entry per readable fence; the server checks each. */
export function parseMissionFences(text: string): { job: string; step: MissionStep }[] {
  const steps: { job: string; step: MissionStep }[] = [];
  for (const body of fenceBodies(text, 'MISSION')) {
    if (steps.length === MISSION_FENCES_MAX) break;
    try {
      const raw: unknown = JSON.parse(body);
      const read = typeof raw === 'object' && raw !== null ? readMissionStep(raw) : null;
      if (read) steps.push(read);
    } catch { /* not JSON: no step */ }
  }
  return steps;
}

export function stripMissionFences(text: string): string {
  return withoutFences(text, 'MISSION');
}

// -- SESSION_OUTCOME fence --------------------------------------------------

export interface SessionOutcomePayload {
  tier: IpStep;
  rationale: string;
}

export function parseSessionOutcomeFence(text: string): SessionOutcomePayload | null {
  const [body] = fenceBodies(text, 'SESSION_OUTCOME');
  if (body === undefined) return null;
  try {
    const parsed = JSON.parse(body) as Record<string, unknown>;
    if (!isIpStep(parsed.tier)) return null;
    if (typeof parsed.rationale !== 'string' || !parsed.rationale.trim()) return null;
    return {
      tier: parsed.tier,
      rationale: parsed.rationale.trim().slice(0, 300),
    };
  } catch {
    return null;
  }
}

export function stripSessionOutcomeFence(text: string): string {
  return withoutFences(text, 'SESSION_OUTCOME');
}
