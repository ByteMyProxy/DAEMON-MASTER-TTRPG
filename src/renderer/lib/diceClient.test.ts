import { describe, expect, it } from 'vitest';
import { programModifiers, rollPercentileBlock, rollRawDice } from './diceClient';
import { validateRequestModifiers } from '@shared/dice/modifiers';
import { ROLL_EXPRESSION_RE as EXPR_RE } from '@shared/dice/expression';
import type { RngFn } from '@shared/dice/index.js';

function seq(values: number[]): RngFn {
  let i = 0;
  return () => {
    if (i >= values.length) throw new Error(`rng exhausted after ${values.length} rolls`);
    return values[i++];
  };
}

describe('programModifiers (#468, #652)', () => {
  it('no program or a zero bonus gives no term', () => {
    expect(programModifiers(undefined, 0)).toEqual([]);
    expect(programModifiers('[EXAMPLE] Booster', 0)).toEqual([]);
    expect(programModifiers('[EXAMPLE] Booster', Number.NaN)).toEqual([]);
  });

  it('a bonus is one program term; a missing name reads Program', () => {
    expect(programModifiers('Speedy Gonzalvez', 2)).toEqual([{ source: 'program', label: 'Speedy Gonzalvez', value: 2 }]);
    expect(programModifiers(undefined, 2)).toEqual([{ source: 'program', label: 'Program', value: 2 }]);
  });

  it('a bonus over 10 is split so the server accepts it and the sum is kept', () => {
    expect(programModifiers('[EXAMPLE] Big', 12).map((t) => t.value)).toEqual([10, 2]);
    expect(programModifiers('[EXAMPLE] Big', 20).map((t) => t.value)).toEqual([10, 10]);
    expect(validateRequestModifiers(programModifiers('[EXAMPLE] Big', 20), { allowProgram: true })).toHaveLength(2);
  });
});

describe('rollRawDice / rollPercentileBlock (#471)', () => {
  function counted(values: number[]): { rng: RngFn; calls: () => number } {
    let i = 0;
    return {
      rng: () => {
        if (i >= values.length) throw new Error('rng exhausted');
        return values[i++];
      },
      calls: () => i,
    };
  }

  it('raw dice never get check criticals (FAQ p.2): a single d10 of 10 or 1 is just summed', () => {
    const ten = counted([10]);
    const hi = rollRawDice('[EXAMPLE] Table', 1, 10, ten.rng);
    expect(hi).toMatchObject({ total: 10, crit: false, fumble: false });
    expect(Object.hasOwn(hi, 'explodingD10')).toBe(false);
    expect(ten.calls()).toBe(1);
    const lo = rollRawDice('[EXAMPLE] Table', 1, 10, seq([1]));
    expect(lo).toMatchObject({ total: 1, crit: false, fumble: false });
    expect(Object.hasOwn(lo, 'penaltyD10')).toBe(false);
    expect(rollRawDice('[EXAMPLE] Damage', 2, 6, seq([3, 4])).total).toBe(7);
  });

  it('count is clamped to 1-20', () => {
    const many = counted(Array.from({ length: 25 }, () => 1));
    expect(rollRawDice('[EXAMPLE] Damage', 25, 6, many.rng)).toMatchObject({ total: 20, expression: expect.stringMatching(/^20d6\(/) });
    expect(many.calls()).toBe(20);
    expect(rollRawDice('[EXAMPLE] Damage', 0, 6, seq([4])).expression).toBe('1d6(4) = 4');
  });

  it('percentile: 00 reads 100, explicit crit/fumble false, digits kept', () => {
    const b = rollPercentileBlock('[EXAMPLE] Loot', seq([0, 0]));
    expect(b).toMatchObject({ total: 100, percentile: { tens: 0, ones: 0 }, expression: '1d100(tens 0 ones 0) = 100' });
    expect(Object.hasOwn(b, 'crit') && b.crit === false).toBe(true);
    expect(Object.hasOwn(b, 'fumble') && b.fumble === false).toBe(true);
    expect(rollPercentileBlock('[EXAMPLE] Loot', seq([3, 7])).total).toBe(37);
    expect(EXPR_RE.test(b.expression)).toBe(true);
  });
});
