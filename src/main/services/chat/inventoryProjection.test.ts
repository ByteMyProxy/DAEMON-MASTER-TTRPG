// Issue #286 (plan: .omc/02_plans/resolved/issue-286.md, Phase 4).
import { describe, it, expect } from 'vitest';
import { projectInventoryForGM } from './inventoryProjection.js';
import { makeCyberwareLookup } from '../../../shared/data/cyberwareInstall.js';

const noCyberware = makeCyberwareLookup([]);

const row = (over: { item_name: string; item_category: string; item_data: string; quantity?: number; equipped?: number }) => ({
  quantity: 1,
  equipped: 0,
  ...over,
});

describe('projectInventoryForGM', () => {
  it('says what the weapons of a vehicle are on, where they point and what is in them (#594)', () => {
    const of = (id: string, item_category: string, item_name: string, data: object = {}) => ({ id, item_key: `${item_category}:${item_name.toLowerCase()}`, ...row({ item_name, item_category, item_data: JSON.stringify(data) }) });
    const projected = projectInventoryForGM([
      of('car', 'vehicles', 'Tin Car'), of('hood', 'gear', 'Hood Burster', { on_vehicle: 'car', facing: 'front' }), of('ring', 'gear', 'Roof Ring', { on_vehicle: 'car', facing: '<b>' }), of('gun', 'weapons', 'Tin Rifle', { on_mount: 'ring' }),
      of('lot', 'ammunition', 'Basic Ammunition', { in_weapon: 'hood', rounds_per_unit: 1, ammo_type: 'rifle' }), of('box', 'gear', 'Hood Burster', { facing: 'front' }),
    ], noCyberware, ({ id }) => (id === 'hood' || id === 'box' ? 24 : null));
    expect(projected[1]).toMatchObject({ held_in: 'Tin Car', faces: 'front', magazine: expect.stringContaining('1 of 24, Basic Ammunition') });
    expect(projected[2]).toMatchObject({ held_in: 'Tin Car' });
    expect(projected[2]).not.toHaveProperty('faces');
    expect(projected[3]).toMatchObject({ held_in: 'Tin Car', equipped: false });
    expect(projected[5]).toEqual({ item_name: 'Hood Burster', item_category: 'gear', quantity: 1, equipped: false });
  });
  it('adds shield_hp for shield rows', () => {
    const projected = projectInventoryForGM([
      row({
        item_name: 'Bulletproof Shield',
        item_category: 'armor',
        equipped: 1,
        item_data: '{"name":"Bulletproof Shield","hp":10,"current_hp":3,"covers":["body"]}',
      }),
    ], noCyberware);
    expect(projected).toEqual([
      { item_name: 'Bulletproof Shield', item_category: 'armor', quantity: 1, equipped: true, shield_hp: { current: 3, max: 10 } },
    ]);
  });

  it('keeps non-shield rows unchanged and never projects item_data', () => {
    const projected = projectInventoryForGM([
      row({ item_name: 'Heavy Pistol', item_category: 'weapons', quantity: 2, item_data: '{"name":"Heavy Pistol","damage":"3d6"}' }),
      row({ item_name: 'Light Armorjack', item_category: 'armor', equipped: 1, item_data: '{"name":"Light Armorjack","sp":11,"covers":["body"]}' }),
      // hp-only data outside the armor category is not a shield row
      row({ item_name: 'Odd Gear', item_category: 'gear', item_data: '{"name":"Odd Gear","hp":10}' }),
    ], noCyberware);
    expect(projected).toEqual([
      { item_name: 'Heavy Pistol', item_category: 'weapons', quantity: 2, equipped: false },
      { item_name: 'Light Armorjack', item_category: 'armor', quantity: 1, equipped: true },
      { item_name: 'Odd Gear', item_category: 'gear', quantity: 1, equipped: false },
    ]);
    for (const p of projected) expect(p).not.toHaveProperty('item_data');
  });
});

