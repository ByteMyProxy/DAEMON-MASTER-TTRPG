import type { DefenseState, DemonNode, NetFloor } from '../types/netrun.js';
import { controllerOf, counterProblem, defensePool, defenseProblem, demonFor, orderProblem, readDefenses, releaseNodes, spotFor, spotNow, DEFENSE_ERRORS } from './defenses.js';
import { RUNNER } from './abilities.js';

const demon = (at: number, over: Partial<DemonNode> = {}): DemonNode =>
  ({ id: `demon-${at}`, name: `[EXAMPLE] Demon ${at}`, status: 'active', rez: { current: 9, max: 9 }, interface: 4, net_actions: 2, combat_number: 12, ...over });
const node = (level: string, over: Partial<NetFloor> = {}): NetFloor => ({ level, floor_type: 'control_node', ice: [], ...over });
const state = (over: Partial<DefenseState> = {}): DefenseState =>
  ({ architecture: 'arch', id: 'def-0-0', level: '1', name: '[EXAMPLE] Turret', kind: 'emplaced', counter_dv: 13, ...over });
const run = (floors: NetFloor[], over = {}) => ({ active: true, architecture_name: 'arch', floors, ...over });

describe('who controls a Defense', () => {
  const held = node('1', { control: { by: '[EXAMPLE] Demon 1', check: 15, demon: 'demon-1' } });
  it('is whoever holds its Control Node in the run', () => {
    expect(controllerOf(state(), run([node('1', { control: { by: RUNNER, check: 14 } })]))).toBe('runner');
    expect(controllerOf(state(), run([held, node('2', { demon: demon(1) })]))).toBe('demon');
    expect(controllerOf(state(), run([node('1')]))).toBe('nobody');
  });
  it('is nobody when the Demon is down or the node is broken, and then the character who countered it', () => {
    const down = run([held, node('2', { demon: demon(1, { status: 'derezzed' }) })]);
    expect(controllerOf(state(), down)).toBe('nobody');
    expect(controllerOf(state({ countered: true }), down)).toBe('agent');
    expect(controllerOf(state(), run([{ ...held, broken: true }, node('2', { demon: demon(1) })]))).toBe('nobody');
  });
  it('is the Demon of the Architecture without a run there, in another one too', () => {
    const d = state({ run_by: '[EXAMPLE] Demon 1', countered: true });
    expect(controllerOf(d, null)).toBe('demon');
    expect(controllerOf(d, run([], { architecture_name: 'other' }))).toBe('demon');
    expect(controllerOf(d, run([node('1')], { active: false }))).toBe('demon');
    expect(controllerOf(d, run([node('1')]))).toBe('agent');
  });
});

describe('what a Demon holds', () => {
  it('is a node its Interface can beat; one with an unknown DV, or broken, is not', () => {
    const floors = [node('1'), node('2', { demon: demon(1) }), node('3', { demon: demon(2, { interface: 9 }) })];
    expect(demonFor(floors, floors[0], 13)?.id).toBe('demon-1');
    expect(demonFor(floors, floors[0], 14)?.id).toBe('demon-2');
    expect(demonFor(floors, floors[0], 19)).toBeUndefined();
    expect(demonFor(floors, floors[0], undefined)).toBeUndefined();
    expect(demonFor(floors, { ...floors[0], broken: true }, 5)).toBeUndefined();
    expect(demonFor(floors, node('1', { floor_type: 'file' }), 5)).toBeUndefined();
  });
  it('is free again once the Demon is down; the runner keeps theirs', () => {
    const floors = [
      node('1', { control: { by: 'x', check: 15, demon: 'demon-2' } }), node('2', { control: { by: RUNNER, check: 11 } }),
      node('3', { demon: demon(2, { status: 'derezzed' }) }),
    ];
    const free = releaseNodes(floors);
    expect(free[0].control).toBeUndefined();
    expect(free[1].control).toEqual({ by: RUNNER, check: 11 });
  });
});

