// @vitest-environment jsdom
// #621: the sale dialog and the GM's offer in the chat. Invented [EXAMPLE] data; the API is a stub.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

vi.mock('@/lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/api')>();
  return { ...actual, apiClient: { get: vi.fn(), post: vi.fn(), patch: vi.fn(), put: vi.fn(), delete: vi.fn() } };
});

import { createElement, act, type ReactElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { apiClient } from '@/lib/api';
import { stripOfferFences } from '@/lib/mechanicsDispatcher';
import { useCampaignStore } from '@/state/campaignStore';
import { useCombatStore } from '@/state/combatStore';
import { useNpcStore } from '@/state/npcStore';
import { setCatalogSnapshot } from '@shared/data/GameDataLoader';
import { SYN_ECONOMY } from '@shared/data/__fixtures__/syntheticCatalog';
import { SALE_ERRORS } from '@shared/rules/selling';
import { SellDialog } from './character/SellDialog';
import { SaleOfferButton } from './layout/SaleOfferButton';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const [get, post] = [apiClient.get, apiClient.post] as unknown as Array<ReturnType<typeof vi.fn>>;
const HOUR = { name: 'Professional Services, [EXAMPLE] Fair', kind: 'service', cost: 60, per: 'hour' };
const NPC = { id: 'n1', campaign_id: 'k1', name: '[EXAMPLE] Marlo', role: 'Fixer', role_ability_rank: 4, stats: { COOL: 6 }, skills: { Trading: 2 } };
const ITEM = { id: 'i1', name: '[EXAMPLE] Lamp' };
let worth: { name?: string; quantity?: number; lot?: number; price: number | null; broken: boolean };
const row = (o: object = {}) => ({ id: 'i1', item_key: 'gear:x', item_name: ITEM.name, item_category: 'gear', item_data: '{}', quantity: 1, equipped: 0, ...o });
let items: object[];
let box: HTMLElement; let root: Root;
const render = (el: ReactElement) => act(async () => { root.render(el); });
const button = (text: string | RegExp) => [...document.querySelectorAll('button')].find((b) => (typeof text === 'string' ? b.textContent === text : text.test(b.textContent ?? '')));
const press = (text: string | RegExp) => act(async () => { button(text)!.click(); });
const field = (label: RegExp) => [...document.querySelectorAll('label')].find((l) => label.test(l.textContent ?? ''))!.querySelector('input, select') as HTMLInputElement;
const set = (label: RegExp, value: string) => act(async () => {
  const el = field(label);
  Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), 'value')!.set!.call(el, value);
  el.dispatchEvent(new Event(el.tagName === 'SELECT' ? 'change' : 'input', { bubbles: true }));
});
const why = () => document.querySelector('[role=status]')?.textContent;

beforeEach(() => {
  vi.clearAllMocks();
  worth = { price: 200, broken: false };
  items = [row()];
  get.mockImplementation(async (url: string) => {
    if (url.endsWith('/price')) return { name: ITEM.name, quantity: 1, lot: null, ...worth };
    if (url.startsWith('/api/game/character/')) return { campaign_character_id: 'c1', character: { stats: { LUCK: 6 } } };
    if (url.startsWith('/api/inventory/')) return { items };
    return {};
  });
  setCatalogSnapshot({ economy: [...SYN_ECONOMY, HOUR] } as never);
  useCampaignStore.setState({ activeCampaign: { id: 'k1' } } as never);
  useNpcStore.setState({ npcs: [NPC, { ...NPC, id: 'n2', name: 'Tech', role: 'Tech' }] } as never);
  useCombatStore.setState({ status: null, statusFor: null, refreshFight: async () => undefined });
  box = document.body.appendChild(document.createElement('div')); root = createRoot(box);
});
afterEach(async () => { await act(async () => { root.unmount(); }); box.remove(); setCatalogSnapshot({}); });

