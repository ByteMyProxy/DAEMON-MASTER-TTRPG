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

// #353 Phase 1: `settled` is false until the first fetch attempt settles (any outcome), then true.
describe('onboardingStore.settled (#353)', () => {
  it('false before any fetch', async () => {
    const store = await fresh();
    expect(store.getState().settled).toBe(false);
  });
  it('true after a successful fetch', async () => {
    const store = await fresh();
    get.mockResolvedValueOnce({ core_rulebook: 'loaded' });
    await store.getState().fetchSignal();
    expect(store.getState().settled).toBe(true);
  });
  it('true after a failed fetch', async () => {
    const store = await fresh();
    get.mockRejectedValueOnce(new Error('network'));
    await store.getState().fetchSignal();
    expect(store.getState().settled).toBe(true);
    expect(store.getState().signal).toBeNull();
  });
  it('true after a malformed body', async () => {
    const store = await fresh();
    get.mockResolvedValueOnce({ core_rulebook: 'maybe' });
    await store.getState().fetchSignal();
    expect(store.getState().settled).toBe(true);
  });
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
  it('a call during a fetch schedules one trailing fetch (#353)', async () => {
    const store = await fresh();
    get.mockResolvedValue({ core_rulebook: 'not_imported' });
    const a = store.getState().fetchSignal();
    const b = store.getState().fetchSignal();
    await a;
    await b;
    expect(get.mock.calls.filter((c) => c[0] === '/api/sourcebooks/onboarding')).toHaveLength(2);
    expect(store.getState().signal).toEqual({ core_rulebook: 'not_imported' });
  });
});

// #353 TIER 1 #2: at import end the signal fetch can be in flight with a pre-import answer; a later call must not join it.
describe('onboardingStore trailing refetch (#353)', () => {
  it('two calls during an in-flight fetch -> exactly 2 GETs, state holds the second answer', async () => {
    const store = await fresh();
    let release!: (v: unknown) => void;
    get.mockImplementationOnce(() => new Promise((r) => { release = r; }));
    get.mockResolvedValueOnce({ core_rulebook: 'loaded' });
    const a = store.getState().fetchSignal();
    const b = store.getState().fetchSignal();
    const c = store.getState().fetchSignal();
    expect(b).toBe(c);
    release({ core_rulebook: 'not_imported' });
    await a;
    expect(store.getState().settled).toBe(true);
    await b;
    await c;
    expect(get.mock.calls.filter((x) => x[0] === '/api/sourcebooks/onboarding')).toHaveLength(2);
    expect(store.getState().signal).toEqual({ core_rulebook: 'loaded' });
  });
  it('settled flips on the first settle, before the trailing fetch ends', async () => {
    const store = await fresh();
    let releaseSecond!: (v: unknown) => void;
    get.mockResolvedValueOnce({ core_rulebook: 'not_imported' });
    get.mockImplementationOnce(() => new Promise((r) => { releaseSecond = r; }));
    const a = store.getState().fetchSignal();
    const b = store.getState().fetchSignal();
    await a;
    expect(store.getState().settled).toBe(true);
    expect(store.getState().signal).toEqual({ core_rulebook: 'not_imported' });
    await vi.waitFor(() => expect(get).toHaveBeenCalledTimes(2));
    releaseSecond({ core_rulebook: 'loaded' });
    await b;
    expect(store.getState().signal).toEqual({ core_rulebook: 'loaded' });
  });
});
