import { create } from 'zustand';
import { apiClient } from '@/lib/api';
import { setCatalogSnapshot } from '@shared/data/GameDataLoader';
import type { CatalogCategory } from '@shared/types/gamedata';

interface CatalogResponse {
  catalogVersion: string;
  categories: Partial<Record<CatalogCategory, unknown>>;
}

export type CatalogStatus = 'idle' | 'loading' | 'ready' | 'error';

interface CatalogState {
  status: CatalogStatus;
  /** Opaque server catalogVersion of the applied snapshot (set only from the /api/catalog body). */
  snapshotVersion: string | null;
  /** True only after a successful load whose categories are all empty, or hold nothing but example templates (#258). */
  isEmpty: boolean;
  dropped: Partial<Record<CatalogCategory, number>>;
  error: string | null;
  load: () => Promise<void>;
  refresh: () => Promise<void>;
  checkVersion: () => Promise<void>;
}

const REQUEST_TIMEOUT_MS = 15_000;
const LOAD_ERROR = 'Failed to load the game catalog.';

// Module-level single-flight state (not in Zustand state: promises are not serializable).
// See the #250 concurrency contract: load() joins catalogInFlight; refresh() during a pending
// fetch shares one trailing fetch; finally blocks clear only under an identity guard.
let catalogInFlight: Promise<void> | null = null;
let trailing: Promise<void> | null = null;
let versionInFlight: Promise<void> | null = null;

/** GET with a 15s abort. setTimeout (not AbortSignal.timeout) so fake timers can drive it. */
async function timedGet<T>(path: string): Promise<T> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  try {
    return await apiClient.get<T>(path, controller.signal);
  } finally {
    clearTimeout(timer);
  }
}

export const useCatalogStore = create<CatalogState>((set, get) => {
  /** GET /api/catalog and apply it. Never rejects: failures are recorded in state. */
  async function fetchCatalog(): Promise<void> {
    if (get().status !== 'ready') set({ status: 'loading' });
    try {
      const body = await timedGet<CatalogResponse>('/api/catalog');
      if (!body || typeof body.catalogVersion !== 'string' || typeof body.categories !== 'object' || body.categories === null) {
        throw new Error('Invalid catalog response');
      }
      const report = setCatalogSnapshot(body.categories);
      // A catalog holding only example templates counts as empty (#258): the banner keeps prompting for an import.
      const isEmpty = Object.values(body.categories).every(v =>
        !Array.isArray(v) || v.every(i => typeof i === 'object' && i !== null && (i as { source?: unknown }).source === 'template'));
      set({ status: 'ready', snapshotVersion: body.catalogVersion, isEmpty, dropped: report.dropped, error: null });
    } catch (err) {
      // Security: log the error name only, never response bodies or catalog content
      console.warn('[catalogStore] catalog fetch failed:', err instanceof Error ? err.name : 'unknown');
      // Keep the last good snapshot and snapshotVersion; only a never-loaded store goes to 'error'.
      set(s => (s.snapshotVersion === null
        ? { status: 'error', error: LOAD_ERROR, isEmpty: false }
        : { error: LOAD_ERROR }));
    }
  }

  function startFetch(): Promise<void> {
    const p: Promise<void> = fetchCatalog().finally(() => {
      if (catalogInFlight === p) catalogInFlight = null;
    });
    catalogInFlight = p;
    return p;
  }

  return {
    status: 'idle',
    snapshotVersion: null,
    isEmpty: false,
    dropped: {},
    error: null,

    load: () => catalogInFlight ?? startFetch(),

    refresh: () => {
      const current = catalogInFlight;
      if (!current) return startFetch();
      if (!trailing) {
        const runTrailing = (): Promise<void> => {
          // The trailing fetch detaches on start, so a later refresh() schedules a new one.
          // If a load() already started a fetch after this refresh was requested, join it.
          // (`trailing` being non-null is the "refresh pending" flag; no separate boolean needed.)
          trailing = null;
          return catalogInFlight ?? startFetch();
        };
        trailing = current.then(runTrailing, runTrailing);
      }
      return trailing;
    },

    checkVersion: () => {
      if (versionInFlight) return versionInFlight;
      const p: Promise<void> = (async () => {
        try {
          const { catalogVersion } = await timedGet<{ catalogVersion: string }>('/api/catalog/version');
          if (catalogVersion !== get().snapshotVersion) await get().refresh();
        } catch (err) {
          // Silent: the next focus/visibility trigger retries.
          console.warn('[catalogStore] catalog version check failed:', err instanceof Error ? err.name : 'unknown');
        }
      })().finally(() => {
        if (versionInFlight === p) versionInFlight = null;
      });
      versionInFlight = p;
      return p;
    },
  };
});

/** Catalog store selector hook for components. */
export function useCatalog() {
  return useCatalogStore();
}