describe('SellDialog', () => {
  const open = (over: object = {}) => render(createElement(SellDialog, { item: ITEM, characterId: 'c1', campaignId: 'k1', onClose: () => undefined, ...over }));
  it('sells directly to a Fixer: the only possible cut is filled in, both results are shown', async () => {
    await open();
    expect(why()).toBe('Choose a Fixer');
    expect([...field(/^Fixer/).querySelectorAll('option')]).toHaveLength(2);
    await set(/^Fixer/, 'n1');
    expect(document.body.textContent).toContain('Win the check: 200 eb. Lose or tie: 186 eb.');
    post.mockResolvedValue({ route: 'direct', base: 200, eb: 186, newBalance: 1, text: 'Lamp to Marlo' });
    await press('Haggle and sell');
    expect(post).toHaveBeenCalledWith('/api/inventory/c1/sell', { inventoryId: 'i1', quantity: 1, route: 'direct', npc_id: 'n1', cut: 7 });
    expect(document.body.textContent).toContain('Lamp to Marlo');
    expect(button('Haggle and sell')).toBeUndefined();
  });
  it('asks the GM for a cut in the range, a COOL and a value where they are missing', async () => {
    worth = { price: null, broken: false };
    useNpcStore.setState({ npcs: [{ ...NPC, role_ability_rank: 9, stats: null, skills: null }] } as never);
    await open();
    await set(/^Fixer/, 'n1');
    expect(why()).toBe(SALE_ERRORS.NO_PRICE);
    await set(/^What it is worth/, '1000');
    expect(why()).toContain('7% to 23%');
    await set(/^The cut/, '24');
    expect(button('Haggle and sell')!.disabled).toBe(true);
    await set(/^The cut/, '20');
    expect(why()).toContain('COOL');
    await set(/^COOL/, '5');
    post.mockRejectedValue(new Error('No'));
    await press('Haggle and sell');
    expect(post).toHaveBeenCalledWith('/api/inventory/c1/sell', { inventoryId: 'i1', quantity: 1, route: 'direct', npc_id: 'n1', cut: 20, value: 1000, cool: 5 });
    expect(document.querySelector('[role=alert]')!.textContent).toBe('No');
  });
  it('consignment shows what is left after the fee', async () => {
    await open();
    await set(/^How/, 'consignment');
    await set(/^Fixer/, 'n1');
    await set(/^Hours/, '1.5');
    expect(document.body.textContent).toContain('You get 110 eb');
    await set(/^Hours/, '4');
    expect(why()).toBe(SALE_ERRORS.FEE);
  });
  it('asks how many of a stack, one at first', async () => {
    worth = { quantity: 3, price: 200, broken: false };
    await open();
    await set(/^Fixer/, 'n1');
    expect(document.body.textContent).toContain(`Sell ${ITEM.name}`);
    expect(document.body.textContent).toContain('Worth 200 eb each.');
    expect(document.body.textContent).toContain('Win the check: 200 eb.');
    await set(/^How many/, '4');
    expect(why()).toBe('Say how many, 1 to 3');
    await set(/^How many/, '2');
    expect(document.body.textContent).toContain('Win the check: 400 eb.');
    await press('Haggle and sell');
    expect(post).toHaveBeenCalledWith('/api/inventory/c1/sell', { inventoryId: 'i1', quantity: 2, route: 'direct', npc_id: 'n1', cut: 7 });
  });
  it('ammunition is counted in lots', async () => {
    worth = { name: 'Shot (30 rounds, bullet)', quantity: 3, lot: 10, price: 100, broken: false };
    await open();
    expect(document.body.textContent).toContain('Worth 100 eb per lot of 10 rounds.');
    expect(document.body.textContent).toContain('How many of 3 lots, 10 rounds each');
  });
  it('an item worth nothing says so; without a price read nothing can be done', async () => {
    worth = { price: 0, broken: false };
    await open();
    await set(/^Fixer/, 'n1');
    expect(why()).toBe(SALE_ERRORS.WORTHLESS);
    get.mockRejectedValue(new Error('Down'));
    await open({ key: 'x' });
    expect(why()).toBe('The price could not be read');
  });
  it('a broken item and a character without a campaign can only throw it away', async () => {
    worth = { price: 200, broken: true };
    await open();
    expect(field(/^How/).value).toBe('discard');
    expect(button('Throw away')!.disabled).toBe(false);
    await set(/^How/, 'direct');
    expect(why()).toBe(SALE_ERRORS.BROKEN);
    worth = { price: 200, broken: false };
    await open({ key: 'b', campaignId: undefined });
    post.mockResolvedValue({ route: 'discard', base: 0, eb: 0, newBalance: 1, text: 'Lamp is gone' });
    await press('Throw away');
    expect(post).toHaveBeenCalledWith('/api/inventory/c1/sell', { inventoryId: 'i1', quantity: 1, route: 'discard' });
  });
});

