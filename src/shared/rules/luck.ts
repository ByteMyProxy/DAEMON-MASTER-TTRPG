/**
 * The Luck Pool (#488, Core Rulebook PDF p.73, p.131): it holds as many points as the LUCK STAT and refills at the
 * start of each game session. `characters.data.current_luck` is what is left; absent or invalid means full. Written
 * only by the server. Pure.
 */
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
