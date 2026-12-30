// #542: the pure rules of a Trauma Team call. Invented [EXAMPLE] data.
import { describe, expect, it } from 'vitest';
import { CALL_ERRORS, callProblem, callText, callView, isHurt, leaveProblem, readCall, splitCombatNumber, teamRole, traumaTeam } from './traumaCall.js';
import { SYN_MEDICAL } from '../data/__fixtures__/syntheticCatalog.js';
import type { Armor, MedicalServiceRow, Weapon } from '../types/gamedata.js';
import type { CombatantView, TraumaCallView } from '../types/combat.js';

const ROWS = SYN_MEDICAL as readonly MedicalServiceRow[];
const PISTOL = { name: '[EXAMPLE] Training Sidearm', type: 'ranged' } as unknown as Weapon;
const medic = (more: object = {}) => [{ trauma_team: 'medic', defeated: false, dead: false, unconscious: false, hp: { current: 5, max: 9 }, ...more }] as unknown as CombatantView[];

describe('a Combat Number', () => {
  it('is split into a STAT that cannot dodge a bullet and a Skill', () => {
    expect([9, 14, 17, 1, 18, 2.5].map(splitCombatNumber)).toEqual([{ stat: 4, skill: 5 }, { stat: 7, skill: 7 }, { stat: 7, skill: 10 }, null, null, null]);
  });
});

describe('the team', () => {
  it('needs every row: the die, a medic, numbers that can be used (#252)', () => {
    expect(traumaTeam(ROWS, [PISTOL], [])).toMatchObject({ sides: 6, team: [{ medic: true }, { medic: false }, { medic: false }] });
    expect(traumaTeam(ROWS.filter((r) => r.kind !== 'team-call'), [], [])).toBeNull();
    expect(traumaTeam(ROWS.filter((r) => !(r.kind === 'team' && r.medtech)), [], [])).toBeNull();
    expect(traumaTeam(ROWS.map((r) => (r.kind === 'team' ? { ...r, combat_number: 30 } : r)), [], [])).toBeNull();
  });
  it('has no weapon and no shield the catalog does not know', () => {
    const { team } = traumaTeam(ROWS, [], [] as Armor[])!;
    expect(team.some((m) => m.weapon || m.row.shield)).toBe(false);
  });
});

describe('the stored call', () => {
  it('that cannot be read is none', () => {
    for (const bad of [null, '', '{', '[]', '{}', JSON.stringify({ tier: 'gold', round: 3 }), JSON.stringify({ tier: 'silver', round: 0 }), JSON.stringify({ tier: 'silver', round: '3' })]) expect(readCall(bad)).toBeNull();
  });
  it('keeps what can be read, at most 30 of each', () => {
    const row = { name: '[EXAMPLE] A' };
    expect(readCall(JSON.stringify({ tier: 'silver', round: 3, team: [{ row }, null, 7, { medic: true }, { medic: 'yes', row, weapon: { kind: 'laser', name: 'x' } }, { medic: true, row, weapon: { kind: 'melee', name: 'Bat' } }] })))
      .toEqual({ tier: 'silver', round: 3, team: [{ medic: false, row }, { medic: false, row }, { medic: true, row, weapon: { kind: 'melee', name: 'Bat' } }] });
    const many = readCall(JSON.stringify({ tier: 'executive', round: 2, team: Array(40).fill({ row }), here: [{ id: 'a', medic: true }, { id: 4 }, ...Array(40).fill({ id: 'b' })] }))!;
    expect([many.team.length, many.here!.length, teamRole(many, 'a'), teamRole(many, 'b'), teamRole(many, 'c'), teamRole(null, 'a')]).toEqual([30, 29, 'medic', 'crew', undefined, undefined]);
  });
  it('says how long it takes, and whether a medic is on their feet', () => {
    const call = readCall(JSON.stringify({ tier: 'silver', round: 5 }))!;
    expect([callView(null, 1, []), callView(call, 2, []), callView({ ...call, here: [] }, 6, medic())]).toEqual([null, { tier: 'silver', rounds_left: 3, medic: false }, { tier: 'silver', rounds_left: null, medic: true }]);
    for (const out of [{ defeated: true }, { dead: true }, { unconscious: true }, { hp: { current: 0, max: 9 } }, { trauma_team: 'crew' }]) expect(callView(call, 2, medic(out))!.medic).toBe(false);
  });
});

it('who is hurt: HP lost or an injury nobody treated', () => {
  expect([isHurt({ current: 9, max: 9 }, []), isHurt({ current: 8, max: 9 }, []), isHurt({ current: 9, max: 9 }, [{ treated: true }]), isHurt({ current: 9, max: 9 }, [{}])]).toEqual([false, true, false, true]);
});

it('why nobody can be called', () => {
  const here = { tier: 'silver', rounds_left: null, medic: true } as TraumaCallView;
  expect([callProblem('silver', true, 1, here), callProblem(undefined, true, 1, null), callProblem('silver', false, 1, null), callProblem('silver', true, null, null), callProblem('silver', true, 1, null)])
    .toEqual([CALL_ERRORS.CALLED, CALL_ERRORS.NOT_COVERED, CALL_ERRORS.NOT_HURT, CALL_ERRORS.NO_ROUNDS, null]);
});

it('why the team cannot leave yet', () => {
  const here = { tier: 'silver', rounds_left: null, medic: true } as TraumaCallView;
  const you = { hp: { current: 5, max: 9 }, stabilized: true, stasis: false, held: false, jackedIn: false };
  expect([
    leaveProblem(null, you), leaveProblem({ ...here, rounds_left: 2 }, you), leaveProblem({ ...here, medic: false }, you), leaveProblem(here, { ...you, stabilized: false }), leaveProblem(here, { ...you, held: true }), leaveProblem(here, { ...you, jackedIn: true }),
    leaveProblem(here, you), leaveProblem(here, { ...you, stabilized: false, stasis: true }), leaveProblem(here, { ...you, stabilized: false, hp: { current: 9, max: 9 } }),
  ]).toEqual([CALL_ERRORS.NOT_HERE, CALL_ERRORS.NOT_HERE, CALL_ERRORS.NO_MEDIC, CALL_ERRORS.NOT_READY, CALL_ERRORS.HELD, CALL_ERRORS.IN_RUN, null, null, null]);
});

it('says one Round and several', () => {
  expect([1, 4].map((roll) => callText({ tier: 'silver', roll, sides: 6, by: 'V' }))).toEqual(['V called Trauma Team: they come in 1 Round (1d6).', 'V called Trauma Team: they come in 4 Rounds (1d6).']);
});
