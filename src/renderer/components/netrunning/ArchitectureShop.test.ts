// @vitest-environment jsdom
// #585: the shop window. Invented [EXAMPLE] prices only.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

vi.mock('@/lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/api')>();
  return { ...actual, apiClient: { get: vi.fn(), post: vi.fn(), patch: vi.fn(), put: vi.fn(), delete: vi.fn() } };
});

import { createElement, act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { ApiError, apiClient } from '@/lib/api';
import { useCatalogStore } from '@/state/catalogStore';
import { useCampaignStore } from '@/state/campaignStore';
import { characterChanged } from '@/lib/campaignCharacter';
import { useNetrunningStore } from '@/state/netrunningStore';
import { setCatalogSnapshot } from '@shared/data/GameDataLoader';
import { SYNTHETIC_CORE, SYN_ICE, SYN_NET_ARCHITECTURE } from '@shared/data/__fixtures__/syntheticCatalog';
import { SHOP_ERRORS } from '@shared/netrunning/architecturePrice';
import { ArchitectureGeneratorWindow } from './ArchitectureGeneratorWindow';
import { ArchitectureShop } from './ArchitectureShop';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const CAMP = '11111111-1111-4111-8111-111111111111';
const CHAR = '22222222-2222-4222-8222-222222222222';
const get = apiClient.get as unknown as ReturnType<typeof vi.fn>;
const post = apiClient.post as unknown as ReturnType<typeof vi.fn>;
const del = apiClient.delete as unknown as ReturnType<typeof vi.fn>;

let container: HTMLElement;
let root: Root;
let balance: number;
let ids: { campaign_character_id: string | null; source_character_id: string | null };
const owner = () => ({ character: { name: '[EXAMPLE] V', gear: [] }, ...ids });
const onBought = vi.fn();
const show = async (characterId: string | null = CHAR) => { await act(async () => { root.render(createElement(ArchitectureShop, { campaignId: CAMP, characterId, onBought })); }); };
const by = <T extends HTMLElement>(label: string) => container.querySelector<T>(`[aria-label="${label}"]`)!;
const set = async (label: string, value: string) => {
  const el = by<HTMLInputElement | HTMLSelectElement>(label);
  await act(async () => {
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), 'value')!.set!.call(el, value);
    el.dispatchEvent(new Event(el.tagName === 'SELECT' ? 'change' : 'input', { bubbles: true }));
  });
};
const button = (text: string) => [...container.querySelectorAll('button')].find((b) => b.textContent!.trim().startsWith(text)) as HTMLButtonElement;
const click = async (el: HTMLElement) => { await act(async () => { el.click(); }); };
const note = () => container.querySelector('[role=note]')?.textContent;

beforeEach(() => {
  vi.clearAllMocks();
  balance = 9000;
  ids = { campaign_character_id: CHAR, source_character_id: null };
  get.mockImplementation(async (url: string) => (url === `/api/game/character/${CAMP}` ? owner() : url.endsWith('/balance') ? { balance } : url.startsWith('/api/inventory/') ? { items: [] } : { architectures: [] }));
  setCatalogSnapshot(SYNTHETIC_CORE as never);
  useCatalogStore.setState({ status: 'ready', snapshotVersion: 'test' } as never);
  useCampaignStore.setState({ activeCampaign: { id: CAMP } } as never);
  useNetrunningStore.setState({ architectureList: [], loading: false, error: null, state: null } as never);
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});
afterEach(() => {
  act(() => { root.unmount(); });
  container.remove();
  setCatalogSnapshot({});
});

