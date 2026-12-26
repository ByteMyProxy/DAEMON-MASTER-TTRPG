// @vitest-environment jsdom
// #552: what an implant holds, on the Cyberware tab and the Gear tab, and what a poisoned hit says. Invented data.
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { act, createElement, type FunctionComponent } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { CyberwareTab } from './tabs/CyberwareTab';
import { GearTab } from './tabs/GearTab';
import { resistText, weaponChoiceLabel } from '@/pages/combatHelpers';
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

it('the Gear tab says where a held item is, without Equip or Sell', async () => {
  await show(GearTab, POPUP, row('ww', 'weapons', 'Knife', 0, { in_cyberware: 'p' }));
  expect(container.textContent).toContain('In Popup');
  expect(button('10eb')).toBeUndefined();
  expect(container.querySelector('button[title="Equip"]')).toBeNull();
  await show(GearTab, row('ww', 'weapons', 'Knife', 0, { in_cyberware: 'gone' }));
  expect(button('10eb')).toBeDefined();
});

it('says the poison on the weapon and on a hit without a check', () => {
  expect(weaponChoiceLabel({ inventory_id: 'a', name: 'Teeth', damage: '1d6', quality: 'standard', jammed: false, equipped: true, quantity: 1, coated_with: 'Vial of Poison' })).toContain('Vial of Poison');
  expect(resistText({ coated_with: 'Vial of Poison', attack: { hit: true } as never })).toContain('GM settles');
  expect(resistText({ attack: { hit: true } as never })).toBeNull();
});
