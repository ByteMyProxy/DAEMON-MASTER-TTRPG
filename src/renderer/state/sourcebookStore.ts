import { create } from 'zustand';
import { apiClient, resolvedBaseUrl, getAuthHeaders } from '@/lib/api';
import type { DocumentStatus, GameDataStatus } from '@shared/types/rag';
import { isGameDataFinished } from '@shared/types/rag';
import { useCatalogStore } from './catalogStore';

export interface SourcebookOverlapEntry {
  document_id: string;
  source_name: string;
  shared_chunks: number;
  overlap_pct: number;
}

export interface SourcebookOverlap {
  total_chunks: number;
  overlaps: SourcebookOverlapEntry[];
}

/** Fetch chunk-level overlap data for a sourcebook. Returns null on error. */
export async function fetchSourcebookOverlap(id: string): Promise<SourcebookOverlap | null> {
  try {
    return await apiClient.get<SourcebookOverlap>(`/api/sourcebooks/${encodeURIComponent(id)}/overlap`);
  } catch {
    return null;
  }
}

export interface UploadedSourcebook {
  id: string;
  source_name: string | null;
  status: DocumentStatus;
  game_data_status: GameDataStatus;
  enabled: boolean;
  error_message: string | null;
  uploaded_at: string;
  extraction_categories_done: number | null;
  extraction_categories_total: number | null;
}

interface SourcebookState {
  sourcebooks: UploadedSourcebook[];
  pollingIds: Set<string>;
  pollingStartTimes: Map<string, number>;
  loading: boolean;
  error: string | null;
  catalogVersion: number;
  fetchSourcebooks: () => Promise<void>;
  uploadSourcebook: (file: File, sourceName: string) => Promise<string>;
  deleteSourcebook: (id: string) => Promise<void>;
  toggleEnabled: (id: string, enabled: boolean) => Promise<void>;
  startPolling: (id: string) => void;
  stopPolling: (id: string) => void;
  stopAllPolling: () => void;
}

// Module-level map so interval IDs are not stored in serializable Zustand state
const pollingIntervals = new Map<string, ReturnType<typeof setInterval>>();

const POLL_INTERVAL_MS = 3000;
const POLL_TIMEOUT_MS = 15 * 60 * 1000; // 15 minutes

function isTerminal(sourcebook: UploadedSourcebook): boolean {
  const ragDone = sourcebook.status === 'ready' || sourcebook.status === 'error';
  const gameDone = isGameDataFinished(sourcebook.game_data_status) || sourcebook.game_data_status === 'error';
  return ragDone && gameDone;
}

