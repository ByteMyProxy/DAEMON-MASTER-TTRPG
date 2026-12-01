import { create } from 'zustand';
import { apiClient, resolvedBaseUrl, getAuthHeaders, type SourcebookStage, type SourcebookStatusReply } from '@/lib/api';
import type { DocumentStatus, GameDataStatus } from '@shared/types/rag';
import { isGameDataFinished, isImportActive } from '@shared/types/rag';
import { useCatalogStore } from './catalogStore';
import { useOnboardingStore } from './onboardingStore';
import type { ListState, ListStatus } from '@/lib/sourcebookRegistry';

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
  /** #255: the server-projected filename (`projectFilename`), or the staged file name on the optimistic row. */
  filename?: string | null;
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
  /**
   * #255 (S1c): whether `sourcebooks` reflects the server list. Set only by fetchSourcebooks ('loaded'/'failed') and a
   * successful resumeActiveImports list GET ('loaded'); upload, delete, toggle and import never touch it.
   */
  listStatus: ListStatus;
  pollingIds: Set<string>;
  loading: boolean;
  error: string | null;
  /** Fixed-text notice for an import whose new edition was rejected (#273); null when there is nothing to show. */
  importNotice: string | null;
  catalogVersion: number;
  fetchSourcebooks: () => Promise<void>;
  /** #254: one list GET, merge, then poll every in-progress import. Single-flight, never rejects, never touches loading/error; a successful GET sets listStatus 'loaded' (#255 A7). */
  resumeActiveImports: () => Promise<void>;
  uploadSourcebook: (file: File, sourceName: string) => Promise<string>;
  deleteSourcebook: (id: string) => Promise<void>;
  toggleEnabled: (id: string, enabled: boolean) => Promise<void>;
  startPolling: (id: string) => void;
  stopPolling: (id: string) => void;
  stopAllPolling: () => void;
  /** #254 (A5): bring the next tick forward (tab visible again); no-op while a tick runs or nothing is polled. */
  pollSoon: () => void;
  dismissImportNotice: () => void;
}

const POLL_INTERVAL_MS = 3000;
const HIDDEN_POLL_MS = 30_000;
const MAX_BACKOFF_MS = 60_000;
const POLL_TIMEOUT_MS = 15 * 60 * 1000; // 15 minutes of successful polls without progress
const RESUME_SKIP_MS = 15 * 60 * 1000;  // a timed-out id is not resumed again within this window unless it carries stage
const BUSY_ERROR = 'The sourcebook is busy, try again later.';
const LIST_TIMEOUT_MS = 15_000; // A4: a hung list GET ends 'failed' instead of leaving the upload gate closed

// #254: one store-level polling tick for every polled id (gate-4: one GET /api/sourcebooks per tick per tab,
// backoff on errors, slow while hidden). Module-level so timer handles are not stored in Zustand state.
let tickTimer: ReturnType<typeof setTimeout> | null = null;
let tickRunning = false;          // T1-N1: a running tick owns the chain; ensureTick never starts a second one
let delayMs = POLL_INTERVAL_MS;   // backoff delay; reset to 3 s by every successful list GET
const quietMs = new Map<string, number>();   // successful-poll time without progress, per id
const prevAt = new Map<string, number>();    // time of the previous poll answer (or start), per id
const failedSince = new Set<string>();       // ids whose last poll failed: the next answer adds no quiet time
const resumedIds = new Set<string>();        // ids polled by resume/enable: stop silently once not active
const timedOutAt = new Map<string, number>();
const tombstones = new Set<string>();        // deleted ids: never merged back or polled again
const terminalGen = new Map<string, number>(); // A4: generation at which an id reached terminal
let gen = 0;
let resumeInFlight: Promise<void> | null = null;

type SourcebookListRow = Omit<UploadedSourcebook, 'enabled'> & { enabled: number };

function isStage(value: unknown): value is SourcebookStage {
  return value === 'queued' || value === 'active';
}

