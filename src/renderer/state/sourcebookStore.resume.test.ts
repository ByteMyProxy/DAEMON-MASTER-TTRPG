// #254 Phase 2 (plan .omc/02_plans/resolved/issue-254.md; milestone T1-N2, A5). apiClient mocked at the HTTP boundary;
// fake timers from t=0; every call awaited sequentially (A12), never Promise.all. Expected values are hand-derived
// from isImportActive and the plan's resume rules.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const { get, patch, del } = vi.hoisted(() => ({ get: vi.fn(), patch: vi.fn(), del: vi.fn() }));

class MockApiError extends Error {
  constructor(public status: number, message: string) { super(message); }
}

vi.mock('@/lib/api', () => ({
  apiClient: { get, post: vi.fn(), put: vi.fn(), patch, delete: del },
  ApiError: MockApiError,
  resolvedBaseUrl: '',
  getAuthHeaders: () => ({}),
}));

const MIN = 60_000;

type Row = Record<string, unknown>;
const row = (id: string, over: Row = {}): Row => ({
  id, source_name: 'synthetic-book', status: 'ready', game_data_status: 'pending', enabled: 1,
  error_message: null, uploaded_at: '2026-11-27T00:00:00.000Z', extraction_categories_done: null,
  extraction_categories_total: null, ...over,
});
const A = row('A', { game_data_status: 'extracting' });
const B = row('B', { game_data_status: 'extraction_complete' });
const C = row('C', { status: 'chunking' });

let listImpl: () => Promise<unknown>;
const listCalls = () => get.mock.calls.filter((c) => c[0] === '/api/sourcebooks').length;

async function setup() {
  vi.resetModules();
  const { useCatalogStore } = await import('./catalogStore');
  const refresh = vi.fn(async () => {});
  useCatalogStore.setState({ refresh });
  const { useOnboardingStore } = await import('./onboardingStore');
  const fetchSignal = vi.fn(async () => {});
  useOnboardingStore.setState({ fetchSignal });
  const { useSourcebookStore } = await import('./sourcebookStore');
  return { store: useSourcebookStore, refresh, fetchSignal };
}

function rows(list: Row[]) {
  listImpl = async () => ({ sourcebooks: list });
}

function deferred<T>() {
  let resolve!: (v: T) => void;
  const promise = new Promise<T>((res) => { resolve = res; });
  return { promise, resolve };
}

