// #254 Phase 3. apiClient mocked at the HTTP boundary. Expected values from the plan (allowlisted word, malformed -> null).
import { describe, it, expect, vi, beforeEach } from 'vitest';

const { get } = vi.hoisted(() => ({ get: vi.fn() }));

vi.mock('@/lib/api', () => ({
  apiClient: { get, post: vi.fn(), put: vi.fn(), patch: vi.fn(), delete: vi.fn() },
  resolvedBaseUrl: '',
  getAuthHeaders: () => ({}),
}));

async function fresh() {
  vi.resetModules();
  return (await import('./onboardingStore')).useOnboardingStore;
}

beforeEach(() => {
  get.mockReset();
});

describe('onboardingStore.fetchSignal (#254)', () => {
  it('valid body is stored', async () => {
    const store = await fresh();
    get.mockResolvedValueOnce({ core_rulebook: 'loaded' });
    await store.getState().fetchSignal();
    expect(store.getState().signal).toEqual({ core_rulebook: 'loaded' });
    expect(get.mock.calls[0][0]).toBe('/api/sourcebooks/onboarding');
  });
  it('unknown core word -> null', async () => {
    const store = await fresh();
    get.mockResolvedValueOnce({ core_rulebook: 'maybe' });
    await store.getState().fetchSignal();
    expect(store.getState().signal).toBeNull();
  });
  it('extra keys are ignored', async () => {
    const store = await fresh();
    get.mockResolvedValueOnce({ core_rulebook: 'no_items', x: 1 });
    await store.getState().fetchSignal();
    expect(store.getState().signal).toEqual({ core_rulebook: 'no_items' });
  });
  it('rejection -> null, never throws', async () => {
    const store = await fresh();
    get.mockResolvedValueOnce({ core_rulebook: 'loaded' });
    await store.getState().fetchSignal();
    get.mockRejectedValueOnce(new Error('network'));
    await expect(store.getState().fetchSignal()).resolves.toBeUndefined();
    expect(store.getState().signal).toBeNull();
  });
  it('two concurrent calls -> one GET', async () => {
    const store = await fresh();
    get.mockResolvedValue({ core_rulebook: 'not_imported' });
    const a = store.getState().fetchSignal();
    const b = store.getState().fetchSignal();
    await a;
    await b;
    expect(get.mock.calls.filter((c) => c[0] === '/api/sourcebooks/onboarding')).toHaveLength(1);
    expect(store.getState().signal).toEqual({ core_rulebook: 'not_imported' });
  });
});