function normalizeRow(doc: SourcebookListRow): UploadedSourcebook {
  const { stage, ...rest } = doc;
  return { ...rest, enabled: !!doc.enabled, ...(isStage(stage) ? { stage } : {}) };
}

/** A status, game_data_status or extraction-progress change counts as progress (A6). */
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

function isVisible(): boolean {
  return typeof document === 'undefined' || document.visibilityState === 'visible';
}

function errorStatus(err: unknown): unknown {
  return typeof err === 'object' && err !== null ? (err as { status?: unknown }).status : undefined;
}

function errorName(err: unknown): string {
  return err instanceof Error ? err.name : 'unknown';
}

export interface MergeContext {
  pollingIds: ReadonlySet<string>;
  tombstones: ReadonlySet<string>;
  terminalGen: ReadonlyMap<string, number>;
  /** Generation captured when the list request started. */
  g0: number;
}

/**
 * #254: merge a list reply into the local rows. Server rows replace local rows by id, except a row whose id reached
 * terminal after the request started (the local row wins); a local row absent from the reply is kept only while its id
 * is polled (the optimistic card); tombstoned (deleted) ids are dropped.
 */
export function mergeRows(local: UploadedSourcebook[], server: UploadedSourcebook[], ctx: MergeContext): UploadedSourcebook[] {
  const localById = new Map(local.map(s => [s.id, s]));
  const serverIds = new Set(server.map(s => s.id));
  const merged: UploadedSourcebook[] = [];
  for (const row of server) {
    if (ctx.tombstones.has(row.id)) continue;
    const localRow = localById.get(row.id);
    const finishedSince = (ctx.terminalGen.get(row.id) ?? -1) > ctx.g0;
    merged.push(finishedSince && localRow ? localRow : row);
  }
  for (const row of local) {
    if (!serverIds.has(row.id) && ctx.pollingIds.has(row.id) && !ctx.tombstones.has(row.id)) merged.push(row);
  }
  return merged;
}

/** #255 (S1c): the only way the upload form reads list state; use as `useSourcebookStore(useShallow(selectListState))`. */
export const selectListState = (s: Pick<SourcebookState, 'listStatus' | 'sourcebooks'>): ListState => ({
  status: s.listStatus,
  items: s.sourcebooks,
});