beforeEach(() => {
  vi.useFakeTimers({ now: 0 });
  vi.spyOn(Math, 'random').mockReturnValue(0);
  get.mockReset();
  patch.mockReset();
  del.mockReset();
  rows([]);
  get.mockImplementation(async (p: string) => {
    if (p === '/api/sourcebooks') return listImpl();
    if (p.endsWith('/status')) throw new MockApiError(404, 'Sourcebook not found');
    throw new Error(`unexpected GET ${p}`);
  });
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe('sourcebookStore.resumeActiveImports (#254)', () => {
  it('rows [A ready/extracting, B ready/extraction_complete, C chunking/pending no stage] -> polls A only', async () => {
    const { store } = await setup();
    rows([A, B, C]);
    await store.getState().resumeActiveImports();
    expect(store.getState().pollingIds).toEqual(new Set(['A']));
    store.getState().stopAllPolling();
  });

  it('await resume(); await resume(); then one 3000 ms tick', async () => {
    const { store } = await setup();
    rows([A, B, C]);
    await store.getState().resumeActiveImports();
    await store.getState().resumeActiveImports();
    await vi.advanceTimersByTimeAsync(3000);
    expect(listCalls()).toBe(3);
    expect(store.getState().pollingIds).toEqual(new Set(['A']));
    store.getState().stopAllPolling();
  });

  it('A finishing (extraction_complete) refreshes the catalog and the onboarding signal once (A6)', async () => {
    const { store, refresh, fetchSignal } = await setup();
    rows([A, B, C]);
    await store.getState().resumeActiveImports();
    rows([{ ...A, game_data_status: 'extraction_complete' }, B, C]);
    await vi.advanceTimersByTimeAsync(3000);
    expect(refresh).toHaveBeenCalledTimes(1);
    expect(fetchSignal).toHaveBeenCalledTimes(1);
    expect(store.getState().pollingIds.has('A')).toBe(false);
  });

  it('a resumed D ready/pending stage active whose next row has no stage stops silently', async () => {
    const { store } = await setup();
    const D = row('D', { stage: 'active' });
    rows([D]);
    await store.getState().resumeActiveImports();
    expect(store.getState().pollingIds.has('D')).toBe(true);
    rows([row('D')]);
    await vi.advanceTimersByTimeAsync(3000);
    expect(store.getState().pollingIds.has('D')).toBe(false);
    expect(store.getState().error).toBeNull();
  });

  it('keeps an optimistic row E that is in pollingIds but absent from the reply', async () => {
    const { store } = await setup();
    store.setState({ sourcebooks: [{ ...(row('E', { status: 'uploaded' }) as never), enabled: false }] });
    store.getState().startPolling('E');
    rows([A]);
    await store.getState().resumeActiveImports();
    expect(store.getState().sourcebooks.map((s) => s.id).sort()).toEqual(['A', 'E']);
    store.getState().stopAllPolling();
  });

  it('A5: a resume reply that arrives after deleteSourcebook(A) resolved does not resurrect A', async () => {
    const { store } = await setup();
    store.setState({ sourcebooks: [{ ...(A as never), enabled: true }] });
    const pending = deferred<unknown>();
    listImpl = () => pending.promise;
    const resume = store.getState().resumeActiveImports();
    del.mockResolvedValueOnce(undefined);
    await store.getState().deleteSourcebook('A');
    pending.resolve({ sourcebooks: [A] });
    await resume;
    expect(store.getState().sourcebooks.some((s) => s.id === 'A')).toBe(false);
    expect(store.getState().pollingIds.has('A')).toBe(false);
  });

  it('an id timed out 1 min ago is not restarted without stage, and is restarted with stage queued', async () => {
    const { store } = await setup();
    const X = row('X', { status: 'uploaded' });
    rows([X]);
    store.setState({ sourcebooks: [{ ...(X as never), enabled: true }] });
    store.getState().startPolling('X');
    // No progress on any tick: quiet reaches 15 min on the tick at 900 s.
    await vi.advanceTimersByTimeAsync(15 * MIN);
    expect(store.getState().error ?? '').toContain('Import timed out');
    expect(store.getState().pollingIds.has('X')).toBe(false);
    await vi.advanceTimersByTimeAsync(MIN);
    rows([row('X', { game_data_status: 'extracting' })]);
    await store.getState().resumeActiveImports();
    expect(store.getState().pollingIds.has('X')).toBe(false);
    rows([row('X', { status: 'uploaded', stage: 'queued' })]);
    await store.getState().resumeActiveImports();
    expect(store.getState().pollingIds.has('X')).toBe(true);
    store.getState().stopAllPolling();
  });

  it('does not touch loading or error', async () => {
    const { store } = await setup();
    const seen: Array<{ loading: boolean; error: string | null }> = [];
    const unsub = store.subscribe((s) => seen.push({ loading: s.loading, error: s.error }));
    rows([A, B, C]);
    await store.getState().resumeActiveImports();
    listImpl = async () => { throw new MockApiError(429, 'Too many requests'); };
    await store.getState().resumeActiveImports();
    unsub();
    expect(store.getState().loading).toBe(false);
    expect(store.getState().error).toBeNull();
    expect(seen.every((s) => s.loading === false && s.error === null)).toBe(true);
    store.getState().stopAllPolling();
  });
});

describe('T1-N2: Enable on a disabled pending core starts polling', () => {
  const K = (over: Row = {}) => row('K', { source_name: 'cyberpunk-red', ...over });

  async function enableCore() {
    const ctx = await setup();
    ctx.store.setState({ sourcebooks: [{ ...(K() as never), enabled: false }] });
    patch.mockResolvedValueOnce({ id: 'K', enabled: true });
    await ctx.store.getState().toggleEnabled('K', true);
    expect(ctx.store.getState().pollingIds.has('K')).toBe(true);
    // toggleEnabled itself refreshes the catalog once; count only what the terminal reply adds.
    ctx.refresh.mockClear();
    return ctx;
  }

  it('reply staged + stage active keeps polling; extraction_complete refreshes once and stops', async () => {
    const { store, refresh, fetchSignal } = await enableCore();
    rows([K({ game_data_status: 'staged', stage: 'active' })]);
    await vi.advanceTimersByTimeAsync(3000);
    expect(store.getState().pollingIds.has('K')).toBe(true);
    const { computeOnboarding, onboardingText } = await import('@/components/onboarding/onboardingState');
    const state = computeOnboarding({
      signal: { core_rulebook: 'not_imported' }, sourcebooks: store.getState().sourcebooks,
      pollingIds: store.getState().pollingIds, catalogStatus: 'ready',
    });
    expect(state.kind).toBe('importing_core');
    expect(onboardingText(state)!.step).toBe('Waiting for catalog extraction');
    rows([K({ game_data_status: 'extraction_complete' })]);
    await vi.advanceTimersByTimeAsync(3000);
    expect(refresh).toHaveBeenCalledTimes(1);
    expect(fetchSignal).toHaveBeenCalledTimes(1);
    expect(store.getState().pollingIds.has('K')).toBe(false);
  });

  it('reply ready/pending with no stage stops polling silently', async () => {
    const { store } = await enableCore();
    rows([K()]);
    await vi.advanceTimersByTimeAsync(3000);
    expect(store.getState().pollingIds.has('K')).toBe(false);
    expect(store.getState().error).toBeNull();
  });

  it('A10: a 409 from Enable shows fixed text', async () => {
    const { store } = await setup();
    store.setState({ sourcebooks: [{ ...(K() as never), enabled: false }] });
    patch.mockRejectedValueOnce(new MockApiError(409, 'raw server text'));
    await expect(store.getState().toggleEnabled('K', true)).rejects.toThrow();
    expect(store.getState().error).toBe('The sourcebook is busy, try again later.');
    expect(store.getState().pollingIds.has('K')).toBe(false);
  });
});
