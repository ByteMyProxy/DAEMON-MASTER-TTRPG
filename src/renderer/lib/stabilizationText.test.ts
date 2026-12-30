// #535: whatever tells the player of a hit says that it ended a stabilization, once. Invented [EXAMPLE] data.
import { describe, expect, it } from 'vitest';
import { STABILIZATION_LOST } from '@shared/combat/rules';
import { restState } from '@/pages/combatHelpers';
import type { AreaAttackResult, AreaTargetResult, CombatResult } from '@shared/types/combat';
import { attackLogText } from './attackText';
import { damageResultText } from './damageText';
import { areaTargetText } from './fireModes';
import { runGmCombat } from './gmCombat';
import { moveResultText } from './specialMoves';

const hit = (more: object = {}) => ({
  hp_before: 20, hp_after: 15, death_save_required: false, damage: { kind: 'attack', location: 'body', raw_damage: 5, armor_sp: 0, penetrating_damage: 5 },
  attack: { stat: 5, skill: 5, roll: 5, rollResult: 15, dv: 13, hit: true, applied_modifiers: [] }, ...more,
}) as unknown as CombatResult;
const times = (text: string) => text.split(STABILIZATION_LOST).length - 1;

describe('a hit that ended a stabilization', () => {
  const area = { attack: hit().attack, area: 'blast' } as unknown as AreaAttackResult;
  const texts = (r: CombatResult) => [
    damageResultText(r, 'V'), attackLogText(r, '[EXAMPLE] Bo', 'V', 'a gun', ''), moveResultText({ move: 'bone_breaking', strike: r } as never, false, '[EXAMPLE] Bo', 'V'),
    areaTargetText({ ...r, target_id: 'x', target_kind: 'player', name: 'V' } as unknown as AreaTargetResult, area),
  ];
  it('says so once, and only then', () => {
    expect(texts(hit({ stabilization_lost: true })).map(times)).toEqual([1, 1, 1, 1]);
    expect(texts(hit()).map(times)).toEqual([0, 0, 0, 0]);
  });
  it('also when the GM deals it in the chat', async () => {
    const out = await runGmCombat('c', [{ path: '/api/game/damage', body: { amount: 5 } }], async () => hit({ stabilization_lost: true }));
    expect(JSON.stringify(out)).toContain(STABILIZATION_LOST);
  });
});

it('the state of the character: what a day of rest would do', () => {
  const s = (current: number, stabilized: boolean, dead: unknown = null) => restState({ hp: { current, max: 40 }, stabilized, dead } as never)?.label;
  expect([s(20, true), s(20, false), s(40, false), s(40, true), s(0, false, { at: 'now', cause: 'x' })]).toEqual(['Stabilized', 'Not stabilized', undefined, 'Stabilized', undefined]);
  expect(restState(null)).toBeNull();
});
