import { afterEach, describe, expect, it, vi } from 'vitest';
import { programModifiers, rollPercentileBlock, rollRawDice, rollSkillCheck } from './diceClient';
import { ROLL_EXPRESSION_RE as EXPR_RE } from '@shared/dice/expression';
import type { RngFn } from '@shared/dice/index.js';

// cryptoRng maps a Uint32 value v to (v % range) + min, so v = d10 - 1 yields that d10.
function stubD10(d10: number): void {
  vi.spyOn(globalThis.crypto, 'getRandomValues').mockImplementation(<T extends ArrayBufferView | null>(buf: T): T => {
    (buf as unknown as Uint32Array)[0] = d10 - 1;
    return buf;
  });
}

describe('rollSkillCheck DV comparison (ties go to the Defender)', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('total equal to the DV => hit false', () => {
    stubD10(5);
    // 5 (d10) + 6 (stat) + 4 (skill) + 0 = 15 vs DV 15
    const block = rollSkillCheck('Test', 6, 4, [], 15);
    expect(block.total).toBe(15);
    expect(block.hit).toBe(false);
  });

  it('total above the DV => hit true', () => {
    stubD10(6);
    const block = rollSkillCheck('Test', 6, 4, [], 15);
    expect(block.total).toBe(16);
    expect(block.hit).toBe(true);
  });

  it('no DV => hit undefined', () => {
    stubD10(6);
    expect(rollSkillCheck('Test', 6, 4, []).hit).toBeUndefined();
  });
});

function seq(values: number[]): RngFn {
  let i = 0;
  return () => {
    if (i >= values.length) throw new Error(`rng exhausted after ${values.length} rolls`);
    return values[i++];
  };
}

// Netrunning callers keep their numbers as named program terms (#468); the expression stays numeric (S1) and matches
// the one shared grammar (#471, ROLL_EXPRESSION_RE).

describe('rollSkillCheck named modifiers (#468)', () => {
  it('sums the terms into the total and the modifier, and keeps them on the block', () => {
    const terms = [{ source: 'gm' as const, label: '[EXAMPLE] Smoke', value: -2 }];
    const block = rollSkillCheck('[EXAMPLE] Spot', 6, 5, terms, 15, seq([7]));
    expect(block).toMatchObject({ total: 16, modifier: -2, hit: true });
    expect(block.modifiers).toEqual(terms);
    expect(block.expression).toBe('1d10(7) + stat(6) + skill(5) + mod(-2)');
    expect(EXPR_RE.test(block.expression)).toBe(true);
  });

  it('ICE attack: the program bonus is one program term with the same total as the old number', () => {
    const terms = programModifiers('[EXAMPLE] Sword', 3);
    expect(terms).toEqual([{ source: 'program', label: '[EXAMPLE] Sword', value: 3 }]);
    const block = rollSkillCheck('Attack vs ICE DEF', 4, 0, terms, undefined, seq([5]));
    expect(block.total).toBe(4 + 0 + 5 + 3);
    expect(block.modifier).toBe(3);
    expect(EXPR_RE.test(block.expression)).toBe(true);
  });

  it('no program or a zero bonus gives no term (defend, slide, ICE acts first)', () => {
    expect(programModifiers(undefined, 0)).toEqual([]);
    expect(programModifiers('[EXAMPLE] Booster', 0)).toEqual([]);
    expect(rollSkillCheck('Defend', 4, 0, [], undefined, seq([5])).total).toBe(9);
  });

  it('Speedy Gonzalvez and booster bonuses become program terms', () => {
    expect(programModifiers('Speedy Gonzalvez', 2)).toEqual([{ source: 'program', label: 'Speedy Gonzalvez', value: 2 }]);
    expect(programModifiers('[EXAMPLE] Booster', 2)).toEqual([{ source: 'program', label: '[EXAMPLE] Booster', value: 2 }]);
    expect(programModifiers(undefined, 2)).toEqual([{ source: 'program', label: 'Program', value: 2 }]);
  });

  it('a program bonus over 10 is not clamped: it counts in the total (display only)', () => {
    const terms = programModifiers('[EXAMPLE] Big', 12);
    expect(terms[0].value).toBe(12);
    const block = rollSkillCheck('Attack', 4, 0, terms, undefined, seq([5]));
    expect(block.total).toBe(4 + 5 + 12);
    expect(block.modifier).toBe(12);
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
