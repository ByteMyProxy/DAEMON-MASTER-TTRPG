// @vitest-environment jsdom
// #619: what the market offers, and through whom. Invented [EXAMPLE] data; network calls are stubs.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

vi.mock('@/lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/api')>();
  return { ...actual, listNpcs: vi.fn(async (id: string) => [{ id: 'Mira', campaign_id: id, name: '[EXAMPLE] Mira', role: 'Fixer', role_ability_rank: 10 }]), apiClient: { get: vi.fn(), post: vi.fn(), patch: vi.fn(), put: vi.fn(), delete: vi.fn() } };
});

import { createElement, act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { apiClient } from '@/lib/api';
import { MarketPage } from './MarketPage';
import { pickOption } from '@/pages/__fixtures__/pickOption';
import { nightMarketChanged } from '@/lib/nightMarket';
import { readAgain } from '@/lib/readAgain';
import { setCatalogSnapshot } from '@shared/data/GameDataLoader';
import { SYN_ECONOMY } from '@shared/data/__fixtures__/syntheticCatalog';
import { VEHICLE_ERRORS } from '@shared/data/vehicles';
import { MARKET_ERRORS } from '@shared/rules/market';
import { useCatalogStore } from '@/state/catalogStore';
import { useCartStore } from '@/state/cartStore';
import { useCampaignStore } from '@/state/campaignStore';
import { useNpcStore } from '@/state/npcStore';
import { useCharacterChanges } from '@/state/characterStore';
import { useInventoryStore } from '@/state/inventoryStore';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const post = apiClient.post as unknown as ReturnType<typeof vi.fn>;
const get = apiClient.get as unknown as ReturnType<typeof vi.fn>;
const thing = (name: string, cost: number, availability: string) => ({ name, category: 'Tools', cost, availability, description: '[EXAMPLE]' });
const npc = (id: string, campaign_id: string, role: string, role_ability_rank: number | null) => ({ id, campaign_id, name: `[EXAMPLE] ${id}`, role, role_ability_rank });

describe('MarketPage', () => {
  let box: HTMLElement; let root: Root;
  const row = (name: string) => [...box.querySelectorAll('div.grid.cursor-pointer')].find((e) => e.textContent!.startsWith(name))!;
  const click = async (el: Element) => { await act(async () => { (el as HTMLElement).click(); }); };
  const buy = () => [...box.querySelectorAll('button')].find((b) => b.textContent!.startsWith('Buy ('))!;
  let market: unknown;
  beforeEach(async () => {
    vi.clearAllMocks(); market = null;
    get.mockImplementation(async (url: string) => (url.includes('/night-market/') ? { market } : url.endsWith('/balance') ? { balance: 9000 } : url.endsWith('/items') ? { items: [] } : url.endsWith('/wishlist') ? { wishlist: [], items: [] } : { transactions: [] }));
    post.mockResolvedValue({ items: [], newBalance: 8000 });
    setCatalogSnapshot({ economy: SYN_ECONOMY, gear: [thing('Lamp', 20, 'everyday'), thing('Drone Kit', 500, 'expensive'), thing('Star Map', 1000, 'very_expensive')] } as never);
    useCatalogStore.setState({ status: 'ready', snapshotVersion: 'v1' } as never);
    await act(async () => { useCampaignStore.setState({ activeCampaign: { id: 'k1' } } as never); });
    useCartStore.getState().clear();
    useNpcStore.setState({ npcs: [npc('Rook', 'k1', 'Fixer', 4), npc('Solo', 'k1', 'Solo', 9), npc('Far', 'k2', 'Fixer', 9)] as never });
    box = document.body.appendChild(document.createElement('div')); root = createRoot(box);
    await act(async () => { root.render(createElement(MarketPage, { character: { role: 'Solo', role_ability_rank: 4 } as never, characterId: 'c1', campaignId: 'k1' })); });
    act(() => { useInventoryStore.setState({ balance: 9000 }); });
  });
  afterEach(async () => { await act(async () => { root.unmount(); }); box.remove(); setCatalogSnapshot({}); });

  it('marks what the street does not have and offers it through a Fixer of this campaign', async () => {
    expect(box.textContent).toContain('Street Market');
    expect(row('Lamp').textContent).toContain('CART');
    expect(row('Drone Kit').textContent).toContain('Not for sale');
    expect(row('Drone Kit').innerHTML).toContain(MARKET_ERRORS.STREET);
    const select = box.querySelector('select')!;
    expect([...select.options].map((o) => o.textContent)).toEqual(['Nobody', '[EXAMPLE] Rook (Operator 4)']);
    await act(async () => { select.value = 'Rook'; select.dispatchEvent(new Event('change', { bubbles: true })); });
    expect(row('Star Map').innerHTML).toContain(MARKET_ERRORS.FIXER);
    await click([...row('Drone Kit').querySelectorAll('button')].at(-1)!);
    const before = useCharacterChanges.getState().version;
    await click(buy());
    expect(post).toHaveBeenCalledWith('/api/inventory/c1/checkout', { items: [{ itemKey: 'gear:drone kit', quantity: 1 }], source: 'street', npc_id: 'Rook' });
    expect(useCharacterChanges.getState().version).toBeGreaterThan(before); // carried gear can add to rolls (#608)
  });

  it('a Fixer who became something else has their own contacts, and their rank as it is now (#503)', async () => {
    const gains = (n: number) => Array.from({ length: n }, () => ({}));
    const is = (rank: number) => act(async () => { root.render(createElement(MarketPage, { character: { role: 'Solo', role_ability_rank: 4, role_ranks: [{ role: 'Fixer', gains: gains(rank) }, { role: 'Solo', gains: gains(4) }] } as never, characterId: 'c1', campaignId: 'k1' })); });
    await is(4);
    expect(box.querySelector('select')!.options[0].textContent).toBe('Your own contacts');
    expect([row('Drone Kit'), row('Star Map')].map((r) => r.textContent!.includes('Not for sale'))).toEqual([false, true]);
    await is(9);
    expect(row('Star Map').textContent).not.toContain('Not for sale');
  });

  it('shows only the ammunition that fits an owned weapon (#597)', async () => {
    const gun = (name: string, more: object) => ({ name, type: 'ranged', damage: '2d6', rof: 1, magazine: 4, cost: 50, skill: 'Shoulder Arms', hands: 2, concealable: false, availability: 'costly', description: '[EXAMPLE]', ...more });
    const ammo = (name: string, types: string[]) => ({ name, cost: 10, cost_unit: 'per_10_units', availability: 'cheap', compatible_ammo_types: types, effect: '[EXAMPLE]' });
    const own = (id: string, name: string, key = `weapons:${name.toLowerCase()}`) => ({ id, character_id: 'c1', item_key: key, item_name: name, item_category: 'weapons', item_data: '{}', quantity: 1, equipped: 0, slot: null, purchase_price: 1, acquired_at: '' });
    const lines = () => [...box.querySelectorAll('div.grid.cursor-pointer')].map((e) => /^(.*?)\d+eb/.exec(e.textContent!)![1]);
    setCatalogSnapshot({
      weapons: [gun('Long Gun', { ammo_type: 'rifle' }), gun('Pump Gun', { ammo_type: 'slug', alt_fire: { shotgun_shell: true } }), gun('Tosser', { ammo_type: 'grenade', description: '[EXAMPLE] It can only load Non-Basic Grenades.' }), gun('Old Gun', { magazine: undefined, ammo_type: 'rifle' })],
      cyberware: [{ name: 'Gun Arm', type: 'cyberlimbs', cost: 500, availability: 'expensive', install: 'clinic', humanity_loss: '2d6', description: '[EXAMPLE] An arm. A Long Gun with only a single round in the clip.' }],
      ammunition: [ammo('Basic Ammunition', ['bullet', 'slug', 'shell', 'grenade']), ammo('Biting Ammunition', ['bullet', 'grenade'])],
    } as never);
    await act(async () => {
      useCatalogStore.setState({ snapshotVersion: 'v2' } as never);
      useInventoryStore.setState({ items: [] });
    });
    await click([...box.querySelectorAll('button')].find((b) => b.textContent!.startsWith('AMMO'))!);
    expect(lines()).toHaveLength(12);
    expect(box.querySelector('[aria-labelledby="ammo-for"]')).toBeNull();
    await act(async () => { useInventoryStore.setState({ items: [own('1', 'Long Gun'), own('2', 'Long Gun'), own('3', 'Pump Gun'), own('4', 'Tosser'), own('5', 'Old Gun'), own('6', 'Long Gun', 'unpriced:weapons:Long Gun')] as never }); });
    await pickOption(box, 'ammo-for', 'Long Gun');
    expect(lines()).toEqual(['Basic Ammunitionrifle', 'Biting Ammunitionrifle']);
    await pickOption(box, 'ammo-for', 'Pump Gun');
    expect(lines()).toEqual(['Basic Ammunitionslug', 'Basic Ammunitionshell']);
    await pickOption(box, 'ammo-for', 'Tosser');
    expect(lines()).toEqual(['Biting Ammunitiongrenade']);
    await act(async () => { useInventoryStore.setState({ items: [{ ...own('1', 'Gun Arm', 'cyberware:gun arm'), item_category: 'cyberware' }] as never }); });
    expect(lines()).toHaveLength(12); // the chosen weapon is gone
    await pickOption(box, 'ammo-for', 'Gun Arm'); // a gun built into an implant
    expect(lines()).toEqual(['Basic Ammunitionrifle', 'Biting Ammunitionrifle']);
  });

  it('vehicles: what they can do, and a craft with its rooms (#587)', async () => {
    const ship = (name: string, more: object) => ({ ...thing(name, 30, 'everyday'), category: 'Ship', ...more });
    setCatalogSnapshot({ vehicles: [ship('Scrap Bike', { sdp: 12, seats: 2, combat_move: 20, narrative_mph: 50, narrative_kph: 80 }), ship('Raft House', { per_room: true, min_rooms: 2, seats: 3 }), ship('Old House', { per_room: true })] } as never);
    await act(async () => { useCatalogStore.setState({ snapshotVersion: 'v3' } as never); });
    await click([...box.querySelectorAll('button')].find((b) => b.textContent!.startsWith('VEHICLES'))!);
    expect(row('Scrap Bike').textContent).toContain('1230eb');
    await click(row('Scrap Bike'));
    for (const text of ['Seats: 2', 'MOVE in combat: 20', 'Speed: 50 MPH / 80 KPH']) expect(box.textContent).toContain(text);
    expect(row('Old House').textContent).toContain('Not for sale');
    expect(row('Old House').innerHTML).toContain(VEHICLE_ERRORS.NO_MINIMUM);
    expect(row('Raft House').textContent).toContain('60ebfor 2 rooms');
    await click([...row('Raft House').querySelectorAll('button')].at(-1)!);
    const rooms = (which: string) => box.querySelector<HTMLButtonElement>(`button[aria-label="Raft House: one room ${which}"]`)!;
    expect(rooms('less').disabled).toBe(true);
    await click(rooms('more'));
    expect(buy().textContent).toBe('Buy (90eb)');
    await click([...row('Raft House').querySelectorAll('button')].at(-1)!); // a second one of the same
    expect(buy().textContent).toBe('Buy (180eb)');
    await click(buy());
    expect(post).toHaveBeenCalledWith('/api/inventory/c1/checkout', { items: [{ itemKey: 'vehicles:raft house', quantity: 2, rooms: 3 }], source: 'street' });
  });

  it('more rooms can take a craft beyond what the street has (#587)', async () => {
    const store = useCartStore.getState();
    await act(async () => { store.addItem({ itemKey: 'vehicles:raft', name: 'Raft', cost: 480, category: 'vehicles', availability: 'premium', craft: { row: { name: 'Raft', cost: 240, availability: 'premium', per_room: true, min_rooms: 2 }, rooms: 2 } }); });
    expect(box.textContent).not.toContain('Not to be had right now');
    await act(async () => { store.updateRooms('vehicles:raft', 3); });
    expect(box.textContent).toContain('Not to be had right now');
    await act(async () => { store.updateRooms('vehicles:raft', 1); store.updateRooms('vehicles:raft', 51); });
    expect(useCartStore.getState().items[0]).toMatchObject({ cost: 720, craft: { rooms: 3 } });
  });

  it('an open Night Market shows its shelves and sells only what is on them (#620)', async () => {
    const place = (name: string) => [...box.querySelectorAll('[aria-label="Where to buy"] button')].find((b) => b.textContent === name)!;
    await click(place('Night Market'));
    expect(box.textContent).toContain('No Night Market tonight.');
    expect(box.querySelectorAll('div.grid.cursor-pointer')).toHaveLength(0);
    const entry = (roll: number, text: string, items: object[]) => ({ roll, text, items });
    market = { id: 'm1', opened_at: '', host: '[EXAMPLE] Rook', place: '[EXAMPLE] Old pier', hours_left: 1, shelves: [{ goods: '[EXAMPLE] Tools', note: '[EXAMPLE] Rusty.', roll: 3, count: 2, entries: [entry(7, 'Star Map 9eb', [{ key: 'gear:star map', name: 'Star Map' }]), entry(80, 'Old Soup', [])] }] };
    await act(async () => { nightMarketChanged(); });
    // Whoever waits for one is there when it opens
    const shelf = box.querySelector('section[aria-label="[EXAMPLE] Tools"]')!;
    expect(shelf.textContent).toContain('[EXAMPLE] Rusty.');
    expect(box.textContent).toContain('[EXAMPLE] Old pier. Run by [EXAMPLE] Rook. Packs up in 1 hour,');
    expect(shelf.textContent).toContain('Not in the catalog: ask the GM');
    expect(shelf.textContent).toContain('Star Map 1,000eb'); // the catalog's price, not the printed one
    expect([...box.querySelectorAll('div.grid.cursor-pointer')].map((e) => e.textContent!.slice(0, 8))).toEqual(['Star Map']);
    await click([...row('Star Map').querySelectorAll('button')].at(-1)!);
    await click(buy());
    expect(post).toHaveBeenCalledWith('/api/inventory/c1/checkout', { items: [{ itemKey: 'gear:star map', quantity: 1 }], source: 'night_market' });
    await act(async () => { useCartStore.getState().addItem({ itemKey: 'gear:lamp', name: 'Lamp', cost: 20, category: 'gear' }); });
    expect(buy().disabled).toBe(true);
    // Another market is another place to go to
    market = { ...(market as object), id: 'm2' };
    await act(async () => { nightMarketChanged(); });
    expect(box.querySelector('section[aria-label="[EXAMPLE] Tools"]')).toBeNull();
    // A restored snapshot has the market of that moment
    market = null;
    await act(async () => { await readAgain('k1', 's1'); });
    expect(place('Street Market').getAttribute('aria-pressed')).toBe('true');
    expect(row('Star Map').textContent).toContain('Not for sale');
    expect(buy().disabled).toBe(false);
  });

  it('weapons have a line per quality, and the cart sends it (#607)', async () => {
    await act(async () => { setCatalogSnapshot({ economy: SYN_ECONOMY, weapons: [{ name: 'Baton', type: 'melee', damage: '1d6', rof: 2, cost: 40, skill: 'Melee Weapon', concealable: true, availability: 'everyday', description: '[EXAMPLE]' }] } as never); useCatalogStore.setState({ snapshotVersion: 'v2' } as never); });
    expect(row('Baton (Poor Quality)').textContent).toContain('15');
    expect(row('Baton (Excellent Quality)').textContent).toContain('90');
    await click([...row('Baton (Excellent Quality)').querySelectorAll('button')].find((b) => b.textContent!.includes('CART'))!);
    await click(buy());
    expect(post).toHaveBeenLastCalledWith('/api/inventory/c1/checkout', expect.objectContaining({ items: [{ itemKey: 'weapons:baton', quantity: 1, quality: 'excellent' }] }));
  });

  it('a trade asks for the quality of the line, and owned weapons count by theirs (#607)', async () => {
    const baton = { name: 'Baton', type: 'melee', damage: '1d6', rof: 2, cost: 40, skill: 'Melee Weapon', concealable: true, availability: 'everyday', description: '[EXAMPLE]' };
    await act(async () => { setCatalogSnapshot({ economy: SYN_ECONOMY, weapons: [baton] } as never); useCatalogStore.setState({ snapshotVersion: 'v3' } as never); });
    const owned = { id: 'w1', character_id: 'c1', item_key: 'weapons:baton', item_name: 'Baton', item_category: 'weapons', item_data: JSON.stringify({ ...baton, quality: 'poor' }), quantity: 1, purchase_price: 15, acquired_at: '', equipped: 0, slot: null };
    get.mockImplementation(async (url: string) => (url.includes('/night-market/') ? { market } : url.endsWith('/items') ? { items: [owned] } : url.endsWith('/balance') ? { balance: 9 } : { wishlist: [], transactions: [] }));
    await act(async () => { await useInventoryStore.getState().fetchInventory('c1'); });
    market = { id: 'm1', opened_at: '', host: '[EXAMPLE] Rook', place: 'Pier', hours_left: 1, shelves: [{ goods: 'T', note: '', roll: 3, count: 1, entries: [{ roll: 7, text: 'Baton', items: [{ key: 'weapons:baton', name: 'Baton' }] }] }] };
    await act(async () => { nightMarketChanged(); });
    await click([...box.querySelectorAll('[aria-label="Where to buy"] button')][1]);
    await click(row('Baton (Excellent Quality)'));
    const button = (text: string) => [...document.querySelectorAll('button')].find((b) => b.textContent === text)!;
    await click(button('Offer trade…'));
    const dialog = document.querySelector('[role="dialog"]')!;
    expect(dialog.textContent).toContain('Worth 90 eb.');
    await click([...dialog.querySelectorAll('label')].find((l) => l.textContent!.startsWith('Baton (Poor Quality)'))!.querySelector('[role="checkbox"]')!);
    expect(dialog.textContent).toContain('Offered: 15 eb, for 90 eb');
    post.mockResolvedValueOnce({ trade: { id: 'x', give: [], offered: [], want: {}, decision: 'decline', line: '[EXAMPLE] No.' } });
    await click(button('Offer trade'));
    expect(post).toHaveBeenLastCalledWith('/api/game/night-market/k1/trade', { give: [{ inventoryId: 'w1', quantity: 1 }], want: { key: 'weapons:baton', quality: 'excellent' } });
  });

  it('gear is offered in trade for what is on the shelves; a counter-offer is taken or left (#122)', async () => {
    const lamp = { id: 'i1', character_id: 'c1', item_key: 'gear:lamp', item_name: 'Lamp', item_category: 'gear', item_data: '{}', quantity: 3, purchase_price: null, acquired_at: '', equipped: 0, slot: null };
    get.mockImplementation(async (url: string) => (url.includes('/night-market/') ? { market } : url.endsWith('/items') ? { items: [lamp, { ...lamp, id: 'i2', item_name: 'Charm', item_key: 'unpriced:gear:charm', quantity: 1 }] } : url.endsWith('/balance') ? { balance: 9 } : { wishlist: [], transactions: [{ id: 't', type: 'barter', amount: 0, balance_after: 9, description: 'Traded', created_at: '' }] }));
    await act(async () => { await useInventoryStore.getState().fetchInventory('c1'); });
    await click(row('Lamp'));
    const button = (text: string) => [...document.querySelectorAll('button')].find((b) => b.textContent === text)!;
    expect(button('Offer trade…')).toBeUndefined(); // not on the street
    market = { id: 'm1', opened_at: '', host: '[EXAMPLE] Rook', place: 'Pier', hours_left: 1, shelves: [{ goods: 'T', note: '', roll: 3, count: 1, entries: [{ roll: 7, text: 'Star Map', items: [{ key: 'gear:star map', name: 'Star Map' }] }] }] };
    await act(async () => { nightMarketChanged(); });
    await click([...box.querySelectorAll('[aria-label="Where to buy"] button')][1]);
    await click(row('Star Map'));
    await click(button('Offer trade…'));
    const dialog = () => document.querySelector('[role="dialog"]')!;
    expect(dialog().textContent).toContain('Worth 1,000 eb.');
    expect(button('Offer trade').disabled).toBe(true);
    const box2 = (name: string) => [...dialog().querySelectorAll('label')].find((l) => l.textContent!.startsWith(name))!.querySelector('[role="checkbox"]')!;
    await click(box2('3× Lamp'));
    const count = dialog().querySelector('input[inputmode="numeric"]') as HTMLInputElement;
    const type = async (v: string) => { await act(async () => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(count, v); count.dispatchEvent(new Event('input', { bubbles: true })); }); };
    await type('4');
    expect(button('Offer trade').disabled).toBe(true);
    await type('2');
    expect(dialog().textContent).toContain('Offered: 40 eb, for 1,000 eb');
    await click(box2('Charm'));
    expect(dialog().textContent).toContain('and what the host makes of the rest');
    const trade = { id: 'x1', give: [], offered: ['2× Lamp', 'Charm'], want: {}, decision: 'counter', line: '[EXAMPLE] A lamp for you.', goods: [{ key: 'gear:lamp', name: 'Lamp' }] };
    post.mockResolvedValueOnce({ trade });
    await click(button('Offer trade'));
    expect(post).toHaveBeenLastCalledWith('/api/game/night-market/k1/trade', { give: [{ inventoryId: 'i1', quantity: 2 }, { inventoryId: 'i2', quantity: 1 }], want: { key: 'gear:star map' } });
    expect(dialog().textContent).toContain('[EXAMPLE] A lamp for you.');
    expect(dialog().textContent).toContain('Would give: Lamp (20 eb)');
    expect(dialog().textContent).toContain('You give: 2× Lamp, Charm');
    post.mockRejectedValueOnce(new Error('[EXAMPLE] gone'));
    await click(button('Take it'));
    expect(dialog().querySelector('[role="alert"]')!.textContent).toBe('[EXAMPLE] gone');
    post.mockResolvedValueOnce({ trade: { ...trade, done: true }, text: 'Lamp for Lamp' });
    await click(button('Take it'));
    expect(post).toHaveBeenLastCalledWith('/api/game/night-market/k1/trade/x1/take', {});
    expect(dialog().textContent).toContain('TradedLamp for Lamp');
    await click([...dialog().querySelectorAll('button')].find((b) => b.textContent === 'Close')!);
    expect(dialog()).toBeNull();
    // A dialog of one market does not come back in the next
    await click(button('Offer trade…'));
    expect(dialog()).not.toBeNull();
    market = { ...(market as object), id: 'm2' };
    await act(async () => { nightMarketChanged(); });
    await click([...box.querySelectorAll('[aria-label="Where to buy"] button')][1]);
    expect(dialog()).toBeNull();
  });

  it('a sheet of another campaign offers the Fixers of that one', async () => {
    await act(async () => { root.render(createElement(MarketPage, { character: { role: 'Solo' } as never, characterId: 'c2', campaignId: 'k2' })); });
    expect([...box.querySelector('select')!.options].map((o) => o.textContent)).toEqual(['Nobody', '[EXAMPLE] Mira (Operator 10)']);
  });

  it('a cart line that is out of reach holds the purchase back', async () => {
    act(() => { useCartStore.getState().addItem({ itemKey: 'gear:star map', name: 'Star Map', cost: 1000, category: 'gear', availability: 'very_expensive' }); });
    expect(buy().disabled).toBe(true);
    expect(box.textContent).toContain(`${MARKET_ERRORS.STREET}.`);
  });
});
