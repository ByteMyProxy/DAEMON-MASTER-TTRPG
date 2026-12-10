// #471 (S1): ROLL_EXPRESSION_RE is the one roll-expression grammar; every emitter's output must match it.
// Invented [EXAMPLE] labels only.
import { describe, it, expect } from 'vitest';
import { ROLL_EXPRESSION_RE } from './expression.js';
import type { RngFn } from './index.js';
import { rollPercentileBlock, rollRawDice, rollSkillCheck } from '@/lib/diceClient';
import { playerRollFromServer } from '@/lib/diceTrayRoll';

function seq(values: number[]): RngFn {
  let i = 0;
  return () => {
    if (i >= values.length) throw new Error(`rng exhausted after ${values.length} rolls`);
    return values[i++];
  };
}

const ok = (s: string) => expect(ROLL_EXPRESSION_RE.test(s), s).toBe(true);
const bad = (s: string) => expect(ROLL_EXPRESSION_RE.test(s), s).toBe(false);

describe('ROLL_EXPRESSION_RE (#471)', () => {
  it('accepts the emitted shapes', () => {
    ok('1d10(7) + stat(6) + skill(5) + mod(-3)');
    ok('1d10(10) +crit(4) + stat(8) + skill(4) + mod(0)');
    ok('1d10(1) -fumble(6) + stat(8) + skill(4) + mod(2)');
    ok('2d6(3+4) = 7');
    ok('10d10(1+2+3+4+5+6+7+8+9+10) = 55');
    ok(`20d6(${Array.from({ length: 20 }, (_, i) => (i % 6) + 1).join('+')}) = 66`);
    ok('1d100(tens 0 ones 0) = 100');
  });

  it('refuses other text', () => {
    bad(`21d6(${Array.from({ length: 21 }, () => 1).join('+')}) = 21`);
    bad('1d10 = [EXAMPLE]');
    bad('2d6(3+4) = 7<x>');
    bad('1d100(tens 10 ones 0) = 100');
    bad('2d6(3+4) = 7\n');
    bad('1d10(7) + [EXAMPLE] Smoke(-2)');
    bad('1d10(10)+crit(4) = 14');
    bad('1d12(5) = 5');
    bad('');
  });

  it('a 5000-char adversarial input is refused quickly (linear, CWE-1333)', () => {
    const evil = `1d10(${'+1'.repeat(2500)}`;
    const t0 = performance.now();
    bad(evil);
    bad(`10d10(1${'+1'.repeat(2500)}) = 1`);
    expect(performance.now() - t0).toBeLessThan(50);
  });

  it('every emitter output matches the grammar', () => {
    const outputs = [
      rollSkillCheck('[EXAMPLE] Spot', 6, 5, [], undefined, seq([7])).expression,
      rollSkillCheck('[EXAMPLE] Spot', 8, 4, [], 15, seq([10, 4])).expression,
      rollSkillCheck('[EXAMPLE] Spot', 8, 4, [], 15, seq([1, 6])).expression,
      rollSkillCheck('[EXAMPLE] Spot', 6, 5, [{ source: 'gm', label: '[EXAMPLE] Smoke', value: -2 }], undefined, seq([7])).expression,
      rollRawDice('[EXAMPLE] Table', 1, 10, seq([10])).expression,
      rollRawDice('[EXAMPLE] Table', 10, 10, seq([1, 2, 3, 4, 5, 6, 7, 8, 9, 10])).expression,
      rollRawDice('[EXAMPLE] Damage', 3, 6, seq([1, 2, 3])).expression,
      rollRawDice('[EXAMPLE] Damage', 11, 6, seq(Array.from({ length: 11 }, () => 6))).expression,
      rollRawDice('[EXAMPLE] Damage', 20, 6, seq(Array.from({ length: 20 }, () => 6))).expression,
      rollRawDice('[EXAMPLE] Damage', 25, 6, seq(Array.from({ length: 20 }, () => 6))).expression,
      rollPercentileBlock('[EXAMPLE] Loot', seq([0, 0])).expression,
      rollPercentileBlock('[EXAMPLE] Loot', seq([3, 7])).expression,
      playerRollFromServer({ d10Roll: 10, explodingD10: 4, total: 26, critical: true, fumble: false, stat: 8, modifier: 0 }, '[EXAMPLE] Shoot', 4).block.expression,
      playerRollFromServer({ d10Roll: 1, penaltyD10: 6, total: 7, critical: false, fumble: true, stat: 8, modifier: 0 }, '[EXAMPLE] Shoot', 4).block.expression,
      playerRollFromServer({ d10Roll: 6, total: 15, critical: false, fumble: false, stat: 8, modifier: -3 }, '[EXAMPLE] Shoot', 4, 13).block.expression,
    ];
    for (const e of outputs) ok(e);
    // count 25 clamps to 20 dice
    expect(outputs[9].startsWith('20d6(')).toBe(true);
  });
});
