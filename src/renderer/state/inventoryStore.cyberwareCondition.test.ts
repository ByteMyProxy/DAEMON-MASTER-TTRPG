// Issue #293 (plan: .omc/02_plans/issue-293.md, Phase 4). inventoryStore actions for destroyed / medical-grade,
// with apiClient mocked as in inventoryStore.humanity.test.ts. CHAR = '11111111-1111-4111-8111-111111111111',
// INV = '22222222-2222-4222-8222-222222222222'.
import { beforeEach, describe, it, expect, vi } from 'vitest';

const post = vi.fn();
const get = vi.fn();
vi.mock('@/lib/api', () => ({ apiClient: { post: (...a: unknown[]) => post(...a), get: (...a: unknown[]) => get(...a) } }));

import { useInventoryStore, type InventoryItem } from './inventoryStore';

const CHAR = '11111111-1111-4111-8111-111111111111';
const INV = '22222222-2222-4222-8222-222222222222';

function stubFetchInventory(balance: number) {
  get.mockImplementation((url: string) => {
    if (url.endsWith('/balance')) return Promise.resolve({ balance });
    if (url.endsWith('/items')) return Promise.resolve({ items: [] });
    return Promise.resolve({ wishlist: [] });
  });
}

describe('inventoryStore cyberware condition actions (#293)', () => {
  beforeEach(() => {
    post.mockReset();
    get.mockReset();
    vi.spyOn(console, 'error').mockImplementation(() => {});
    useInventoryStore.setState({ balance: null, items: [] });
  });

  it('destroyCyberware posts {} to destroy and refetches inventory', async () => {
    // post called with ('/api/inventory/CHAR/cyberware/INV/destroy', {}); then get '/api/inventory/CHAR/items' and '/balance'
    const answer = { item: { id: INV }, changed: true };
    post.mockResolvedValueOnce(answer);
    stubFetchInventory(1000);
    await expect(useInventoryStore.getState().destroyCyberware(CHAR, INV)).resolves.toEqual(answer);
    expect(post).toHaveBeenCalledWith(`/api/inventory/${CHAR}/cyberware/${INV}/destroy`, {});
    expect(get).toHaveBeenCalledWith(`/api/inventory/${CHAR}/items`);
    expect(get).toHaveBeenCalledWith(`/api/inventory/${CHAR}/balance`);
  });

  it('replaceWithMedicalGrade posts {} to medical-grade and refetches items and balance', async () => {
    // post ('/api/inventory/CHAR/cyberware/INV/medical-grade', {}); after: store balance 950 from the refetched '/balance'
    const answer = { item: { id: INV }, uninstalled: [], cost: 50, balance: 950 };
    post.mockResolvedValueOnce(answer);
    stubFetchInventory(950);
    await expect(useInventoryStore.getState().replaceWithMedicalGrade(CHAR, INV)).resolves.toEqual(answer);
    expect(post).toHaveBeenCalledWith(`/api/inventory/${CHAR}/cyberware/${INV}/medical-grade`, {});
    expect(get).toHaveBeenCalledWith(`/api/inventory/${CHAR}/items`);
    expect(get).toHaveBeenCalledWith(`/api/inventory/${CHAR}/balance`);
    expect(useInventoryStore.getState().balance).toBe(950);
  });

  it('a failed action rethrows and leaves items unchanged', async () => {
    // post rejects Error('Insufficient funds') -> promise rejects with that message; items array identical (same reference)
    const items: InventoryItem[] = [];
    useInventoryStore.setState({ items });
    post.mockRejectedValueOnce(new Error('Insufficient funds'));
    await expect(useInventoryStore.getState().replaceWithMedicalGrade(CHAR, INV)).rejects.toThrow('Insufficient funds');
    expect(useInventoryStore.getState().items).toBe(items);
    expect(get).not.toHaveBeenCalled();
  });
});

it('#614: another character never shows the items or the money of the one before, also when the read fails', async () => {
  const OTHER = '33333333-3333-4333-8333-333333333333';
  vi.spyOn(console, 'error').mockImplementation(() => {});
  const old = { characterId: CHAR, balance: 7, items: [{ id: INV }] as unknown as InventoryItem[], wishlist: [{ id: 'w' }] as never, transactions: [{ id: 't' }] as never };
  const shown = () => { const { characterId, balance, items, wishlist, transactions } = useInventoryStore.getState(); return { characterId, balance, items, wishlist, transactions }; };
  get.mockReset();
  get.mockRejectedValue(new Error('[EXAMPLE] down'));
  useInventoryStore.setState(old);
  await useInventoryStore.getState().fetchInventory(CHAR); // the same one keeps what is on screen
  expect(shown()).toEqual(old);
  await useInventoryStore.getState().fetchInventory(OTHER);
  expect(shown()).toEqual({ characterId: OTHER, balance: null, items: [], wishlist: [], transactions: [] });
});
