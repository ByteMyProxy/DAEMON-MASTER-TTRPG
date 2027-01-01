/**
 * Pure Cyberpunk RED combat rules shared by the server (CombatService) and the UI (CombatPage).
 * References are Core Rulebook sections; every input is treated as untrusted (`unknown`).
 */
import { ownValue } from '../utils/rawObject.js';
import { seriouslyWoundedAt } from '../rules/derived.js';

/** A Round is about 3 seconds (Core PDF p.127). */
export const ROUNDS_PER_MINUTE = 20;

export type HealSkill = 'First Aid' | 'Paramedic' | 'Surgery';
export const HEAL_SKILLS: readonly HealSkill[] = ['First Aid', 'Paramedic', 'Surgery'];

/** #650: refusals of an action whose STAT the acting character lacks (fixed text; never a default, #252). */
export const ACTION_STAT_ERRORS = {
  TECH_MISSING: 'Your character has no usable TECH STAT for this action',
  BODY_MISSING: 'Your character has no usable BODY STAT for this action',
} as const;

/** Stabilization is TECH + First Aid or Paramedic + 1d10 (Cybertech cannot stabilize). */
export type StabilizeSkill = 'First Aid' | 'Paramedic';
/** #786: refusals of a Stabilize by somebody in the fight. */
/** #472, #535: new damage ended a stabilization; the one text for logs and results. */
export const STABILIZATION_LOST = 'no longer stabilized';

export const AID_ERRORS = {
  /** 400s */
  OWN_TECH: 'The character uses their own TECH',
  THEIR_TECH: 'Nobody entered the TECH of whoever helps: say it',
  ONE_HELPER: 'Name one helper',
  /** 409s */
  DEFENSE: 'Neither a Defense nor a vehicle gives first aid',
  DEFEATED: 'That combatant is defeated',
} as const;

export const STABILIZE_SKILLS: readonly StabilizeSkill[] = ['First Aid', 'Paramedic'];

export type TreatmentKind = 'quick_fix' | 'treatment';
export const TREATMENT_KINDS: readonly TreatmentKind[] = ['quick_fix', 'treatment'];

/** Melee weapons and Martial Arts ignore half the SP (rounded up); Brawling, ranged attacks and anything thrown do not. */
export type AttackKind = 'ranged' | 'thrown' | 'melee' | 'martial_arts' | 'brawling';
export const ATTACK_KINDS: readonly AttackKind[] = ['ranged', 'thrown', 'melee', 'martial_arts', 'brawling'];

/** A Ranged Attack: against the DV of the range table or a dodge. Throwing is one too (#497, Core PDF p.177). */
export const usesRange = (kind: AttackKind): boolean => kind === 'ranged' || kind === 'thrown';

/** #649: which weapon of an NPC's row an attack is made with, null when unarmed; what it throws (#497) is the melee one. */
export const npcWeaponKind = (kind: AttackKind): 'ranged' | 'melee' | null =>
  (kind === 'thrown' ? 'melee' : kind === 'ranged' || kind === 'melee' ? kind : null);

/**
 * Aimed Shot pool modifier (Core Rulebook PDF p.728): an attack aimed at a specific location (e.g. the head) takes -8
 * to the attack check. Applied by the #468 `aimed` modifier provider.
 */
export const AIMED_SHOT_MODIFIER = -8;

/** Excellent Quality weapon (Core Rulebook PDF p.343): +1 to the attack check. Applied by the #470 `quality` provider. */
export const EXCELLENT_QUALITY_MODIFIER = 1;

export type TreatmentOption = { skill: HealSkill; dv: number };

const MAX_TREATMENT_TEXT = 500;
const OR_SPLIT = /[ \t]{1,5}or[ \t]{1,5}/i;
const OPTION_PART = /^(First Aid|Paramedic|Surgery)(?:[ \t]{1,3}DV[ \t]{0,2}(\d{1,2}))?$/i;

/**
 * Parse a critical-injury Quick Fix / Treatment cell ("Paramedic DV15 or Surgery DV13").
 * A part without a DV takes the DV of the next part to its right ("First Aid or Paramedic DV13" => both 13).
 * Returns null for anything that is not machine-readable (non-string, > 500 chars, unknown skill, DV outside 6-30).
 */
export function parseTreatmentOptions(text: unknown): TreatmentOption[] | 'N/A' | 'permanent' | null {
  if (typeof text !== 'string' || text.length > MAX_TREATMENT_TEXT) return null;
  const trimmed = text.trim();
  if (/^N\/A$/i.test(trimmed)) return 'N/A';
  if (/^Quick Fix removes Injury Effect permanently\.?$/i.test(trimmed)) return 'permanent';

  const parts = trimmed.split(OR_SPLIT);
  if (parts.length > 4) return null;
  const parsed: { skill: HealSkill; dv: number | undefined }[] = [];
  for (const part of parts) {
    const m = OPTION_PART.exec(part);
    if (!m) return null;
    const skill = HEAL_SKILLS.find(s => s.toLowerCase() === m[1].toLowerCase());
    if (!skill) return null;
    parsed.push({ skill, dv: m[2] === undefined ? undefined : Number(m[2]) });
  }
  const options: TreatmentOption[] = new Array(parsed.length);
  let nextDv: number | undefined;
  for (let i = parsed.length - 1; i >= 0; i--) {
    const dv = parsed[i].dv ?? nextDv;
    if (dv === undefined || dv < 6 || dv > 30) return null;
    options[i] = { skill: parsed[i].skill, dv };
    nextDv = dv;
  }
  return options;
}