describe('the shop', () => {
  it('starts with the smallest one on sale, prices every change and sends exactly what it shows', async () => {
    await show();
    expect(button('Buy for').textContent).toBe('Buy for 140eb');
    await set('Floor 1 type', 'control_node');
    await set('Floor 1 Defense', '[EXAMPLE] Walker');
    await set('Floor 1 name', 'Lights');
    await set('Floor 2 type', 'ice');
    await click(button('+ Black ICE'));
    await click(button('+ Floor'));
    await set('Floor 3 type', 'password');
    await set('Floor 3 DV', '9');
    await set('Name of the new Architecture', 'My Home');
    const total = 3 * 70 + 20 + 220 + 4 * Object.values(SYN_ICE)[0].cost + 40;
    expect(container.querySelector('[data-testid=shop-quote]')!.textContent).toContain(`Total (portable server)${total.toLocaleString('en-US')}eb`);
    expect(note()).toBeUndefined();
    balance = 9000 - total;
    post.mockResolvedValue({ balance });
    await click(button('Buy for'));
    expect(post.mock.calls).toEqual([[`/api/netrunning/buy-architecture/${CAMP}`, {
      name: 'My_Home', total,
      floors: [
        { type: 'control_node', dv: 5, name: 'Lights', defense: { name: '[EXAMPLE] Walker' } },
        { type: 'ice', names: [Object.values(SYN_ICE)[0].name, Object.values(SYN_ICE)[0].name] }, { type: 'password', dv: 9 },
      ],
    }]]);
    expect(onBought).toHaveBeenCalledWith('My_Home');
    expect(container.querySelector('[data-testid=shop-balance]')!.textContent).toBe(`${balance.toLocaleString('en-US')}eb`);
    expect(container.querySelectorAll('[data-testid^=shop-floor-]')).toHaveLength(2);
  });

  it('chosen weapons are all or none', async () => {
    await show();
    await set('Name of the new Architecture', 'x');
    await set('Floor 1 type', 'control_node');
    await set('Floor 1 Defense', '[EXAMPLE] Walker');
    const boxes = () => [...container.querySelectorAll<HTMLInputElement>('input[type=checkbox]')];
    expect(boxes()).toHaveLength(3);
    await click(boxes()[0]);
    expect(note()).toBe(SHOP_ERRORS.WEAPONS);
    await click(boxes()[1]);
    expect(note()).toBeUndefined();
    await click(boxes()[0]);
    await click(boxes()[1]);
    expect(note()).toBeUndefined();
  });

  it.each<[string, () => Promise<void>, string]>([
    ['no name', async () => {}, 'Give it a name of letters, digits, spaces, - and _'],
    ['a name that is taken', async () => { useNetrunningStore.setState({ architectureList: [{ name: 'x', dive_count: 0 }] } as never); await set('Name of the new Architecture', 'x'); }, SHOP_ERRORS.NAME_TAKEN],
    ['too many Control Nodes', async () => { await set('Floor 1 type', 'control_node'); await set('Floor 2 type', 'control_node'); }, SHOP_ERRORS.CONTROL_NODES],
  ])('%s: Buy is off with the reason', async (_name, then, text) => {
    await show();
    await act(then);
    expect(button('Buy').disabled).toBe(true);
    expect(note()).toBe(text);
  });

  it('too little money, or no character with an inventory', async () => {
    balance = 139;
    await show();
    await set('Name of the new Architecture', 'x');
    expect(note()).toBe('Not enough eurobucks');
    await show(null);
    expect(note()).toBe(SHOP_ERRORS.NO_CHARACTER);
  });

  it('money that came in elsewhere counts as soon as the player is back at the shop; exactly enough is enough', async () => {
    balance = 139;
    await show();
    await set('Name of the new Architecture', 'x');
    balance = 140;
    await act(async () => { container.querySelector('[data-testid=shop]')!.dispatchEvent(new MouseEvent('pointerover', { bubbles: true })); });
    expect(note()).toBeUndefined();
    expect(button('Buy for').disabled).toBe(false);
  });

  it('a floor name of spaces or markup only is not sent', async () => {
    await show();
    await set('Name of the new Architecture', 'x');
    await set('Floor 1 type', 'control_node');
    await set('Floor 1 name', ' ');
    await set('Floor 2 type', 'file');
    await set('Floor 2 name', '<>');
    post.mockResolvedValue({ balance });
    await click(button('Buy for'));
    expect(post.mock.calls[0][1].floors).toEqual([{ type: 'control_node', dv: 5 }, { type: 'file', dv: 5 }]);
  });

  it('a refusal shows a known text only, and keeps the design', async () => {
    await show();
    await set('Name of the new Architecture', 'x');
    post.mockRejectedValueOnce(new ApiError(409, SHOP_ERRORS.PRICE_CHANGED));
    await click(button('Buy for'));
    expect(container.querySelector('[role=alert]')!.textContent).toBe(SHOP_ERRORS.PRICE_CHANGED);
    post.mockRejectedValueOnce(new ApiError(500, 'secret detail'));
    await click(button('Buy for'));
    expect(container.querySelector('[role=alert]')!.textContent).toBe('The purchase failed');
    expect(onBought).not.toHaveBeenCalled();
    expect(by<HTMLInputElement>('Name of the new Architecture').value).toBe('x');
  });

  it('without the price tables it says so', async () => {
    setCatalogSnapshot({ ...SYNTHETIC_CORE, 'net-architecture': SYN_NET_ARCHITECTURE.filter((r) => r.kind !== 'price-defense') } as never);
    await show();
    expect(container.textContent).toContain('NET Architecture prices');
    expect(button('Buy')).toBeUndefined();
  });
});

describe('the list in the Architecture window', () => {
  it('marks what is the own one, and deletes it only at the second click', async () => {
    const own = [{ name: 'home', dive_count: 0, owned: true, portable: true }, { name: 'office', dive_count: 0 }];
    get.mockImplementation(async (url: string) => (url === `/api/game/character/${CAMP}` ? owner() : url.startsWith('/api/inventory/') ? { items: [], balance } : { architectures: own }));
    del.mockResolvedValue({});
    await act(async () => { root.render(createElement(ArchitectureGeneratorWindow)); });
    expect(container.querySelector('[title="Select home"]')!.textContent).toContain('yours, portable');
    const x = (name: string) => container.querySelector(`[title="Select ${name}"]`)!.nextElementSibling as HTMLButtonElement;
    await click(x('home'));
    expect(del).not.toHaveBeenCalled();
    expect(x('home').textContent).toContain('Delete yours?');
    await click(x('home'));
    expect(del.mock.calls).toEqual([[`/api/netrunning/architectures/${CAMP}/home`]]);
    await click(x('office'));
    expect(del).toHaveBeenCalledTimes(2);
    await click(button('▸ Buy your own'));
    expect(button('Buy for')).toBeDefined();
    await set('Name of the new Architecture', 'x');
    expect(button('Buy for').disabled).toBe(false);
    const reads = () => get.mock.calls.filter(([url]) => (url as string).endsWith(`${CHAR}/balance`)).length;
    const lists = () => get.mock.calls.filter(([url]) => (url as string).includes('architectures')).length;
    const before = [reads(), lists()];
    post.mockResolvedValue({ balance });
    await click(button('Buy for'));
    expect(reads()).toBe(before[0] + 2); // the shop's own balance and the shared one
    expect(lists()).toBe(before[1] + 1);
    ids = { campaign_character_id: null, source_character_id: CHAR };
    await act(async () => { await characterChanged(CAMP); });
    expect(container.textContent).toContain(SHOP_ERRORS.NO_CHARACTER);
  });
});
