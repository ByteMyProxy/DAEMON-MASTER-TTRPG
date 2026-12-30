// #472: GM chat combat changes go through the server routes (`/damage`, `/heal`), never a client HP
// delta. GM output is untrusted: exact field strings, integer checks, invented caps (1 damage call and 4 `combat.*`
// calls per message, amounts <= GM_MAX_AMOUNT), fixed texts, and a route refusal shown only when it is one of the
// shared DAMAGE_ROUTE_ERRORS texts.
import { STABILIZATION_LOST } from '@shared/combat/rules';
import { hpTag } from '@/lib/combatLog';
import type { MechanicsBlock } from '@shared/types/chat';
import { DAMAGE_ROUTE_ERRORS } from '@shared/combat/damageErrors';
import { ATTACK_KINDS } from '@shared/combat/rules';
import type { AttackKind } from '@shared/combat/rules';
import type { CombatResult, HealResult } from '@shared/types/combat';
import { ApiError } from '@/lib/api';
import { injuryNameText } from '@/lib/damageText';
import { injuryTitle } from '@shared/combat/injuredParts';
import { fellText } from '@shared/combat/injuries';
import { restoredSince } from '@/state/restoreRevisionStore';

export const GM_COMBAT_ERRORS = {
  LOCATION: 'GM hit location must be head or body',
  NOT_INTEGER: 'GM change must be a non-zero whole number',
  UNKNOWN_FIELD: 'Unknown combat change',
  TOO_MANY: 'Too many combat changes in one message',
  TOO_LARGE: 'GM change is larger than 50',
  NO_CAMPAIGN: 'This message belongs to another campaign',
  RATE_LIMITED: 'Rate limited',
  FAILED: 'Change failed',
} as const;

export const GM_COMBAT_NOTES = {
  ARMOR_IGNORED: 'Armor loss ignored: the app applies armor ablation',
  REPAIR_IGNORED: 'Armor repair ignored: a repair is a TECH check in the Combat window',
  DELTA_IGNORED: 'HP and armor changes ignored: the app applies the hit',
  DAMAGE_ON_MISS: 'Damage ignored: the roll missed',
} as const;

/** Invented cap (no CPR hit or heal from one GM message reaches it); the player's own routes allow 0-1000. */
export const GM_MAX_AMOUNT = 50;
/** Invented cap on `combat.*` route calls per message. */
export const GM_MAX_COMBAT_CALLS = 4;

export type GmCombatPath = '/api/game/damage' | '/api/game/heal';

export interface GmCombatCall {
  path: GmCombatPath;
  body: { amount: number; location?: 'head' | 'body'; attack_kind?: AttackKind };
}

export interface GmCombatOutcome {
  kind: 'applied' | 'refused' | 'note';
  text: string;
  /** #784: what an applied change comes down to, for the combat log. */
  tag?: string;
}

const refused = (text: string): GmCombatOutcome => ({ kind: 'refused', text });
const note = (text: string): GmCombatOutcome => ({ kind: 'note', text });

const isCombatField = (field: string): boolean => field.toLowerCase().startsWith('combat.');

/** GM hit location: `head`, or `body`/`torso`/`chest` (trimmed, any case); anything else is refused. */
function gmLocation(raw: string): 'head' | 'body' | null {
  const v = raw.trim().toLowerCase();
  if (v === 'head') return 'head';
  if (v === 'body' || v === 'torso' || v === 'chest') return 'body';
  return null;
}

/** Attack skill names (trimmed, any case) that are not ranged; `Martial Arts (<style>)` counts as Martial Arts. */
const SKILL_ATTACK_KINDS: ReadonlyMap<string, AttackKind> = new Map([
  ['melee weapon', 'melee'], ['athletics', 'thrown'], ['brawling', 'brawling'], ['martial arts', 'martial_arts'],
]);

/**
 * The hit's attack kind (epic #478 review; it decides SP halving on the server): the block's own `attack_kind` when it
 * is exactly one of ATTACK_KINDS, else from `roll.skill`, else `ranged`. An unknown value is never sent.
 */
function gmAttackKind(block: MechanicsBlock): AttackKind {
  const own = ATTACK_KINDS.find((k) => k === block.damage?.attack_kind);
  if (own !== undefined) return own;
  const skill = typeof block.roll?.skill === 'string' ? block.roll.skill.slice(0, 100).trim().toLowerCase() : '';
  const style = skill.indexOf(' (');
  return SKILL_ATTACK_KINDS.get(style === -1 ? skill : skill.slice(0, style)) ?? 'ranged';
}

/** A non-zero integer within the GM cap, else the refusal text. */
function gmAmount(n: number): number | string {
  if (!Number.isInteger(n) || n === 0) return GM_COMBAT_ERRORS.NOT_INTEGER;
  if (Math.abs(n) > GM_MAX_AMOUNT) return GM_COMBAT_ERRORS.TOO_LARGE;
  return Math.abs(n);
}

/**
 * Turn a validated MECHANICS block into bounded route calls plus local results. With a `damage` block (a Melee or
 * Ranged Attack hit, raw damage before armor, sent with its attack kind) every `combat.*` mutation is ignored; on a
 * MISS the damage is ignored too.
 */