describe('SaleOfferButton', () => {
  const offer = { item: '[example] LAMP', fixer: '[example] marlo', route: 'consignment' as const, hours: 2 };
  const show = (over: object = {}) => render(createElement(SaleOfferButton, { campaignId: 'k1', offer, newest: true, ...over }));
  it('opens the sale with the GM\'s numbers and says when it is done', async () => {
    await show();
    await press(/^Sell \[EXAMPLE\] Lamp through/);
    expect(document.body.textContent).toContain('You get 80 eb');
    post.mockResolvedValue({ route: 'consignment', base: 200, eb: 80, fee: 120, newBalance: 1, text: 'Lamp through Marlo' });
    await press('Sell');
    expect(post).toHaveBeenCalledWith('/api/inventory/c1/sell', { inventoryId: 'i1', quantity: 1, route: 'consignment', npc_id: 'n1', hours: 2, rate: HOUR.name });
    expect(document.body.textContent).toContain('Done');
    await press('Close');
    expect(box.textContent).toBe('Sold: Lamp through Marlo');
  });
  it('offers what can be sold: not the loaded rounds, each type by itself, the good copy of a broken one', async () => {
    const shot = (id: string, type: string, more: object = {}) => row({ id, item_name: 'Shot', item_category: 'ammunition', item_data: JSON.stringify({ ammo_type: type, rounds_per_unit: 10, ...more }) });
    items = [row({ id: 'gun' }), shot('a', 'bullet', { in_weapon: 'gun' }), shot('b', 'bullet'), shot('c', 'arrow')];
    await show({ offer: { ...offer, item: 'shot' } });
    expect([...box.querySelectorAll('button')].map((b) => b.textContent)).toEqual(['Sell Shot (10 rounds, bullet) through [example] marlo…', 'Sell Shot (10 rounds, arrow) through [example] marlo…']);
    const eye = (id: string, data: object) => row({ id, item_name: 'Eye', item_category: 'cyberware', item_data: JSON.stringify(data) });
    items = [eye('bad', { destroyed: true }), eye('good', {})];
    await show({ key: 'eyes', offer: { ...offer, item: 'Eye' } });
    await press(/^Sell Eye/);
    expect(get).toHaveBeenCalledWith('/api/inventory/c1/items/good/price');
    items = [eye('s', { chip_skill: 'Stealth' }), eye('h', { chip_skill: 'Handgun' })];
    await show({ key: 'chips', offer: { ...offer, item: 'Eye' } });
    expect([...box.querySelectorAll('button')].map((b) => b.textContent)).toEqual(['Sell Eye (Stealth) through [example] marlo…', 'Sell Eye (Handgun) through [example] marlo…']);
  });
  it('names as many as the GM proposes, no more than there are', async () => {
    items = [row({ quantity: 3 })];
    await show();
    expect(button(/^Sell/)!.textContent).toContain('Sell [EXAMPLE] Lamp through');
    await show({ offer: { ...offer, quantity: 5 } });
    expect(button(/^Sell/)!.textContent).toContain('Sell 3× [EXAMPLE] Lamp through');
  });
  it('shows nothing under an older message, and says what is not owned', async () => {
    await show({ newest: false });
    expect(box.textContent).toBe('');
    await show({ offer: { ...offer, item: 'Boat' } });
    expect(box.textContent).toBe('Boat is not in the inventory.');
  });
  it('the fence never shows as text', () => { expect(stripOfferFences('Hi <!--SALE {"item":1} SALE-->')).toBe('Hi'); });
});
