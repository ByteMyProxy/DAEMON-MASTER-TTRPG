// #576: a Demon from a file or a run (Core PDF p.213). Invented [EXAMPLE] data.
import { describe, it, expect } from 'vitest';
import { demonComplete, readDemon } from './demons';
import { foesInReach } from './rules';
import { isFoeId } from '../types/netrun';
import type { NetrunnerProgram } from '../types/gamedata';
import type { DemonNode, NetFloor } from '../types/netrun';

const row = (over: Partial<NetrunnerProgram> = {}): NetrunnerProgram =>
  ({ name: '[EXAMPLE] Gremlin', type: 'demon', cost: 1, demon_stats: { rez: 12, interface: 5, net_actions: 2, combat_number: 11 }, ...over });
const stored = { name: '[EXAMPLE] Gremlin', status: 'active', rez: { current: 7, max: 20 }, interface: 9, net_actions: 4, combat_number: 1, met: 2, extra: 'x' };

describe('readDemon', () => {
  it('the catalog wins over stored stats, damage stays, `met` only in a run, nothing else gets through', () => {
    const clean = { id: 'demon-3', name: '[EXAMPLE] Gremlin', status: 'active', rez: { current: 7, max: 12 }, interface: 5, net_actions: 2, combat_number: 11 };
    expect(readDemon(stored, 3, [row()], false)).toEqual(clean);
    expect(readDemon(stored, 3, [row()], true)).toEqual({ ...clean, met: 2 });
  });
  it('without a usable row the stored stats count, in range only', () => {
    for (const rows of [[], [row({ source: 'template' })], [row({ type: 'attacker' })]]) expect(readDemon(stored, 0, rows, true)).toMatchObject({ rez: { current: 7, max: 20 }, interface: 9 });
    for (const bad of [{ interface: 21 }, { net_actions: 11 }, { net_actions: 1.5 }, { rez: { max: 0 } }, { rez: 5 }, { combat_number: '4' }]) {
      expect(demonComplete(readDemon({ ...stored, ...bad }, 0, [], true)!), JSON.stringify(bad)).toBe(false);
    }
  });
  it('Derezzed stays at 0 and out of the queue; an unknown status or a REZ of 0 is a fresh one', () => {
    expect(readDemon({ ...stored, status: 'derezzed' }, 0, [row()], true)).toMatchObject({ status: 'derezzed', rez: { current: 0, max: 12 } });
    expect(readDemon({ ...stored, status: 'derezzed' }, 0, [row()], true)).not.toHaveProperty('met');
    expect(readDemon({ name: stored.name, status: 'bypassed', rez: { current: 0 } }, 0, [row()], true)).toMatchObject({ status: 'active', rez: { current: 12, max: 12 } });
  });
  it('no name, no Demon; a stored name loses its markup', () => {
    for (const bad of [null, 'x', [], {}, { name: 5 }, { name: ' <> ' }]) expect(readDemon(bad, 0, [], true)).toBeUndefined();
    expect(readDemon({ ...stored, name: '<b>Bad' }, 0, [], true)!.name).toBe('bBad');
  });
});

describe('foesInReach', () => {
  it('Black ICE on the floor first, then pursuers, then every active Demon', () => {
    const ice = (id: string, pursuing = false) => ({ id, name: id, status: 'active', pursuing });
    const demon = (id: string, status = 'active') => ({ id, name: id, status, net_actions: 1 }) as unknown as DemonNode;
    const floors = [{ ice: [], demon: demon('d0', 'derezzed') }, { ice: [ice('far')], demon: demon('d1') }, { ice: [ice('chaser', true)] }, { ice: [ice('here')] }] as unknown as NetFloor[];
    expect(foesInReach(floors, 3).map((f) => f.id)).toEqual(['here', 'chaser', 'd1']);
  });
  it('ids: Black ICE or a Demon', () => {
    for (const ok of ['ice-0-1', 'demon-19']) expect(isFoeId(ok)).toBe(true);
    for (const bad of ['demon-', 'demon-1-2', 'demon-1\n', 'x', 5, undefined]) expect(isFoeId(bad)).toBe(false);
  });
});
