// #573: one floor at a time, a closed Password bars the way down, a floor's DV (Core PDF p.199-200, p.210). Invented data.
import { describe, it, expect } from 'vitest';
import { NETRUN_ERRORS, floorDv, moveProblem, stepFloor, type RunPlace } from './rules.js';
import { SYN_NET_ARCHITECTURE, SYN_NET_DV } from '../data/__fixtures__/syntheticCatalog.js';
import type { NetArchitectureRow } from '../types/gamedata.js';
import type { NetFloor, NetStatusEffect } from '../types/netrun.js';

const floor = (level: string, over: Partial<NetFloor> = {}): NetFloor => ({ level, floor_type: 'empty', ice: [], ...over });
const at = (floors: NetFloor[], current_floor: number, status_effects: NetStatusEffect[] = []): RunPlace => ({ floors, current_floor, status_effects, turn_number: 1 });
/** Per floor, the floors one step away. */
const doors = (levels: string) => {
  const floors = levels.split(' ').map((level) => floor(level));
  return floors.map((_, from) => floors.map((__, to) => to).filter((to) => moveProblem(at(floors, from), to) === null).map((to) => floors[to].level).join(','));
};

describe('floors one step away', () => {
  it.each([
    ['1 2 3', ['2', '1,3', '2']],
    ['1 2 3 3b 4 4b', ['2', '1,3,3b', '2,4', '2,4b', '3', '3b']],
    ['1 2 3a 3b 4a 4b', ['2', '1,3a,3b', '2,4a', '2,4b', '3a', '3b']],
    ['1 2 3 4 4b 5b', ['2', '1,3', '2,4,4b', '3', '3,5b', '4b']],
    ['1 2 3a 3b 4', ['2', '1,3a,3b', '2,4', '2,4', '3a,3b']], // branches that meet again
    ['1 2 5', ['2', '1,5', '2']], // a gap in the numbers is still the next floor
    ['1a 2b', ['2b', '1a']],
    ['1 1', ['1', '1']],
    ['1 2 Core', ['2', '1,Core', '2']],
    ['0 0 1', ['0,1', '0,1', '0,0']],
    ['2 1 3', ['1,3', '2', '2']],
    ['1', ['']],
  ])('%s', (levels, expected) => {
    expect(doors(levels)).toEqual(expected);
  });

  it('every floor can be reached from the first one, and every door opens both ways', () => {
    for (const levels of ['1 2 3 3b 4 4b', '1 2 3 4 4b 5b', '1a 2b', '1 1', '0 0 1', '2 1 3', 'Lobby Core Vault', '1 2 4a 4b 6', '3 3a 1 9z 9']) {
      const floors = levels.split(' ').map((level) => floor(level));
      const open = (from: number) => floors.map((_, to) => to).filter((to) => moveProblem(at(floors, from), to) === null);
      const seen = new Set([0]);
      for (const from of seen) open(from).forEach((to) => { seen.add(to); expect(open(to)).toContain(from); });
      expect(seen.size, levels).toBe(floors.length);
    }
  });
});

describe('moveProblem', () => {
  const HELD: NetStatusEffect = { type: 'movement_locked', value: 1, source: 'ice-9-9', expires_turn: 9 };
  const tower = (over: Partial<NetFloor> = {}) => [floor('1'), floor('2', { floor_type: 'password', ...over }), floor('3a'), floor('3b')];

  it('no floor is skipped, no branch is crossed, no floor outside the Architecture', () => {
    const floors = tower();
    expect([moveProblem(at(floors, 0), 2), moveProblem(at(floors, 2), 3), moveProblem(at(floors, 0), 9), moveProblem(at(floors, 0), 0)])
      .toEqual(Array(4).fill(NETRUN_ERRORS.NOT_ADJACENT));
  });

  it('a closed Password bars every way down and no way up; it can be entered; opened it bars nothing', () => {
    expect([0, 2, 3].map((to) => moveProblem(at(tower(), 1), to))).toEqual([null, NETRUN_ERRORS.PASSWORD_CLOSED, NETRUN_ERRORS.PASSWORD_CLOSED]);
    expect(moveProblem(at(tower(), 0), 1)).toBeNull();
    expect([0, 2, 3].map((to) => moveProblem(at(tower({ opened: true }), 1), to))).toEqual([null, null, null]);
  });

  it('a Kraken bars the way down and leaves the way up', () => {
    expect([0, 2].map((to) => moveProblem(at(tower({ opened: true }), 1, [HELD]), to))).toEqual([null, NETRUN_ERRORS.LOCKED_DOWN]);
  });

  it('stepFloor takes the first way down or up, none at the ends', () => {
    const floors = tower();
    expect([stepFloor(at(floors, 1), true), stepFloor(at(floors, 1), false), stepFloor(at(floors, 0), false), stepFloor(at(floors, 3), true)])
      .toEqual([2, 0, undefined, undefined]);
  });
});

describe('floorDv', () => {
  const rows = SYN_NET_ARCHITECTURE as unknown as NetArchitectureRow[];

  it("a floor's own DV wins, else its Architecture's rating, else Standard; without the table there is none", () => {
    expect(floorDv(floor('2', { floor_type: 'password', dv: 7 }), 'advanced', rows)).toBe(7);
    expect(floorDv(floor('2', { floor_type: 'password' }), 'advanced', rows)).toBe(SYN_NET_DV.advanced);
    expect(floorDv(floor('2', { floor_type: 'password' }), undefined, rows)).toBe(SYN_NET_DV.standard);
    expect(floorDv(floor('2', { floor_type: 'password' }), 'basic', [])).toBeUndefined();
    expect(floorDv(floor('2', { floor_type: 'password', dv: 7 }), 'basic', [])).toBe(7);
  });
});
