// @vitest-environment jsdom
// #552: what an implant holds, on the Cyberware tab and the Gear tab, and what a poisoned hit says. Invented data.
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { act, createElement, type FunctionComponent } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { CyberwareTab } from './tabs/CyberwareTab';
import { GearTab } from './tabs/GearTab';
import { ammoText, resistText } from '@/pages/combatHelpers';
import { weaponCards } from '@/lib/actionCards';
import { TooltipProvider } from '@/components/ui/tooltip';
import { apiClient } from '@/lib/api';
import { useCatalogStore } from '@/state/catalogStore';
import { useInventoryStore } from '@/state/inventoryStore';
import { setCatalogSnapshot } from '@shared/data/GameDataLoader';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const cw = (name: string, description: string) => ({ name, type: 'fashionware', cost: 100, install: 'clinic', humanity_loss: '2', availability: 'premium', description });
const blade = (name: string, more: object) => ({ name, type: 'melee', damage: '1d6', rof: 2, cost: 20, skill: 'Melee Weapon', concealable: true, availability: 'cheap', description: '[EXAMPLE]', ...more });
const row = (id: string, category: string, name: string, equipped: 0 | 1, data: object = {}) => ({
  id, character_id: 'c', item_key: `${category}:${name.toLowerCase()}`, item_name: name, item_category: category, item_data: JSON.stringify(data),
  quantity: 1, purchase_price: 10, acquired_at: `2026-01-01T00:00:0${id.length}Z`, equipped, slot: null,
});
const character = {
  name: '[EXAMPLE] Vex', role: 'Solo', humanity: 40, cyberware: [], ip: 0, skills: [],
  stats: { INT: 5, REF: 5, DEX: 5, TECH: 5, COOL: 5, WILL: 5, LUCK: 5, MOVE: 5, BODY: 6, EMP: 6 },
};
const POPUP = row('p', 'cyberware', 'Popup', 1);
const TEETH = row('t', 'cyberware', 'Teeth', 1);

let container: HTMLElement;
let root: Root;
let post: ReturnType<typeof vi.spyOn>;
const show = async (tab: unknown, ...items: object[]) => {
  vi.spyOn(apiClient, 'get').mockResolvedValue({ items, balance: 0 } as never);
  useInventoryStore.setState({ items, characterId: 'c' } as never);
  await act(async () => { root.render(createElement(TooltipProvider, null, createElement(tab as FunctionComponent<object>, { character, characterId: 'c' }))); });
};
const button = (label: string) => [...container.querySelectorAll('button')].find((b) => b.textContent?.trim() === label);
const click = (label: string) => act(async () => { button(label)!.click(); });

beforeEach(() => {
  setCatalogSnapshot({
    cyberware: [
      cw('Popup', 'A One-Handed Light, Medium, or Heavy Melee Weapon (any at all) is installed in the arm and folds away.'),
      cw('Pins', 'Pins. A Light Melee Weapon (1d6 damage, 2 ROF) under the nails.'),
      cw('Teeth', 'Teeth. A Light Melee Weapon (1d6 damage, 2 ROF). A Vial of Poison or Biotoxin (sold apart) can be kept and stored behind them.'),
    ],
    weapons: [blade('Knife', { melee_class: 'light' }), blade('Pole', { melee_class: 'heavy', hands: 2 })],
    gear: [{ name: 'Vial of Poison', category: 'Medical', cost: 30, availability: 'premium', description: '[EXAMPLE]' }],
  } as never);
  useCatalogStore.setState({ status: 'ready', snapshotVersion: 'blades-1' } as never);
  post = vi.spyOn(apiClient, 'post').mockResolvedValue({ items: [] } as never) as never;
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});
afterEach(async () => { await act(async () => { root.unmount(); }); container.remove(); vi.restoreAllMocks(); });

it('offers only what fits and is loose, and puts it in', async () => {
  await show(CyberwareTab, POPUP, row('ww', 'weapons', 'Knife', 0), row('www', 'weapons', 'Pole', 0), row('wwww', 'weapons', 'Knife', 0, { in_cyberware: 'p2' }), row('p2', 'cyberware', 'Popup', 0));
  const select = container.querySelector<HTMLSelectElement>('select[aria-label="Put into Popup"]')!;
  expect([...select.options].map((o) => o.value)).toEqual(['', 'ww']);
  expect(button('Put in')!.disabled).toBe(true);
  await act(async () => { select.value = 'ww'; select.dispatchEvent(new Event('change', { bubbles: true })); });
  await click('Put in');
  expect(post).toHaveBeenCalledExactlyOnceWith('/api/inventory/c/cyberware/p/hold', { item_id: 'ww' });
});

