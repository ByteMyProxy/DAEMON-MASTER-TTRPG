// Tests for #273 (plan .omc/02_plans/resolved/issue-273.md Phase 6, appendix §D.7 Renderer; B3, A1, A6, O22, O24).
// apiClient is mocked at the HTTP boundary only. Expected values come from the plan, not from the code.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const { get } = vi.hoisted(() => ({ get: vi.fn() }));

class MockApiError extends Error {
  constructor(public status: number, message: string) { super(message); }
}

vi.mock('@/lib/api', () => ({
  apiClient: { get, post: vi.fn(), put: vi.fn(), patch: vi.fn(), delete: vi.fn() },
  ApiError: MockApiError,
  resolvedBaseUrl: '',
  getAuthHeaders: () => ({}),
}));

const ID = '22222222-2222-4222-8222-222222222222';
const KEPT = '11111111-1111-4111-8111-111111111111';
const BANNER = 'The new edition was not installed. The previous edition is kept.';
const MIN = 60_000;
const TIMEOUT = 15 * MIN;
const POLL = 3000;

type Row = Record<string, unknown>;
const row = (over: Row = {}): Row => ({
  id: ID, source_name: 'synthetic-book', status: 'chunking', game_data_status: 'pending', enabled: 1,
  error_message: null, uploaded_at: '2026-11-10T00:00:00.000Z', extraction_categories_done: null,
  extraction_categories_total: null, ...over,
});
const keptRow = row({ id: KEPT, status: 'ready', game_data_status: 'extraction_complete' });

let listRows: () => Row[];
let statusReply: () => unknown;

const listCalls = () => get.mock.calls.filter((c) => c[0] === '/api/sourcebooks').length;
const statusCalls = () => get.mock.calls.filter((c) => c[0] === `/api/sourcebooks/${ID}/status`).length;

async function setup() {
  vi.resetModules();
  const { useCatalogStore } = await import('./catalogStore');
  useCatalogStore.setState({ refresh: vi.fn(async () => {}) });
  const { useSourcebookStore } = await import('./sourcebookStore');
  return useSourcebookStore;
}

/** Puts the optimistic card in the store and starts polling, as the import page does after the 202. */
async function startImport(store: Awaited<ReturnType<typeof setup>>, card: Row = row({ status: 'uploaded' })) {
  store.setState({ sourcebooks: [{ ...(card as never), enabled: false }] });
  store.getState().startPolling(ID);
}

const timedOut = (store: Awaited<ReturnType<typeof setup>>) =>
  (store.getState().error ?? '').includes('Import timed out')
  || store.getState().sourcebooks.some((s) => s.error_message === 'Import timed out. Please retry.');

beforeEach(() => {
  vi.useFakeTimers();
  get.mockReset();
  listRows = () => [];
  statusReply = () => { throw new MockApiError(404, 'Sourcebook not found'); };
  get.mockImplementation(async (p: string) => {
    if (p === '/api/sourcebooks') return { sourcebooks: listRows() };
    if (p === `/api/sourcebooks/${ID}/status`) return statusReply();
    throw new Error(`unexpected GET ${p}`);
  });
});

afterEach(() => {
  vi.useRealTimers();
});

