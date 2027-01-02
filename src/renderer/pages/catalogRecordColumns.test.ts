import { describe, it, expect } from 'vitest';
import { cellText, isRecordCategory, recordColumns, recordRow } from './catalogRecordColumns';
import { SYN_AMMO, SYN_AMMO_MIXED, SYN_AMMO_UNTYPED, SYN_ROLE_ABILITIES } from '@shared/data/__fixtures__/syntheticCatalog';

describe('recordColumns', () => {
  it('skills: name, stat, category', () => {
    expect(recordColumns('skills').map(c => c.header)).toEqual(['Name', 'Stat', 'Category']);
  });

  it('critical-injuries: location, roll, name, effect, quick fix, treatment', () => {
    expect(recordColumns('critical-injuries').map(c => c.header))
      .toEqual(['Location', 'Roll', 'Name', 'Effect', 'Quick Fix', 'Treatment']);
    expect(recordColumns('critical-injuries').map(c => c.field))
      .toEqual(['location', 'roll', 'name', 'effect', 'quick_fix', 'treatment']);
  });

  it('ammunition: name, cost, unit, types, effect', () => {
    expect(recordColumns('ammunition').map(c => c.header)).toEqual(['Name', 'Cost', 'Unit', 'Types', 'Effect']);
    expect(recordColumns('ammunition').map(c => c.field)).toEqual(['name', 'cost', 'cost_unit', 'compatible_ammo_types', 'effect']);
  });

  it('ammunition Unit cell comes from the shared per-type unit rule (#474)', () => {
    const cols = recordColumns('ammunition');
    expect(recordRow(SYN_AMMO, cols)[2]).toBe('per 10 rounds');
    expect(recordRow(SYN_AMMO_MIXED, cols)[2]).toBe('per 10 rounds; grenade each');
    expect(recordRow(SYN_AMMO_UNTYPED, cols)[2]).toBe('—');
    expect(recordRow(null, cols)).toEqual(['—', '—', '—', '—', '—']);
  });

  it('encounters: who it is, how many, and names nobody in the catalog has (#637)', () => {
    const cols = recordColumns('encounters');
    expect(cols.map((c) => c.header)).toEqual(['Entry', 'Who', 'Second roll']);
    const row = { name: 'Evening 1-5: [EXAMPLE]', groups: [{ block: 'Rowdies', name: 'Porters', size: { per_player: 1, plus: 2 } }, { block: 'Moon Folk', size: { count: 6 } }, { block: 'Rowdies' }, { reroll: true, name: 'Whoever' }], follow_up: { each_side: true, outcomes: [{ from: 1, to: 5, text: 'x' }] } };
    expect(recordRow(row, cols, (n) => n === 'Rowdies')).toEqual(['Evening 1-5: [EXAMPLE]', 'Porters (Rowdies): the Players +2, Moon Folk (not in the catalog): 6, Rowdies: the GM says how many, Whoever: roll again', '1d10 for each side']);
    expect(recordRow({ name: 'x', groups: 'many' }, cols)).toEqual(['x', '—', '—']);
    expect(recordRow({ name: 'x', sides: 2, groups: [{ block: 'Moon Folk', size: { count: 1 } }] }, cols)).toEqual(['x', 'Moon Folk: 1 (on both sides)', '—']);
  });

  it('role-abilities: which Role Ability, its ranks and what it gives (#502)', () => {
    const cols = recordColumns('role-abilities');
    expect(cols.map((c) => c.header)).toEqual(['Name', 'Kind', 'Ranks', 'Notes']);
    expect(SYN_ROLE_ABILITIES.filter((_r, i) => [0, 2, 6].includes(i)).map((r) => recordRow(r, cols))).toEqual([
      ['Company Gardener', 'Team Member', '—', '[EXAMPLE] Waters the roof.'],
      ['[EXAMPLE] Harbor Wardens', 'Backup', '1-6', '3 with Combat Number 7, SP 4, HP 22'],
      ['Operator Rank 6', 'Operator', '6', '[EXAMPLE] More pay.'],
    ]);
  });

  it('weapon-attachments: name, cost, slots, effect', () => {
    expect(recordColumns('weapon-attachments').map(c => c.header)).toEqual(['Name', 'Cost', 'Slots', 'Effect']);
    expect(recordColumns('weapon-attachments').map(c => c.field)).toEqual(['name', 'cost', 'slot_cost', 'effect']);
  });

  it('isRecordCategory is true only for the 4 new categories', () => {
    expect(isRecordCategory('skills')).toBe(true);
    expect(isRecordCategory('critical-injuries')).toBe(true);
    expect(isRecordCategory('ammunition')).toBe(true);
    expect(isRecordCategory('weapon-attachments')).toBe(true);
    expect(isRecordCategory('weapons')).toBe(false);
    expect(isRecordCategory('vehicles')).toBe(true);
    expect(isRecordCategory('programs')).toBe(false);
  });

  it('vehicles: the printed numbers; rooms only where there are some (#587)', () => {
    const cols = recordColumns('vehicles');
    expect(cols.map((c) => c.header)).toEqual(['Name', 'Category', 'SDP', 'Seats', 'MOVE', 'Speed', 'Cost', 'Availability']);
    const sled = { name: '[EXAMPLE] Sled', category: 'Sled', sdp: 40, seats: 2, combat_move: 12, narrative_mph: 80, narrative_kph: 129, cost: 300, availability: 'premium' };
    expect(recordRow(sled, cols)).toEqual(['[EXAMPLE] Sled', 'Sled', '40', '2', '12', '80 MPH / 129 KPH', '300', 'premium']);
    expect(recordRow({ name: 'x', seats: 3, cost: 30, per_room: true, min_rooms: 2 }, cols)).toEqual(['x', '—', '—', '3 per room', '—', '—', '30 per room, at least 2', '—']);
    expect(recordRow({ name: 'x', cost: 30, per_room: true }, cols)[6]).toBe('30 per room');
  });
});

