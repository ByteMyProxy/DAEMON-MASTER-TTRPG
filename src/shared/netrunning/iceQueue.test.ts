import { describe, it, expect } from 'vitest';
import { depthDelta, encounteredIce, iceQueue, isLocked } from './rules';
import type { NetFloor } from '../types/netrun';

const ice = (id: string, met?: number, status = 'active') => ({ id, name: `[EXAMPLE] ${id}`, status, met });
const floors = [{ ice: [ice('a', 2), ice('gone', 4, 'derezzed'), ice('unseen')] }, { ice: [ice('b', 1), ice('c', 3)] }] as unknown as NetFloor[];

describe('iceQueue (#562, Core PDF p.206)', () => {
  it('met, active ICE above the highest Initiative, the last one met on top', () => {
    expect(iceQueue(floors, 15).map((r) => [r.id, r.initiative])).toEqual([['c', 18], ['a', 17], ['b', 16]]);
  });
  it('before the roll only the order is known; no ICE, no rows', () => {
    expect(iceQueue(floors, null).map((r) => r.initiative)).toEqual([null, null, null]);
    expect(iceQueue([], 15)).toEqual([]);
  });
});

describe('encounteredIce (#568, Core PDF p.199)', () => {
  it('met and not Derezzed, slid past or in pursuit too, the last one met first', () => {
    const slid = ice('slid', 5, 'bypassed');
    const chaser = { ...ice('chaser'), pursuing: true };
    const more = [...floors, { ice: [slid, chaser, ice('never', undefined, 'bypassed'), ice('erased', 6, 'destroyed')] }] as unknown as NetFloor[];
    expect(encounteredIce(more).map((i) => i.id)).toEqual(['slid', 'c', 'a', 'b', 'chaser']);
  });
});

describe('depthDelta and isLocked (#569)', () => {
  const levels = (...l: string[]) => l.map((level) => ({ level })) as unknown as NetFloor[];
  it('the level number decides, side branches share a depth, and without a number it lies below the entry before', () => {
    const f = levels('1', '2', '3a', '3b', 'Core');
    expect([depthDelta(f, 1, 0), depthDelta(f, 3, 2), depthDelta(f, 1, 3), depthDelta(f, 4, 2)]).toEqual([1, 0, -1, 1]);
  });
  it('a lock holds before its Turn is reached', () => {
    const at = (turn_number: number) => isLocked({ turn_number, status_effects: [{ type: 'movement_locked', value: 1, expires_turn: 3, source: 'k' }] });
    expect([at(2), at(3)]).toEqual([true, false]);
  });
});