export const useSourcebookStore = create<SourcebookState>((set, get) => {
  const isLive = (id: string) => get().pollingIds.has(id) && !tombstones.has(id);
  const mergeCtx = (g0: number): MergeContext => ({ pollingIds: get().pollingIds, tombstones, terminalGen, g0 });

  function schedule(ms: number) {
    tickTimer = setTimeout(() => { void tick(); }, ms);
  }

  function ensureTick() {
    if (tickTimer !== null || tickRunning) return;
    schedule(POLL_INTERVAL_MS);
  }

  /** Records one poll answer for id; returns the quiet time. Progress resets it; a failed previous poll adds none. */
  function noteAnswer(id: string, progress: boolean): number {
    const now = Date.now();
    const q = progress ? 0 : (quietMs.get(id) ?? 0) + (failedSince.has(id) ? 0 : now - (prevAt.get(id) ?? now));
    quietMs.set(id, q);
    prevAt.set(id, now);
    failedSince.delete(id);
    return q;
  }

  function timeOut(id: string) {
    get().stopPolling(id);
    timedOutAt.set(id, Date.now());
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
  }

  function applyRow(id: string, row: UploadedSourcebook) {
    const previous = get().sourcebooks.find(s => s.id === id);
    // A1: 'extracting' is live server truth on every extraction path, including those that hold no ingest claim.
    const q = noteAnswer(id, row.stage !== undefined || progressChanged(previous, row) || row.game_data_status === 'extracting');

    set(state => state.sourcebooks.some(s => s.id === id)
      ? { sourcebooks: state.sourcebooks.map(s => s.id === id ? row : s) }
      // Book appeared in DB after the initial fetch returned: add it now.
      : { sourcebooks: [...state.sourcebooks, row] });

    // Stop polling when both pipelines reach terminal state
    if (isTerminal(row)) {
      get().stopPolling(id);
      terminalGen.set(id, ++gen);
      // Every finished extraction (complete, failed, no data) rewrites the expansion file and the backend reloads
      // its catalog, so the renderer snapshot is refreshed for each; the 'error' path writes nothing (#285).
      if (isGameDataFinished(row.game_data_status)) {
        void useCatalogStore.getState().refresh();
      }
      void useOnboardingStore.getState().fetchSignal();
      // Surface background processing errors as a visible banner so the user
      // is notified even when no registry card slot is visible for this sourcebook.
      const ragFailed = row.status === 'error';
      const gameFailed = row.game_data_status === 'error' || row.game_data_status === 'extraction_failed';
      if (ragFailed || gameFailed) {
        const name = row.source_name ?? 'Unknown';
        const detail = row.game_data_status === 'extraction_failed'
          ? 'Catalog extraction returned 0 items — check timeout or sourcebook content'
          : (row.error_message ?? 'Processing failed');
        set({ error: `Import failed for "${name}": ${detail}` });
      }
      return;
    }
    // A resumed id that is not an import (a rebuild's claim, a pending row that started nothing) stops silently.
    if (resumedIds.has(id) && !isImportActive(row)) {
      get().stopPolling(id);
      return;
    }
    if (q >= POLL_TIMEOUT_MS) timeOut(id);
  }

  /**
   * One `/:id/status` call for an id absent from the list (404 -> keep polling until the timeout).
   * Returns true when the call failed (429, network): the tick then backs off like a failed list GET.
   */
  async function pollStatus(id: string, listed: UploadedSourcebook[]): Promise<boolean> {
    let reply: SourcebookStatusReply;
    try {
      reply = await apiClient.get<SourcebookStatusReply>(`/api/sourcebooks/${encodeURIComponent(id)}/status`);
    } catch (err) {
      if (!isLive(id)) return false;
      // A 404 is an answer (the row does not exist yet); any other failure (429, network) is a failed poll (T1-A6).
      if (errorStatus(err) === 404) {
        if (noteAnswer(id, false) >= POLL_TIMEOUT_MS) timeOut(id);
        return false;
      }
      failedSince.add(id);
      return true;
    }
    if (!isLive(id)) return false;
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
      return false;
    }
    const r = reply as { stage?: unknown; game_data_status?: unknown };
    if (noteAnswer(id, isStage(r.stage) || r.game_data_status === 'extracting') >= POLL_TIMEOUT_MS) timeOut(id);
    return false;
  }

  /** Doubles the backoff (capped) and returns the next delay with 0-20% jitter. */
  function backoff(): number {
    delayMs = Math.min(delayMs * 2, MAX_BACKOFF_MS);
    const next = delayMs + Math.floor(Math.random() * 0.2 * delayMs);
    return isVisible() ? next : Math.max(next, HIDDEN_POLL_MS);
  }

  async function tick() {
    tickTimer = null;
    if (get().pollingIds.size === 0) return;
    tickRunning = true;
    let next = POLL_INTERVAL_MS;
    try {
      const ids = [...get().pollingIds];
      let listed: UploadedSourcebook[];
      try {
        const data = await apiClient.get<{ sourcebooks: SourcebookListRow[] }>('/api/sourcebooks');
        listed = (data?.sourcebooks ?? []).map(normalizeRow);
      } catch (err) {
        // 429, network or abort: no row applied, no quiet time for anyone; exponential backoff with jitter.
        console.warn('[sourcebookStore] poll tick failed:', errorName(err));
        for (const id of ids) failedSince.add(id);
        next = backoff();
        return;
      }
      const prevDelay = delayMs;
      delayMs = POLL_INTERVAL_MS;
      next = isVisible() ? POLL_INTERVAL_MS : HIDDEN_POLL_MS;
      let statusFailed = false;
      for (const id of ids) {
        if (!isLive(id)) continue; // T1-A3: stopped or deleted while an earlier await ran
        const row = listed.find(s => s.id === id);
        // The row is not in the list yet (the 202 returns before the INSERT), or it is gone because the new
        // edition was adopted or rejected (#273 appendix §D.7): the status reply tells which.
        if (row) applyRow(id, row);
        else if (statusFailed) failedSince.add(id); // one failed status call skips the rest of this tick
        else statusFailed = await pollStatus(id, listed);
      }
      // A failed status call (429, network) backs off from the previous delay, as a failed list GET does.
      if (statusFailed) {
        delayMs = prevDelay;
        next = backoff();
      }
    } finally {
      tickRunning = false;
      if (get().pollingIds.size > 0 && tickTimer === null) schedule(next);
    }
  }

  /** Starts polling every in-progress import in a list reply (resume, fetch). */
  function startActive(server: UploadedSourcebook[], g0: number) {
    const now = Date.now();
    for (const row of server) {
      if (tombstones.has(row.id) || (terminalGen.get(row.id) ?? -1) > g0) continue;
      if (!isImportActive(row) || get().pollingIds.has(row.id)) continue;
      const lastTimeout = timedOutAt.get(row.id);
      if (lastTimeout !== undefined && now - lastTimeout < RESUME_SKIP_MS && row.stage === undefined) continue;
      get().startPolling(row.id);
      resumedIds.add(row.id);
    }
  }

  return {
    sourcebooks: [],
    listStatus: 'loading',
    pollingIds: new Set(),
    loading: false,
    error: null,
    importNotice: null,
    catalogVersion: 0,

    fetchSourcebooks: async () => {
      set({ loading: true, error: null });
      const g0 = gen;
      // setTimeout (not AbortSignal.timeout) so fake timers can drive it.
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), LIST_TIMEOUT_MS);
      try {
        const data = await apiClient.get<{ sourcebooks: SourcebookListRow[] }>('/api/sourcebooks', controller.signal);
        // Normalize enabled: SQLite returns 0/1 (number); normalize to boolean for consistency
        const server: UploadedSourcebook[] = (data.sourcebooks ?? []).map(normalizeRow);
        set(state => ({ sourcebooks: mergeRows(state.sourcebooks, server, mergeCtx(g0)), loading: false, listStatus: 'loaded' }));
        startActive(server, g0);
      } catch (err) {
        console.error('[sourcebookStore] fetchSourcebooks:', err);
        set({ error: 'Failed to load sourcebooks. Please try again.', loading: false, listStatus: 'failed' });
      } finally {
        clearTimeout(timer);
      }
    },

    resumeActiveImports: () => {
      if (resumeInFlight) return resumeInFlight;
      // The polling tick is backing off (429 or network): a focus resume would only add requests.
      if (delayMs > POLL_INTERVAL_MS) return Promise.resolve();
      const p: Promise<void> = (async () => {
        const g0 = gen;
        try {
          const data = await apiClient.get<{ sourcebooks: SourcebookListRow[] }>('/api/sourcebooks');
          const server: UploadedSourcebook[] = (data?.sourcebooks ?? []).map(normalizeRow);
          set(state => ({ sourcebooks: mergeRows(state.sourcebooks, server, mergeCtx(g0)), listStatus: 'loaded' }));
          startActive(server, g0);
        } catch (err) {
          console.warn('[sourcebookStore] resume failed:', errorName(err));
        }
      })().finally(() => {
        if (resumeInFlight === p) resumeInFlight = null;
      });
      resumeInFlight = p;
      return p;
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
        // Optimistic insert: show card immediately. 'uploaded' is the earliest valid DocumentStatus that keeps
        // isImportInProgress() returning true until polling syncs authoritative data from the server. The backend
        // 202 returns before the DB INSERT runs; mergeRows keeps this card while its id is polled.
        const now = new Date().toISOString();
        // A1: a 202 can return an id already in the list (a same-hash upload that rebuilds the existing row).
        set(state => state.sourcebooks.some(s => s.id === data.id) ? { loading: false } : ({
          sourcebooks: [
            ...state.sourcebooks,
            {
              id: data.id,
              source_name: sourceName,
              // F5: the staged name, so a re-stage of the same file before the next list compares equal stems.
              filename: file.name,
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
        // #254 (A8): poll in the same synchronous block, so a list reply in flight cannot drop the card.
        get().startPolling(data.id);
        return data.id;
      } catch (err) {
        console.error('[sourcebookStore] uploadSourcebook:', err);
        set({ error: 'Failed to upload sourcebook. Please try again.', loading: false });
        throw err;
      }
    },

    deleteSourcebook: async (id: string) => {
      const wasPolling = get().pollingIds.has(id);
      get().stopPolling(id);
      set({ loading: true, error: null });
      try {
        await apiClient.delete(`/api/sourcebooks/${encodeURIComponent(id)}`);
        // A5: a list reply started before this delete never resurrects the row.
        tombstones.add(id);
        gen++;
        set(state => ({
          sourcebooks: state.sourcebooks.filter(s => s.id !== id),
          loading: false,
        }));
        // Server reloads game data on delete; refresh the client catalog snapshot.
        void useCatalogStore.getState().refresh();
      } catch (err) {
        console.error('[sourcebookStore] deleteSourcebook:', err);
        // The row still exists (e.g. 409 while ingesting): keep following its import.
        if (wasPolling) get().startPolling(id);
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
        const previous = get().sourcebooks.find(s => s.id === id);
        set(state => ({
          sourcebooks: state.sourcebooks.map(s =>
            s.id === id ? { ...s, enabled } : s
          ),
          catalogVersion: (state.catalogVersion + 1) % Number.MAX_SAFE_INTEGER,
        }));
        // T1-N2: enabling a pending book starts its extraction on the server; poll it from here. As a resumed id,
        // a row that started nothing stops silently on its first inactive reply instead of timing out.
        if (enabled && previous?.game_data_status === 'pending' && !get().pollingIds.has(id)) {
          get().startPolling(id);
          resumedIds.add(id);
        }
        // Server reloads game data on enable/disable; refresh the client catalog snapshot.
        void useCatalogStore.getState().refresh();
      } catch (err) {
        console.error('[sourcebookStore] toggleEnabled:', err);
        // A10: a 409 (a claim is held) gets fixed text, never server text.
        set({ error: errorStatus(err) === 409 ? BUSY_ERROR : 'Failed to update sourcebook. Please try again.' });
        throw err;
      }
    },

    startPolling: (id: string) => {
      if (get().pollingIds.has(id) || tombstones.has(id)) return;
      quietMs.set(id, 0);
      prevAt.set(id, Date.now());
      failedSince.delete(id);
      set(state => ({ pollingIds: new Set([...state.pollingIds, id]) }));
      ensureTick();
    },

    stopPolling: (id: string) => {
      quietMs.delete(id);
      prevAt.delete(id);
      failedSince.delete(id);
      resumedIds.delete(id);
      set(state => {
        const newPollingIds = new Set(state.pollingIds);
        newPollingIds.delete(id);
        return { pollingIds: newPollingIds };
      });
      if (get().pollingIds.size === 0) {
        if (tickTimer !== null) clearTimeout(tickTimer);
        tickTimer = null;
        delayMs = POLL_INTERVAL_MS;
      }
    },

    stopAllPolling: () => {
      const { pollingIds } = get();
      for (const id of pollingIds) {
        get().stopPolling(id);
      }
    },

    pollSoon: () => {
      if (tickRunning || get().pollingIds.size === 0) return;
      if (tickTimer !== null) clearTimeout(tickTimer);
      // delayMs is 3 s unless the last poll failed, so a visibility return never skips the backoff.
      // 0-20% jitter so several tabs regaining focus together do not poll in step.
      schedule(delayMs + Math.floor(Math.random() * 0.2 * delayMs));
    },

    dismissImportNotice: () => set({ importNotice: null }),
  };
});
