// Issue #250 Phase 4 (renderer catalog store). apiClient is mocked at the HTTP boundary only;
// the real GameDataLoader is used. Each test re-imports the store and loader after
// vi.resetModules() so module-level in-flight state cannot leak between tests.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { CATALOG_CATEGORIES } from '@shared/types/gamedata';

const { get, patch, del } = vi.hoisted(() => ({ get: vi.fn(), patch: vi.fn(), del: vi.fn() }));

vi.mock('@/lib/api', () => ({
  apiClient: { get, post: vi.fn(), put: vi.fn(), patch, delete: del },
  resolvedBaseUrl: '',
  getAuthHeaders: () => ({}),
}));

const weapon = { name: 'Test Pistol', type: 'ranged', damage: '2d6', rof: 2, magazine: 12, cost: 50, availability: 'costly', skill: 'Handgun', concealable: true };
const w = (name: string) => ({ ...weapon, name });

const envelope = (catalogVersion: string, categories: Record<string, unknown>) => ({ catalogVersion, categories });

type Deferred<T> = { promise: Promise<T>; resolve: (v: T) => void; reject: (e: unknown) => void };
function deferred<T>(): Deferred<T> {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

/** A request that only settles when its AbortSignal fires (what fetch does). */
function hang(signal?: AbortSignal): Promise<never> {
  return new Promise((_, reject) => {
    signal?.addEventListener('abort', () => reject(new DOMException('The operation was aborted.', 'AbortError')));
  });
}

const catalogCalls = () => get.mock.calls.filter(c => c[0] === '/api/catalog').length;
const versionCalls = () => get.mock.calls.filter(c => c[0] === '/api/catalog/version').length;
const flush = async () => { for (let i = 0; i < 10; i++) await Promise.resolve(); };

async function fresh() {
  vi.resetModules();
  const store = await import('./catalogStore');
  const loader = await import('@shared/data/GameDataLoader');
  return { store, loader, useCatalogStore: store.useCatalogStore };
}

beforeEach(() => {
  get.mockReset();
  patch.mockReset();
  del.mockReset();
});

afterEach(() => {
  vi.useRealTimers();
});

describe('catalogStore (#250 phase 4)', () => {
  it('load() success hydrates the loader snapshot and sets status "ready"', async () => {
    const { loader, useCatalogStore } = await fresh();
    get.mockResolvedValueOnce(envelope('v1', { weapons: [w('A'), w('B')] }));

    await useCatalogStore.getState().load();

    expect(loader.getWeapons()).toHaveLength(2);
    const s = useCatalogStore.getState();
    expect(s.status).toBe('ready');
    expect(s.isEmpty).toBe(false);
    expect(s.snapshotVersion).toBe('v1');
    expect(s.error).toBeNull();
    expect(get).toHaveBeenCalledWith('/api/catalog', expect.any(AbortSignal));
  });

  it('load() replaces the static/previous snapshot instead of merging', async () => {
    const { loader, useCatalogStore } = await fresh();
    get.mockResolvedValueOnce(envelope('v1', { weapons: [w('A'), w('B')] }));
    await useCatalogStore.getState().load();
    get.mockResolvedValueOnce(envelope('v2', { weapons: [w('Only')] }));
    await useCatalogStore.getState().load();

    expect(loader.getWeapons().map(x => x.name)).toEqual(['Only']);
    expect(useCatalogStore.getState().snapshotVersion).toBe('v2');
  });

  it('load() with all-empty categories sets status "ready" and isEmpty true', async () => {
    const { useCatalogStore } = await fresh();
    const empty = Object.fromEntries(CATALOG_CATEGORIES.map(c => [c, []]));
    get.mockResolvedValueOnce(envelope('v1', empty));

    await useCatalogStore.getState().load();

    expect(useCatalogStore.getState().status).toBe('ready');
    expect(useCatalogStore.getState().isEmpty).toBe(true);
  });

  it('load() failure sets status "error" with a message and leaves isEmpty false', async () => {
    const { useCatalogStore } = await fresh();
    get.mockRejectedValueOnce(new Error('boom'));

    await useCatalogStore.getState().load();

    const s = useCatalogStore.getState();
    expect(s.status).toBe('error');
    expect(typeof s.error).toBe('string');
    expect((s.error ?? '').length).toBeGreaterThan(0);
    expect(s.isEmpty).toBe(false);
    expect(s.snapshotVersion).toBeNull();
  });

  it('a failed refresh() keeps the last good snapshot and records the error', async () => {
    const { loader, useCatalogStore } = await fresh();
    get.mockResolvedValueOnce(envelope('v1', { weapons: [w('A'), w('B')] }));
    await useCatalogStore.getState().load();
    get.mockRejectedValueOnce(new Error('boom'));

    await useCatalogStore.getState().refresh();

    expect(loader.getWeapons()).toHaveLength(2);
    const s = useCatalogStore.getState();
    expect(s.snapshotVersion).toBe('v1');
    expect(s.status).toBe('ready');
    expect((s.error ?? '').length).toBeGreaterThan(0);
  });

  it('dropped-item counts from the loader report are exposed on the store', async () => {
    const { useCatalogStore } = await fresh();
    get.mockResolvedValueOnce(envelope('v1', { weapons: [w('A'), { name: '' }] }));

    await useCatalogStore.getState().load();

    expect(useCatalogStore.getState().dropped.weapons).toBe(1);
  });

  it('concurrent load() calls issue one request (StrictMode double mount)', async () => {
    const { useCatalogStore } = await fresh();
    const d = deferred<unknown>();
    get.mockReturnValueOnce(d.promise);

    const p1 = useCatalogStore.getState().load();
    const p2 = useCatalogStore.getState().load();
    d.resolve(envelope('v1', { weapons: [w('A')] }));
    await Promise.all([p1, p2]);

    expect(catalogCalls()).toBe(1);
    expect(useCatalogStore.getState().status).toBe('ready');
  });

  it('refresh during in-flight load triggers exactly one second fetch after the first settles (two refreshes in the window still yield two GETs)', async () => {
    const { loader, useCatalogStore } = await fresh();
    const first = deferred<unknown>();
    const second = deferred<unknown>();
    get.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);

    const pLoad = useCatalogStore.getState().load();
    const r1 = useCatalogStore.getState().refresh();
    const r2 = useCatalogStore.getState().refresh();
    await flush();
    expect(catalogCalls()).toBe(1);

    first.resolve(envelope('v1', { weapons: [w('A')] }));
    await pLoad;
    await flush();
    expect(catalogCalls()).toBe(2);

    second.resolve(envelope('v2', { weapons: [w('B'), w('C')] }));
    await Promise.all([r1, r2]);

    expect(catalogCalls()).toBe(2);
    expect(loader.getWeapons()).toHaveLength(2);
    expect(useCatalogStore.getState().snapshotVersion).toBe('v2');
  });

  it('refresh during in-flight load still runs the trailing fetch when the first fetch fails', async () => {
    const { useCatalogStore } = await fresh();
    const first = deferred<unknown>();
    get.mockReturnValueOnce(first.promise).mockResolvedValueOnce(envelope('v2', { weapons: [w('B')] }));

    const pLoad = useCatalogStore.getState().load();
    const r = useCatalogStore.getState().refresh();
    first.reject(new Error('boom'));
    await pLoad;
    await r;

    expect(catalogCalls()).toBe(2);
    expect(useCatalogStore.getState().status).toBe('ready');
    expect(useCatalogStore.getState().snapshotVersion).toBe('v2');
  });

  it('refresh arriving after the trailing fetch has started yields a third GET', async () => {
    const { useCatalogStore } = await fresh();
    const first = deferred<unknown>();
    const second = deferred<unknown>();
    const third = deferred<unknown>();
    get.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise).mockReturnValueOnce(third.promise);

    const pLoad = useCatalogStore.getState().load();
    const r1 = useCatalogStore.getState().refresh();
    first.resolve(envelope('v1', {}));
    await pLoad;
    await flush();
    expect(catalogCalls()).toBe(2); // trailing fetch has started

    const r2 = useCatalogStore.getState().refresh();
    await flush();
    expect(catalogCalls()).toBe(2); // waits for the trailing fetch to settle

    second.resolve(envelope('v2', {}));
    await r1;
    await flush();
    expect(catalogCalls()).toBe(3);

    third.resolve(envelope('v3', {}));
    await r2;
    expect(useCatalogStore.getState().snapshotVersion).toBe('v3');
  });

  it('checkVersion() with a changed version resolves and applies the new snapshot', async () => {
    const { loader, useCatalogStore } = await fresh();
    get.mockResolvedValueOnce(envelope('v3', { weapons: [w('A')] }));
    await useCatalogStore.getState().load();
    get
      .mockResolvedValueOnce({ catalogVersion: 'v4' })
      .mockResolvedValueOnce(envelope('v4', { weapons: [w('A'), w('B'), w('C')] }));

    const deadlock = new Promise((_, reject) => setTimeout(() => reject(new Error('checkVersion did not resolve within 1s')), 1000));
    await Promise.race([useCatalogStore.getState().checkVersion(), deadlock]);

    expect(versionCalls()).toBe(1);
    expect(catalogCalls()).toBe(2);
    expect(useCatalogStore.getState().snapshotVersion).toBe('v4');
    expect(loader.getWeapons()).toHaveLength(3);
  });

  it('checkVersion() with an unchanged version does not refetch /api/catalog', async () => {
    const { useCatalogStore } = await fresh();
    get.mockResolvedValueOnce(envelope('v3', { weapons: [w('A')] }));
    await useCatalogStore.getState().load();
    get.mockResolvedValueOnce({ catalogVersion: 'v3' });

    await useCatalogStore.getState().checkVersion();

    expect(versionCalls()).toBe(1);
    expect(catalogCalls()).toBe(1);
  });

  it('concurrent checkVersion() calls share one /version request', async () => {
    const { useCatalogStore } = await fresh();
    get.mockResolvedValueOnce(envelope('v3', {}));
    await useCatalogStore.getState().load();
    const d = deferred<unknown>();
    get.mockReturnValueOnce(d.promise);

    const c1 = useCatalogStore.getState().checkVersion();
    const c2 = useCatalogStore.getState().checkVersion();
    d.resolve({ catalogVersion: 'v3' });
    await Promise.all([c1, c2]);

    expect(versionCalls()).toBe(1);
  });

  it('refresh failure after checkVersion leaves snapshotVersion unchanged so the next checkVersion retries', async () => {
    const { loader, useCatalogStore } = await fresh();
    get.mockResolvedValueOnce(envelope('v1', { weapons: [w('A')] }));
    await useCatalogStore.getState().load();

    get.mockResolvedValueOnce({ catalogVersion: 'v2' }).mockRejectedValueOnce(new Error('boom'));
    await useCatalogStore.getState().checkVersion();
    expect(useCatalogStore.getState().snapshotVersion).toBe('v1');
    expect((useCatalogStore.getState().error ?? '').length).toBeGreaterThan(0);

    get.mockResolvedValueOnce({ catalogVersion: 'v2' }).mockResolvedValueOnce(envelope('v2', { weapons: [w('A'), w('B')] }));
    await useCatalogStore.getState().checkVersion();

    expect(versionCalls()).toBe(2);
    expect(catalogCalls()).toBe(3);
    expect(useCatalogStore.getState().snapshotVersion).toBe('v2');
    expect(useCatalogStore.getState().error).toBeNull();
    expect(loader.getWeapons()).toHaveLength(2);
  });

  it('a hung refresh is aborted after 15s and a later load() issues a new request', async () => {
    vi.useFakeTimers();
    const { loader, useCatalogStore } = await fresh();
    get.mockResolvedValueOnce(envelope('v1', { weapons: [w('A')] }));
    await useCatalogStore.getState().load();

    let signal: AbortSignal | undefined;
    get.mockImplementationOnce((_path: string, s?: AbortSignal) => { signal = s; return hang(s); });
    const r = useCatalogStore.getState().refresh();
    await vi.advanceTimersByTimeAsync(14_999);
    expect(signal?.aborted).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    await r;

    expect(signal?.aborted).toBe(true);
    expect(useCatalogStore.getState().snapshotVersion).toBe('v1');
    expect(loader.getWeapons()).toHaveLength(1);

    get.mockResolvedValueOnce(envelope('v2', { weapons: [w('A'), w('B')] }));
    await useCatalogStore.getState().load();

    expect(catalogCalls()).toBe(3);
    expect(useCatalogStore.getState().snapshotVersion).toBe('v2');
  });

  it('load() aborts after 15s and sets status "error"', async () => {
    vi.useFakeTimers();
    const { useCatalogStore } = await fresh();
    let signal: AbortSignal | undefined;
    get.mockImplementationOnce((_path: string, s?: AbortSignal) => { signal = s; return hang(s); });

    const p = useCatalogStore.getState().load();
    expect(useCatalogStore.getState().status).toBe('loading');
    await vi.advanceTimersByTimeAsync(15_000);
    await p;

    expect(signal?.aborted).toBe(true);
    expect(useCatalogStore.getState().status).toBe('error');
    expect(useCatalogStore.getState().isEmpty).toBe(false);
  });

  it('a hung /version call is aborted after 15s', async () => {
    vi.useFakeTimers();
    const { useCatalogStore } = await fresh();
    get.mockResolvedValueOnce(envelope('v1', {}));
    await useCatalogStore.getState().load();

    let signal: AbortSignal | undefined;
    get.mockImplementationOnce((_path: string, s?: AbortSignal) => { signal = s; return hang(s); });
    const c = useCatalogStore.getState().checkVersion();
    await vi.advanceTimersByTimeAsync(15_000);
    await c;

    expect(signal?.aborted).toBe(true);
    expect(versionCalls()).toBe(1);
    expect(catalogCalls()).toBe(1);

    // the dedupe slot was released: a later checkVersion issues a new /version request
    get.mockResolvedValueOnce({ catalogVersion: 'v1' });
    await useCatalogStore.getState().checkVersion();
    expect(versionCalls()).toBe(2);
  });
});