export type WoundState = 'full' | 'light' | 'serious' | 'mortal';

/** Lightly: less than full HP; Seriously: less than 1/2 HP (round up); Mortally: less than 1 HP. */
export function woundState(hp: number, max: number): WoundState {
  if (hp < 1) return 'mortal';
  if (hp < seriouslyWoundedAt(max)) return 'serious';
  if (hp < max) return 'light';
  return 'full';
}

/** #626 (Core PDF p.195): on every Action against somebody who won a Facedown. */
export const FEAR_PENALTY = -2;

/**
 * Wound-state Action penalties (#470): Seriously Wounded -2 to all Actions (Core Rulebook PDF p.187, p.221); Mortally
 * Wounded -4 to all Actions and -6 MOVE, minimum 1 (p.221; the p.187 copy omits it). Per the official FAQ (p.2) the
 * penalty applies to skill checks, never to Initiative or Death Saves. Applied by the `wound` modifier provider.
 */
export const WOUND_ACTION_PENALTY = Object.freeze({ serious: -2, mortal: -4 } as const);
export const MORTAL_MOVE_PENALTY = -6;
export const MORTAL_MOVE_MIN = 1;

/** The Action penalty of a wound state: serious -2, mortal -4, otherwise 0. */
export function woundActionPenalty(ws: WoundState | null | undefined): number {
  if (ws === 'serious') return WOUND_ACTION_PENALTY.serious;
  if (ws === 'mortal') return WOUND_ACTION_PENALTY.mortal;
  return 0;
}

export const stabilizationDv: Readonly<Record<Exclude<WoundState, 'full'>, number>> = {
  light: 10,
  serious: 13,
  mortal: 15,
};

/** #532: Critical Injuries named on one roll; more of them go into one term (an invented cap). */
export const INJURY_TERMS = 6;
/** What a Critical Injury deals straight to HP (Core PDF p.187-188). */
export const CRITICAL_BONUS_DAMAGE = 5;

/** `treated` = removed permanently; `quick_fixed` = removed until the end of the day (Rest). */
export function injuryEffectActive(injury: { treated?: unknown; quick_fixed?: unknown }): boolean {
  return !injury.treated && !injury.quick_fixed;
}

/** Caps of the running Death Save Penalty and of one injury's share (invented bounds; the schema's values). */
export const MAX_RUNNING_PENALTY = 50;
export const MAX_INJURY_PENALTY = 10;

/** A finite number truncated and clamped to `lo..hi`; anything else is `lo`. */
export function clampInt(value: unknown, lo: number, hi: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return lo;
  return Math.min(hi, Math.max(lo, Math.trunc(value)));
}

/**
 * The Death Save Penalty now (Core Rulebook PDF p.187-188): the running penalty plus the share of every injury whose
 * effect is active. Shared by the server and the sheet (#487).
 */
export function deathSavePenalty(
  running: unknown, injuries: readonly { treated?: unknown; quick_fixed?: unknown; death_save_penalty?: unknown }[],
): number {
  return injuries.reduce(
    (sum, i) => sum + (injuryEffectActive(i) ? clampInt(i.death_save_penalty, 0, MAX_INJURY_PENALTY) : 0),
    clampInt(running, 0, MAX_RUNNING_PENALTY),
  );
}

export type BodyDamageDice = '1d6' | '2d6' | '3d6' | '4d6';

function bodyDamageDice(body: number): BodyDamageDice {
  if (!Number.isFinite(body) || body <= 4) return '1d6';
  if (body <= 6) return '2d6';
  if (body <= 10) return '3d6';
  return '4d6';
}

/** Brawling damage by BODY; with a Cyberarm it is always at least 2d6. */
export function brawlingDamageDice(body: number, cyberarm: boolean): BodyDamageDice {
  const dice = bodyDamageDice(body);
  return cyberarm && dice === '1d6' ? '2d6' : dice;
}

/** Martial Arts damage by BODY (the table has no Cyberarm rule). */
export function martialArtsDamageDice(body: number): BodyDamageDice {
  return bodyDamageDice(body);
}

const MAX_CYBERWARE_SCAN = 100;

function hasActiveCyberware(character: unknown, wanted: string): boolean {
  if (!character || typeof character !== 'object') return false;
  const cyberware = (character as { cyberware?: unknown }).cyberware;
  if (!Array.isArray(cyberware)) return false;
  for (const entry of cyberware.slice(0, MAX_CYBERWARE_SCAN)) {
    if (typeof entry === 'string') {
      if (entry.trim().toLowerCase() === wanted) return true;
    } else if (entry && typeof entry === 'object') {
      const { name, active } = entry as { name?: unknown; active?: unknown };
      if (typeof name === 'string' && name.trim().toLowerCase() === wanted && active !== false) return true;
    }
  }
  return false;
}

