// #545 (Core PDF p.112-117, p.360-368): a second copy of the same cyberware follows its own text, then what the body allows.
// Invented rows; real names only where a name rule keys on them.
import { describe, it, expect } from 'vitest';
import { makeCyberwareLookup, readCyberware, validateInstall, type CyberwareRowInput, type Side } from './cyberwareInstall.js';

const lookup = makeCyberwareLookup([
  { name: 'Neural Link', type: 'neuralware', foundational: true, slots_provided: 5 },
  { name: 'Cyberaudio Suite', type: 'cyberaudio', foundational: true, slots_provided: 3 },
  { name: 'Cybereye', type: 'cyberoptics', foundational: true, slots_provided: 3 },
  { name: 'Chipware Socket', type: 'neuralware', requires: 'Neural Link', chipware_socket: true },
  { name: '[EXAMPLE] Chip', type: 'neuralware', requires: 'Chipware Socket', chipware: true },
  { name: 'Interface Plugs', type: 'neuralware', requires: 'Neural Link' },
  { name: '[EXAMPLE] Reflex', type: 'neuralware', requires: 'Neural Link' },
  { name: 'Image Enhance', type: 'cyberoptics', requires: 'Two Cybereyes', paired: true },
  { name: '[EXAMPLE] Pair Lens', type: 'cyberoptics', requires: 'Cybereye', paired: true },
  { name: '[EXAMPLE] Gill Set', type: 'internal' },
  { name: '[EXAMPLE] Marrow', type: 'internal', description: 'Adds a bit. Multiple installments stack.' },
  { name: '[EXAMPLE] Lattice', type: 'borgware', description: 'This may be installed multiple times.' },
  { name: '[EXAMPLE] Never', type: 'borgware', description: 'This cannot be installed multiple times. Multiple installations are not possible.' },
  { name: '[EXAMPLE] Three', type: 'internal', max_per_character: 3 },
  { name: 'Radar / Sonar Implant', type: 'internal' },
  { name: 'Subdermal Pocket', type: 'external' },
  { name: '[EXAMPLE] No type' },
]);
let n = 0;
const row = (name: string, slot: Side | null = null, more: Partial<CyberwareRowInput> = {}): CyberwareRowInput =>
  ({ id: String(++n).padStart(4, '0'), item_name: name, item_data: null, equipped: 1, slot, ...more });
const states = (rows: CyberwareRowInput[]) => readCyberware(rows, lookup);
/** Installs one more copy next to the rows. */
const install = (rows: CyberwareRowInput[], name: string, side?: Side) => {
  const r = validateInstall(states([...rows, row(name, null, { id: 'new', equipped: 0 })]), 'new', side);
  return r.ok ? 'ok' : r.reason;
};
const invalid = (rows: CyberwareRowInput[]) => states(rows).filter((s) => s.inactiveReason === 'invalid_placement').map((s) => s.name);
const link = () => row('Neural Link');
const eyes = () => [row('Cybereye', 'left'), row('Cybereye', 'right')];

describe('a second foundation', () => {
  it.each(['Neural Link', 'Cyberaudio Suite'])('%s: refused without a number in the catalog, and a stored second one reads invalid', (name) => {
    expect(install([], name)).toBe('ok');
    expect(install([row(name)], name)).toBe('max_per_character');
    expect(invalid([row(name), row(name)])).toEqual([name]);
  });

  it('one per side for eyes, and no slots from a second Neural Link', () => {
    expect(install([row('Cybereye', 'left')], 'Cybereye', 'right')).toBe('ok');
    expect(install(eyes(), 'Cybereye', 'left')).toBe('max_per_character');
    const plugs = Array.from({ length: 5 }, () => row('Interface Plugs'));
    expect(install([link(), ...plugs], '[EXAMPLE] Reflex')).toBe('no_free_slots');
    expect(invalid([link(), link(), ...plugs, row('[EXAMPLE] Reflex')])).toEqual(['Neural Link', '[EXAMPLE] Reflex']);
  });
});

