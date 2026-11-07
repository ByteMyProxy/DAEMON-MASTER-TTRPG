// Issue #286 (plan: .omc/02_plans/resolved/issue-286.md, Phase 4).
import { describe, it, expect } from 'vitest';
import { projectInventoryForGM } from './inventoryProjection.js';

const row = (over: { item_name: string; item_category: string; item_data: string; quantity?: number; equipped?: number }) => ({
  quantity: 1,
  equipped: 0,
  ...over,
});

describe('projectInventoryForGM', () => {
  it('adds shield_hp for shield rows', () => {
    const projected = projectInventoryForGM([
      row({
        item_name: 'Bulletproof Shield',
        item_category: 'armor',
        equipped: 1,
        item_data: '{"name":"Bulletproof Shield","hp":10,"current_hp":3,"covers":["body"]}',
      }),
    ]);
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
    ]);
    expect(projected).toEqual([
      { item_name: 'Heavy Pistol', item_category: 'weapons', quantity: 2, equipped: false },
      { item_name: 'Light Armorjack', item_category: 'armor', quantity: 1, equipped: true },
      { item_name: 'Odd Gear', item_category: 'gear', quantity: 1, equipped: false },
    ]);
    for (const p of projected) expect(p).not.toHaveProperty('item_data');
  });
});