export function hasCyberarm(character: unknown): boolean {
  return hasActiveCyberware(character, 'cyberarm');
}

/** Enhanced Antibodies double natural healing (BODY x 2 per day). */
export function hasEnhancedAntibodies(character: unknown): boolean {
  return hasActiveCyberware(character, 'enhanced antibodies');
}

export interface QueueEntry {
  id: string;
  initiative: number;
  /** Tie-break Initiative totals, in depth order (index 0 = first re-roll). Listing order only, never displayed as Initiative. */
  tie_breaks: readonly number[];
  /** Insertion order; the last fallback of `compareQueue`, not a tie rule. */
  sort: number;
}

/**
 * REF for Initiative (Core Rulebook PDF p.127-128: REF + 1d10): an own `REF` key holding an integer 1-20, else null
 * (never a default). The one REF resolver for the player (world-state `character.stats`) and NPC rows (`stats`);
 * #470 attaches the armor REF penalty here.
 */
export function initiativeRef(stats: unknown): number | null {
  if (stats === null || typeof stats !== 'object' || Array.isArray(stats)) return null;
  const ref = ownValue(stats, 'REF');
  return typeof ref === 'number' && Number.isInteger(ref) && ref >= 1 && ref <= 20 ? ref : null;
}

/**
 * Owner ruling F-S06-001: tied combatants make fresh full Initiative rolls, repeated until the tie breaks (no cap,
 * no id fallback). Per tied group, depth by depth over the members whose sequences are still equal: a stored
 * tie-break at that depth is reused, else `reroll(id)` is called and appended. Stored prefixes never change, so a
 * newcomer never reorders settled rows. Returns every entry's resulting sequence (copies).
 *
 * Pure and uncapped; the caller's `reroll` enforces any engineering fail-safe (EncounterService: 256 tie-breaks).
 */
export function settleInitiativeTies(
  entries: readonly QueueEntry[],
  reroll: (id: string) => number,
): Map<string, number[]> {
  const seqs = new Map<string, number[]>();
  for (const e of entries) seqs.set(e.id, [...e.tie_breaks]);

  const groupBy = (ids: readonly string[], key: (id: string) => number): string[][] => {
    const groups = new Map<number, string[]>();
    for (const id of ids) {
      const k = key(id);
      const g = groups.get(k);
      if (g) g.push(id); else groups.set(k, [id]);
    }
    return [...groups.values()];
  };

  const byInitiative = new Map(entries.map((e) => [e.id, e.initiative]));
  // Work stack of [members, depth]; members share equal sequences over indices 0..depth-1.
  const stack: Array<[string[], number]> = [];
  for (const g of groupBy(entries.map((e) => e.id), (id) => byInitiative.get(id) as number).reverse()) {
    if (g.length > 1) stack.push([g, 0]);
  }
  while (stack.length > 0) {
    const [members, depth] = stack.pop() as [string[], number];
    for (const id of members) {
      const seq = seqs.get(id) as number[];
      if (seq.length <= depth) seq.push(reroll(id));
    }
    const sub = groupBy(members, (id) => (seqs.get(id) as number[])[depth]);
    for (let i = sub.length - 1; i >= 0; i--) {
      if (sub[i].length > 1) stack.push([sub[i], depth + 1]);
    }
  }
  return seqs;
}

/**
 * Queue order: Initiative descending, then tie-breaks index by index (higher first) over the common length; equal
 * over the common length (a prefix or both empty, only possible for invalid records) falls back to `sort, id`.
 */
export function compareQueue(a: QueueEntry, b: QueueEntry): number {
  if (a.initiative !== b.initiative) return b.initiative - a.initiative;
  const n = Math.min(a.tie_breaks.length, b.tie_breaks.length);
  for (let i = 0; i < n; i++) {
    if (a.tie_breaks[i] !== b.tie_breaks[i]) return b.tie_breaks[i] - a.tie_breaks[i];
  }
  if (a.sort !== b.sort) return a.sort - b.sort;
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

export function queueOrder(entries: readonly QueueEntry[]): string[] {
  return [...entries].sort(compareQueue).map((e) => e.id);
}

/**
 * The next eligible id after `activeId` in `order`; past the end it wraps to the first eligible (`wrapped`). An
 * unknown or null `activeId` gives the first eligible without a wrap; no eligible id gives null.
 */
export function nextInQueue(
  order: readonly string[],
  eligible: ReadonlySet<string>,
  activeId: string | null,
): { id: string | null; wrapped: boolean } {
  const at = activeId === null ? -1 : order.indexOf(activeId);
  for (let i = at + 1; i < order.length; i++) {
    if (eligible.has(order[i])) return { id: order[i], wrapped: false };
  }
  if (at < 0) return { id: null, wrapped: false };
  for (let i = 0; i <= at; i++) {
    if (eligible.has(order[i])) return { id: order[i], wrapped: true };
  }
  return { id: null, wrapped: false };
}
