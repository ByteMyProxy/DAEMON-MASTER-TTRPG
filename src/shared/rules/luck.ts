/**
 * The Luck Pool (#488, Core Rulebook PDF p.73, p.131): it holds as many points as the LUCK STAT and refills at the
 * start of each game session. `characters.data.current_luck` is what is left; absent or invalid means full. Written
 * only by the server. #494: before a roll the player may spend points of it, +1 each. Pure.
 */
import type { RollModifier } from '../dice/modifiers.js';
import { asObject, ownValue } from '../utils/rawObject.js';

/** Invented limit: a chat started this soon after the campaign was last played is still the same game session. */
export const SAME_GAME_SESSION_MS = 6 * 60 * 60_000;

const whole = (v: unknown, max: number): v is number => typeof v === 'number' && Number.isInteger(v) && v >= 0 && v <= max;

/** The size of the pool: the character's LUCK STAT, or null without a usable one (#252). */
export function maxLuck(character: object | null | undefined): number | null {
  const luck = ownValue(asObject(ownValue(character ?? null, 'stats')), 'LUCK');
  return whole(luck, 20) ? luck : null;
}

/** The Luck left, 0 to the STAT; null without a LUCK STAT. */
export function currentLuck(character: object | null | undefined): number | null {
  const max = maxLuck(character);
  if (max === null) return null;
  const stored = ownValue(character ?? null, 'current_luck');
  return whole(stored, 20) ? Math.min(stored, max) : max;
}

/** Fills the pool (mutates `character`); without a LUCK STAT nothing is stored. */
export function fillLuck(character: object): void {
  const max = maxLuck(character);
  const target = character as { current_luck?: number };
  if (max === null) delete target.current_luck;
  else target.current_luck = max;
}

/** Copies the Luck left in `from` onto `to` (mutated); `to` is left alone when `from` stores none in range. */
export function copyLuck(from: object, to: object): boolean {
  const stored = ownValue(from, 'current_luck');
  if (!whole(stored, 20)) return false;
  (to as { current_luck?: number }).current_luck = stored;
  return true;
}

/** The rolls that take Luck (#494, FAQ p.2). Not a Death Save, a damage or table roll, nor any other Role Ability. Attacks are Skill Checks. */
export const LUCK_ROLLS = ['skill_check', 'attack', 'initiative', 'charismatic_impact', 'interface'] as const;
export type LuckRoll = (typeof LUCK_ROLLS)[number];

/** The roll a Role's own ability is for Luck, or null when that ability takes none (FAQ p.2). */
export function roleLuckRoll(role: unknown): LuckRoll | null {
  if (role === 'Rockerboy') return 'charismatic_impact';
  return role === 'Netrunner' ? 'interface' : null;
}

/** Fixed texts of a refused spend. */
export const LUCK_ERRORS = Object.freeze({
  INVALID: 'luck_spent must be a whole number from 0 to 20',
  TOO_MUCH: 'Not enough Luck left',
  ROLL_TYPE: 'Luck cannot be spent on this roll',
  NO_SECOND: 'Luck for a second chance needs a single shot with ammunition that has one',
  NO_POOL: 'This campaign has no character with a LUCK STAT',
} as const);

/** A request's `luck_spent`: absent is 0, null when it is no whole number 0-20. */
export function readLuckSpent(v: unknown): number | null {
  if (v === undefined) return 0;
  return whole(v, 20) ? v : null;
}

/** One term holds at most 10 (`MODIFIER_LIMITS.value`); a LUCK STAT goes up to 20, so a spend is at most two terms. */
const TERM_MAX = 10;

export function luckTerms(points: number): RollModifier[] {
  const terms: RollModifier[] = [];
  for (let left = points; left > 0; left -= TERM_MAX) terms.push({ source: 'luck', label: 'LUCK', value: Math.min(left, TERM_MAX) });
  return terms;
}
