/**
 * Values derived from BODY and WILL (#487), one rule for the server, the wizard and the sheet. Pure, no I/O; stored
 * and catalog values are untrusted.
 *
 * - Hit Points (Core Rulebook PDF p.80): 10, plus 5 for each point of the average of BODY and WILL (rounded up).
 * - Seriously Wounded threshold (p.80): half the maximum, rounded up; the state applies below it (p.187).
 * - Death Save (p.80): BODY.
 * - Cyberware that raises BODY for good also moves the maximum HP and the Death Save (p.366, p.368). A frame that is
 *   put out of action lowers BODY and the Death Save until it works again, but not the HP (FAQ p.6).
 */
import { ownValue } from '../utils/rawObject.js';

/** STATs are integers 1-20 here, as everywhere on the server; anything else is unknown (#252). */
const STAT_MIN = 1;
const STAT_MAX = 20;
/** The most `maxHp` can give (BODY and WILL 20), and so the largest maximum the app stores. */
export const HP_MAX_LIMIT = 110;

/** What one installed piece of cyberware does to BODY, as its catalog text says. */
export interface BodyEffect {
  /** `add` raises BODY by `value` (never above `cap`); `set` raises it to `value`. */
  kind: 'add' | 'set';
  value: number;
  cap?: number;
}

/** The effects of a character's installed pieces: `hp` counts one that is destroyed or shorted out, `working` does not (FAQ p.6). */
export interface BodyEffects {
  hp: readonly BodyEffect[];
  working: readonly BodyEffect[];
}

export const NO_BODY_EFFECTS: BodyEffects = Object.freeze({ hp: Object.freeze([]), working: Object.freeze([]) });

const isStat = (v: unknown): v is number =>
  typeof v === 'number' && Number.isInteger(v) && v >= STAT_MIN && v <= STAT_MAX;

export function maxHp(body: number, will: number): number {
  return 10 + 5 * Math.ceil((body + will) / 2);
}

/** Below this many HP a character is Seriously Wounded. */
export function seriouslyWoundedAt(max: number): number {
  return Math.ceil(max / 2);
}

const DESCRIPTION_MAX = 2000;
const RAISES_RE = /\bincreases (?:their |your |the user's )?BODY (by|to) (\d{1,2})\b/i;
const CAP_RE = /\bcannot (?:raise|increase) (?:their |your |the user's )?BODY (above|to) (\d{1,2})\b( or higher)?/i;
const NEGATED_RE = /\b(?:not|never|cannot)\b/i;

/**
 * The BODY effect a cyberware description states, or null. Only a text that also says the change reaches the HP and
 * the Death Save counts: the external frames raise BODY while worn and say it does not. Nothing is guessed (#252).
 */
export function readBodyEffect(description: unknown): BodyEffect | null {
  if (typeof description !== 'string') return null;
  const sentences = description.slice(0, DESCRIPTION_MAX).replace(/\u2019/g, "'").split('.');
  let raises: RegExpExecArray | null = null;
  let cap: number | undefined;
  let reachesHp = false;
  for (const s of sentences) {
    if (/\bHP\b/.test(s) && /\bDeath Save/i.test(s)) {
      if (NEGATED_RE.test(s)) return null;
      reachesHp = true;
    }
    raises ??= RAISES_RE.exec(s);
    const c = CAP_RE.exec(s);
    if (c) cap ??= c[1].toLowerCase() === 'to' && c[3] !== undefined ? Number(c[2]) - 1 : Number(c[2]);
  }
  if (!raises || !reachesHp) return null;
  const value = Number(raises[2]);
  if (!isStat(value)) return null;
  if (raises[1].toLowerCase() === 'to') return { kind: 'set', value };
  return cap !== undefined && isStat(cap) ? { kind: 'add', value, cap } : { kind: 'add', value };
}

/** BODY with the effects applied: additions first, each up to its cap, then the highest `set`. Never below the base. */
export function effectiveBody(base: number, effects: readonly BodyEffect[]): number {
  let body = base;
  for (const e of effects) {
    if (e.kind === 'add') body = Math.max(body, Math.min(body + e.value, e.cap ?? STAT_MAX));
  }
  for (const e of effects) {
    if (e.kind === 'set') body = Math.max(body, e.value);
  }
  return Math.max(base, Math.min(STAT_MAX, body));
}

export interface Vitals {
  /** Null when BODY or WILL is unknown and no override is recorded: the stored value stays (#252). */
  hpMax: number | null;
  deathSave: number | null;
}

/** An `hp_max_override` recorded by the GM, or null. */
function hpOverride(v: unknown): number | null {
  return typeof v === 'number' && Number.isInteger(v) && v >= 1 && v <= HP_MAX_LIMIT ? v : null;
}

/** The maximum HP and Death Save of a stored character. A recorded override replaces the computed maximum only. */
export function derivedVitals(character: object, effects: BodyEffects): Vitals {
  const raw = ownValue(character, 'stats');
  const stats = raw !== null && typeof raw === 'object' && !Array.isArray(raw) ? raw : null;
  const body = ownValue(stats, 'BODY');
  const will = ownValue(stats, 'WILL');
  const override = hpOverride(ownValue(character, 'hp_max_override'));
  const computed = isStat(body) && isStat(will) ? maxHp(effectiveBody(body, effects.hp), will) : null;
  return {
    hpMax: override ?? computed,
    deathSave: isStat(body) ? effectiveBody(body, effects.working) : null,
  };
}

export interface StoredHp {
  current: number;
  max: number;
  /** Damage a low maximum could not show (current HP stopped at 1); it comes back when the maximum rises. */
  carried_damage?: number;
}

/** A stored `carried_damage` in range, else 0. */
export function carriedDamage(hp: object | null | undefined): number {
  const v = ownValue(hp ?? null, 'carried_damage');
  return typeof v === 'number' && Number.isInteger(v) && v >= 1 && v <= HP_MAX_LIMIT ? v : 0;
}

/**
 * HP under a new maximum: the total damage taken stays the same. A character with HP left keeps at least 1, one at 0
 * or less stays there (a new implant never wakes the dying), and the damage the new maximum cannot show is carried, so
 * changing the maximum back and forth never heals. The same maximum changes nothing: HP healed under it stays healed.
 * Unknown current HP reads as unhurt.
 */
export function shiftHp(hp: { current?: unknown; max?: unknown } | null | undefined, max: number): StoredHp {
  const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);
  const old = num(hp?.current);
  if (old === null) return { current: max, max };
  const kept = carriedDamage(hp);
  if (num(hp?.max) === max && old <= max) return kept > 0 ? { current: old, max, carried_damage: kept } : { current: old, max };
  const total = Math.max(0, (num(hp?.max) ?? max) - old) + kept;
  const current = old <= 0 ? old : Math.max(1, max - total);
  const carried = Math.min(HP_MAX_LIMIT, Math.ceil(total - (max - current)));
  return carried > 0 ? { current, max, carried_damage: carried } : { current, max };
}

/** Healing that no longer fits under the maximum closes carried damage (mutated). */
export function healCarried(hp: { carried_damage?: number }, leftover: number): void {
  const carried = carriedDamage(hp) - Math.max(0, leftover);
  if (carried > 0) hp.carried_damage = carried;
  else delete hp.carried_damage;
}