describe('cellText', () => {
  it('renders primitives', () => {
    expect(cellText('Paramedic DV13')).toBe('Paramedic DV13');
    expect(cellText(7)).toBe('7');
    expect(cellText(true)).toBe('yes');
    expect(cellText(false)).toBe('no');
  });

  it('joins arrays of primitives', () => {
    expect(cellText(['bullet', 'slug'])).toBe('bullet, slug');
    expect(cellText(['bullet', { x: 1 }, 3])).toBe('bullet, 3');
  });

  it('renders a dash for empty, missing, non-finite and object values', () => {
    expect(cellText('')).toBe('—');
    expect(cellText(undefined)).toBe('—');
    expect(cellText(null)).toBe('—');
    expect(cellText(Number.NaN)).toBe('—');
    expect(cellText({ toString: () => '<b>x</b>' })).toBe('—');
    expect(cellText([])).toBe('—');
  });
});

describe('recordRow', () => {
  it('maps an injury record to its cells', () => {
    const row = recordRow(
      { name: 'Foreign Object', location: 'body', roll: 9, effect: 'e', quick_fix: 'First Aid DV13', treatment: 'N/A', death_save_penalty: 0 },
      recordColumns('critical-injuries'),
    );
    expect(row).toEqual(['body', '9', 'Foreign Object', 'e', 'First Aid DV13', 'N/A']);
  });

  it('reads own properties only and tolerates non-object items', () => {
    const cols = recordColumns('skills');
    expect(recordRow(Object.create({ name: 'Inherited' }), cols)).toEqual(['—', '—', '—']);
    expect(recordRow(null, cols)).toEqual(['—', '—', '—']);
    expect(recordRow('x', cols)).toEqual(['—', '—', '—']);
    expect(recordRow([1, 2], cols)).toEqual(['—', '—', '—']);
  });
});
