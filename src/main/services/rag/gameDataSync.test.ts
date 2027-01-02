// #253 Phase 3: reloadAndSync(deps, category?) helper. The route trigger cases live in admin.test.ts and
// sourcebooks.test.ts (their createMockServices/buildApp harness).
import { describe, it, expect, vi, afterEach } from 'vitest';
import { reloadAndSync, createCatalogResync, reloadAndSyncWithRetry, cancelCatalogResync } from './gameDataSync.js';

afterEach(() => {
  cancelCatalogResync();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

function deps(sync: () => unknown) {
  return {
    gameDataService: { reloadGameData: vi.fn() },
    vectorService: { syncGameData: vi.fn(sync) },
  };
}

describe('reloadAndSync (#253)', () => {
  it('reloads synchronously before returning, then syncs', () => {
    const d = deps(() => new Promise(() => {}));
    void reloadAndSync(d as never, 'weapons');
    // No await: both already happened in this tick.
    expect(d.gameDataService.reloadGameData).toHaveBeenCalledTimes(1);
    expect(d.vectorService.syncGameData).toHaveBeenCalledWith('weapons');
    expect(d.gameDataService.reloadGameData.mock.invocationCallOrder[0])
      .toBeLessThan(d.vectorService.syncGameData.mock.invocationCallOrder[0]);
  });

  it('gear is indexed again with what its derived rows come from, and its failure is not the caller\'s (#596)', async () => {
    const sync = vi.fn((c: string) => (c === 'gear' ? Promise.reject(new Error('down')) : Promise.resolve({ status: 'synced', synced: [c], failed: [] })));
    const d = deps(sync as never);
    for (const c of ['economy', 'weapons', 'armor']) expect(await reloadAndSync(d as never, c)).toMatchObject({ synced: [c] });
    expect(d.vectorService.syncGameData.mock.calls.map((c: unknown[]) => c[0])).toEqual(['economy', 'gear', 'weapons', 'gear', 'armor']);
  });

  it('never rejects: a rejecting sync resolves a failed report', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const d = deps(() => Promise.reject(new Error('boom /secret')));
    await expect(reloadAndSync(d as never, 'weapons'))
      .resolves.toEqual({ status: 'failed', synced: [], failed: ['weapons'] });
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls.flat().join(' ')).not.toContain('/secret');
  });

  it('a synchronous throw from syncGameData also becomes a failed report', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const d = deps(() => { throw new Error('sync boom'); });
    await expect(reloadAndSync(d as never, 'armor'))
      .resolves.toEqual({ status: 'failed', synced: [], failed: ['armor'] });
  });

  it('tolerates legacy mocks that resolve undefined', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const d = deps(() => Promise.resolve(undefined));
    await expect(reloadAndSync(d as never)).resolves.toBeUndefined();
    expect(warn).not.toHaveBeenCalled();
  });

  it('tolerates mocks that return undefined synchronously', async () => {
    const d = deps(() => undefined);
    await expect(reloadAndSync(d as never)).resolves.toBeUndefined();
  });

  it('logs a fixed line naming only the failed code-list categories', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const report = { status: 'partial', synced: ['weapons'], failed: ['armor'] };
    const d = deps(() => Promise.resolve(report));
    await expect(reloadAndSync(d as never)).resolves.toBe(report);
    expect(warn).toHaveBeenCalledWith('[gameDataSync] game data index sync incomplete: armor');
  });

  it('propagates a synchronous reload error without syncing', () => {
    const d = deps(() => Promise.resolve(undefined));
    d.gameDataService.reloadGameData.mockImplementation(() => { throw new Error('bad json'); });
    expect(() => reloadAndSync(d as never)).toThrow('bad json');
    expect(d.vectorService.syncGameData).not.toHaveBeenCalled();
  });
});

