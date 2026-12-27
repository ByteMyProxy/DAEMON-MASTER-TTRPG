/**
 * How likely a check is to succeed (#785), counted over every outcome of its dice with the rules that decide the roll itself
 * (`poolDie`, `checkAgainstDV`), so the odds and the roll cannot differ. Pure, shared by server and renderer.
 */
import { checkAgainstDV, poolDie } from './index.js';

const D10 = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10] as const;

/** All 100 equally likely outcomes of one check's dice, -9 to 20, by value: [value, how many of the 100]. */
const FACES: ReadonlyArray<readonly [number, number]> = (() => {
  const count = new Map<number, number>();
  for (const first of D10) for (const extra of D10) {
    const value = poolDie(first, () => extra);
    count.set(value, (count.get(value) ?? 0) + 1);
  }
  return [...count];
})();

/** Chance (0 to 1) that a check with this bonus beats a DV. */
export const chanceAgainst = (bonus: number, dv: number): number =>
  FACES.reduce((sum, [die, n]) => sum + (checkAgainstDV(bonus + die, dv) ? n : 0), 0) / 100;

/** Chance that it beats another check; a tie goes to the other side, as it does for every defender. */
export const chanceOpposed = (bonus: number, other: number): number =>
  FACES.reduce((sum, [die, n]) => sum + n * chanceAgainst(bonus, other + die), 0) / 100;

/** The least the die has to show to beat a DV, criticals counted: 11 to 20 needs a natural 10 first, 1 or less fails after a natural 1 only. */
export const dieNeeded = (bonus: number, dv: number): number => dv - bonus + 1;
