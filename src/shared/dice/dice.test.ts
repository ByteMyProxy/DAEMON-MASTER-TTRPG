import { describe, it, expect } from 'vitest';
import {
  rollD10, rollD6, rollDice, rollPool, checkAgainstDV,
  rollDamage, isCriticalSuccess, isCriticalFail, explodingRoll, applyFumble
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
      expect(result.isCriticalSuccess).toBe(false);
      expect(result.isCriticalFail).toBe(false);
    });

    it('defaults modifier to 0', () => {
      const result = rollPool(5, 3, undefined, createSeededRng([7]));
      expect(result.total).toBe(15);
    });

    it('handles critical success with exploding dice', () => {
      // d10=10 (crit), exploding: d10=7 (stop)
      const result = rollPool(5, 3, 0, createSeededRng([10, 7]));
      expect(result.isCriticalSuccess).toBe(true);
      expect(result.explodingTotal).toBe(7);
      // total = 5 + 3 + 10 + 0 + 7 + 1(bonus) = 26
      expect(result.total).toBe(26);
    });

    it('handles critical fail with fumble and penalty', () => {
      // d10=1 (fumble), fumble d6=3 (hit ally), penalty d10=4
      const result = rollPool(5, 3, 0, createSeededRng([1, 3, 4]));
      expect(result.isCriticalFail).toBe(true);
      expect(result.fumbleResult).toBeDefined();
      expect(result.fumbleResult!.description).toBe('Hit ally');
      // total = 5 + 3 + 1 + 0 - 4 = 5
      expect(result.total).toBe(5);
    });
  });

  describe('checkAgainstDV', () => {
    it('returns true when equal to DV', () => {
      expect(checkAgainstDV(15, 15)).toBe(true);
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
    it('returns single roll when not 10', () => {
      expect(explodingRoll(createSeededRng([7]))).toBe(7);
    });
    it('explodes on 10 and adds', () => {
      expect(explodingRoll(createSeededRng([10, 7]))).toBe(17);
    });
    it('explodes multiple times', () => {
      expect(explodingRoll(createSeededRng([10, 10, 5]))).toBe(25);
    });
    it('terminates at max depth with always-10 RNG (HARD REQUIREMENT)', () => {
      const result = explodingRoll(createSeededRng([10]), 100);
      expect(result).toBe(1000);
    });
    it('respects custom max depth', () => {
      const result = explodingRoll(createSeededRng([10]), 5);
      expect(result).toBe(50);
    });
    it('produces identical results with same seed', () => {
      expect(explodingRoll(createSeededRng([10, 3]))).toBe(explodingRoll(createSeededRng([10, 3])));
    });
  });

  describe('applyFumble', () => {
    it('returns no fumble for non-1 rolls', () => {
      expect(applyFumble(5).description).toBe('No fumble');
    });
    it('returns fumble result for d10=1', () => {
      const result = applyFumble(1, createSeededRng([1]));
      expect(result.description).toBe('Weapon jam/trip');
    });
    it('covers all fumble table entries', () => {
      for (let i = 1; i <= 6; i++) {
        const result = applyFumble(1, createSeededRng([i]));
        expect(result.description).toBeTruthy();
        expect(result.effect).toBeTruthy();
      }
    });
  });
});