describe('sourcebookStore -> catalogStore refresh triggers (#250 phase 4)', () => {
  const sourcebookRow = (game_data_status: string, status = 'ready') => ({
    id: 'sb-1', source_name: 'test-book', status, game_data_status, enabled: 1,
    error_message: null, uploaded_at: '2026-11-03T00:00:00.000Z',
    extraction_categories_done: null, extraction_categories_total: null,
  });

  async function setup() {
    const { useCatalogStore } = await fresh();
    const { useSourcebookStore } = await import('./sourcebookStore');
    const refresh = vi.fn(async () => {});
    useCatalogStore.setState({ refresh });
    return { useSourcebookStore, refresh };
  }

  it('sourcebookStore extraction_complete triggers catalogStore.refresh()', async () => {
    vi.useFakeTimers();
    const { useSourcebookStore, refresh } = await setup();
    get.mockImplementation(async (path: string) => {
      if (path === '/api/sourcebooks') return { sourcebooks: [sourcebookRow('extraction_complete')] };
      throw new Error(`unexpected GET ${path}`);
    });

    useSourcebookStore.getState().startPolling('sb-1');
    await vi.advanceTimersByTimeAsync(3000);
    await flush();

    expect(refresh).toHaveBeenCalledTimes(1);
    expect(useSourcebookStore.getState().pollingIds.has('sb-1')).toBe(false);

    await vi.advanceTimersByTimeAsync(9000);
    expect(refresh).toHaveBeenCalledTimes(1);
  });

  // A finished extraction (complete, failed, or no data) rewrites the expansion file and the backend reloads its
  // catalog either way, so the renderer snapshot is refreshed once for each (#285). The 'error' path does not.
  it.each(['extraction_failed', 'no_game_data'])('a finished state (%s) stops polling and triggers refresh() once', async (finished) => {
    vi.useFakeTimers();
    const { useSourcebookStore, refresh } = await setup();
    get.mockImplementation(async (path: string) => {
      if (path === '/api/sourcebooks') return { sourcebooks: [sourcebookRow(finished)] };
      throw new Error(`unexpected GET ${path}`);
    });

    useSourcebookStore.getState().startPolling('sb-1');
    await vi.advanceTimersByTimeAsync(3000);
    await flush();

    expect(useSourcebookStore.getState().pollingIds.has('sb-1')).toBe(false);
    expect(refresh).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(9000);
    expect(refresh).toHaveBeenCalledTimes(1);
  });

  it('no_game_data does not show an import-failed banner', async () => {
    vi.useFakeTimers();
    const { useSourcebookStore } = await setup();
    get.mockImplementation(async (path: string) => {
      if (path === '/api/sourcebooks') return { sourcebooks: [sourcebookRow('no_game_data')] };
      throw new Error(`unexpected GET ${path}`);
    });

    useSourcebookStore.getState().startPolling('sb-1');
    await vi.advanceTimersByTimeAsync(3000);
    await flush();

    expect(useSourcebookStore.getState().error).toBeNull();
  });

  it('the error state stops polling but does not trigger refresh()', async () => {
    vi.useFakeTimers();
    const { useSourcebookStore, refresh } = await setup();
    get.mockImplementation(async (path: string) => {
      if (path === '/api/sourcebooks') return { sourcebooks: [sourcebookRow('error')] };
      throw new Error(`unexpected GET ${path}`);
    });

    useSourcebookStore.getState().startPolling('sb-1');
    await vi.advanceTimersByTimeAsync(3000);
    await flush();

    expect(useSourcebookStore.getState().pollingIds.has('sb-1')).toBe(false);
    expect(refresh).not.toHaveBeenCalled();
  });

  it('keeps polling while RAG is not done, even when game data already reports no_game_data', async () => {
    vi.useFakeTimers();
    const { useSourcebookStore, refresh } = await setup();
    get.mockImplementation(async (path: string) => {
      if (path === '/api/sourcebooks') return { sourcebooks: [sourcebookRow('no_game_data', 'vectorizing')] };
      throw new Error(`unexpected GET ${path}`);
    });

    useSourcebookStore.getState().startPolling('sb-1');
    await vi.advanceTimersByTimeAsync(3000);
    await flush();

    expect(useSourcebookStore.getState().pollingIds.has('sb-1')).toBe(true);
    expect(refresh).not.toHaveBeenCalled();
    useSourcebookStore.getState().stopPolling('sb-1');
  });

  it('deleteSourcebook success triggers refresh(); failure does not', async () => {
    const { useSourcebookStore, refresh } = await setup();
    del.mockResolvedValueOnce(undefined);
    await useSourcebookStore.getState().deleteSourcebook('sb-1');
    expect(refresh).toHaveBeenCalledTimes(1);

    del.mockRejectedValueOnce(new Error('boom'));
    await expect(useSourcebookStore.getState().deleteSourcebook('sb-1')).rejects.toThrow();
    expect(refresh).toHaveBeenCalledTimes(1);
  });

  it('toggleEnabled success triggers refresh(); failure does not', async () => {
    const { useSourcebookStore, refresh } = await setup();
    patch.mockResolvedValueOnce({ id: 'sb-1', enabled: false });
    await useSourcebookStore.getState().toggleEnabled('sb-1', false);
    expect(refresh).toHaveBeenCalledTimes(1);

    patch.mockRejectedValueOnce(new Error('boom'));
    await expect(useSourcebookStore.getState().toggleEnabled('sb-1', true)).rejects.toThrow();
    expect(refresh).toHaveBeenCalledTimes(1);
  });
});

// ── #258 first-run banner (plan: .omc/02_plans/resolved/issue-258.md, Phase A6, decision 7) ────
describe('catalogStore isEmpty with templates (#258)', () => {
  const tpl = (name: string) => ({ ...w(name), source: 'template' });

  it('a catalog holding only source "template" items sets isEmpty true', async () => {
    const { useCatalogStore } = await fresh();
    get.mockResolvedValueOnce(envelope('v1', { weapons: [tpl('[EXAMPLE] Sample Pistol')], armor: [] }));
    await useCatalogStore.getState().load();
    const s = useCatalogStore.getState();
    expect(s.status).toBe('ready');
    expect(s.isEmpty).toBe(true);
  });

  it('one real item alongside templates sets isEmpty false', async () => {
    const { useCatalogStore } = await fresh();
    get.mockResolvedValueOnce(envelope('v1', { weapons: [tpl('[EXAMPLE] Sample Pistol')], gear: [w('Real Item')] }));
    await useCatalogStore.getState().load();
    const s = useCatalogStore.getState();
    expect(s.status).toBe('ready');
    expect(s.isEmpty).toBe(false);
  });
});