describe('a repeated option in one foundation', () => {
  it('is refused unless its rules allow several', () => {
    expect(install([link(), row('[EXAMPLE] Reflex')], '[EXAMPLE] Reflex')).toBe('duplicate_in_parent');
    expect(install([link(), row('Interface Plugs')], 'Interface Plugs')).toBe('ok');
    expect(invalid([link(), row('Interface Plugs'), row('Interface Plugs')])).toEqual([]);
  });

  it('paired: once per side unless its rules allow several', () => {
    const both = (name: string) => [...eyes(), row(name, 'left'), row(name, 'right')];
    expect(install(both('[EXAMPLE] Pair Lens'), '[EXAMPLE] Pair Lens', 'left')).toBe('already_on_side');
    expect(install(both('Image Enhance'), 'Image Enhance', 'left')).toBe('ok');
  });

  it('several sockets, and the same chip in each of them', () => {
    const one = [link(), row('Chipware Socket'), row('[EXAMPLE] Chip')];
    expect(install(one, '[EXAMPLE] Chip')).toBe('no_free_slots');
    expect(install(one, 'Chipware Socket')).toBe('ok');
    expect(install([...one, row('Chipware Socket')], '[EXAMPLE] Chip')).toBe('ok');
  });
});

describe('a repeated piece without a foundation', () => {
  it('is refused when the book is silent, and a stored second one reads invalid', () => {
    expect(install([row('[EXAMPLE] Gill Set')], '[EXAMPLE] Gill Set')).toBe('max_per_character');
    expect(install([row('[EXAMPLE] Never')], '[EXAMPLE] Never')).toBe('max_per_character');
    expect(invalid([row('[EXAMPLE] Gill Set'), row('[EXAMPLE] Gill Set')])).toEqual(['[EXAMPLE] Gill Set']);
  });

  it.each(['[EXAMPLE] Marrow', '[EXAMPLE] Lattice', 'Radar / Sonar Implant', 'Subdermal Pocket'])('%s may be there several times', (name) => {
    expect(install([row(name), row(name)], name)).toBe('ok');
  });

  it.each([
    ['Multiple installations of this give no additional benefit.', true],
    ['Useful. May be installed multiple times. Not for children.', true],
    ['You cannot take multiple installations.', false],
    ['Only one; multiple installations of this are not allowed.', false],
    ['Multiple installations of this option cannot be taken.', false],
    ['This cannot be installed multiple times.', false],
  ])('text "%s": repeatable %s', (description, yes) => {
    expect(makeCyberwareLookup([{ name: 'X', type: 'internal', description }])('X')!.repeatable === true).toBe(yes);
  });

  it('a chip socket stored as a foundation has no limit of one', () => {
    expect(makeCyberwareLookup([{ name: 'X', foundational: true, chipware_socket: true }])('X')!.max_per_character).toBeUndefined();
  });

  it('the slots of the location still limit it', () => {
    expect(install(Array.from({ length: 7 }, () => row('Subdermal Pocket')), 'Subdermal Pocket')).toBe('location_full');
  });

  it('a number in the catalog wins', () => {
    const three = (k: number) => Array.from({ length: k }, () => row('[EXAMPLE] Three'));
    expect(install(three(2), '[EXAMPLE] Three')).toBe('ok');
    expect(install(three(3), '[EXAMPLE] Three')).toBe('max_per_character');
  });

  it('a row of unknown rules (unpriced, or without a type) has no such limit', () => {
    const own = () => row('[EXAMPLE] Homemade', null, { item_key: 'unpriced:cyberware:x', item_data: JSON.stringify({ type: 'internal' }) });
    expect(invalid([own(), own()])).toEqual([]);
    expect(invalid([row('[EXAMPLE] No type'), row('[EXAMPLE] No type')])).toEqual([]);
  });
});
