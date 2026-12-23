import { describe, it, expect } from 'vitest';
import { iceQueue } from './rules';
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
