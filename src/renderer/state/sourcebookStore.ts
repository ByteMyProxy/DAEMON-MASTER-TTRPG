import { create } from 'zustand';
import { apiClient, resolvedBaseUrl, getAuthHeaders, type SourcebookStage, type SourcebookStatusReply } from '@/lib/api';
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
  /** #273 (O22, O24): 'queued' while waiting on a slot, 'active' while the ingest claim is held; absent otherwise. */
  stage?: SourcebookStage;
}

/** #273 (appendix §D.7): the one fixed banner for every new edition that was not installed (never server text). */
export const EDITION_NOT_INSTALLED_NOTICE = 'The new edition was not installed. The previous edition is kept.';

interface SourcebookState {
  sourcebooks: UploadedSourcebook[];
  pollingIds: Set<string>;
  pollingStartTimes: Map<string, number>;
  loading: boolean;
  error: string | null;
  /** Fixed-text notice for an import whose new edition was rejected (#273); null when there is nothing to show. */
  importNotice: string | null;
  catalogVersion: number;
  fetchSourcebooks: () => Promise<void>;
  uploadSourcebook: (file: File, sourceName: string) => Promise<string>;
  deleteSourcebook: (id: string) => Promise<void>;
  toggleEnabled: (id: string, enabled: boolean) => Promise<void>;
  startPolling: (id: string) => void;
  stopPolling: (id: string) => void;
  stopAllPolling: () => void;
  dismissImportNotice: () => void;
}

// Module-level maps so interval and timer IDs are not stored in serializable Zustand state
const pollingIntervals = new Map<string, ReturnType<typeof setInterval>>();
const pollingTimeouts = new Map<string, ReturnType<typeof setTimeout>>();

const POLL_INTERVAL_MS = 3000;
const POLL_TIMEOUT_MS = 15 * 60 * 1000; // 15 minutes without progress

type SourcebookListRow = Omit<UploadedSourcebook, 'enabled'> & { enabled: number };

function isStage(value: unknown): value is SourcebookStage {
  return value === 'queued' || value === 'active';
}

function normalizeRow(doc: SourcebookListRow): UploadedSourcebook {
  const { stage, ...rest } = doc;
  return { ...rest, enabled: !!doc.enabled, ...(isStage(stage) ? { stage } : {}) };
}

/** A status, game_data_status or extraction-progress change restarts the import timer (A6). */
function progressChanged(prev: UploadedSourcebook | undefined, next: UploadedSourcebook): boolean {
  if (!prev) return true;
  return prev.status !== next.status
    || prev.game_data_status !== next.game_data_status
    || prev.extraction_categories_done !== next.extraction_categories_done
    || prev.extraction_categories_total !== next.extraction_categories_total;
}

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
  importNotice: null,
  catalogVersion: 0,

  fetchSourcebooks: async () => {
    set({ loading: true, error: null });
    try {
      const data = await apiClient.get<{ sourcebooks: SourcebookListRow[] }>('/api/sourcebooks');
      // Normalize enabled: SQLite returns 0/1 (number); normalize to boolean for consistency
      const sourcebooks: UploadedSourcebook[] = (data.sourcebooks ?? []).map(normalizeRow);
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
      // A1: a 202 can return an id already in the list (a same-hash upload that rebuilds the existing row).
      set(state => state.sourcebooks.some(s => s.id === data.id) ? { loading: false } : ({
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

    // The timeout fires POLL_TIMEOUT_MS after the last sign of progress (A6, O24): a status, game_data_status or
    // progress change, or any reply (list row or /:id/status) that carries `stage`.
    const armTimeout = () => {
      const previous = pollingTimeouts.get(id);
      if (previous !== undefined) clearTimeout(previous);
      pollingTimeouts.set(id, setTimeout(() => {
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
      }, POLL_TIMEOUT_MS));
      set(state => ({ pollingStartTimes: new Map([...state.pollingStartTimes, [id, Date.now()]]) }));
    };

    set(state => ({ pollingIds: new Set([...state.pollingIds, id]) }));
    armTimeout();

    const interval = setInterval(async () => {
      try {
        const data = await apiClient.get<{ sourcebooks: SourcebookListRow[] }>('/api/sourcebooks');
        if (!pollingIntervals.has(id)) return;

        const updated = data.sourcebooks.find(s => s.id === id);
        if (!updated) {
          // The row is not in the list yet (the 202 returns before the INSERT), or it is gone because the new
          // edition was adopted or rejected (#273 appendix §D.7): the status reply tells which.
          await pollStatus(data.sourcebooks.map(normalizeRow));
          return;
        }

        const normalizedUpdated = normalizeRow(updated);
        const previous = get().sourcebooks.find(s => s.id === id);
        if (normalizedUpdated.stage || progressChanged(previous, normalizedUpdated)) armTimeout();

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
    }, POLL_INTERVAL_MS);

    /** One `/:id/status` call for an id absent from the list (404 -> keep polling until the timeout). */
    const pollStatus = async (listed: UploadedSourcebook[]) => {
      let reply: SourcebookStatusReply;
      try {
        reply = await apiClient.get<SourcebookStatusReply>(`/api/sourcebooks/${encodeURIComponent(id)}/status`);
      } catch {
        return;
      }
      if (!pollingIntervals.has(id)) return;
      if ('superseded_by' in reply && typeof reply.superseded_by === 'string') {
        const keptId = reply.superseded_by;
        get().stopPolling(id);
        const kept = listed.find(s => s.id === keptId);
        set(state => {
          const others = state.sourcebooks.filter(s => s.id !== id);
          const sourcebooks = kept
            ? (others.some(s => s.id === keptId) ? others.map(s => s.id === keptId ? kept : s) : [...others, kept])
            : others;
          // ADOPT installs the same text under the kept row: nothing to tell. Any other word (rejected_* or
          // unknown) gets the one fixed banner; the outcome word itself is never shown.
          return reply.outcome === 'adopted_same_text' ? { sourcebooks } : { sourcebooks, importNotice: EDITION_NOT_INSTALLED_NOTICE };
        });
        return;
      }
      if (isStage((reply as { stage?: unknown }).stage)) armTimeout();
    };

    pollingIntervals.set(id, interval);
  },

  stopPolling: (id: string) => {
    const interval = pollingIntervals.get(id);
    if (interval !== undefined) {
      clearInterval(interval);
      pollingIntervals.delete(id);
    }
    const timeout = pollingTimeouts.get(id);
    if (timeout !== undefined) {
      clearTimeout(timeout);
      pollingTimeouts.delete(id);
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

  dismissImportNotice: () => set({ importNotice: null }),
}));
