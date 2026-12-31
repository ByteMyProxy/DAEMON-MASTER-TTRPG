import { describe, expect, it } from 'vitest';
import { checkAgainstDV, rollPool } from './index.js';
import { chanceAgainst, chanceOpposed, dieNeeded } from './odds.js';

const TEN = Array.from({ length: 10 }, (_, i) => i + 1);
/** Every outcome of the dice that decide a check, as the roll itself makes it: two d10, the second used after a 10 or a 1 only. */
const totals = (bonus: number): number[] => TEN.flatMap((first) => TEN.map((extra) => {
  const dice = [first, extra];
  return rollPool(bonus, 0, 0, () => dice.shift()!).total;
}));
const share = (hits: boolean[]): number => hits.filter(Boolean).length / hits.length;

describe('the chance of a check (#785)', () => {
  it('against a DV: the share of all rolls that beat it', () => {
    for (let bonus = -6; bonus <= 22; bonus += 4) for (let dv = -4; dv <= 30; dv += 1) {
      expect(chanceAgainst(bonus, dv), `${bonus} vs ${dv}`).toBeCloseTo(share(totals(bonus).map((t) => checkAgainstDV(t, dv))), 10);
    }
  });

  it('against another check: a tie goes to the other side', () => {
    for (const [mine, theirs] of [[0, 0], [5, 9], [14, 6], [-2, 3], [30, 0], [0, 30]]) {
      const other = totals(theirs);
      expect(chanceOpposed(mine, theirs), `${mine} vs ${theirs}`).toBeCloseTo(share(totals(mine).flatMap((t) => other.map((o) => t > o))), 10);
    }
    expect(chanceOpposed(5, 5)).toBeLessThan(0.5);
  });

  it('with a second check for a near miss (#599)', () => {
    const second = { by: 3, bonus: 8 };
    const again = totals(second.bonus);
    for (const [bonus, dv] of [[5, 13], [10, 13], [-3, 15], [0, 25]]) {
      const other = share(again.map((t) => t > dv));
      const want = totals(bonus).reduce((sum, t) => sum + (t > dv ? 1 : dv - t <= 3 ? other : 0), 0) / 100;
      expect(chanceAgainst(bonus, dv, second), `${bonus} vs ${dv}`).toBeCloseTo(want, 10);
    }
    for (const [mine, theirs] of [[5, 9], [14, 6]]) {
      const [a, d] = [totals(mine), totals(theirs)];
      const other = share(again.flatMap((t) => d.map((o) => t > o))); // the other side rolls again too
      const want = a.reduce((sum, t) => sum + d.reduce((n, o) => n + (t > o ? 1 : o - t <= 3 ? other : 0), 0), 0) / 10000;
      expect(chanceOpposed(mine, theirs, second), `${mine} vs ${theirs}`).toBeCloseTo(want, 10);
    }
  });

  it('known by hand: criticals both ways', () => {
    expect(chanceAgainst(5, 6)).toBeCloseTo(0.9, 10); // everything but a natural 1
    expect(chanceAgainst(0, 9)).toBeCloseTo(0.1, 10); // only a 10, whatever comes after
    expect(chanceAgainst(0, 15)).toBeCloseTo(0.05, 10); // a 10, then 6 or more
    expect([chanceAgainst(0, 20), chanceAgainst(20, 5)]).toEqual([0, 1]);
  });

  it('what the die has to show', () => {
    expect([dieNeeded(5, 13), dieNeeded(5, 6), dieNeeded(0, 15)]).toEqual([9, 2, 16]);
  });
});
