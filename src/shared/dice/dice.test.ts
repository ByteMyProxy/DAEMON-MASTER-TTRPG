import { describe, it, expect } from 'vitest';
import {
  rollD10, rollD6, rollDice, rollPool, checkAgainstDV,
  rollDamage, isCriticalSuccess, isCriticalFail, explodingRoll, rollPercentile
} from './index.js';
import type { RngFn } from './index.js';

function createSeededRng(values: number[]): RngFn {
  let index = 0;
  return (_min: number, _max: number) => {
    const value = values[index % values.length];
    index++;
    return value;
  };
}

describe('Dice Engine', () => {
  describe('rollD10', () => {
    it('returns seeded value', () => {
      expect(rollD10(createSeededRng([5]))).toBe(5);
    });
    it('returns 1 at minimum', () => {
      expect(rollD10(createSeededRng([1]))).toBe(1);
    });
    it('returns 10 at maximum', () => {
      expect(rollD10(createSeededRng([10]))).toBe(10);
    });
  });

  describe('rollD6', () => {
    it('returns seeded value', () => {
      expect(rollD6(createSeededRng([3]))).toBe(3);
    });
    it('returns boundaries', () => {
      expect(rollD6(createSeededRng([1]))).toBe(1);
      expect(rollD6(createSeededRng([6]))).toBe(6);
    });
  });

  describe('rollDice', () => {
    it('rolls correct number of dice and sums', () => {
      const result = rollDice(3, 6, createSeededRng([3, 4, 5]));
      expect(result.rolls).toEqual([3, 4, 5]);
      expect(result.total).toBe(12);
    });
    it('rolls single die', () => {
      const result = rollDice(1, 10, createSeededRng([6]));
      expect(result.rolls).toEqual([6]);
      expect(result.total).toBe(6);
    });
  });

  describe('rollPool', () => {
    it('calculates stat + skill + d10 + modifier', () => {
      const result = rollPool(6, 4, 2, createSeededRng([5]));
      expect(result.d10Roll).toBe(5);
      expect(result.total).toBe(17);
      expect(result.critical).toBe(false);
      expect(result.fumble).toBe(false);
    });

    it('defaults modifier to 0', () => {
      const result = rollPool(5, 3, undefined, createSeededRng([7]));
      expect(result.total).toBe(15);
    });

    it('handles critical success with one extra d10, no flat bonus, no chain (CPR)', () => {
      // d10=10 (crit), extra d10=7 (CPR: one extra, no chain, no flat bonus)
      const result = rollPool(5, 3, 0, createSeededRng([10, 7]));
      expect(result.critical).toBe(true);
      expect(result.explodingD10).toBe(7);
      // total = 5 + 3 + 10 + 0 + 7 = 25 (no flat bonus)
      expect(result.total).toBe(25);
    });

    it('handles critical fail with one penalty d10 subtracted, no fumble table (CPR)', () => {
      // d10=1 (fumble), penalty d10=4
      const result = rollPool(5, 3, 0, createSeededRng([1, 4]));
      expect(result.fumble).toBe(true);
      expect(result.penaltyD10).toBe(4);
      // total = 5 + 3 + 1 + 0 - 4 = 5
      expect(result.total).toBe(5);
    });

    it('double-10 does NOT re-explode (CPR: second 10 is just value 10)', () => {
      // d10=10 (crit), extra d10=10 (second 10 — no further chain)
      const result = rollPool(5, 3, 0, createSeededRng([10, 10]));
      expect(result.critical).toBe(true);
      expect(result.explodingD10).toBe(10);
      // total = 5 + 3 + 10 + 0 + 10 = 28 (no third roll)
      expect(result.total).toBe(28);
    });
  });

  describe('checkAgainstDV', () => {
    // CPR: "If you beat the DV (Defender wins in a tie)": a tie is a failure.
    it('returns false when equal to DV (ties go to the Defender)', () => {
      expect(checkAgainstDV(15, 15)).toBe(false);
    });
    it('returns true when exactly one above DV', () => {
      expect(checkAgainstDV(16, 15)).toBe(true);
    });
    it('returns true when above DV', () => {
      expect(checkAgainstDV(18, 15)).toBe(true);
    });
    it('returns false when below DV', () => {
      expect(checkAgainstDV(12, 15)).toBe(false);
    });
  });

  describe('rollDamage', () => {
    it('rolls d6 by default', () => {
      const result = rollDamage(3, 6, createSeededRng([3, 4, 5]));
      expect(result.rolls).toEqual([3, 4, 5]);
      expect(result.total).toBe(12);
    });
    it('supports different die sizes', () => {
      const result = rollDamage(2, 10, createSeededRng([8, 6]));
      expect(result.total).toBe(14);
    });
  });

  describe('isCriticalSuccess', () => {
    it('returns true for 10', () => expect(isCriticalSuccess(10)).toBe(true));
    it('returns false for 9', () => expect(isCriticalSuccess(9)).toBe(false));
    it('returns false for 1', () => expect(isCriticalSuccess(1)).toBe(false));
  });

  describe('isCriticalFail', () => {
    it('returns true for 1', () => expect(isCriticalFail(1)).toBe(true));
    it('returns false for 2', () => expect(isCriticalFail(2)).toBe(false));
    it('returns false for 10', () => expect(isCriticalFail(10)).toBe(false));
  });

  describe('explodingRoll', () => {
    it('returns a single d10 value', () => {
      expect(explodingRoll(createSeededRng([7]))).toBe(7);
    });
    it('returns 10 when seeded with 10 (CPR: no chaining)', () => {
      expect(explodingRoll(createSeededRng([10]))).toBe(10);
    });
    it('produces identical results with same seed', () => {
      expect(explodingRoll(createSeededRng([5]))).toBe(explodingRoll(createSeededRng([5])));
    });
  });

  describe('rollPercentile (#471, Core PDF p.23-24)', () => {
    function seq(values: number[]): { rng: RngFn; calls: Array<[number, number]> } {
      const calls: Array<[number, number]> = [];
      let i = 0;
      const rng: RngFn = (min, max) => {
        calls.push([min, max]);
        if (i >= values.length) throw new Error('rng exhausted');
        return values[i++];
      };
      return { rng, calls };
    }

    it('every (tens, ones) pair reads tens*10 + ones, 00 as 100, and covers 1..100 exactly once', () => {
      const seen = new Set<number>();
      for (let t = 0; t <= 9; t++) {
        for (let o = 0; o <= 9; o++) {
          const { rng, calls } = seq([t, o]);
          const r = rollPercentile(rng);
          expect(r).toEqual({ tens: t, ones: o, total: t * 10 + o || 100 });
          expect(calls).toEqual([[0, 9], [0, 9]]);
          seen.add(r.total);
        }
      }
      expect(seen.size).toBe(100);
      expect(Math.min(...seen)).toBe(1);
      expect(Math.max(...seen)).toBe(100);
    });

    it('pins (0,0) 100, (3,7) 37, (0,5) 5', () => {
      expect(rollPercentile(seq([0, 0]).rng).total).toBe(100);
      expect(rollPercentile(seq([3, 7]).rng).total).toBe(37);
      expect(rollPercentile(seq([0, 5]).rng).total).toBe(5);
    });
  });
});