describe('sourcebookStore import outcomes (#273 P6)', () => {
  it('when the polled id is absent from the list, the store fetches GET /api/sourcebooks/:id/status (1 call per tick)', async () => {
    const store = await setup();
    listRows = () => [keptRow];
    await startImport(store);
    await vi.advanceTimersByTimeAsync(POLL);
    expect(statusCalls()).toBe(1);
    await vi.advanceTimersByTimeAsync(POLL * 2);
    expect(listCalls()).toBe(3);
    expect(statusCalls()).toBe(3);
    // While the id is in the list, no status call.
    listRows = () => [keptRow, row()];
    await vi.advanceTimersByTimeAsync(POLL);
    expect(statusCalls()).toBe(3);
    store.getState().stopAllPolling();
  });

  it("a status reply { id, superseded_by: keptId, outcome: 'adopted_same_text' } drops the optimistic card, stops polling and shows no banner", async () => {
    const store = await setup();
    listRows = () => [keptRow];
    statusReply = () => ({ id: ID, superseded_by: KEPT, outcome: 'adopted_same_text' });
    await startImport(store);
    await vi.advanceTimersByTimeAsync(POLL);
    expect(store.getState().sourcebooks.map((s) => s.id)).toEqual([KEPT]);
    expect(store.getState().pollingIds.has(ID)).toBe(false);
    expect(store.getState().importNotice).toBeNull();
    expect(store.getState().error).toBeNull();
    await vi.advanceTimersByTimeAsync(POLL * 3);
    expect(listCalls()).toBe(1);
  });

  it("a status reply with outcome 'rejected_selftest' drops the card, stops polling and shows the fixed banner 'The new edition was not installed. The previous edition is kept.'", async () => {
    const store = await setup();
    listRows = () => [keptRow];
    statusReply = () => ({ id: ID, superseded_by: KEPT, outcome: 'rejected_selftest' });
    await startImport(store);
    await vi.advanceTimersByTimeAsync(POLL);
    expect(store.getState().sourcebooks.map((s) => s.id)).toEqual([KEPT]);
    expect(store.getState().pollingIds.has(ID)).toBe(false);
    expect(store.getState().importNotice).toBe(BANNER);
  });

  it("an outcome 'unknown' shows the same fixed banner text and never renders the raw outcome string", async () => {
    const store = await setup();
    listRows = () => [keptRow];
    statusReply = () => ({ id: ID, superseded_by: KEPT, outcome: '<b>injected</b>' });
    await startImport(store);
    await vi.advanceTimersByTimeAsync(POLL);
    expect(store.getState().importNotice).toBe(BANNER);
    expect(JSON.stringify(store.getState())).not.toContain('injected');
  });

  it('dedupes the optimistic insert by id: a 202 that returns an id already in the list leaves exactly 1 card with that id (A1)', async () => {
    const store = await setup();
    store.setState({ sourcebooks: [{ ...(row({ status: 'ready', game_data_status: 'extraction_complete' }) as never), enabled: true }] });
    const fetchMock = vi.fn(async () => ({ ok: true, status: 202, json: async () => ({ id: ID }) }));
    vi.stubGlobal('fetch', fetchMock);
    vi.stubGlobal('FormData', class { append() {} });
    try {
      await store.getState().uploadSourcebook({} as File, 'synthetic-book');
    } finally {
      vi.unstubAllGlobals();
    }
    expect(store.getState().sourcebooks.filter((s) => s.id === ID)).toHaveLength(1);
  });

  it('restarts the 15-minute timer when status, game_data_status or extraction progress changes: 14 min, change, 14 min more -> no "Import timed out" (A6)', async () => {
    const store = await setup();
    let current = row();
    listRows = () => [current];
    await startImport(store);
    await vi.advanceTimersByTimeAsync(14 * MIN);
    current = row({ status: 'vectorizing' });
    await vi.advanceTimersByTimeAsync(14 * MIN);
    expect(timedOut(store)).toBe(false);
    current = row({ status: 'ready', game_data_status: 'extracting', extraction_categories_done: 1, extraction_categories_total: 11 });
    await vi.advanceTimersByTimeAsync(14 * MIN);
    current = row({ status: 'ready', game_data_status: 'extracting', extraction_categories_done: 2, extraction_categories_total: 11 });
    await vi.advanceTimersByTimeAsync(14 * MIN);
    expect(timedOut(store)).toBe(false);
    expect(store.getState().pollingIds.has(ID)).toBe(true);
    store.getState().stopAllPolling();
  });

  it('still shows "Import timed out" after 15 min with no change and no importOutcomes entry (404 status replies)', async () => {
    const store = await setup();
    listRows = () => [];
    await startImport(store);
    await vi.advanceTimersByTimeAsync(TIMEOUT - POLL);
    expect(timedOut(store)).toBe(false);
    await vi.advanceTimersByTimeAsync(2 * POLL);
    expect(timedOut(store)).toBe(true);
    expect(store.getState().pollingIds.has(ID)).toBe(false);
  });
});

describe('sourcebookStore stage on the list poll (#273 P6, O22, O24, architect iteration-10 B10-1)', () => {
  it("restarts the 15-minute timer on every GET /api/sourcebooks poll whose row carries stage 'queued' with nothing else changed: 14 min, 14 min, 14 min (polls every 3 s, fake timers) -> no 'Import timed out'", async () => {
    const store = await setup();
    listRows = () => [row({ status: 'uploaded', stage: 'queued' })];
    await startImport(store);
    for (let i = 0; i < 3; i++) {
      await vi.advanceTimersByTimeAsync(14 * MIN);
      expect(timedOut(store)).toBe(false);
    }
    expect(store.getState().sourcebooks.find((s) => s.id === ID)?.stage).toBe('queued');
    store.getState().stopAllPolling();
  });

  it("a 20-minute conversion whose list row carries stage 'active' on every poll with no status, game_data_status or progress change -> no 'Import timed out'", async () => {
    const store = await setup();
    listRows = () => [row({ status: 'uploaded', stage: 'active' })];
    await startImport(store);
    await vi.advanceTimersByTimeAsync(20 * MIN);
    expect(timedOut(store)).toBe(false);
    expect(store.getState().pollingIds.has(ID)).toBe(true);
    store.getState().stopAllPolling();
  });

  it("shows 'Import timed out' 15 min + 1 ms after the last list poll whose row carried stage, when later rows carry no stage and nothing changed", async () => {
    const store = await setup();
    let withStage = true;
    listRows = () => [row({ status: 'uploaded', ...(withStage ? { stage: 'active' } : {}) })];
    await startImport(store);
    await vi.advanceTimersByTimeAsync(5 * MIN);
    // The last poll that carries stage is the one at 5 min.
    withStage = false;
    await vi.advanceTimersByTimeAsync(TIMEOUT - POLL);
    expect(timedOut(store)).toBe(false);
    // The first tick after 15 min + 1 ms past that poll times out.
    await vi.advanceTimersByTimeAsync(POLL + 1);
    expect(timedOut(store)).toBe(true);
  });

  it('a list row without stage does not restart the timer; a /:id/status reply carrying stage (id absent from the list) restarts it', async () => {
    const store = await setup();
    listRows = () => [row({ status: 'uploaded' })];
    await startImport(store);
    await vi.advanceTimersByTimeAsync(TIMEOUT + POLL);
    expect(timedOut(store)).toBe(true);

    const store2 = await setup();
    listRows = () => [];
    statusReply = () => ({ id: ID, status: 'uploaded', game_data_status: 'pending', stage: 'queued' });
    await startImport(store2);
    await vi.advanceTimersByTimeAsync(20 * MIN);
    expect(timedOut(store2)).toBe(false);
    store2.getState().stopAllPolling();
  });
});
