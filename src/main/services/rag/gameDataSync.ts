import type { GameDataService } from '../GameDataService.js';
import type { VectorizationService } from './VectorizationService.js';
import type { GameDataSyncReport } from '../../../shared/types/rag.js';
import { CATALOG_CATEGORIES } from '../../../shared/types/gamedata.js';

export interface ReloadAndSyncDeps {
  gameDataService: Pick<GameDataService, 'reloadGameData'>;
  vectorService: Pick<VectorizationService, 'syncGameData'>;
}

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