it('weapons of one kind are told apart by their quality, here and on the Gear tab (#607)', async () => {
  const owned = [row('ww', 'weapons', 'Knife', 0, { type: 'melee', quality: 'poor' }), row('www', 'weapons', 'Knife', 0, { type: 'melee', quality: 'excellent' }), row('wwww', 'weapons', 'Knife', 0, { type: 'melee', quality: 'average' })];
  await show(CyberwareTab, POPUP, ...owned);
  expect([...container.querySelectorAll('select[aria-label="Put into Popup"] option')].map((o) => o.textContent)).toEqual(['Choose', 'Knife (Poor Quality)', 'Knife (Excellent Quality)', 'Knife']);
  await show(GearTab, ...owned);
  for (const name of ['Knife (Poor Quality)', 'Knife (Excellent Quality)']) expect(container.textContent).toContain(name);
});

it('takes a vial out, applies it, and ends it', async () => {
  await show(CyberwareTab, TEETH, row('vv', 'gear', 'Vial of Poison', 0, { in_cyberware: 't' }));
  expect(container.textContent).toContain('Teeth: Vial of Poison');
  await click('Apply (uses it up)');
  await click('Take out');
  await show(CyberwareTab, { ...TEETH, item_data: '{"coated_with":"Vial of Poison"}' });
  expect(container.textContent).toContain('Vial of Poison is on it');
  await click('30 minutes are over');
  expect(post.mock.calls).toEqual([
    ['/api/inventory/c/cyberware/t/coat', { on: true }], ['/api/inventory/c/cyberware/t/release', { item_id: 'vv' }], ['/api/inventory/c/cyberware/t/coat', { on: false }],
  ]);
});

it('loads, replaces and unloads the round of a built-in gun, and shows one that is built in for good (#553)', async () => {
  setCatalogSnapshot({
    cyberware: [
      cw('Winker', 'An eye. Blinker Exotic Weapon, with only a single shot in the clip, hidden.'),
      cw('Sleeve', 'A One-Handed Ranged Weapon (any) you bring is permanently installed into the arm.'),
      cw('Lid', 'An arm. A Tin Shield which is concealed while it is folded.'),
    ],
    weapons: [blade('Blinker', { type: 'exotic', skill: 'Handgun', description: 'A pistol that fires Non-Basic Arrows.' }), blade('Pocket Gun', { type: 'ranged', skill: 'Handgun', hands: 1, magazine: 4 })],
    ammunition: [{ name: 'Biting Ammunition', cost: 25, availability: 'premium', compatible_ammo_types: ['arrow'], cost_unit: 'per_10_units', effect: '[EXAMPLE]' }],
    armor: [{ name: 'Tin Shield', hp: 6, penalty: 0, covers: ['body'], cost: 80, availability: 'premium', description: '[EXAMPLE]' }],
  } as never);
  const round = (id: string, data: object = {}) => row(id, 'ammunition', 'Biting Ammunition', 0, { ammo_type: 'arrow', rounds_per_unit: 1, ...data });
  await show(CyberwareTab, row('w', 'cyberware', 'Winker', 1), row('s', 'cyberware', 'Sleeve', 1), row('l', 'cyberware', 'Lid', 1),
    round('a1', { in_cyberware: 'w' }), round('a22'), round('a333', { ammo_type: 'bullet' }), row('gun', 'weapons', 'Pocket Gun', 0, { in_cyberware: 's' }));
  expect(container.textContent).toContain('Winker: Biting Ammunition');
  expect(container.textContent).toContain('Sleeve: Pocket Gun(built in)');
  expect(container.textContent).toContain('Lid: no shield');
  expect(container.textContent).toContain('You own no loose Tin Shield.');
  expect(button('Take out')).toBeUndefined();
  const select = container.querySelector<HTMLSelectElement>('select[aria-label="Put into Winker"]')!;
  expect([...select.options].map((o) => o.value)).toEqual(['', 'a22']);
  await act(async () => { select.value = 'a22'; select.dispatchEvent(new Event('change', { bubbles: true })); });
  await click('Load (Action)');
  await click('Unload (Action)');
  expect(post.mock.calls).toEqual([['/api/inventory/c/cyberware/w/hold', { item_id: 'a22' }], ['/api/inventory/c/cyberware/w/release', { item_id: 'a1' }]]);
});

