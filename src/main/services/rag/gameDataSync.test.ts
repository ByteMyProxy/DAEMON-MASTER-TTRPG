// #253 Phase 3: reloadAndSync(deps, category?) helper. The route trigger cases live in admin.test.ts and
// sourcebooks.test.ts (their createMockServices/buildApp harness).
import { describe, it, expect, vi, afterEach } from 'vitest';
import { reloadAndSync } from './gameDataSync.js';

afterEach(() => {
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
