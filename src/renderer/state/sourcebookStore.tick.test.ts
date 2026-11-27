// #254 Phase 2 (plan .omc/02_plans/resolved/issue-254.md; milestone T1-N1, T1-A6, A5). One store-level tick (gate-4 mitigation).
// apiClient mocked at the HTTP boundary; fake timers starting at t=0; Math.random -> 0 (no jitter); document stubbed with
// vi.stubGlobal. Expected times are hand-derived from the plan: success -> 3 s; failure -> delay doubles from 3 s to a
// 60 s cap (6, 12, 24, 48, 60 s); hidden -> 30 s; timeout after 15 min of successful polls without progress.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const { get, del } = vi.hoisted(() => ({ get: vi.fn(), del: vi.fn() }));

class MockApiError extends Error {
  constructor(public status: number, message: string) { super(message); }
}

vi.mock('@/lib/api', () => ({
  apiClient: { get, post: vi.fn(), put: vi.fn(), patch: vi.fn(), delete: del },
  ApiError: MockApiError,
  resolvedBaseUrl: '',
  getAuthHeaders: () => ({}),
}));

const MIN = 60_000;

type Row = Record<string, unknown>;
const row = (id: string, over: Row = {}): Row => ({
  id, source_name: 'synthetic-book', status: 'chunking', game_data_status: 'pending', enabled: 1,
  error_message: null, uploaded_at: '2026-11-27T00:00:00.000Z', extraction_categories_done: null,
  extraction_categories_total: null, ...over,
});

let listImpl: () => Promise<unknown>;
let statusImpl: (id: string) => Promise<unknown>;
let listTimes: number[];

type Store = Awaited<ReturnType<typeof setup>>;

async function setup() {
  vi.resetModules();
  const { useCatalogStore } = await import('./catalogStore');
  useCatalogStore.setState({ refresh: vi.fn(async () => {}) });
  const { useOnboardingStore } = await import('./onboardingStore');
  useOnboardingStore.setState({ fetchSignal: vi.fn(async () => {}) });
  const { useSourcebookStore } = await import('./sourcebookStore');
  return useSourcebookStore;
}

/** Local rows equal to the server rows (so a reply carries no progress), then poll each id. */
function poll(store: Store, rows: Row[]) {
  store.setState({ sourcebooks: rows.map((r) => ({ ...(r as never), enabled: true })) });
  for (const r of rows) store.getState().startPolling(r.id as string);
}

const timedOut = (store: Store) => (store.getState().error ?? '').includes('Import timed out');

function deferred<T>() {
  let resolve!: (v: T) => void;
  const promise = new Promise<T>((res) => { resolve = res; });
  return { promise, resolve };
}

