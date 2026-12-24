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

  it('files are counted, what a Control Node runs is named', () => {
    const f = { level: '1', floor_type: 'file', ice: [], files: ['a', 'b'], controls: ['c'] } as unknown as NetFloor;
    expect(summarizeFloor(f)).toBe('Files: 2 | Controls: c');
  });
});

describe('summarizeFloor: Files and Control Nodes (#574)', () => {
  const of = (over: Partial<NetFloor>) => summarizeFloor({ level: '1', floor_type: 'file', ice: [], ...over });
  it('a File shows what it holds once it is identified, not before', () => {
    const file = { files: ['[EXAMPLE] Ledger'], data: '[EXAMPLE] names' };
    expect(of(file)).toBe('Files: 1');
    expect(of({ ...file, identified: true })).toBe('[EXAMPLE] Ledger: [EXAMPLE] names');
    expect(of({ identified: true })).toBe('File: the GM tells you');
  });
  it('a Control Node says who holds it, or that it is out of order', () => {
    expect(of({ control: { by: 'runner', check: 9 }, controls: ['a', 'b'] })).toBe('YOURS | Controls: a, b');
    expect(of({ control: { by: '[EXAMPLE] Rival', check: 9 } })).toBe('held by [EXAMPLE] Rival');
    expect(of({ broken: true })).toBe('OUT OF ORDER');
  });
  it('a Defense that is off or destroyed says so (#581)', () => {
    const node = { floor_type: 'control_node' as const, defenses: ['a', 'b', 'c'].map((name, n) => ({ id: `def-3-${n}`, name, kind: 'emplaced' as const })) };
    const inPlay = [{ id: 'def-3-0', off: true }, { id: 'def-3-1', off: true, destroyed: true }, { id: 'def-3-2' }] as never;
    expect(of(node)).toBe('Controls: a, b, c');
    expect(summarizeFloor({ level: '1', ice: [], ...node }, inPlay)).toBe('Controls: a (off), b (destroyed), c');
  });
  it('a Demon that holds back says so (#577)', () => {
    const demon = { id: 'demon-0', name: '[EXAMPLE] Gremlin', status: 'active' as const, rez: { current: 9, max: 9 }, interface: 5, net_actions: 2, combat_number: 11 };
    expect(of({ demon })).toBe('[EXAMPLE] Gremlin[ACTIVE]');
    expect(of({ demon: { ...demon, waits_for: '3b' } })).toBe('[EXAMPLE] Gremlin[WAITING]');
    expect(of({ demon: { ...demon, waits_for: '3b', status: 'derezzed' } })).toBe('[EXAMPLE] Gremlin[DRZD]');
  });
});
