// @vitest-environment jsdom
// #609: a glove and glasses on the Gear tab, and what is in them on the Cyberware tab (Core PDF p.348, p.355). Invented [EXAMPLE] data.
import { it, expect, afterEach, beforeEach, vi } from 'vitest';
import { createElement, act } from 'react';
import { createRoot } from 'react-dom/client';
import { GearTab } from './GearTab';
import { CyberwareTab } from './CyberwareTab';
import { CatalogBrowser } from '@/components/market/CatalogBrowser';
import { useCatalogStore } from '@/state/catalogStore';
import { useInventoryStore } from '@/state/inventoryStore';
import { ownsGlasses, wornContent } from '@/lib/wornHosts';
import { empTargets } from '@/lib/emp';
import { setCatalogSnapshot } from '@shared/data/GameDataLoader';
import { WORN_ERRORS } from '@shared/data/wornHosts';
import { DECK_ERRORS } from '@shared/netrunning/deck';
import type { CyberpunkCharacter } from '@shared/types/character';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const container = document.createElement('div');
document.body.appendChild(container);
let root = createRoot(container);
afterEach(() => { act(() => { root.unmount(); }); root = createRoot(container); });

const option = (name: string, more: object) => ({ name, type: 'cyberlimbs', requires: 'Cyberarm', limb_type: 'arm', slot_cost: 1, humanity_loss: '2', install: 'clinic', cost: 10, availability: 'cheap', description: '[EXAMPLE]', ...more });
beforeEach(() => setCatalogSnapshot({
  weapons: [{ name: 'Mitt', type: 'exotic', cost: 10, availability: 'cheap', description: '[EXAMPLE]', exotic_rules: { option_slots: 2 } }],
  gear: [{ name: 'Specs', category: 'Gear', cost: 10, availability: 'cheap', description: 'Contains two option slots for Cybereye options.' }],
  cyberware: [
    option('Cyberarm', { requires: undefined, foundational: true, slots_provided: 4 }), option('Cybereye', { requires: undefined, type: 'cyberoptics', foundational: true, slots_provided: 3, limb_type: undefined }),
    option('Hook', {}), option('Cyberdeck', {}), option('Wide Hook', { slot_cost: 2 }), option('Strong Hook', { requires: 'Cyberarm and BODY 9' }), option('Twin Lens', { type: 'cyberoptics', requires: 'two Cybereyes', paired: true, limb_type: undefined }), option('Lens', { type: 'cyberoptics', requires: 'Cybereye', limb_type: undefined }),
  ],
  programs: [{ name: 'Slab', type: 'cyberdeck', class: 'Cyberdeck', cost: 10, availability: 'cheap', slots: 4, effect: '[EXAMPLE]' }, { name: 'Pad', type: 'hardware', class: 'Hardware', cost: 10, availability: 'cheap', effect: 'Locked to one user. Others need a DV 14 Electronics/Security Tech Check.' }],
  'medical-services': [{ name: '[EXAMPLE] clinic', kind: 'install', venue: 'clinic', cost: 123, dv: 9 }],
} as never));

const base = { character_id: 'c', acquired_at: '2026-01-01T00:00:00Z', quantity: 1, purchase_price: null };
const row = (id: string, item_category: string, item_name: string, { on = false, slot = null, data = {} }: { on?: boolean; slot?: string | null; data?: object } = {}) =>
  ({ ...base, id, item_category, item_name, item_key: `${item_category}:${item_name.toLowerCase()}`, item_data: JSON.stringify(data), equipped: on ? 1 : 0, slot }) as never;
const character = { name: '[EXAMPLE] Vex', role: 'Solo', gear: [], weapons: [], cyberware: [], stats: { BODY: 5, EMP: 5 } } as unknown as CyberpunkCharacter;
const button = (text: string) => [...container.querySelectorAll('button')].find((b) => b.textContent!.startsWith(text))!;
const show = async (items: never[], store: object = {}, tab: typeof GearTab | typeof CyberwareTab = GearTab, campaignId?: string) => {
  useInventoryStore.setState({ characterId: 'c', items, balance: 500, fetchInventory: async () => {}, ...store } as never);
  await act(async () => { root.render(createElement(tab as typeof GearTab, { character, characterId: 'c', campaignId })); });
};

it('a glove asks for the arm and says where it is', async () => {
  const setEquipped = vi.fn(async () => []);
  await show([row('m', 'weapons', 'Mitt')], { setEquipped });
  await act(async () => { button('Right').click(); });
  expect(setEquipped).toHaveBeenCalledWith('c', 'm', true, 'right');
  await show([row('m', 'weapons', 'Mitt', { on: true, slot: 'right' })], { setEquipped });
  expect(container.textContent).toContain('(on the right arm)');
  expect(button('Right')).toBeUndefined();
  await act(async () => { (container.querySelector('button[title=Unequip]') as HTMLElement).click(); });
  expect(setEquipped).toHaveBeenLastCalledWith('c', 'm', false, undefined);
});

it('lists what is in it and what could go in, with the fee or the reason against it', async () => {
  const hostOption = vi.fn(async () => undefined);
  await show([row('m', 'weapons', 'Mitt'), row('h', 'cyberware', 'Hook', { data: { worn_in: 'm' } }), row('w', 'cyberware', 'Wide Hook'), row('l', 'cyberware', 'Lens')], { hostOption });
  await act(async () => { (([...container.querySelectorAll('span')].find((s) => s.textContent === 'Mitt'))!).click(); });
  expect(container.textContent).toContain('Cyberware options: 1 of 2 slots');
  expect(container.textContent).toContain('inactive: it is not worn');
  expect(container.textContent).toContain(WORN_ERRORS.NO_ROOM);
  expect(button('Put in').disabled).toBe(true);
  expect(container.textContent).not.toContain('Attachments:');
  await act(async () => { button('Take out').click(); });
  expect(hostOption).toHaveBeenCalledWith('c', 'm', 'h', false);
});

