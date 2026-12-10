import { afterEach, describe, expect, it, vi } from 'vitest';
import { programModifiers, rollSkillCheck } from './diceClient';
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

// Netrunning callers keep their numbers as named program terms (#468); the expression stays numeric (S1).
const EXPR_RE = /^[a-zA-Z0-9()+\- */d]{1,120}$/;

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
