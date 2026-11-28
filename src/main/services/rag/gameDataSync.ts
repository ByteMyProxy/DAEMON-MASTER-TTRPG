import type { GameDataService } from '../GameDataService.js';
import type { VectorizationService } from './VectorizationService.js';
import type { GameDataSyncReport } from '../../../shared/types/rag.js';
import { CATALOG_CATEGORIES } from '../../../shared/types/gamedata.js';

export interface ReloadAndSyncDeps {
  gameDataService: Pick<GameDataService, 'reloadGameData'>;
  vectorService: Pick<VectorizationService, 'syncGameData'>;
}

// #359: bumped whenever a FULL sync (no category) resolves 'synced'; a pending resync retry chain stops when it changed.
let fullSyncOkEpoch = 0;

/**
 * #253: the one catalog reload + game-data index re-sync. Deliberately not async: `reloadGameData()` runs
 * synchronously in the caller's tick (a throw propagates to the caller, as before), so callers that must not await
 * between a status write and the reload (GameDataExtractor) keep that guarantee. The returned promise never rejects:
 * a rejected or synchronously throwing sync becomes a `failed` report. An `undefined` report (route test mocks) is
 * passed through. Callers await it (admin correction routes) or fire and forget with `void`.
 */
export function reloadAndSync(deps: ReloadAndSyncDeps, category?: string): Promise<GameDataSyncReport | undefined> {
  deps.gameDataService.reloadGameData();
  // Code-list names only, never caller-supplied text.
  const requested = (): string[] => CATALOG_CATEGORIES.filter(c => !category || c === category);
  const failedReport = (): GameDataSyncReport => ({ status: 'failed', synced: [], failed: requested() });
  let sync: Promise<GameDataSyncReport | undefined>;
  try {
    sync = Promise.resolve(deps.vectorService.syncGameData(category));
  } catch {
    sync = Promise.reject(new Error('syncGameData threw'));
  }
  return sync.then(
    (report) => {
      if (!category && report?.status === 'synced') fullSyncOkEpoch++;
      if (report && report.failed.length > 0) {
        const names = CATALOG_CATEGORIES.filter(c => report.failed.includes(c));
        console.warn(`[gameDataSync] game data index sync incomplete: ${names.join(', ')}`);
      }
      return report;
    },
    () => {
      console.warn('[gameDataSync] game data index sync failed');
      return failedReport();
    },
  );
}

const DEFAULT_RESYNC_DELAYS_MS: readonly number[] = [30_000, 120_000, 480_000];

export interface CatalogResync {
  /** reloadAndSync(deps) now (reload synchronous in the caller's tick); a partial/failed report starts the retry chain. */
  request(): Promise<GameDataSyncReport | undefined>;
  /** Clear a pending retry (tests; never needed at runtime). */
  cancel(): void;
}

/** Only a sync that did not finish every category is retried; synced, skipped and undefined (route mocks) are done. */
function needsRetry(report: GameDataSyncReport | undefined): boolean {
  return report !== undefined && (report.status === 'partial' || report.status === 'failed');
}

/**
 * #359 (decision 7): after a sourcebook DELETE or disable, a failed catalog index sync would leave the book's catalog
 * chunks searchable until the next full sync. A partial/failed report starts ONE retry chain (single-flight: a request
 * while it is pending runs its own reload and joins it, the attempt counter is not reset) of full reloadAndSync runs
 * after each delay. The chain stops when an attempt is not partial/failed, when any full sync resolved 'synced' since the
 * request that started it, or after the last delay. Timers are unref()d, attempts never throw, log text is fixed.
 * #350: a waiter that timed out (per-waiter sync deadline) reports `failed` and counts as a failed attempt; the chain
 * is still bounded by `delays`, so at most that many extra syncs run.
 */
export function createCatalogResync(deps: ReloadAndSyncDeps, opts: { delaysMs?: readonly number[] } = {}): CatalogResync {
  const delays = opts.delaysMs ?? DEFAULT_RESYNC_DELAYS_MS;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let pending = false;
  let generation = 0;

  const schedule = (attempt: number, epoch: number, gen: number): void => {
    if (attempt > delays.length) {
      pending = false;
      console.warn('[gameDataSync] catalog resync gave up');
      return;
    }
    timer = setTimeout(() => {
      timer = null;
      if (gen !== generation) return;
      if (fullSyncOkEpoch !== epoch) {
        pending = false;
        return;
      }
      console.warn(`[gameDataSync] catalog resync retry ${attempt} of ${delays.length}`);
      let run: Promise<GameDataSyncReport | undefined>;
      try {
        run = reloadAndSync(deps);
      } catch {
        run = Promise.resolve({ status: 'failed', synced: [], failed: [] });
      }
      void run.then((report) => {
        if (gen !== generation) return;
        if (needsRetry(report)) schedule(attempt + 1, epoch, gen);
        else pending = false;
      });
    }, delays[attempt - 1]);
    timer.unref?.();
  };

  return {
    request() {
      const epoch = fullSyncOkEpoch;
      // No await before this call: the reload stays synchronous in the caller's tick (#250).
      const first = reloadAndSync(deps);
      void first.then((report) => {
        if (!needsRetry(report) || pending) return;
        pending = true;
        schedule(1, epoch, generation);
      });
      return first;
    },
    cancel() {
      generation++;
      if (timer) clearTimeout(timer);
      timer = null;
      pending = false;
    },
  };
}

// The default chain shared by the routes. Each call hands it the request's services (one object per request in
// server.ts, the same underlying services), so a retry always uses the latest.
const defaultDeps = {} as ReloadAndSyncDeps;
let defaultResync: CatalogResync | null = null;

/** reloadAndSync with the bounded retry chain (sourcebook DELETE and disable). Never rejects; a reload throw propagates. */
export function reloadAndSyncWithRetry(deps: ReloadAndSyncDeps): Promise<GameDataSyncReport | undefined> {
  defaultDeps.gameDataService = deps.gameDataService;
  defaultDeps.vectorService = deps.vectorService;
  defaultResync ??= createCatalogResync(defaultDeps);
  return defaultResync.request();
}

/** Clear the default chain (tests' afterEach). */
export function cancelCatalogResync(): void {
  defaultResync?.cancel();
}
