// #468 Phase 4 (plan .omc/02_plans/resolved/issue-468.md): Roll Now applies GM modifiers. Invented [EXAMPLE] data only.
import { describe, it, expect } from 'vitest';
import { planRollNow } from './rollNow';
import { parseRollRequestFence } from './mechanicsDispatcher';
import { rollSkillCheck } from './diceClient';
import type { RngFn } from '@shared/dice/index.js';
import type { CyberpunkCharacter } from '@shared/types/character';

function seq(values: number[]): RngFn {
  let i = 0;
  return () => {
    if (i >= values.length) throw new Error(`rng exhausted after ${values.length} rolls`);
    return values[i++];
  };
}

const fence = (json: string) => `<!--ROLL_REQUEST\n${json}\nROLL_REQUEST-->`;
const CHAR = {
  stats: { INT: 6 },
  skills: [{ name: 'Perception', level: 5, stat: 'INT' }],
} as unknown as Pick<CyberpunkCharacter, 'stats' | 'skills'>;
const REQUEST = '{"label":"[EXAMPLE] Spot","dice":"1d10","stat":"INT","skill":"Perception","dv":15,'
  + '"modifiers":[{"label":"[EXAMPLE] Smoke","value":-2},{"label":"bad","value":50}]}';

describe('rollNow (#468)', () => {
  it('a GM modifier list reaches the total (STAT + skill + d10 + sum of terms)', () => {
    const request = parseRollRequestFence(fence(REQUEST))!;
    const plan = planRollNow(request, CHAR);
    expect(plan).toEqual({
      kind: 'skill', label: '[EXAMPLE] Spot', stat: 6, skill: 5, dv: 15,
      modifiers: [{ source: 'gm', label: '[EXAMPLE] Smoke', value: -2 }],
    });
    if (plan.kind !== 'skill') throw new Error('expected a skill plan');
    const block = rollSkillCheck(plan.label, plan.stat, plan.skill, plan.modifiers, plan.dv, seq([7]));
    // 6 + 5 + 7 - 2 = 16 > 15
    expect(block).toMatchObject({ total: 16, hit: true, modifier: -2 });
    expect(block.modifiers).toEqual([{ source: 'gm', label: '[EXAMPLE] Smoke', value: -2 }]);
  });

  it('the same request without modifiers totals 18', () => {
    const request = parseRollRequestFence(fence('{"label":"[EXAMPLE] Spot","dice":"1d10","stat":"INT","skill":"Perception","dv":15}'))!;
    const plan = planRollNow(request, CHAR);
    if (plan.kind !== 'skill') throw new Error('expected a skill plan');
    expect(plan.modifiers).toEqual([]);
    expect(rollSkillCheck(plan.label, plan.stat, plan.skill, plan.modifiers, plan.dv, seq([7])).total).toBe(18);
  });

  it('a raw-dice request ignores modifiers', () => {
    const request = parseRollRequestFence(fence('{"label":"[EXAMPLE] Damage","dice":"3d6","modifiers":[{"label":"[EXAMPLE] Smoke","value":-2}]}'))!;
    expect(planRollNow(request, CHAR)).toEqual({ kind: 'raw', label: '[EXAMPLE] Damage', count: 3, sides: 6, dv: undefined });
  });

  it('S2: a stat that is not a CPR_STATS key is dropped and reads as 0 (no NaN, no prototype read)', () => {
    const request = parseRollRequestFence(fence('{"label":"[EXAMPLE] Spot","stat":"constructor","skill":"Perception"}'))!;
    expect(request.stat).toBeUndefined();
    const plan = planRollNow(request, CHAR);
    expect(plan).toMatchObject({ kind: 'skill', stat: 0, skill: 5 });
    // a request naming a stat key the character lacks, or a non-finite stored value, also reads 0
    const odd = { stats: { INT: Number.NaN }, skills: [] } as unknown as Pick<CyberpunkCharacter, 'stats' | 'skills'>;
    expect(planRollNow({ label: 'x', dice: '1d10', stat: 'INT' }, odd)).toMatchObject({ kind: 'raw' });
    expect(planRollNow({ label: 'x', dice: '1d10', stat: 'toString' }, CHAR)).toMatchObject({ kind: 'raw' });
  });

  it('no character falls back to raw dice', () => {
    expect(planRollNow({ label: 'x', dice: '1d10', stat: 'INT' }, null)).toEqual({ kind: 'raw', label: 'x', count: 1, sides: 10, dv: undefined });
  });
});