it('#481: fashion bought at creation reaches the GM', () => {
  const coat = row({ item_name: '[EXAMPLE] Coat', item_category: 'fashion', item_data: '{"name":"[EXAMPLE] Coat","cost":20}' });
  expect(projectInventoryForGM([coat], noCyberware)).toEqual([
    { item_name: '[EXAMPLE] Coat', item_category: 'fashion', quantity: 1, equipped: false },
  ]);
});

// Issue #288 (plan: .omc/02_plans/issue-288.md, Phase 2). Stub: fails until projectInventoryForGM takes a cyberware
// lookup and projects cyberware as installed only when readCyberware(...).working === true.
describe('projectInventoryForGM cyberware (#288)', () => {
  const lookup = makeCyberwareLookup([
    { name: 'Cybereye', foundational: true, slots_provided: 3, max_per_character: 2 },
    { name: 'Virtuality', requires: 'Cybereye', paired: true },
  ]);
  const cw = (id: string, item_name: string, slot: string | null, item_data = '{}') => ({
    id, item_name, item_category: 'cyberware', quantity: 1, equipped: 1, slot, acquired_at: '2026-01-01T00:00:00.000Z', item_data,
  });

  it('a seeded Virtuality on the left with no Cybereye is not projected as installed', () => {
    const lone = projectInventoryForGM([cw('v', 'Virtuality', 'left', '{"humanity_cost":3,"location":"left"}')], lookup);
    expect(lone).toEqual([{ item_name: 'Virtuality', item_category: 'cyberware', quantity: 1, equipped: false, inactive: true, inactive_reason: 'parent_missing' }]);

    const full = projectInventoryForGM([
      cw('eye-l', 'Cybereye', 'left'),
      cw('eye-r', 'Cybereye', 'right'),
      cw('v-l', 'Virtuality', 'left'),
      cw('v-r', 'Virtuality', 'right'),
    ], lookup);
    expect(full).toHaveLength(4);
    for (const p of full) {
      expect(p.equipped).toBe(true);
      expect(p).not.toHaveProperty('inactive');
    }
  });

  // Security review (#473): an unpriced row is not the catalog implant of the same name.
  it('an unpriced:cyberware: row takes no catalog install rules (not shown as the catalog option)', () => {
    const asCatalog = projectInventoryForGM([{ ...cw('v', 'Virtuality', null), item_key: 'cyberware:Virtuality' }], lookup);
    expect(asCatalog[0]).toMatchObject({ equipped: false, inactive: true });

    const unpriced = projectInventoryForGM([{ ...cw('v', 'Virtuality', null), item_key: 'unpriced:cyberware:Virtuality' }], lookup);
    expect(unpriced).toEqual([{ item_name: 'Virtuality', item_category: 'cyberware', quantity: 1, equipped: true }]);
  });
});

it('the GM reads what lies on the ground, and only while it does (#521)', () => {
  const blade = { item_name: '[EXAMPLE] Blade', item_category: 'weapons', item_data: '{"dropped":true}' };
  expect(projectInventoryForGM([row(blade), row({ ...blade, equipped: 1 })], noCyberware).map((p) => p.on_the_ground)).toEqual([true, undefined]);
});

it('#598: what is special about an exotic, once per kind of weapon and within its share', () => {
  const guns = (n: number, key: (i: number) => string) => Array.from({ length: n }, (_, i) => ({ ...row({ item_name: `[EXAMPLE] ${i}`, item_category: 'weapons', item_data: '{}' }), id: String(i), item_key: key(i) }));
  const rules = (rows: ReturnType<typeof guns>, lines: readonly string[]) => projectInventoryForGM(rows, noCyberware, undefined, () => lines).map((r) => r.rules);
  expect(rules(guns(2, () => 'weapons:x'), ['No Aimed Shots', 'No attachments'])).toEqual(['No Aimed Shots. No attachments', undefined]);
  expect(rules(guns(1, () => 'weapons:x'), [])).toEqual([undefined]);
  const long = rules(guns(10, (i) => `weapons:${i}`), ['x'.repeat(2000)]).map((r) => r?.length ?? 0);
  expect(long[0]).toBe(600);
  expect(long.reduce((a, b) => a + b, 0)).toBe(4096);
});