export function planGmCombat(block: MechanicsBlock): { calls: GmCombatCall[]; results: GmCombatOutcome[] } {
  const calls: GmCombatCall[] = [];
  const results: GmCombatOutcome[] = [];
  const combat = (block.state_mutations ?? []).filter((m) => isCombatField(m.field));

  if (block.damage !== undefined) {
    if (block.roll?.result === 'MISS') {
      results.push(note(GM_COMBAT_NOTES.DAMAGE_ON_MISS));
    } else {
      const location = gmLocation(block.damage.location);
      const amount = block.damage.amount > 0 ? gmAmount(block.damage.amount) : GM_COMBAT_ERRORS.NOT_INTEGER;
      if (location === null) results.push(refused(GM_COMBAT_ERRORS.LOCATION));
      else if (typeof amount === 'string') results.push(refused(amount));
      else calls.push({ path: '/api/game/damage', body: { amount, location, attack_kind: gmAttackKind(block) } });
    }
    if (combat.length > 0) results.push(note(GM_COMBAT_NOTES.DELTA_IGNORED));
    return { calls, results };
  }

  combat.forEach((m, i) => {
    if (i >= GM_MAX_COMBAT_CALLS) {
      results.push(refused(GM_COMBAT_ERRORS.TOO_MANY));
      return;
    }
    const armor = m.field === 'combat.armorHead.current' || m.field === 'combat.armorBody.current';
    if ((m.field !== 'combat.hp' && !armor) || m.delta === undefined) {
      results.push(refused(GM_COMBAT_ERRORS.UNKNOWN_FIELD));
      return;
    }
    const amount = gmAmount(m.delta);
    if (typeof amount === 'string') {
      results.push(refused(amount));
      return;
    }
    if (armor) {
      results.push(note(m.delta < 0 ? GM_COMBAT_NOTES.ARMOR_IGNORED : GM_COMBAT_NOTES.REPAIR_IGNORED));
      return;
    }
    calls.push(m.delta < 0
      ? { path: '/api/game/damage', body: { amount } }
      : { path: '/api/game/heal', body: { amount } });
  });
  return { calls, results };
}

const num = (v: unknown): string => (typeof v === 'number' && Number.isFinite(v) ? String(v) : '?');

function appliedText(res: unknown): string {
  const r = (res ?? {}) as Partial<CombatResult & HealResult>;
  let text = `HP ${num(r.hp_before)} → ${num(r.hp_after)}`;
  const injury = (Array.isArray(r.critical_injuries) ? r.critical_injuries : [])
    .flatMap((i) => (typeof i?.name === 'string' ? injuryNameText(injuryTitle(i)) || [] : [])).join(', ');
  if (injury) text += `, Critical Injury: ${injury}`;
  if (Array.isArray(r.dropped_by_injury)) text += `, ${fellText(r.dropped_by_injury.filter((n) => typeof n === 'string'))}`; // #533
  if (r.stabilization_lost === true) text += `, ${STABILIZATION_LOST}`;
  return text;
}

/** #784: the GM's applied changes as lines of the combat log of a running fight; what was refused stays on the message. */
export function logGmCombat(out: readonly GmCombatOutcome[], add: (text: string, tag?: string) => void): void {
  for (const o of out) if (o.kind === 'applied') add(`GM: ${o.text}`, o.tag);
}

const ROUTE_TEXTS: ReadonlySet<string> = new Set(Object.values(DAMAGE_ROUTE_ERRORS));

export type GmPost = (path: string, body: Record<string, unknown>) => Promise<unknown>;

/**
 * Run the planned calls in order. A refusal shows its text only when it is a DAMAGE_ROUTE_ERRORS text, else
 * `Change failed`. The first 429 stops the batch with one `Rate limited` line.
 */
export async function runGmCombat(campaignId: string, calls: GmCombatCall[], post: GmPost): Promise<GmCombatOutcome[]> {
  const out: GmCombatOutcome[] = [];
  const restored = restoredSince();
  for (const call of calls) {
    if (restored()) break;
    try {
      const res = await post(call.path, { campaign_id: campaignId, ...call.body, ...(call.path === '/api/game/damage' ? { source: 'gm' } : {}) }); // #787: refused while the app rolls that attack itself
      const tag = hpTag(res);
      out.push({ kind: 'applied', text: appliedText(res), ...(tag ? { tag } : {}) });
    } catch (err) {
      if (err instanceof ApiError && err.status === 429) {
        out.push(refused(GM_COMBAT_ERRORS.RATE_LIMITED));
        break;
      }
      out.push(refused(err instanceof ApiError && ROUTE_TEXTS.has(err.message) ? err.message : GM_COMBAT_ERRORS.FAILED));
    }
  }
  return out;
}

/** Plan, then run: route outcomes first, then the local refusals and notes. */
export async function applyGmCombat(campaignId: string, block: MechanicsBlock, post: GmPost): Promise<GmCombatOutcome[]> {
  const { calls, results } = planGmCombat(block);
  return [...await runGmCombat(campaignId, calls, post), ...results];
}

/** True when the block holds anything GM combat handles (a `damage` block or a `combat.*` mutation). */
export function hasGmCombat(block: MechanicsBlock): boolean {
  return block.damage !== undefined || (block.state_mutations ?? []).some((m) => isCombatField(m.field));
}
