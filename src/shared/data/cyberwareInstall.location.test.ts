// #544 (Core PDF p.112, p.359, p.363, p.365; FAQ p.6): each body location has its own Option Slots, counted by slot cost.
import { describe, it, expect } from 'vitest';
import {
  locationSlotSummary, makeCyberwareLookup, readChosenCyberware, readCyberware, validateInstall, type CyberwareRowInput,
} from './cyberwareInstall.js';

const ones = (type: string) => Array.from({ length: 8 }, (_, i) => ({ name: `[EXAMPLE] ${type} ${i}`, type }));
const lookup = makeCyberwareLookup([
  ...ones('internal'), ...ones('external'), ...ones('fashionware'), ...ones('borgware'),
  { name: '[EXAMPLE] Big', type: 'internal', slot_cost: 5 },
  { name: '[EXAMPLE] Free', type: 'internal', slot_cost: 0 },
  { name: '[EXAMPLE] Host', type: 'external', foundational: true, slots_provided: 1 },
  { name: '[EXAMPLE] Guest', type: 'external', requires: '[EXAMPLE] Host' },
  { name: '[EXAMPLE] No type' },
]);
const row = (name: string, equipped = 1, more: Partial<CyberwareRowInput> = {}): CyberwareRowInput =>
  ({ id: name, item_name: `[EXAMPLE] ${name}`, item_data: null, equipped, slot: null, ...more });
const many = (type: string, n: number) => Array.from({ length: n }, (_, i) => row(`${type} ${i}`));
const install = (installed: CyberwareRowInput[], name: string) => {
  const r = validateInstall(readCyberware([...installed, row(name, 0)], lookup), name);
  return r.ok ? 'ok' : r.reason;
};
const used = (rows: CyberwareRowInput[]) =>
  Object.fromEntries(locationSlotSummary(readCyberware(rows, lookup)).map((l) => [l.location, `${l.used}/${l.limit}`]));

describe('Option Slots of a body location', () => {
  it.each(['internal', 'external', 'fashionware'])('a full %s refuses the next piece, the other two still take one', (full) => {
    for (const type of ['internal', 'external', 'fashionware']) {
      expect(install(many(full, 7), `${type} 7`)).toBe(type === full ? 'location_full' : 'ok');
    }
  });

  it('counts slot cost, not pieces', () => {
    expect(install([row('Big'), ...many('internal', 2)], 'internal 7')).toBe('location_full');
    expect(install([row('Big'), row('internal 0')], 'internal 7')).toBe('ok');
    expect(install(many('internal', 3), 'Big')).toBe('location_full');
    expect(install(many('internal', 7), 'Free')).toBe('ok');
  });

  it('an uninstalled piece takes no slots, a destroyed one does', () => {
    const rows = many('internal', 7);
    expect(install([...rows.slice(1), { ...rows[0], equipped: 0 }], 'internal 7')).toBe('ok');
    expect(install([...rows.slice(1), { ...rows[0], item_data: '{"destroyed":true}' }], 'internal 7')).toBe('location_full');
  });

  it('borgware, foundations, options and pieces without a type take none', () => {
    const rows = [...many('external', 7), ...many('borgware', 8), row('Host'), row('Guest'), row('No type')];
    expect(used(rows)).toEqual({ internal: '0/7', external: '7/7', fashionware: '0/7' });
    expect(readCyberware(rows, lookup).every((s) => s.working)).toBe(true);
  });

  it('stored pieces over the limit: the earliest keep working, the last reads invalid placement and is not counted', () => {
    const rows = many('internal', 8);
    expect(readCyberware(rows, lookup).filter((s) => s.inactiveReason === 'invalid_placement').map((s) => s.id)).toEqual(['internal 7']);
    expect(used(rows).internal).toBe('7/7');
  });
});

describe('readChosenCyberware', () => {
  it('reads the entries in their order, more than ten too', () => {
    const entries = [...many('external', 7), ...many('internal', 8)].map((r) => ({ name: r.item_name }));
    const states = readChosenCyberware([...entries, { name: '[EXAMPLE] Host' }, { name: '[EXAMPLE] Guest', installed_in: '[EXAMPLE] Host' }] as never, lookup);
    expect(states.map((s) => s.name).slice(0, 15)).toEqual(entries.map((e) => e.name));
    expect(states.filter((s) => !s.working).map((s) => s.name)).toEqual(['[EXAMPLE] internal 7']);
  });
});
