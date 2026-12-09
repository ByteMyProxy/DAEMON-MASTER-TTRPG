// #395 item 7: the floor summary tags come from a Map of real ICE statuses (no prototype lookup on a stored string).
import { describe, it, expect } from 'vitest';
import type { NetFloor } from '../../../shared/types/netrun';
import { summarizeFloor } from './floorSummary';

const floorOf = (status: string, pursuing?: boolean): NetFloor =>
  ({ level: '1', floor_type: 'black_ice', ice: [{ name: 'Name', status, ...(pursuing ? { pursuing } : {}) }] }) as unknown as NetFloor;

describe('summarizeFloor (#395)', () => {
  it('tags the real statuses; destroyed keeps no tag', () => {
    expect(summarizeFloor(floorOf('active'))).toBe('Name[ACTIVE]');
    expect(summarizeFloor(floorOf('bypassed'))).toBe('Name[BYPSD]');
    expect(summarizeFloor(floorOf('derezzed'))).toBe('Name[DRZD]');
    expect(summarizeFloor(floorOf('active', true))).toBe('Name[PRSNG]');
    expect(summarizeFloor(floorOf('destroyed'))).toBe('Name');
  });

  it('a status that is not an ICE status (prototype names included) gets no tag', () => {
    for (const s of ['constructor', '__proto__', 'toString', 'not_encountered']) expect(summarizeFloor(floorOf(s)), s).toBe('Name');
  });

  it('files and controls are counted', () => {
    const f = { level: '1', floor_type: 'file', ice: [], files: ['a', 'b'], controls: ['c'] } as unknown as NetFloor;
    expect(summarizeFloor(f)).toBe('Files: 2 | Controls: 1');
  });
});
