// @vitest-environment jsdom
// #872: the one attachment of a gun in the arm, on the Cyberware tab (Core PDF p.366). Invented [EXAMPLE] data.
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { CyberwareTab } from './CyberwareTab';
import { useCombatStore } from '@/state/combatStore';
import { useInventoryStore } from '@/state/inventoryStore';
import { setCatalogSnapshot } from '@shared/data/GameDataLoader';
import { CYBERWEAPON_ERRORS } from '@shared/data/cyberweapon';
import { WORN_ERRORS } from '@shared/data/wornHosts';
import type { CyberpunkCharacter } from '@shared/types/character';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const container = document.createElement('div');
document.body.appendChild(container);
let root = createRoot(container);
afterEach(() => { act(() => { root.unmount(); }); root = createRoot(container); });

const ware = (name: string, more: object) => ({ name, type: 'cyberlimbs', humanity_loss: '2', install: 'clinic', cost: 10, availability: 'cheap', limb_type: 'arm', description: '[EXAMPLE]', ...more });
const part = (name: string, effect: string) => ({ name, cost: 10, availability: 'cheap', slot_cost: 2, eligible_weapons: ['All Non-Exotic Ranged Weapons'], prevents_concealment: false, effect });
beforeEach(() => setCatalogSnapshot({
  weapons: [{ name: 'Mitt', type: 'exotic', cost: 10, availability: 'cheap', description: '[EXAMPLE]', exotic_rules: { option_slots: 2 } }],
  cyberware: [
    ware('Cyberarm', { foundational: true, slots_provided: 4 }),
    ware('Mud Arm', { requires: 'Cyberarm', slot_cost: 1, description: 'Cyberarm Option. A One-Handed Mud Thrower with only a single grenade in its magazine. It is incompatible with all Weapon Attachments except Dream Link.' }),
  ],
  'weapon-attachments': [part('Dream Link', '[EXAMPLE]. Installing or uninstalling it takes an hour.'), part('Glass', '[EXAMPLE]')],
} as never));

const row = (id: string, item_category: string, item_name: string, { on = false, data = {} }: { on?: boolean; data?: object } = {}) =>
  ({ character_id: 'c', acquired_at: '2026-01-01T00:00:00Z', quantity: 1, purchase_price: null, id, item_category, item_name, item_key: `${item_category}:${item_name.toLowerCase()}`, item_data: JSON.stringify(data), equipped: on ? 1 : 0, slot: on ? 'left' : null });
const ARM = [row('a', 'cyberware', 'Cyberarm', { on: true }), row('m', 'cyberware', 'Mud Arm', { on: true })];
const character = { name: '[EXAMPLE] Vex', role: 'Solo', gear: [], weapons: [], cyberware: [], stats: { BODY: 5, EMP: 5 } } as unknown as CyberpunkCharacter;
const button = (text: string) => [...container.querySelectorAll('button')].find((b) => b.textContent!.startsWith(text));
const changeAttachment = vi.fn(async () => 1);
const show = async (items: unknown[]) => {
  useInventoryStore.setState({ characterId: 'c', items, balance: 500, fetchInventory: async () => {}, changeAttachment } as never);
  useCombatStore.setState({ status: null, statusFor: null, refreshFight: async () => {} } as never);
  await act(async () => { root.render(createElement(CyberwareTab, { character, characterId: 'c', campaignId: 'camp' })); });
};

it('offers the one its text names, fits it and takes it off', async () => {
  await show(ARM);
  expect(container.textContent).toContain('Its gun takes one attachment: Dream Link. You own no loose one');
  await show([...ARM, row('g', 'weapon-attachments', 'Glass'), row('l', 'weapon-attachments', 'Dream Link')]);
  expect(container.querySelector('select[aria-label="Attachment to fit"]')!.textContent).toBe('Dream Link');
  await act(async () => { button('Fit (1 hour)')!.click(); });
  expect(changeAttachment).toHaveBeenLastCalledWith('c', 'm', 'attach', 'l');
  await show([...ARM, row('l', 'weapon-attachments', 'Dream Link', { data: { attached_to: 'm' } })]);
  expect(container.textContent).toContain('On its gun:');
  expect(button('Fit')).toBeUndefined();
  await act(async () => { button('Take off (1 hour)')!.click(); });
  expect(changeAttachment).toHaveBeenLastCalledWith('c', 'm', 'detach', 'l');
});

it('says why nothing can be changed, and lets it off a piece the catalog does not know', async () => {
  const link = row('l', 'weapon-attachments', 'Dream Link');
  await show([ARM[0], row('m', 'cyberware', 'Mud Arm', { on: true, data: { destroyed: true } }), link]);
  expect(container.textContent).toContain(CYBERWEAPON_ERRORS.BROKEN);
  expect(button('Fit')!.disabled).toBe(true);
  const fitted = row('l', 'weapon-attachments', 'Dream Link', { data: { attached_to: 'm' } });
  await show([...ARM, row('g', 'weapons', 'Mitt', { on: true }), fitted]);
  expect(container.textContent).toContain(WORN_ERRORS.COVERED);
  expect(button('Take off (1 hour)')!.disabled).toBe(true);
  await show([row('m', 'cyberware', 'Lost Arm'), fitted]);
  expect(button('Take off (1 hour)')!.disabled).toBe(false);
});
