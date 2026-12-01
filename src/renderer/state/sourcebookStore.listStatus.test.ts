// #255 Phase 5 (plan .omc/02_plans/resolved/issue-255.md; milestone S1c, A4, A5, A7, F5): listStatus is set only by
// fetchSourcebooks and a successful resumeActiveImports list GET; upload, delete and toggle never touch it.
// Pattern: sourcebookStore.resume.test.ts (apiClient mocked, vi.resetModules + dynamic import, fake timers).
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { uploadBlocked } from '@/lib/sourcebookRegistry';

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

const BOOK = {
  id: 'B', source_name: 'black-chrome', filename: 'Black Chrome.md', status: 'ready',
  game_data_status: 'extraction_complete', enabled: 1, error_message: null, uploaded_at: '2026-11-30T00:00:00.000Z',
  extraction_categories_done: null, extraction_categories_total: null,
};

let listImpl: (signal?: AbortSignal) => Promise<unknown>;

async function setup() {
  vi.resetModules();
  const { useCatalogStore } = await import('./catalogStore');
  useCatalogStore.setState({ refresh: vi.fn(async () => {}) });
  const { useOnboardingStore } = await import('./onboardingStore');
  useOnboardingStore.setState({ fetchSignal: vi.fn(async () => {}) });
  const mod = await import('./sourcebookStore');
  return { store: mod.useSourcebookStore, selectListState: mod.selectListState };
}

// Same stem as the imported row, so no confirmation is needed once the list is loaded.
const validRow = { slug: 'black-chrome', fileName: 'Black Chrome.pdf', kind: 'exact' as const, confirmed: null };

beforeEach(() => {
  vi.useFakeTimers({ now: 0 });
  vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  get.mockReset();
  patch.mockReset();
  del.mockReset();
  listImpl = async () => ({ sourcebooks: [BOOK] });
  get.mockImplementation(async (p: string, signal?: AbortSignal) => {
    if (p === '/api/sourcebooks') return listImpl(signal);
    throw new Error(`unexpected GET ${p}`);
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe('sourcebookStore listStatus (#255 S1c)', () => {
  it('a fresh store reads loading and blocks a valid row', async () => {
    const { store, selectListState } = await setup();
    const list = selectListState(store.getState());
    expect(list.status).toBe('loading');
    expect(list.items).toEqual([]);
    expect(uploadBlocked([validRow], list)).toBe(true);
  });

  it('a successful fetchSourcebooks -> loaded, with the server filename', async () => {
    const { store, selectListState } = await setup();
    await store.getState().fetchSourcebooks();
    const list = selectListState(store.getState());
    expect(list.status).toBe('loaded');
    expect(list.items[0].filename).toBe('Black Chrome.md');
    expect(uploadBlocked([validRow], list)).toBe(false);
  });

  it('a rejected fetchSourcebooks -> failed', async () => {
    const { store } = await setup();
    listImpl = async () => { throw new MockApiError(500, 'boom'); };
    await store.getState().fetchSourcebooks();
    expect(store.getState().listStatus).toBe('failed');
  });

  it('a loaded store stays loaded during a refresh (never back to loading)', async () => {
    const { store } = await setup();
    await store.getState().fetchSourcebooks();
    let release!: () => void;
    listImpl = () => new Promise(resolve => { release = () => resolve({ sourcebooks: [BOOK] }); });
    const pending = store.getState().fetchSourcebooks();
    expect(store.getState().listStatus).toBe('loaded');
    release();
    await pending;
    expect(store.getState().listStatus).toBe('loaded');
  });

  it('A4: a hung list GET is aborted after 15 s and ends failed', async () => {
    const { store } = await setup();
    listImpl = (signal) => new Promise((_resolve, reject) => {
      signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')));
    });
    const pending = store.getState().fetchSourcebooks();
    await vi.advanceTimersByTimeAsync(14_999);
    expect(store.getState().listStatus).toBe('loading');
    await vi.advanceTimersByTimeAsync(1);
    await pending;
    expect(store.getState().listStatus).toBe('failed');
  });

  it('failed, then a successful toggleEnabled -> still failed', async () => {
    const { store } = await setup();
    listImpl = async () => { throw new MockApiError(500, 'boom'); };
    await store.getState().fetchSourcebooks();
    store.setState({ sourcebooks: [{ ...(BOOK as never), enabled: true }] });
    patch.mockResolvedValue({ id: 'B', enabled: false });
    await store.getState().toggleEnabled('B', false);
    expect(store.getState().listStatus).toBe('failed');
  });

  it('failed, then a successful delete -> still failed', async () => {
    const { store } = await setup();
    listImpl = async () => { throw new MockApiError(500, 'boom'); };
    await store.getState().fetchSourcebooks();
    del.mockResolvedValue(undefined);
    await store.getState().deleteSourcebook('B');
    expect(store.getState().listStatus).toBe('failed');
  });

  it('loaded, then an upload -> still loaded; the optimistic row carries the staged file name (F5)', async () => {
    const { store } = await setup();
    await store.getState().fetchSourcebooks();
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ id: 'N' }), { status: 202 })));
    const file = new File(['%PDF'], 'My Homebrew Book.pdf', { type: 'application/pdf' });
    await store.getState().uploadSourcebook(file, 'my-homebrew-book');
    expect(store.getState().listStatus).toBe('loaded');
    const row = store.getState().sourcebooks.find(s => s.id === 'N');
    expect(row?.filename).toBe('My Homebrew Book.pdf');
    store.getState().stopAllPolling();
  });

  it('loading, then an upload -> still loading', async () => {
    const { store } = await setup();
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ id: 'N' }), { status: 202 })));
    await store.getState().uploadSourcebook(new File(['%PDF'], 'X.pdf', { type: 'application/pdf' }), 'x');
    expect(store.getState().listStatus).toBe('loading');
    store.getState().stopAllPolling();
  });

  it('A7: a successful resumeActiveImports sets loaded', async () => {
    const { store } = await setup();
    await store.getState().resumeActiveImports();
    expect(store.getState().listStatus).toBe('loaded');
  });

  it('a failed resumeActiveImports leaves the status unchanged', async () => {
    const { store } = await setup();
    listImpl = async () => { throw new MockApiError(500, 'boom'); };
    await store.getState().resumeActiveImports();
    expect(store.getState().listStatus).toBe('loading');
  });
});
