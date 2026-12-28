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
import { nightMarketChanged } from '@/lib/nightMarket';
import { setCatalogSnapshot } from '@shared/data/GameDataLoader';
import { SYN_ECONOMY } from '@shared/data/__fixtures__/syntheticCatalog';
import { MARKET_ERRORS } from '@shared/rules/market';
import { useCatalogStore } from '@/state/catalogStore';
import { useCartStore } from '@/state/cartStore';
import { useCampaignStore } from '@/state/campaignStore';
import { useNpcStore } from '@/state/npcStore';
import { useSessionStore } from '@/state/sessionStore';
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
    await click(buy());
    expect(post).toHaveBeenCalledWith('/api/inventory/c1/checkout', { items: [{ itemKey: 'gear:drone kit', quantity: 1 }], source: 'street', npc_id: 'Rook' });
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
    await act(async () => { await useSessionStore.getState().restoreSnapshot('s1', 'k1'); });
    expect(place('Street Market').getAttribute('aria-pressed')).toBe('true');
    expect(row('Star Map').textContent).toContain('Not for sale');
    expect(buy().disabled).toBe(false);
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