describe('what a Defense does', () => {
  it('an Active one needs somebody to run it, the others do not', () => {
    expect(defenseProblem(state({ kind: 'active' }), 'nobody')).toBe(DEFENSE_ERRORS.IDLE);
    for (const by of ['demon', 'runner', 'agent'] as const) expect(defenseProblem(state({ kind: 'active' }), by)).toBeNull();
    for (const kind of ['emplaced', 'environmental'] as const) expect(defenseProblem(state({ kind }), 'nobody')).toBeNull();
    expect(defenseProblem(state({ off: true }), 'demon')).toBe(DEFENSE_ERRORS.OFF);
    expect(defenseProblem(state({ destroyed: true }), 'demon')).toBe(DEFENSE_ERRORS.DESTROYED);
  });
  it('takes the orders that change something; an Environmental one only on and off', () => {
    expect(orderProblem(state(), 'on')).toBe(DEFENSE_ERRORS.ALREADY_ON);
    expect(orderProblem(state(), 'off')).toBeNull();
    expect(orderProblem(state(), 'use')).toBeNull();
    expect(orderProblem(state({ off: true }), 'on')).toBeNull();
    expect(orderProblem(state({ off: true }), 'off')).toBe(DEFENSE_ERRORS.ALREADY_OFF);
    expect(orderProblem(state({ off: true }), 'use')).toBe(DEFENSE_ERRORS.OFF);
    expect(orderProblem(state({ kind: 'environmental' }), 'use')).toBe(DEFENSE_ERRORS.TRAP);
    expect(orderProblem(state({ destroyed: true }), 'on')).toBe(DEFENSE_ERRORS.DESTROYED);
  });
  it('can be countered only while nobody controls it, against a known DV', () => {
    expect(counterProblem(state(), 'nobody')).toBeNull();
    for (const by of ['demon', 'runner'] as const) expect(counterProblem(state(), by)).toBe(DEFENSE_ERRORS.HELD);
    expect(counterProblem(state({ countered: true }), 'agent')).toBe(DEFENSE_ERRORS.COUNTERED);
    expect(counterProblem(state({ counter_dv: undefined }), 'nobody')).toBe(DEFENSE_ERRORS.NO_DV);
    expect(counterProblem(state({ destroyed: true }), 'nobody')).toBe(DEFENSE_ERRORS.DESTROYED);
  });
});

it('a fixed weapon never defends itself, whoever runs it; a trap is no fighter (p.215)', () => {
  const row = { combatant: { id: 'row' } } as Partial<DefenseState>;
  expect(defensePool({ defenses: [state(row)] }, 'row')).toEqual({ by: 'nobody', still: true });
  expect(defensePool({ defenses: [state({ ...row, countered: true })] }, 'row')).toEqual({ by: 'nobody', still: true });
  expect(defensePool({ defenses: [state({ ...row, kind: 'active' })] }, 'row')).toEqual({ by: 'nobody' });
  expect(defensePool({ defenses: [state({ ...row, kind: 'environmental' })] }, 'row')).toBeNull();
  expect(defensePool({ defenses: [state(row)] }, 'other')).toBeNull();
});

describe('the place in the Initiative queue (FAQ p.4)', () => {
  const on = state({ triggered: true });
  it('is where the trigger went off, and stays there', () => {
    expect(spotFor(on, 'nobody', true, '', 'row-1')).toBe('row-1');
    expect(spotFor(on, 'nobody', false, 'row-1', 'row-2')).toBe('row-1');
    for (const by of ['nobody', 'demon'] as const) expect(spotFor(state({ triggered: true, kind: 'environmental' }), by, false, 'row-1', 'top')).toBe(''); // a trap has no Turn (#584)
  });
  it('is the controller\'s: on top for a Demon outside a run, else no Turn of its own', () => {
    expect(spotFor(on, 'demon', false, 'row-1', 'row-2')).toBe('top');
    expect(spotFor(on, 'demon', true, 'row-1', 'row-2')).toBe('');
    expect(spotFor(on, 'runner', true, 'row-1', 'row-2')).toBe('');
    expect(spotFor(on, 'agent', false, 'row-1', 'row-2')).toBe('');
  });
  it('is none while it does nothing', () => {
    expect(spotFor(state(), 'nobody', false, 'row-1', 'row-2')).toBe('');
    expect(spotFor(state({ triggered: true, off: true }), 'nobody', false, 'row-1', 'row-2')).toBe('');
    expect(spotFor(state({ triggered: true, kind: 'active' }), 'nobody', false, 'row-1', 'row-2')).toBe('');
  });
  it('a trigger comes right after whoever has the Turn, and never hangs from another Defense', () => {
    const encounter = (round: number | null, active: string | null) => ({
      round, active_combatant_id: active, combatants: [{ id: 'a', defense_spot: null }, { id: 'd', defense_spot: 'a' }, { id: 'e', defense_spot: 'top' }],
    }) as never;
    expect(spotNow(encounter(null, null))).toBe('top');
    expect(spotNow(encounter(2, null))).toBe('top');
    expect(spotNow(encounter(2, 'a'))).toBe('a');
    expect(spotNow(encounter(2, 'd'))).toBe('a');
    expect(spotNow(encounter(2, 'e'))).toBe('top');
  });
});

describe('Defenses from a file', () => {
  it('are cleaned and numbered; unusable ones and those on another floor are left out', () => {
    const raw = [{ name: ' [EXAMPLE]  <b>Turret ', kind: 'emplaced', counter_dv: 13 }, { name: '', kind: 'active' }, 'x', { name: 'y', kind: 'other' }, { name: 'z', kind: 'active', counter_dv: 99, id: 'evil' }, { name: 'sixth', kind: 'active' }];
    expect(readDefenses(raw, 3, 'control_node')).toEqual([
      { id: 'def-3-0', name: '[EXAMPLE] bTurret', kind: 'emplaced', counter_dv: 13 }, { id: 'def-3-4', name: 'z', kind: 'active' },
    ]);
    expect(readDefenses(raw, 3, 'file')).toEqual([]);
    expect(readDefenses('x', 3, 'control_node')).toEqual([]);
  });
});