beforeEach(() => {
  vi.useFakeTimers({ now: 0 });
  vi.spyOn(Math, 'random').mockReturnValue(0);
  get.mockReset();
  listTimes = [];
  listImpl = async () => ({ sourcebooks: [] });
  statusImpl = async () => { throw new MockApiError(404, 'Sourcebook not found'); };
  get.mockImplementation(async (p: string) => {
    if (p === '/api/sourcebooks') { listTimes.push(Date.now()); return listImpl(); }
    const m = /^\/api\/sourcebooks\/([^/]+)\/status$/.exec(p);
    if (m) return statusImpl(m[1]);
    throw new Error(`unexpected GET ${p}`);
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe('sourcebookStore shared polling tick (#254)', () => {
  it('3 polled ids -> one list GET per tick', async () => {
    const store = await setup();
    const rows = [row('A'), row('B'), row('C')];
    listImpl = async () => ({ sourcebooks: rows });
    poll(store, rows);
    await vi.advanceTimersByTimeAsync(3000);
    expect(listTimes).toEqual([3000]);
    await vi.advanceTimersByTimeAsync(3000);
    expect(listTimes).toEqual([3000, 6000]);
    store.getState().stopAllPolling();
  });

  it('429 on every list GET -> backoff 3 s doubling to a 60 s cap', async () => {
    const store = await setup();
    listImpl = async () => { throw new MockApiError(429, 'Too many requests'); };
    poll(store, [row('A')]);
    await vi.advanceTimersByTimeAsync(213_000);
    expect(listTimes).toEqual([3000, 9000, 21000, 45000, 93000, 153000, 213000]);
    store.getState().stopAllPolling();
  });

  it('20 min of 429 replies does not fire the timeout', async () => {
    const store = await setup();
    listImpl = async () => { throw new MockApiError(429, 'Too many requests'); };
    poll(store, [row('A')]);
    await vi.advanceTimersByTimeAsync(20 * MIN);
    expect(timedOut(store)).toBe(false);
    expect(store.getState().pollingIds.has('A')).toBe(true);
    store.getState().stopAllPolling();
  });

  it('after recovery with no stage or progress, times out after 15 min of successful quiet', async () => {
    const store = await setup();
    let failing = true;
    const rows = [row('A')];
    listImpl = async () => {
      if (failing) throw new MockApiError(429, 'Too many requests');
      return { sourcebooks: rows };
    };
    poll(store, rows);
    // Failed GETs at 3, 9, 21, 45, 93, 153, 213 s, then every 60 s: the last before 20 min is at 1173 s.
    await vi.advanceTimersByTimeAsync(20 * MIN);
    expect(listTimes[listTimes.length - 1]).toBe(1_173_000);
    expect(timedOut(store)).toBe(false);
    failing = false;
    // First successful GET at 1233 s adds no quiet time; quiet reaches 15 min 300 ticks later, at 2133 s.
    await vi.advanceTimersByTimeAsync(2_130_000 - 20 * MIN);
    expect(timedOut(store)).toBe(false);
    expect(store.getState().pollingIds.has('A')).toBe(true);
    await vi.advanceTimersByTimeAsync(3000);
    expect(timedOut(store)).toBe(true);
    expect(store.getState().pollingIds.has('A')).toBe(false);
  });

  it('hidden tab -> 30 s cadence; visible again -> 3 s', async () => {
    const doc = { visibilityState: 'hidden' };
    vi.stubGlobal('document', doc);
    const store = await setup();
    const rows = [row('A')];
    listImpl = async () => ({ sourcebooks: rows });
    poll(store, rows);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(listTimes).toEqual([3000, 33000]);
    doc.visibilityState = 'visible';
    // The tick already scheduled at 63 s runs, then the visible cadence is 3 s.
    await vi.advanceTimersByTimeAsync(9000);
    expect(listTimes).toEqual([3000, 33000, 63000, 66000, 69000]);
    store.getState().stopAllPolling();
  });

  it('A5: pollSoon on visibility return brings the next GET within 3 s', async () => {
    const doc = { visibilityState: 'hidden' };
    vi.stubGlobal('document', doc);
    const store = await setup();
    const rows = [row('A')];
    listImpl = async () => ({ sourcebooks: rows });
    poll(store, rows);
    await vi.advanceTimersByTimeAsync(40_000);
    expect(listTimes).toEqual([3000, 33000]);
    doc.visibilityState = 'visible';
    store.getState().pollSoon();
    await vi.advanceTimersByTimeAsync(3000);
    expect(listTimes).toEqual([3000, 33000, 43000]);
    store.getState().stopAllPolling();
  });

  it('A1: row ready/extracting with no stage and no change for 20 min does not time out', async () => {
    const store = await setup();
    const rows = [row('A', { status: 'ready', game_data_status: 'extracting' })];
    listImpl = async () => ({ sourcebooks: rows });
    poll(store, rows);
    await vi.advanceTimersByTimeAsync(20 * MIN);
    expect(timedOut(store)).toBe(false);
    expect(store.getState().pollingIds.has('A')).toBe(true);
    store.getState().stopAllPolling();
  });

  it('stopping the last polled id clears the tick', async () => {
    const store = await setup();
    const rows = [row('A')];
    listImpl = async () => ({ sourcebooks: rows });
    poll(store, rows);
    await vi.advanceTimersByTimeAsync(1000);
    store.getState().stopPolling('A');
    await vi.advanceTimersByTimeAsync(60_000);
    expect(listTimes).toEqual([]);
  });

  it('T1-N1: startPolling during an in-flight tick does not start a second chain', async () => {
    const store = await setup();
    const rows = [row('X'), row('Y')];
    const first = deferred<unknown>();
    let calls = 0;
    listImpl = () => (++calls === 1 ? first.promise : Promise.resolve({ sourcebooks: rows }));
    poll(store, [rows[0]]);
    await vi.advanceTimersByTimeAsync(3000);
    expect(listTimes).toEqual([3000]);
    store.setState({ sourcebooks: rows.map((r) => ({ ...(r as never), enabled: true })) });
    store.getState().startPolling('Y');
    first.resolve({ sourcebooks: rows });
    await vi.advanceTimersByTimeAsync(6000);
    expect(listTimes).toEqual([3000, 6000, 9000]);
    expect(store.getState().pollingIds).toEqual(new Set(['X', 'Y']));
    store.getState().stopAllPolling();
  });

  it('T1-N1: stopPolling of the last id while its GET is pending -> no further GETs', async () => {
    const store = await setup();
    const pending = deferred<unknown>();
    listImpl = () => pending.promise;
    poll(store, [row('X')]);
    await vi.advanceTimersByTimeAsync(3000);
    expect(listTimes).toEqual([3000]);
    store.getState().stopPolling('X');
    pending.resolve({ sourcebooks: [row('X')] });
    await vi.advanceTimersByTimeAsync(60_000);
    expect(listTimes).toEqual([3000]);
  });

  it('T1-A6: list reply lacks Z and /:id/status answers 429 for 20 min -> no "Import timed out"', async () => {
    const store = await setup();
    listImpl = async () => ({ sourcebooks: [] });
    statusImpl = async () => { throw new MockApiError(429, 'Too many requests'); };
    poll(store, [row('Z', { status: 'uploaded' })]);
    await vi.advanceTimersByTimeAsync(20 * MIN);
    expect(timedOut(store)).toBe(false);
    expect(store.getState().pollingIds.has('Z')).toBe(true);
    store.getState().stopAllPolling();
  });

  // Security-review hardening (issue-254 run-1, notes 1, 2, 4).
  it('status 429 for 3 unlisted ids -> one status GET per tick and the tick backs off (6, 12 s)', async () => {
    const store = await setup();
    const statusCalls: number[] = [];
    listImpl = async () => ({ sourcebooks: [] });
    statusImpl = async () => { statusCalls.push(Date.now()); throw new MockApiError(429, 'Too many requests'); };
    poll(store, [row('P', { status: 'uploaded' }), row('Q', { status: 'uploaded' }), row('R', { status: 'uploaded' })]);
    await vi.advanceTimersByTimeAsync(21_000);
    expect(listTimes).toEqual([3000, 9000, 21000]);
    expect(statusCalls).toEqual([3000, 9000, 21000]);
    store.getState().stopAllPolling();
  });

  it('resumeActiveImports while the tick is backing off sends no list GET', async () => {
    const store = await setup();
    listImpl = async () => { throw new MockApiError(429, 'Too many requests'); };
    poll(store, [row('A')]);
    await vi.advanceTimersByTimeAsync(3000);
    expect(listTimes).toEqual([3000]);
    await store.getState().resumeActiveImports();
    expect(listTimes).toEqual([3000]);
    store.getState().stopAllPolling();
  });

  it('a rejected DELETE (409) keeps polling the import', async () => {
    const store = await setup();
    const rows = [row('A')];
    listImpl = async () => ({ sourcebooks: rows });
    poll(store, rows);
    del.mockRejectedValueOnce(new MockApiError(409, 'busy'));
    await expect(store.getState().deleteSourcebook('A')).rejects.toBeInstanceOf(MockApiError);
    expect(store.getState().pollingIds.has('A')).toBe(true);
    await vi.advanceTimersByTimeAsync(3000);
    expect(listTimes).toEqual([3000]);
    store.getState().stopAllPolling();
  });
});