it('a folded shield can be brought out from the Gear tab, but not sold (#553)', async () => {
  await show(GearTab, POPUP, row('ss', 'armor', 'Tin Shield', 0, { hp: 6, in_cyberware: 'p' }));
  expect(container.textContent).toContain('In Popup');
  expect(container.querySelector('button[title="Equip shield"]')).not.toBeNull();
  expect(button('Sell')).toBeUndefined();
});

it('says what a built-in gun has in it and what it fired (#553)', () => {
  const w = { inventory_id: 'a', name: 'Winker', damage: '3d6', quality: 'standard' as const, jammed: false, equipped: true, quantity: 1 };
  const card = (more: object) => weaponCards([{ ...w, ...more }], { turn_action: null }, null)[0];
  expect(card({ empty: true }).problem).toBe('Empty');
  expect(card({ loaded: 'Biting' }).info).toBe('3d6 · 1 round · Biting');
  const text = (r: object) => ammoText(r as never);
  expect(text({ attack: { hit: true }, damage: {} })).toBeNull();
  expect(text({ ammo: { name: 'Biting', left: 0 }, attack: { hit: false } })).toBe('Fired: Biting; the weapon is empty now');
  expect(text({ ammo: { name: 'Biting', left: 3 }, attack: { hit: false } })).not.toContain('empty');
  expect(text({ ammo: { name: 'Biting' }, attack: { hit: false } })).toBe('Fired: Biting');
  expect(text({ ammo: { name: 'Biting' }, attack: { hit: true }, damage: {} })).not.toContain('GM');
  expect(text({ ammo: { name: 'Odd', gm: true }, attack: { hit: false } })).toContain('GM settles');
  expect(text({ ammo: { name: 'Odd' }, attack: { hit: true } })).toContain('GM settles');
});

it('the Gear tab says where a held item is, without Equip or Sell', async () => {
  await show(GearTab, POPUP, row('ww', 'weapons', 'Knife', 0, { in_cyberware: 'p' }));
  expect(container.textContent).toContain('In Popup');
  expect(button('Sell')).toBeUndefined();
  expect(container.querySelector('button[title="Equip"]')).toBeNull();
  await show(GearTab, row('ww', 'weapons', 'Knife', 0, { in_cyberware: 'gone' }));
  expect(button('Sell')).toBeDefined();
});

it('says the poison on the weapon and on a hit without a check', () => {
  const teeth = { inventory_id: 'a', name: 'Teeth', damage: '1d6', quality: 'standard' as const, jammed: false, equipped: true, quantity: 1, coated_with: 'Vial of Poison' };
  expect(weaponCards([teeth], { turn_action: null }, null)[0].info).toBe('1d6 · Vial of Poison');
  expect(resistText({ coated_with: 'Vial of Poison', attack: { hit: true } as never })).toContain('GM settles');
  expect(resistText({ attack: { hit: true } as never })).toBeNull();
});

it('a blade implant that holds nothing takes a loose vial, and says when it is over (#600)', async () => {
  const pins = row('n', 'cyberware', 'Pins', 1);
  await show(CyberwareTab, pins);
  expect(button('Coat (uses it up)')).toBeUndefined();
  await show(CyberwareTab, pins, row('vv', 'gear', 'Vial of Poison', 0), row('vvv', 'weapons', 'Vial of Poison', 0, { dropped: true }));
  await click('Coat (uses it up)'); // the one on the ground is no choice
  expect(post).toHaveBeenLastCalledWith('/api/inventory/c/weapons/n/coat', { item_id: 'vv' });
  await show(CyberwareTab, { ...pins, item_data: '{"coated_with":"Vial of Poison"}' });
  await click('30 minutes are over');
  expect(post).toHaveBeenLastCalledWith('/api/inventory/c/weapons/n/coat', { item_id: null });
});