export const useSourcebookStore = create<SourcebookState>((set, get) => ({
  sourcebooks: [],
  pollingIds: new Set(),
  pollingStartTimes: new Map(),
  loading: false,
  error: null,
  catalogVersion: 0,

  fetchSourcebooks: async () => {
    set({ loading: true, error: null });
    try {
      const data = await apiClient.get<{ sourcebooks: Array<{
        id: string;
        source_name: string | null;
        status: DocumentStatus;
        game_data_status: GameDataStatus;
        enabled: number;
        error_message: string | null;
        uploaded_at: string;
        extraction_categories_done: number | null;
        extraction_categories_total: number | null;
      }> }>('/api/sourcebooks');
      // Normalize enabled: SQLite returns 0/1 (number); normalize to boolean for consistency
      const sourcebooks: UploadedSourcebook[] = (data.sourcebooks ?? []).map(doc => ({
        ...doc,
        enabled: !!doc.enabled,
      }));
      set({ sourcebooks, loading: false });
    } catch (err) {
      console.error('[sourcebookStore] fetchSourcebooks:', err);
      set({ error: 'Failed to load sourcebooks. Please try again.', loading: false });
    }
  },

  uploadSourcebook: async (file: File, sourceName: string) => {
    set({ loading: true, error: null });
    try {
      const formData = new FormData();
      formData.append('file', file);
      formData.append('source_name', sourceName);

      // Must use raw fetch with FormData -- apiClient sets Content-Type: application/json
      // which breaks multipart uploads. Browser auto-sets the multipart boundary.
      // resolvedBaseUrl handles Docker deployments where VITE_API_URL is set.
      // getAuthHeaders() forwards the Bearer token when VITE_ADMIN_TOKEN is configured.
      const res = await fetch(`${resolvedBaseUrl}/api/sourcebooks/import`, {
        method: 'POST',
        credentials: 'same-origin',
        headers: getAuthHeaders(),
        body: formData,
      });

      if (!res.ok) {
        const err = await res.json().catch(() => ({ error: res.statusText }));
        throw new Error(err.error || res.statusText);
      }

      const data = await res.json() as { id: string };
      // Optimistic insert: show card immediately without waiting for fetchSourcebooks().
      // 'uploaded' is the earliest valid DocumentStatus that keeps isImportInProgress()
      // returning true, rendering the card in an in-progress state until polling syncs
      // authoritative data from the server.
      // NOTE: fetchSourcebooks() is intentionally NOT called here — it does a full array
      // replacement which would erase this placeholder (the backend 202 returns before the
      // DB INSERT runs). The polling loop started by the caller handles authoritative sync.
      const now = new Date().toISOString();
      set(state => ({
        sourcebooks: [
          ...state.sourcebooks,
          {
            id: data.id,
            source_name: sourceName,
            status: 'uploaded' as const,
            game_data_status: 'pending' as const,
            enabled: false,
            error_message: null,
            uploaded_at: now,
            extraction_categories_done: null,
            extraction_categories_total: null,
          },
        ],
        loading: false,
      }));
      return data.id;
    } catch (err) {
      console.error('[sourcebookStore] uploadSourcebook:', err);
      set({ error: 'Failed to upload sourcebook. Please try again.', loading: false });
      throw err;
    }
  },

  deleteSourcebook: async (id: string) => {
    get().stopPolling(id);
    set({ loading: true, error: null });
    try {
      await apiClient.delete(`/api/sourcebooks/${encodeURIComponent(id)}`);
      set(state => ({
        sourcebooks: state.sourcebooks.filter(s => s.id !== id),
        loading: false,
      }));
      // Server reloads game data on delete; refresh the client catalog snapshot.
      void useCatalogStore.getState().refresh();
    } catch (err) {
      console.error('[sourcebookStore] deleteSourcebook:', err);
      set({ error: 'Failed to delete sourcebook. Please try again.', loading: false });
      throw err;
    }
  },

  toggleEnabled: async (id: string, enabled: boolean) => {
    set({ error: null });
    try {
      await apiClient.patch<{ id: string; enabled: boolean }>(
        `/api/sourcebooks/${encodeURIComponent(id)}/enabled`,
        { enabled }
      );
      set(state => ({
        sourcebooks: state.sourcebooks.map(s =>
          s.id === id ? { ...s, enabled } : s
        ),
        catalogVersion: (state.catalogVersion + 1) % Number.MAX_SAFE_INTEGER,
      }));
      // Server reloads game data on enable/disable; refresh the client catalog snapshot.
      void useCatalogStore.getState().refresh();
    } catch (err) {
      console.error('[sourcebookStore] toggleEnabled:', err);
      set({ error: 'Failed to update sourcebook. Please try again.' });
      throw err;
    }
  },

  startPolling: (id: string) => {
    // Don't start a second interval if already polling
    if (pollingIntervals.has(id)) return;

    set(state => ({
      pollingIds: new Set([...state.pollingIds, id]),
      pollingStartTimes: new Map([...state.pollingStartTimes, [id, Date.now()]]),
    }));

    const interval = setInterval(async () => {
      const { pollingStartTimes, sourcebooks } = get();
      const startTime = pollingStartTimes.get(id);

      // Timeout check: 15 minutes
      if (startTime && Date.now() - startTime > POLL_TIMEOUT_MS) {
        get().stopPolling(id);
        const timedOut = get().sourcebooks.find(s => s.id === id);
        const name = timedOut?.source_name ?? 'Unknown';
        set(state => ({
          sourcebooks: state.sourcebooks.map(s =>
            s.id === id
              ? { ...s, status: 'error', error_message: 'Import timed out. Please retry.' }
              : s
          ),
          error: `Import timed out for "${name}". Please retry.`,
        }));
        return;
      }

      try {
        const data = await apiClient.get<{ sourcebooks: Array<{
          id: string;
          source_name: string | null;
          status: DocumentStatus;
          game_data_status: GameDataStatus;
          enabled: number;
          error_message: string | null;
          uploaded_at: string;
          extraction_categories_done: number | null;
          extraction_categories_total: number | null;
        }> }>('/api/sourcebooks');

        const updated = data.sourcebooks.find(s => s.id === id);
        if (!updated) {
          // DB record not yet created (background processSourcebook still running).
          // Keep polling — timeout handles cleanup if it never appears.
          return;
        }

        const normalizedUpdated: UploadedSourcebook = { ...updated, enabled: !!updated.enabled };

        set(state => {
          const exists = state.sourcebooks.some(s => s.id === id);
          if (exists) {
            return { sourcebooks: state.sourcebooks.map(s => s.id === id ? normalizedUpdated : s) };
          }
          // Book appeared in DB after the initial fetchSourcebooks() returned — add it now.
          return { sourcebooks: [...state.sourcebooks, normalizedUpdated] };
        });

        // Stop polling when both pipelines reach terminal state
        if (isTerminal(normalizedUpdated)) {
          get().stopPolling(id);
          // Every finished extraction (complete, failed, no data) rewrites the expansion file and the backend reloads
          // its catalog, so the renderer snapshot is refreshed for each; the 'error' path writes nothing (#285).
          if (isGameDataFinished(normalizedUpdated.game_data_status)) {
            void useCatalogStore.getState().refresh();
          }
          // Surface background processing errors as a visible banner so the user
          // is notified even when no registry card slot is visible for this sourcebook.
          const ragFailed = normalizedUpdated.status === 'error';
          const gameFailed =
            normalizedUpdated.game_data_status === 'error' ||
            normalizedUpdated.game_data_status === 'extraction_failed';
          if (ragFailed || gameFailed) {
            const name = normalizedUpdated.source_name ?? 'Unknown';
            const detail = normalizedUpdated.game_data_status === 'extraction_failed'
              ? 'Catalog extraction returned 0 items — check timeout or sourcebook content'
              : (normalizedUpdated.error_message ?? 'Processing failed');
            set({ error: `Import failed for "${name}": ${detail}` });
          }
        }
      } catch (err) {
        console.error(`[sourcebookStore] poll tick for ${id}:`, err); // nosemgrep: unsafe-formatstring
        // Don't stop polling on transient errors; let timeout handle it
      }

      // Suppress unused variable warning from closing over sourcebooks
      void sourcebooks;
    }, POLL_INTERVAL_MS);

    pollingIntervals.set(id, interval);
  },

  stopPolling: (id: string) => {
    const interval = pollingIntervals.get(id);
    if (interval !== undefined) {
      clearInterval(interval);
      pollingIntervals.delete(id);
    }
    set(state => {
      const newPollingIds = new Set(state.pollingIds);
      newPollingIds.delete(id);
      const newStartTimes = new Map(state.pollingStartTimes);
      newStartTimes.delete(id);
      return { pollingIds: newPollingIds, pollingStartTimes: newStartTimes };
    });
  },

  stopAllPolling: () => {
    const { pollingIds } = get();
    for (const id of pollingIds) {
      get().stopPolling(id);
    }
  },
}));