// #359 Phase 2 (decision 7): delete/disable syncs retry a failed catalog resync. Expected counts from the plan's
// Testing Strategy: initial attempt + at most 3 retries at 30 s / 2 min / 8 min.
describe('catalog resync retry (#359)', () => {
  const FAILED = { status: 'failed', synced: [], failed: ['weapons'] };
  const PARTIAL = { status: 'partial', synced: ['armor'], failed: ['weapons'] };
  const SYNCED = { status: 'synced', synced: ['weapons'], failed: [] };
  const HOUR = 3_600_000;

  function seq(...reports: unknown[]) {
    let i = 0;
    return deps(() => Promise.resolve(reports[Math.min(i++, reports.length - 1)]));
  }

  it('failed, failed, synced -> exactly 3 reloadAndSync runs, none after another hour', async () => {
    vi.useFakeTimers();
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const d = seq(FAILED, FAILED, SYNCED);
    const resync = createCatalogResync(d as never);
    await expect(resync.request()).resolves.toEqual(FAILED);
    expect(d.gameDataService.reloadGameData).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(30_000);
    expect(d.gameDataService.reloadGameData).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(120_000);
    expect(d.gameDataService.reloadGameData).toHaveBeenCalledTimes(3);
    await vi.advanceTimersByTimeAsync(HOUR);
    expect(d.gameDataService.reloadGameData).toHaveBeenCalledTimes(3);
    expect(d.vectorService.syncGameData).toHaveBeenCalledTimes(3);
    for (const call of d.vectorService.syncGameData.mock.calls) expect(call[0]).toBeUndefined();
  });

  it('failed x4 -> 4 runs (1 + 3 retries), then it gives up with a fixed log line', async () => {
    vi.useFakeTimers();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const d = seq(FAILED);
    const resync = createCatalogResync(d as never);
    void resync.request();
    await vi.advanceTimersByTimeAsync(HOUR);
    expect(d.gameDataService.reloadGameData).toHaveBeenCalledTimes(4);
    const lines = warn.mock.calls.map(c => String(c[0]));
    expect(lines).toContain('[gameDataSync] catalog resync retry 1 of 3');
    expect(lines).toContain('[gameDataSync] catalog resync retry 3 of 3');
    expect(lines).toContain('[gameDataSync] catalog resync gave up');
  });

  it('a partial report also starts the chain', async () => {
    vi.useFakeTimers();
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const d = seq(PARTIAL, SYNCED);
    void createCatalogResync(d as never).request();
    await vi.advanceTimersByTimeAsync(HOUR);
    expect(d.gameDataService.reloadGameData).toHaveBeenCalledTimes(2);
  });

  it.each([['synced', SYNCED], ['skipped', { status: 'skipped', synced: [], failed: [] }], ['undefined', undefined]])(
    'a %s report starts no chain', async (_label, report) => {
      vi.useFakeTimers();
      const d = seq(report);
      void createCatalogResync(d as never).request();
      await vi.advanceTimersByTimeAsync(HOUR);
      expect(d.gameDataService.reloadGameData).toHaveBeenCalledTimes(1);
    });

  it('a full sync resolving synced elsewhere before attempt 1 stops the chain (1 run)', async () => {
    vi.useFakeTimers();
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const d = seq(FAILED);
    const resync = createCatalogResync(d as never);
    await resync.request();
    await reloadAndSync(seq(SYNCED) as never);
    await vi.advanceTimersByTimeAsync(HOUR);
    expect(d.gameDataService.reloadGameData).toHaveBeenCalledTimes(1);
  });

  // Epic #361 audit follow-through (Fix C): a full sync that reloaded the catalog BEFORE the request's reload indexed
  // the old catalog (e.g. the deleted book's rows), so its success must not stop the chain.
  it('a full sync started before the request that resolves synced afterwards does not stop the chain', async () => {
    vi.useFakeTimers();
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    let resolveR1!: (r: unknown) => void;
    const r1 = deps(() => new Promise(r => { resolveR1 = r; }));
    const earlier = reloadAndSync(r1 as never); // R1: reloaded before the DELETE, still syncing
    const d = seq(FAILED, SYNCED);
    const resync = createCatalogResync(d as never);
    const own = resync.request(); // joins after R1's reload; its own run fails
    resolveR1(SYNCED);
    await earlier;
    await expect(own).resolves.toEqual(FAILED);
    await vi.advanceTimersByTimeAsync(30_000);
    expect(d.gameDataService.reloadGameData).toHaveBeenCalledTimes(2);
    expect(log).not.toHaveBeenCalledWith('[gameDataSync] catalog resync stopped: a later full sync succeeded');
  });

  it('logs a fixed line when a later full sync stops the chain', async () => {
    vi.useFakeTimers();
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const resync = createCatalogResync(seq(FAILED) as never);
    await resync.request();
    await reloadAndSync(seq(SYNCED) as never);
    await vi.advanceTimersByTimeAsync(HOUR);
    expect(log).toHaveBeenCalledWith('[gameDataSync] catalog resync stopped: a later full sync succeeded');
  });

  it('a category-only synced sync elsewhere does not stop the chain', async () => {
    vi.useFakeTimers();
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const d = seq(FAILED, SYNCED);
    const resync = createCatalogResync(d as never);
    await resync.request();
    await reloadAndSync(seq(SYNCED) as never, 'weapons');
    await vi.advanceTimersByTimeAsync(HOUR);
    expect(d.gameDataService.reloadGameData).toHaveBeenCalledTimes(2);
  });

  it('a second request while a chain is pending runs its own reload but starts no extra chain', async () => {
    vi.useFakeTimers();
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const d = seq(FAILED);
    const resync = createCatalogResync(d as never);
    await resync.request();
    await vi.advanceTimersByTimeAsync(10_000);
    await resync.request();
    expect(d.gameDataService.reloadGameData).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(HOUR);
    expect(d.gameDataService.reloadGameData).toHaveBeenCalledTimes(5);
  });

  it('the first reload runs synchronously in the caller tick; a throwing attempt never rejects or stops the chain', async () => {
    vi.useFakeTimers();
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const d = seq(FAILED, FAILED, SYNCED);
    const resync = createCatalogResync(d as never);
    void resync.request();
    expect(d.gameDataService.reloadGameData).toHaveBeenCalledTimes(1);
    d.gameDataService.reloadGameData.mockImplementationOnce(() => { throw new Error('bad json'); });
    await vi.advanceTimersByTimeAsync(HOUR);
    // initial + retry 1 (reload throws, counted as failed) + retry 2 (failed) + retry 3 (synced)
    expect(d.gameDataService.reloadGameData).toHaveBeenCalledTimes(4);
    expect(d.vectorService.syncGameData).toHaveBeenCalledTimes(3);
  });

  it('timers are unref()d and cancel() clears the pending retry', async () => {
    vi.useFakeTimers();
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const unref = vi.fn();
    const realSetTimeout = globalThis.setTimeout;
    const spy = vi.spyOn(globalThis, 'setTimeout').mockImplementation(((fn: () => void, ms?: number) => {
      const t = realSetTimeout(fn, ms) as unknown as { unref?: () => void };
      const orig = t.unref?.bind(t);
      t.unref = () => { unref(); orig?.(); };
      return t;
    }) as typeof setTimeout);
    const d = seq(FAILED);
    const resync = createCatalogResync(d as never);
    await resync.request();
    expect(unref).toHaveBeenCalledTimes(1);
    spy.mockRestore();
    resync.cancel();
    await vi.advanceTimersByTimeAsync(HOUR);
    expect(d.gameDataService.reloadGameData).toHaveBeenCalledTimes(1);
  });

  it('reloadAndSyncWithRetry uses the default chain; cancelCatalogResync() clears it', async () => {
    vi.useFakeTimers();
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const d = seq(FAILED);
    await expect(reloadAndSyncWithRetry(d as never)).resolves.toEqual(FAILED);
    await vi.advanceTimersByTimeAsync(30_000);
    expect(d.gameDataService.reloadGameData).toHaveBeenCalledTimes(2);
    cancelCatalogResync();
    await vi.advanceTimersByTimeAsync(HOUR);
    expect(d.gameDataService.reloadGameData).toHaveBeenCalledTimes(2);
  });
});
