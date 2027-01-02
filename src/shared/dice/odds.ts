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

/** #599: a check that misses by at most `by` is rolled again at once, with this bonus and nothing else. */
export interface SecondCheck { by: number; bonus: number }

/** Chance (0 to 1) that a check with this bonus beats a DV. */
export const chanceAgainst = (bonus: number, dv: number, second?: SecondCheck): number => within(bonus, dv, second && { by: second.by, chance: chanceAgainst(second.bonus, dv) });

const within = (bonus: number, dv: number, second?: { by: number; chance: number }): number =>
  FACES.reduce((sum, [die, n]) => sum + n * (checkAgainstDV(bonus + die, dv) ? 1 : second && dv - bonus - die <= second.by ? second.chance : 0), 0) / 100;

/** Chance that it beats another check; a tie goes to the other side, as it does for every defender. The other side rolls again against a second check. `floor` (#595): and a DV too. */
export const chanceOpposed = (bonus: number, other: number, second?: SecondCheck, floor = -Infinity): number => {
  const again = second && { by: second.by, chance: chanceOpposed(second.bonus, other, undefined, floor) };
  return FACES.reduce((sum, [die, n]) => sum + n * within(bonus, Math.max(floor, other + die), again), 0) / 100;
};

/** The least the die has to show to beat a DV, criticals counted: 11 to 20 needs a natural 10 first, 1 or less fails after a natural 1 only. */
export const dieNeeded = (bonus: number, dv: number): number => dv - bonus + 1;
