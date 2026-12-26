// Issue #292 Phase 4: inventoryStore Humanity Loss actions (hl-roll, install with choice, therapy).
import { beforeEach, describe, it, expect, vi } from 'vitest';

const post = vi.fn();
const get = vi.fn();
vi.mock('@/lib/api', () => ({ apiClient: { post: (...a: unknown[]) => post(...a), get: (...a: unknown[]) => get(...a) } }));

import { useInventoryStore } from './inventoryStore';

const CHAR = '11111111-1111-4111-8111-111111111111';
const INV = '22222222-2222-4222-8222-222222222222';

function stubFetchInventory(balance: number) {
  get.mockImplementation((url: string) => {
    if (url.endsWith('/balance')) return Promise.resolve({ balance });
    if (url.endsWith('/items')) return Promise.resolve({ items: [] });
    return Promise.resolve({ wishlist: [] });
  });
}

describe('inventoryStore Humanity Loss actions (#292)', () => {
  beforeEach(() => {
    post.mockReset();
    get.mockReset();
    vi.spyOn(console, 'error').mockImplementation(() => {});
    useInventoryStore.setState({ balance: null, items: [] });
  });

  it('hlRoll posts the side to hl-roll and returns the server answer unchanged', async () => {
    const answer = { needs_choice: true, expr: '2d6', average: 7, dice: [3, 4], total: 7, expires_at: 'x' };
    post.mockResolvedValueOnce(answer);
    await expect(useInventoryStore.getState().hlRoll(CHAR, INV, 'left')).resolves.toEqual(answer);
    expect(post).toHaveBeenCalledWith(`/api/inventory/${CHAR}/cyberware/${INV}/hl-roll`, { side: 'left' });
  });

  it('installCyberware sends the side only, refetches the inventory and returns the answer, a failed surgery included (#558)', async () => {
    const humanity = { choice: 'roll', total: 7, humanity_before: 40, humanity_after: 33 };
    const answer = { installed: { id: INV }, humanity, surgery: null, hours: 4 };
    post.mockResolvedValueOnce(answer);
    stubFetchInventory(1234);
    await expect(useInventoryStore.getState().installCyberware(CHAR, INV)).resolves.toEqual(answer);
    expect(post).toHaveBeenCalledWith(`/api/inventory/${CHAR}/cyberware/${INV}/install`, {});
    expect(get).toHaveBeenCalledWith(`/api/inventory/${CHAR}/items`);
    expect(useInventoryStore.getState().balance).toBe(1234);
  });

  it('#558: the surgeon goes along', async () => {
    const answer = { installed: null, humanity: null, surgery: { method: 'medtech', success: false }, hours: 2 };
    post.mockResolvedValueOnce(answer);
    stubFetchInventory(0);
    await expect(useInventoryStore.getState().installCyberware(CHAR, INV, 'left', undefined, { method: 'medtech', tech: 5, skill_level: 4 })).resolves.toEqual(answer);
    expect(post).toHaveBeenCalledWith(`/api/inventory/${CHAR}/cyberware/${INV}/install`, { side: 'left', method: 'medtech', tech: 5, skill_level: 4 });
    expect(get).toHaveBeenCalledWith(`/api/inventory/${CHAR}/items`);
  });

  it('installCyberware rethrows the server error and does not refetch', async () => {
    const err = new Error('Humanity Loss changed, roll again');
    post.mockRejectedValueOnce(err);
    await expect(useInventoryStore.getState().installCyberware(CHAR, INV, 'right')).rejects.toBe(err);
    expect(post).toHaveBeenCalledWith(`/api/inventory/${CHAR}/cyberware/${INV}/install`, { side: 'right' });
    expect(get).not.toHaveBeenCalled();
  });

  it('#477: installCyberware sends host only when it is given', async () => {
    post.mockResolvedValue({ installed: { id: INV }, humanity: {} });
    stubFetchInventory(0);
    await useInventoryStore.getState().installCyberware(CHAR, INV, 'left', 'Cyberleg');
    expect(post).toHaveBeenLastCalledWith(`/api/inventory/${CHAR}/cyberware/${INV}/install`, { side: 'left', host: 'Cyberleg' });
    await useInventoryStore.getState().installCyberware(CHAR, INV, 'left');
    const body = post.mock.calls[post.mock.calls.length - 1][1] as Record<string, unknown>;
    expect(body).toEqual({ side: 'left' });
    expect(Object.prototype.hasOwnProperty.call(body, 'host')).toBe(false);
  });

  it('#477: hlRoll sends host only when it is given', async () => {
    post.mockResolvedValue({ needs_choice: false, average: 0 });
    await useInventoryStore.getState().hlRoll(CHAR, INV, 'left', 'Cyberarm');
    expect(post).toHaveBeenLastCalledWith(`/api/inventory/${CHAR}/cyberware/${INV}/hl-roll`, { side: 'left', host: 'Cyberarm' });
    await useInventoryStore.getState().hlRoll(CHAR, INV);
    expect(post).toHaveBeenLastCalledWith(`/api/inventory/${CHAR}/cyberware/${INV}/hl-roll`, {});
  });

  it('therapy posts the order, refetches and returns the result', async () => {
    const result = { kind: 'extreme', by: 'clinic', price: 930, balance: 500, check: null, success: true, hours: 168 };
    post.mockResolvedValueOnce(result);
    stubFetchInventory(500);
    await expect(useInventoryStore.getState().therapy(CHAR, { kind: 'extreme', by: 'clinic' })).resolves.toEqual(result);
    expect(post).toHaveBeenCalledWith(`/api/inventory/${CHAR}/humanity/therapy`, { kind: 'extreme', by: 'clinic' });
    expect(useInventoryStore.getState().balance).toBe(500);
  });

  it('therapy rethrows the server error', async () => {
    const err = new Error('Insufficient funds');
    post.mockRejectedValueOnce(err);
    await expect(useInventoryStore.getState().therapy(CHAR, { kind: 'standard', by: 'clinic' })).rejects.toBe(err);
    expect(get).not.toHaveBeenCalled();
  });
});