it('the choices: only its kind, the fee for what was installed before, and the STAT it asks for', () => {
  const rows = [row('m', 'weapons', 'Mitt'), row('s', 'gear', 'Specs'), row('h', 'cyberware', 'Hook', { data: { hl_paid: true } }), row('b', 'cyberware', 'Strong Hook'), row('l', 'cyberware', 'Lens'), row('a', 'cyberware', 'Cyberarm')];
  const at = (i: number) => wornContent(rows[i], rows, character.stats);
  expect(at(0).choices).toEqual([{ id: 'b', name: 'Strong Hook', fee: 0, problem: 'A STAT requirement is not met' }, { id: 'h', name: 'Hook', fee: 123, problem: null }]);
  expect(at(1).choices.map((c) => c.id)).toEqual(['l']);
  expect([ownsGlasses(rows), ownsGlasses([rows[0]])]).toEqual([true, false]);
});

it('the Cyberware tab lists it apart, and not as something to install', async () => {
  await show([row('m', 'weapons', 'Mitt', { on: true, slot: 'left' }), row('h', 'cyberware', 'Hook', { data: { worn_in: 'm' } }), row('a', 'cyberware', 'Cyberarm', { on: true, slot: 'left' }), row('w', 'cyberware', 'Wide Hook', { on: true, slot: 'left' })], {}, CyberwareTab);
  expect(container.textContent).toContain('Hook: in Mitt (left)');
  expect(container.textContent).toContain('inactive: under the glove');
  expect(container.textContent).not.toContain('Not installed');
});

it('what an EMP shorted out in there can be switched on again', async () => {
  const setShorted = vi.fn(async () => undefined);
  await show([row('m', 'weapons', 'Mitt', { on: true, slot: 'left' }), row('h', 'cyberware', 'Hook', { data: { worn_in: 'm', shorted: {} } })], { setShorted }, CyberwareTab, 'k');
  await act(async () => { button('Works again').click(); });
  expect(setShorted).toHaveBeenCalledWith('c', 'h', false);
});

it('an EMP can reach what is in it', () => {
  const rows = [row('m', 'weapons', 'Mitt', { on: true, slot: 'left' }), row('h', 'cyberware', 'Hook', { data: { worn_in: 'm' } }), row('w', 'cyberware', 'Wide Hook')];
  expect(empTargets(rows, () => undefined).map((t) => t.label)).toEqual(['Hook', 'Mitt (left)']);
});

it('the Market sells one copy of a paired eye option to whoever has glasses', async () => {
  useCatalogStore.setState({ status: 'ready', snapshotVersion: 'v1' } as never);
  const shop = async (items: never[]) => {
    useInventoryStore.setState({ characterId: 'c', items, balance: 500, fetchInventory: async () => {} } as never);
    await act(async () => { root.render(createElement(CatalogBrowser, { characterId: 'c', initialCategory: 'cyberware', initialSearch: 'Twin Lens' } as never)); });
    return [...container.querySelectorAll('button')].map((b) => b.title).filter((t) => /^Add (a pair|one)/.test(t));
  };
  expect(await shop([])).toEqual(['Add a pair (one per side) to cart']);
  expect(await shop([row('s', 'gear', 'Specs')])).toEqual(['Add one to cart: enough for glasses, your own eyes need two']);
});

it('a cyberdeck option says what it takes in or what is missing, and asks before its deck breaks (#865)', async () => {
  const hostOption = vi.fn(async () => undefined);
  const open = async () => { await act(async () => { [...container.querySelectorAll('span')].find((s) => s.textContent === 'Mitt')!.click(); }); };
  await show([row('m', 'weapons', 'Mitt'), row('o', 'cyberware', 'Cyberdeck')], { hostOption });
  await open();
  expect(container.textContent).toContain(DECK_ERRORS.ARM_NEEDS_DECK);
  expect(button('Put in').disabled).toBe(true);
  await show([row('m', 'weapons', 'Mitt'), row('o', 'cyberware', 'Cyberdeck'), row('d', 'programs', 'Slab')], { hostOption });
  expect(container.textContent).toContain('It takes in the Slab for good');
  expect(button('Put in').disabled).toBe(false);
  await show([row('m', 'weapons', 'Mitt'), row('o', 'cyberware', 'Cyberdeck'), row('d', 'programs', 'Slab'), row('p', 'programs', 'Pad', { on: true, data: { installed_on: 'd', locked_to: 'x' } })], { hostOption });
  expect(container.textContent).toContain(DECK_ERRORS.DECK_LOCKED);
  expect(button('Put in').disabled).toBe(true);
  await show([row('m', 'weapons', 'Mitt'), row('o', 'cyberware', 'Cyberdeck', { data: { worn_in: 'm' } }), row('d', 'programs', 'Slab', { data: { in_option: 'o' } })], { hostOption });
  expect(container.textContent).toContain('Cyberdeck: Slab');
  await act(async () => { button('Take out').click(); });
  expect(hostOption).not.toHaveBeenCalled();
  expect(container.textContent).toContain('The Slab breaks for good');
  await act(async () => { button('Keep it').click(); });
  await act(async () => { button('Take out').click(); });
  await act(async () => { button('Take out and break it').click(); });
  expect(hostOption).toHaveBeenCalledWith('c', 'm', 'o', false);
});
