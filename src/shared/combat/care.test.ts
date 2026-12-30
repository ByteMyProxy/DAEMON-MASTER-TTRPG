// #534 (Core Rulebook PDF p.223-224): whose numbers a treater rolls with, and which Skills treat an injury. Invented [EXAMPLE] data.
import { describe, expect, it } from 'vitest';
import { CARE_DONE_MAX, CARE_ERRORS, CARE_TIME, askTreater, careForGM, careOptions, treaterNumbers } from './care.js';
import { AID_ERRORS } from './rules.js';
import { injuredCyberware } from '../data/cyberwareCondition.js';

const npc = (more: object = {}) => ({ role: 'Solo', role_ability_rank: null, stats: {}, skills: {}, ...more }) as Parameters<typeof treaterNumbers>[0];

describe('the numbers of a treater', () => {
  it('stored ones win; typed ones fill what nobody entered', () => {
    expect(treaterNumbers(npc({ stats: { TECH: 4 }, skills: { 'First Aid': 2 } }), 'First Aid', { tech: 9, level: 9 })).toEqual({ tech: 4, level: 2 });
    expect(treaterNumbers(npc({ stats: { TECH: 4 } }), 'First Aid', { tech: 9, level: 3 })).toEqual({ tech: 4, level: 3 });
    expect(treaterNumbers(npc({ stats: { TECH: 4 } }), 'First Aid', {})).toEqual({ tech: 4, level: 0 });
    expect(treaterNumbers(npc(), 'First Aid', { level: 3 })).toBe(AID_ERRORS.THEIR_TECH);
  });

  it('Surgery needs a stored level, or the Role Medtech and at most twice the rank', () => {
    const tech = { stats: { TECH: 6 } };
    expect(treaterNumbers(npc({ ...tech, skills: { Surgery: 3 } }), 'Surgery', {})).toEqual({ tech: 6, level: 3 });
    expect(treaterNumbers(npc(tech), 'Surgery', { level: 6 })).toBe(CARE_ERRORS.SURGERY);
    const medtech = npc({ ...tech, role: 'Medtech', role_ability_rank: 3 });
    expect(treaterNumbers(medtech, 'Surgery', { level: 6 })).toEqual({ tech: 6, level: 6 });
    for (const level of [undefined, 0, 7]) expect(treaterNumbers(medtech, 'Surgery', { level }), String(level)).toBe(CARE_ERRORS.SURGERY);
    expect(treaterNumbers(npc({ ...tech, role: 'Medtech' }), 'Surgery', { level: 10 })).toEqual({ tech: 6, level: 10 }); // nobody knows the rank
  });

  it('only what is missing is asked for', () => {
    expect(askTreater(npc(), 'Paramedic')).toEqual({ tech: true, level: true, never: false });
    expect(askTreater(npc({ stats: { TECH: 5 }, skills: { Paramedic: 0 } }), 'Paramedic')).toEqual({ tech: false, level: false, never: false });
    expect(askTreater(npc({ stats: { TECH: 5 } }), 'Surgery').never).toBe(true);
    expect(askTreater(npc({ role: 'Medtech' }), 'Surgery')).toEqual({ tech: true, level: true, never: false });
    const unlearned = npc({ role: 'Medtech', stats: { TECH: 5 }, skills: { Surgery: 0 } }); // a stored 0 wins too
    expect([askTreater(unlearned, 'Surgery').never, treaterNumbers(unlearned, 'Surgery', { level: 4 })]).toEqual([true, CARE_ERRORS.SURGERY]);
  });
});

it('Cybertech is one more way for cyberware, at the lowest DV', () => {
  const options = [{ skill: 'Paramedic' as const, dv: 15 }, { skill: 'Surgery' as const, dv: 13 }];
  expect(careOptions(options, null)).toEqual(options);
  expect(careOptions(options, 'maybe')).toEqual([...options, { skill: 'Cybertech', dv: 13 }]);
  expect(careOptions([], 'cyber')).toEqual([]);
});

describe('what the GM reads', () => {
  const done = (at: string, more: object = {}) => ({ injury: '[EXAMPLE] Cut', kind: 'treatment', by: '[EXAMPLE] Doc', skill: 'Surgery', success: true, at, ...more });
  it('every attempt since their last message', () => {
    const list = [done('2026-01-01T10:00:00.000Z'), done('2026-01-01T12:00:00.000Z', { kind: 'quick_fix', by: undefined, success: false })];
    expect(careForGM(list, '2026-01-01T11:00:00.000Z')).toEqual([{ injury: '[EXAMPLE] Cut', kind: 'Quick Fix', by: 'the character', skill: 'Surgery', success: false, time: CARE_TIME.quick_fix }]);
    expect(careForGM(list, undefined)).toHaveLength(2);
    expect(careForGM(list, '2026-01-01T12:00:00.000Z')).toBeUndefined();
  });
  it('leaves out what it cannot read', () => {
    for (const bad of [undefined, null, 'x', {}, [null, 1, {}, done('soon', { kind: 'magic' }), done('', { skill: 'Cooking' }), done('x', { injury: 4 })]]) expect(careForGM(bad, undefined)).toBeUndefined();
    expect(careForGM([done('never')], '2026-01-01T12:00:00.000Z')).toBeUndefined();
    expect(careForGM(Array(60).fill(done('2026-01-01T12:00:00.000Z')), undefined)).toHaveLength(CARE_DONE_MAX);
  });
});

describe('whether the injured part is cyberware', () => {
  const piece = (name: string, side: string | null = null, medicalGrade = false) => ({ name, side, medicalGrade });
  const arm = (side?: string) => ({ name: 'Broken Arm', ...(side ? { side } : {}) });
  it('goes by the side of the injury', () => {
    expect(injuredCyberware(arm('right'), [piece('Cyberarm', 'right')])).toBe('cyber');
    expect(injuredCyberware(arm('left'), [piece('Cyberarm', 'right')])).toBeNull();
    expect(injuredCyberware(arm('right'), [piece('Cyberarm', 'lower-right')])).toBeNull(); // a mount is no natural side
    expect(injuredCyberware(arm('right'), [piece('Cyberleg', 'right')])).toBeNull();
    expect(injuredCyberware(arm('right'), [piece('Cyberarm', 'right', true)])).toBe('cyber');
  });
  it('without a side: both are, or one may be', () => {
    expect(injuredCyberware(arm(), [])).toBeNull();
    expect(injuredCyberware(arm(), [piece('Cyberarm', 'left')])).toBe('maybe');
    expect(injuredCyberware(arm(), [piece('Cyberarm', 'left'), piece('Cyberarm', 'right')])).toBe('cyber');
  });
  it('ears: a Suite serves both, a medical-grade ear is one', () => {
    const ear = { name: 'Lost Ear', side: 'left' };
    const graft = piece('Cyberaudio Suite', null, true);
    expect(injuredCyberware(ear, [piece('Cyberaudio Suite')])).toBe('cyber');
    expect(injuredCyberware(ear, [graft])).toBe('maybe');
    expect(injuredCyberware(ear, [graft, graft])).toBe('cyber');
    expect(injuredCyberware({ name: '[EXAMPLE] Bruise' }, [piece('Cyberarm', 'left')])).toBeNull();
  });
});
