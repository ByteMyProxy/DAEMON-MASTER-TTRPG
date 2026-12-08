// #273 Phase 5 swap package: replace a global sourcebook's edition when a PDF with a new hash is uploaded for an
// existing name (plan .omc/02_plans/resolved/issue-273.md §5.5; appendix §D.1-D.8, §G.2, §J.2).
//
// The `swap_journal` table (v35) is the only journal: one row per name, phases building -> tested -> committed, or
// building -> adopting (ADOPT), or -> aborted. `committed` is written inside the transaction that deletes the old row,
// so ABORT never deletes the only edition; from 5(d) on every failure rolls forward. Every dependency that another
// owner implements (conversion, pdfStore, processUpload, vectors, self-test, extraction, outcome map) is injected.
import nodeFs from 'fs';
import path from 'path';
import type Database from 'better-sqlite3';
import { ConflictError } from '../../../shared/errors.js';
import * as extractionGuard from '../../utils/extractionGuard.js';
import { SOURCEBOOK_IMPORT_IN_PROGRESS_ERROR } from '../../utils/extractionGuard.js';
import type { SlotRunResult } from '../../utils/isolatedChild.js';
import { markdownFileHash, type MarkdownExtractor } from '../markdown/MarkdownExtractor.js';
import { SOURCE_NAME_REGEX, type CollectionTarget, type VectorizationService } from '../rag/VectorizationService.js';
import { INDEXING_SLOT_WAIT_MS, MAX_INDEX_MD_BYTES, SIDECAR_MAX_READ } from '../recovery/caps.js';
import { SHA256_RE } from '../recovery/types.js';
import { sweepOrphanAnswers } from '../recovery/llmAssist/cache.js';
import { sweepOrphanOcr } from '../recovery/ocr/ocrStore.js';
import { isValidUUID } from '../../../shared/utils/uuid.js';

// ---------------------------------------------------------------------------------------------------------------
// Types and dependencies
// ---------------------------------------------------------------------------------------------------------------

export const SWAP_PHASES = ['building', 'tested', 'adopting', 'committed', 'aborted'] as const;
export type SwapPhase = (typeof SWAP_PHASES)[number];

export interface JournalRow {
  name: string;
  old_id: string;
  new_id: string;
  new_pdf_sha: string;
  phase: SwapPhase;
  updated_at: string;
}

export type SwapRejection = 'rejected_selftest' | 'rejected_busy' | 'rejected_error' | 'rejected_partial';
export type SwapOutcome = 'swapped' | 'adopted_same_text' | SwapRejection;

/** Fixed 409 text when the name has more than one non-disposable global row (D.8). */
export const SWAP_NAME_CONFLICT_ERROR = 'Another sourcebook uses this name; delete it first';


export interface SwapDirs {
  /** `<data>/sourcebook-md`: `<name>.{docling.md,textlayer.json.gz,regions.json,md}` and their `.tmp`. */
  cacheDir: string;
  /** `<data>/expansions/staging`: `<name>.md` and `<name>.md.tmp`. */
  stagingDir: string;
  /** `<data>/expansions`: `<name>.json.disabled`. */
  expansionsDir: string;
  /** `PDF_DIR`: `<sha>.pdf` and `<sha>.pdf.tmp` (existence checks only; pdfStore owns the writes). */
  pdfDir: string;
}

export type SwapFs = Pick<typeof nodeFs, 'existsSync' | 'renameSync' | 'unlinkSync' | 'readFileSync' | 'writeFileSync' | 'statSync'>;

export type SwapGuards = Pick<
  typeof extractionGuard,
  | 'isIngestingName' | 'isIngesting' | 'isDeleting' | 'isDeletingName' | 'rejectIfDeletingName' | 'rejectIfExtracting'
  | 'beginIngest' | 'endIngest'
>;

/** The kept-PDF store (appendix §G, Fable `pdfStore.ts`), as the swap uses it. */
export interface SwapPdfStore {
  /** Renames `<sha>.pdf.tmp` to `<sha>.pdf` when this process copied it and `<sha>.pdf` is absent; else a no-op. */
  renameTmp(sha: string): void;
  /** True when `<sha>.pdf` exists or this process holds a completed copy in `<sha>.pdf.tmp` (G.1 `copied`). */
  canCommit(sha: string): boolean;
  /** Drops this import's `retain` (taken by `stage` during the conversion). */
  release(sha: string): void;
  /** No claim and no row with the hash -> unlink `<sha>.pdf` and `<sha>.pdf.tmp`. Synchronous. */
  releaseIfUnreferenced(sha: string): void;
  /** #335: in-flight claim count, read by `sweepOrphanOcr` (absent: every sha counts as claimed). */
  refcount?(sha: string): number;
}

/** Dependencies of the synchronous journal operations (ABORT's synchronous part, roll forward, ADOPT finish, replay). */
export interface SwapCoreDeps {
  db: { getDatabase(): Database.Database };
  dirs: SwapDirs;
  pdfStore: SwapPdfStore;
  /** `importOutcomes.record` (Fable, D.7). */
  recordOutcome(newId: string, entry: { outcome: string; kept_id: string }): void;
  fs?: SwapFs;
  guards?: SwapGuards;
  /** Fixed log lines only; default `console.log`. */
  log?(line: string): void;
}

/**
 * `removeVectorsByDocumentId` deletes by `document_id` metadata, works with 0 `text_chunks` rows and throws on a
 * Chroma failure; `vectorizeDocument` without options sets the row `ready` (D.6).
 */
export type SwapVectors = Pick<VectorizationService, 'removeVectorsByDocumentId' | 'vectorizeDocument'>;

/** Result of step 2 (Fable's conversion + compose pipeline, run inside `doclingSlot`). */
export type SwapConversion =
  | { status: 'busy' }
  | {
    status: 'ok';
    /** The new sidecar's `textlayer_status`; ADOPT requires `'ok'` (NEW-3). */
    textlayerStatus: 'ok' | 'partial';
    /** The conversion nonce (block sentinels), passed to `processUpload` as `blockNonce`. */
    nonce: string | null;
    /** Synchronous: replaces the region rows of `docId` with this conversion's regions (called inside transactions). */
    writeRegionRows(docId: string): void;
  };

export interface SwapDeps extends SwapCoreDeps {
  vectors: SwapVectors;
  /**
   * Step 2: convert and compose into `<name>.{docling.md,textlayer.json.gz,regions.json,md}.tmp`,
   * `staging/<name>.md.tmp` and `<sha>.pdf.tmp` (`pdfStore.stage`, which retains `newPdfSha` before anything can
   * fail). `busy` = a `doclingSlot` wait timeout. Throws on any other failure.
   */
  convert(input: { newId: string; name: string; newPdfSha: string }): Promise<SwapConversion>;
  /**
   * `processUpload(..., newId, { blockNonce, markdownText, leaveStatus: true })` adopts the step-1 placeholder from
   * the in-memory md (the `.md.tmp` at `filePath` is neither read nor unlinked) and leaves the row `chunking` (B-1).
   */
  markdownExtractor: Pick<MarkdownExtractor, 'processUpload'>;
  indexingSlot: { run<T>(fn: () => Promise<T> | T, opts?: { waitMs?: number }): Promise<SlotRunResult<T>> };
  runSelfTest(id: string, opts: { retry: false; mdPath: string; sidecarPath: string }): Promise<{ result: string }>;
  /** `extract(newId, stagingPath)` then `reloadGameData()` and `syncGameData()` (6(c)). */
  extract(newId: string, stagingPath: string): Promise<void>;
}

/** Phase S async cleanups also wait for Chroma (`waitForChromaDB`, 3 x 5 s). */
export interface SwapCleanupDeps extends SwapCoreDeps {
  vectors: Pick<SwapVectors, 'removeVectorsByDocumentId'>;
  waitForChromaDB(): Promise<boolean>;
}

const realGuards: SwapGuards = extractionGuard;

function fsOf(deps: SwapCoreDeps): SwapFs {
  return deps.fs ?? nodeFs;
}

function guardsOf(deps: SwapCoreDeps): SwapGuards {
  return deps.guards ?? realGuards;
}

function logOf(deps: SwapCoreDeps): (line: string) => void {
  return deps.log ?? ((line: string) => console.log(line)); // nosemgrep: console-log-express
}

function target(name: string): CollectionTarget {
  return { scope: 'global', sourceName: name };
}

// ---------------------------------------------------------------------------------------------------------------
// Paths (exact suffixes, appendix §G.2)
// ---------------------------------------------------------------------------------------------------------------

function confinedJoin(dir: string, file: string): string {
  // #438: a NUL in either part is refused like an escape (lexical otherwise; symlinks: #453).
  if (dir.includes('\0') || file.includes('\0')) throw new Error('swap: path outside its directory');
  const root = path.resolve(dir); // nosemgrep: path-join-resolve-traversal -- this IS the confinement check: resolved, then startsWith(root + sep)
  const p = path.resolve(root, file); // nosemgrep: path-join-resolve-traversal -- this IS the confinement check: resolved, then startsWith(root + sep)
  if (!p.startsWith(root + path.sep)) throw new Error('swap: path outside its directory');
  return p;
}

export interface SwapPaths {
  docling: { tmp: string; final: string };
  textlayer: { tmp: string; final: string };
  sidecar: { tmp: string; final: string };
  md: { tmp: string; final: string };
  staging: { tmp: string; final: string };
  disabled: string;
}

export function swapPaths(dirs: SwapDirs, name: string): SwapPaths {
  if (!SOURCE_NAME_REGEX.test(name)) throw new Error('swap: invalid source name');
  const base = path.basename(name);
  const pair = (dir: string, file: string) => ({ tmp: confinedJoin(dir, `${file}.tmp`), final: confinedJoin(dir, file) });
  return {
    docling: pair(dirs.cacheDir, `${base}.docling.md`),
    textlayer: pair(dirs.cacheDir, `${base}.textlayer.json.gz`),
    sidecar: pair(dirs.cacheDir, `${base}.regions.json`),
    md: pair(dirs.cacheDir, `${base}.md`),
    staging: pair(dirs.stagingDir, `${base}.md`),
    disabled: confinedJoin(dirs.expansionsDir, `${base}.json.disabled`),
  };
}

function readCapped(fs: SwapFs, p: string, maxBytes: number): string | null {
  try {
    const st = fs.statSync(p);
    if (!st.isFile() || st.size > maxBytes) return null;
    return fs.readFileSync(p, 'utf-8') as string;
  } catch {
    return null;
  }
}

/** Renames when the `.tmp` exists; one retry; never throws. True when nothing is left to rename. */
function renameRetry(deps: SwapCoreDeps, from: string, to: string): boolean {
  const fs = fsOf(deps);
  if (!fs.existsSync(from)) return true;
  for (let i = 0; i < 2; i++) {
    try {
      fs.renameSync(from, to);
      return true;
    } catch {
      // retried once below, then logged
    }
  }
  logOf(deps)('[swap] rename failed, journal kept for startup');
  return false;
}

function renamePdf(deps: SwapCoreDeps, sha: string): boolean {
  for (let i = 0; i < 2; i++) {
    try {
      deps.pdfStore.renameTmp(sha);
      return true;
    } catch {
      // retried once below, then logged
    }
  }
  logOf(deps)('[swap] rename failed, journal kept for startup');
  return false;
}

/** 5(d): companions, staging, PDF, sidecar, then `<name>.md` last (H.3 order). Attempts every file; never throws. */
function renameAll(deps: SwapCoreDeps, row: JournalRow): boolean {
  const p = swapPaths(deps.dirs, row.name);
  const results = [
    renameRetry(deps, p.docling.tmp, p.docling.final),
    renameRetry(deps, p.textlayer.tmp, p.textlayer.final),
    renameRetry(deps, p.staging.tmp, p.staging.final),
    renamePdf(deps, row.new_pdf_sha),
    renameRetry(deps, p.sidecar.tmp, p.sidecar.final),
    renameRetry(deps, p.md.tmp, p.md.final),
  ];
  return results.every(Boolean);
}

/**
 * Unlinks the name's `.tmp` set (exact suffixes, G.2) and the two `.ocr` temp files of a second (OCR) compose (#335
 * TIER 1 item 2). The PDF `.tmp` is pdfStore's (`releaseIfUnreferenced`).
 */
function unlinkTmps(deps: SwapCoreDeps, name: string): void {
  const fs = fsOf(deps);
  const p = swapPaths(deps.dirs, name);
  for (const f of [p.docling.tmp, p.textlayer.tmp, p.sidecar.tmp, p.md.tmp, p.staging.tmp, `${p.md.tmp}.ocr`, `${p.staging.tmp}.ocr`]) {
    try {
      if (fs.existsSync(f)) fs.unlinkSync(f);
    } catch {
      logOf(deps)('[swap] tmp unlink failed');
    }
  }
}

// ---------------------------------------------------------------------------------------------------------------
// Journal and row helpers
// ---------------------------------------------------------------------------------------------------------------

export function journalRow(db: Database.Database, name: string): JournalRow | undefined {
  return db.prepare('SELECT * FROM swap_journal WHERE name = ?').get(name) as JournalRow | undefined;
}

function setPhase(db: Database.Database, row: JournalRow, phase: SwapPhase): void {
  db.prepare('UPDATE swap_journal SET phase = ?, updated_at = ? WHERE name = ? AND new_id = ?')
    .run(phase, new Date().toISOString(), row.name, row.new_id);
}

function deleteJournal(db: Database.Database, row: JournalRow, phase?: SwapPhase): void {
  if (phase) {
    db.prepare('DELETE FROM swap_journal WHERE name = ? AND new_id = ? AND phase = ?').run(row.name, row.new_id, phase);
  } else {
    db.prepare('DELETE FROM swap_journal WHERE name = ? AND new_id = ?').run(row.name, row.new_id);
  }
}

interface DocRow {
  id: string;
  scope: string;
  source_name: string | null;
  status: string;
  file_hash: string | null;
  pdf_source_hash: string | null;
  enabled: number;
}

function docRow(db: Database.Database, id: string): DocRow | undefined {
  return db.prepare(
    'SELECT id, scope, source_name, status, file_hash, pdf_source_hash, enabled FROM documents WHERE id = ?',
  ).get(id) as DocRow | undefined;
}

/** True for `building`, `tested` and `adopting`: the stale path, re-index and the swap route 409 on it. */
export function swapInFlight(db: Database.Database, name: string): boolean {
  return !!db.prepare(
    "SELECT 1 FROM swap_journal WHERE name = ? AND phase IN ('building','tested','adopting') LIMIT 1",
  ).get(name);
}

/**
 * The one definition (D.8, R1): a global row of `name` with `status='error'` and no `pdf_source_hash` (no
 * `file_hash` condition), not referenced by `swap_journal`, with no DELETE or ingest claim in this process.
 */
export function isDisposablePlaceholder(
  db: Database.Database,
  id: string,
  name: string,
  guards: Pick<SwapGuards, 'isDeleting' | 'isIngesting'> = realGuards,
): boolean {
  const row = db.prepare(
    `SELECT 1 FROM documents WHERE id = ? AND scope = 'global' AND source_name = ? AND status = 'error'
       AND pdf_source_hash IS NULL`,
  ).get(id, name);
  if (!row) return false;
  if (db.prepare('SELECT 1 FROM swap_journal WHERE old_id = ? OR new_id = ? LIMIT 1').get(id, id)) return false;
  return !guards.isDeleting(id) && !guards.isIngesting(id);
}

/** Ids of the name's disposable placeholder rows (D.8 users (c) and (d)). */
export function disposablePlaceholderIds(
  db: Database.Database,
  name: string,
  guards: Pick<SwapGuards, 'isDeleting' | 'isIngesting'> = realGuards,
): string[] {
  const rows = db.prepare(
    "SELECT id FROM documents WHERE scope = 'global' AND source_name = ? AND status = 'error' AND pdf_source_hash IS NULL",
  ).all(name) as Array<{ id: string }>;
  return rows.map((r) => r.id).filter((id) => isDisposablePlaceholder(db, id, name, guards));
}

/**
 * D.8 (N13): the newest global row of `name` (`uploaded_at DESC, id`) with a `pdf_source_hash` and status `ready` or
 * `error`, or null. More than one non-disposable same-name global row -> `ConflictError` (fixed text).
 */
export function selectOldId(
  db: Database.Database,
  name: string,
  guards: Pick<SwapGuards, 'isDeleting' | 'isIngesting'> = realGuards,
): string | null {
  const all = db.prepare("SELECT id FROM documents WHERE scope = 'global' AND source_name = ?").all(name) as Array<{ id: string }>;
  const kept = all.filter((r) => !isDisposablePlaceholder(db, r.id, name, guards));
  if (kept.length > 1) throw new ConflictError(SWAP_NAME_CONFLICT_ERROR);
  const row = db.prepare(
    `SELECT id FROM documents WHERE scope = 'global' AND source_name = ? AND pdf_source_hash IS NOT NULL
       AND status IN ('ready','error') ORDER BY uploaded_at DESC, id LIMIT 1`,
  ).get(name) as { id: string } | undefined;
  return row?.id ?? null;
}

/**
 * D.3 step 0, synchronous (no `await` anywhere): the guards, `beginIngest(newId, name)`, then `swapInFlight` and
 * `selectOldId` re-checked. Returns the old id (the caller answers 202 and runs `runSwap`, whose `finally` ends the
 * claim), or null when no row qualifies (claim released; the upload is a fresh import). A 409 releases the claim.
 */
export function claimSwap(deps: SwapCoreDeps, newId: string, name: string): string | null {
  const g = guardsOf(deps);
  const db = deps.db.getDatabase();
  if (g.isIngestingName(name)) throw new ConflictError(SOURCEBOOK_IMPORT_IN_PROGRESS_ERROR);
  g.rejectIfDeletingName(name);
  g.rejectIfExtracting(deps.db, name);
  g.beginIngest(newId, name);
  try {
    if (swapInFlight(db, name)) throw new ConflictError(SOURCEBOOK_IMPORT_IN_PROGRESS_ERROR);
    const oldId = selectOldId(db, name, g);
    if (oldId === null) g.endIngest(newId);
    return oldId;
  } catch (err) {
    g.endIngest(newId);
    throw err;
  }
}

// ---------------------------------------------------------------------------------------------------------------
// Roll back, roll forward, ADOPT finish, vector cleanup (exported for Phase S)
// ---------------------------------------------------------------------------------------------------------------

/** The synchronous part of ABORT (D.4): DELETE the new row and set `aborted` in one transaction, unlink the `.tmp` set. */
export function rollBack(deps: SwapCoreDeps, row: JournalRow): void {
  const db = deps.db.getDatabase();
  db.transaction(() => {
    if (row.new_id !== row.old_id) {
      db.prepare("DELETE FROM documents WHERE id = ? AND scope = 'global' AND source_name = ?").run(row.new_id, row.name);
      // #332 (S5): the aborted edition's cached answers go unless another region row still references their hash
      sweepOrphanAnswers(db);
      sweepOrphanOcr(db, deps.pdfStore);
    }
    setPhase(db, row, 'aborted');
  })();
  unlinkTmps(deps, row.name);
  deps.pdfStore.releaseIfUnreferenced(row.new_pdf_sha);
}

/**
 * 5(c)-(d): one transaction that deletes the old row when present, finishes the new row and writes `committed`; then
 * every rename (failures logged, journal kept). Throws only when the transaction throws (nothing changed then).
 */
export function rollForward(deps: SwapCoreDeps, row: JournalRow): { renamesComplete: boolean; staged: boolean } {
  const db = deps.db.getDatabase();
  const fs = fsOf(deps);
  const p = swapPaths(deps.dirs, row.name);
  const staged = db.transaction(() => {
    const oldRow = row.old_id !== row.new_id ? docRow(db, row.old_id) : undefined;
    const newRow = docRow(db, row.new_id);
    const enabled = oldRow ? oldRow.enabled : (newRow?.enabled ?? 1);
    const isStaged = enabled === 1 && !fs.existsSync(p.disabled);
    if (oldRow) {
      db.prepare('DELETE FROM documents WHERE id = ?').run(row.old_id);
      // #332 (S5): the old edition's answers go unless another region row still references their hash
      sweepOrphanAnswers(db);
    }
    db.prepare(
      'UPDATE documents SET md_cache_path = ?, pdf_source_hash = ?, enabled = ?, game_data_status = ? WHERE id = ?',
    ).run(path.relative(path.resolve(deps.dirs.cacheDir), p.md.final), row.new_pdf_sha, enabled, // nosemgrep: path-join-resolve-traversal -- relative path stored for a swapPaths result (validated name, confinedJoin)
      isStaged ? 'staged' : 'pending', row.new_id);
    // After the UPDATE: the new row now references its sha, so crash-recovery (no claim held) never sweeps its OCR mappings.
    if (oldRow) sweepOrphanOcr(db, deps.pdfStore);
    setPhase(db, row, 'committed');
    return isStaged;
  })();
  return { renamesComplete: renameAll(deps, { ...row, phase: 'committed' }), staged };
}

/**
 * D.7 steps 3-5 (and the D.5 `adopting` rule): rename the companions and `<sha>.pdf.tmp`, then the sidecar, unlink
 * `staging/<name>.md.tmp` (staging is unchanged), release the old PDF when known, record `adopted_same_text`, and
 * delete the journal row last. Never unlinks a companion `.tmp` and never records a rejection. Returns false when a
 * rename is still pending (logged; `isSidecarCurrent` catches the drift on the next upload).
 */
export function finishAdopt(deps: SwapCoreDeps, row: JournalRow, oldPdfSha?: string | null): boolean {
  const fs = fsOf(deps);
  const p = swapPaths(deps.dirs, row.name);
  const renamed = [
    renameRetry(deps, p.docling.tmp, p.docling.final),
    renameRetry(deps, p.textlayer.tmp, p.textlayer.final),
    renamePdf(deps, row.new_pdf_sha),
    renameRetry(deps, p.md.tmp, p.md.final),
    renameRetry(deps, p.sidecar.tmp, p.sidecar.final),
  ].every(Boolean);
  try {
    if (fs.existsSync(p.staging.tmp)) fs.unlinkSync(p.staging.tmp);
  } catch {
    logOf(deps)('[swap] tmp unlink failed');
  }
  if (oldPdfSha && oldPdfSha !== row.new_pdf_sha) deps.pdfStore.releaseIfUnreferenced(oldPdfSha);
  deps.recordOutcome(row.new_id, { outcome: 'adopted_same_text', kept_id: row.old_id });
  deleteJournal(deps.db.getDatabase(), row, 'adopting');
  return renamed;
}

/**
 * 6(a), ABORT's last step, and the step-0 cleanup: removes the vectors of the edition that is gone (`old_id` for
 * `committed`, `new_id` for `aborted`) by `document_id`, then deletes the journal row. A `committed` row first redoes
 * its renames and keeps the journal while one is still pending; #430 (A2): a `committed` row whose `new_id` row is gone
 * (the new edition was deleted) renames nothing, so its `.tmp` set never becomes finals of a name with no row. Throws
 * when the vector delete throws (row kept).
 */
export async function cleanupVectors(deps: SwapCoreDeps & { vectors: Pick<SwapVectors, 'removeVectorsByDocumentId'> }, row: JournalRow): Promise<void> {
  if (row.phase !== 'committed' && row.phase !== 'aborted') return;
  const db = deps.db.getDatabase();
  const complete = row.phase === 'committed' ? (docRow(db, row.new_id) ? renameAll(deps, row) : true) : true;
  const id = row.phase === 'committed' ? row.old_id : row.new_id;
  await deps.vectors.removeVectorsByDocumentId(target(row.name), id);
  if (complete) deleteJournal(db, row, row.phase);
}

/**
 * #430 (A3): DELETE of `docId`, inside its row-DELETE transaction. Drops the name's `committed` journal row whose
 * `new_id` is `docId` (matched by `new_id` only: an `old_id` match would discard a live edition's pending renames) and
 * returns it, so the caller can unlink the name's `.tmp` set. Synchronous.
 */
export function dropCommittedJournalFor(db: Database.Database, name: string, docId: string): JournalRow | undefined {
  const row = db.prepare("SELECT * FROM swap_journal WHERE name = ? AND new_id = ? AND phase = 'committed'").get(name, docId) as JournalRow | undefined;
  if (row) deleteJournal(db, row, 'committed');
  return row;
}

// ---------------------------------------------------------------------------------------------------------------
// The swap (D.3)
// ---------------------------------------------------------------------------------------------------------------

export interface SwapInput {
  newId: string;
  name: string;
  oldId: string;
  newPdfSha: string;
  /** The uploaded PDF's filename (placeholder row and vectorize metadata). */
  filename: string;
  fileSizeBytes: number;
}

/** Writes `last_upload` into the old edition's sidecar (`.tmp` + rename) when it belongs to the old row. */
function writeLastUpload(deps: SwapCoreDeps, name: string, oldPdfSha: string | null, reason: string): void {
  const fs = fsOf(deps);
  const p = swapPaths(deps.dirs, name);
  const raw = readCapped(fs, p.sidecar.final, SIDECAR_MAX_READ);
  if (raw === null) return;
  let sc: unknown;
  try {
    sc = JSON.parse(raw);
  } catch {
    return;
  }
  if (!sc || typeof sc !== 'object' || Array.isArray(sc)) return;
  const obj = sc as Record<string, unknown>;
  if (oldPdfSha === null || obj.pdf_sha256 !== oldPdfSha) return;
  obj.last_upload = reason;
  fs.writeFileSync(p.sidecar.tmp, JSON.stringify(obj));
  fs.renameSync(p.sidecar.tmp, p.sidecar.final);
}

/** Sets `last_upload` in the new sidecar `.tmp` (ADOPT step 1). */
function markAdoptedSidecar(deps: SwapCoreDeps, name: string): void {
  const fs = fsOf(deps);
  const p = swapPaths(deps.dirs, name);
  const raw = readCapped(fs, p.sidecar.tmp, SIDECAR_MAX_READ);
  if (raw === null) return;
  const sc = JSON.parse(raw) as unknown;
  if (!sc || typeof sc !== 'object' || Array.isArray(sc)) return;
  fs.writeFileSync(p.sidecar.tmp, JSON.stringify({ ...(sc as Record<string, unknown>), last_upload: 'adopted_same_text' }));
}

/**
 * ABORT(reason) (D.4). Reads the journal phase and the old row first: `committed` or the old row absent -> roll
 * forward instead; `adopting` -> `finishAdopt`. Otherwise the synchronous roll back, `last_upload` in the old
 * sidecar, the outcome, and the vector cleanup of the new row (a throw keeps the row `aborted`).
 */
export async function abortSwap(
  deps: SwapCoreDeps & { vectors: Pick<SwapVectors, 'removeVectorsByDocumentId'> },
  input: Pick<SwapInput, 'newId' | 'name' | 'oldId'>,
  reason: SwapRejection,
): Promise<SwapOutcome> {
  const db = deps.db.getDatabase();
  const log = logOf(deps);
  const row = journalRow(db, input.name);
  if (!row || row.new_id !== input.newId) {
    deps.recordOutcome(input.newId, { outcome: reason, kept_id: input.oldId });
    return reason;
  }
  if (row.phase === 'adopting') {
    finishAdopt(deps, row);
    return 'adopted_same_text';
  }
  const oldRow = docRow(db, row.old_id);
  if (row.phase === 'committed' || !oldRow) {
    if (row.phase !== 'committed') rollForward(deps, row);
    try {
      await cleanupVectors(deps, journalRow(db, input.name) ?? row);
    } catch {
      log('[swap] vector cleanup deferred');
    }
    return 'swapped';
  }
  if (row.phase !== 'aborted') rollBack(deps, row);
  try {
    writeLastUpload(deps, row.name, oldRow.pdf_source_hash, reason);
  } catch {
    log('[swap] sidecar update failed');
  }
  deps.recordOutcome(row.new_id, { outcome: reason, kept_id: row.old_id });
  const aborted = journalRow(db, input.name);
  if (aborted && aborted.new_id === row.new_id) {
    try {
      await cleanupVectors(deps, aborted);
    } catch {
      log('[swap] vector cleanup deferred');
    }
  }
  return reason;
}

/**
 * Steps 0 (pending cleanup) to 7 of D.3, after `claimSwap`. Never throws for a failure in steps 1-4 (ABORT
 * `rejected_error` instead), so the import outer catch never runs and no `error` row is produced. `endIngest(newId)`
 * and the PDF `release` run in `finally`.
 */
export async function runSwap(deps: SwapDeps, input: SwapInput): Promise<SwapOutcome> {
  const db = deps.db.getDatabase();
  const g = guardsOf(deps);
  const log = logOf(deps);
  const fs = fsOf(deps);
  const { newId, name, oldId, newPdfSha } = input;
  const p = swapPaths(deps.dirs, name);
  let retained = false;
  const releaseRetain = () => {
    if (!retained) return;
    retained = false;
    deps.pdfStore.release(newPdfSha);
  };
  const abort = async (reason: SwapRejection): Promise<SwapOutcome> => {
    releaseRetain();
    try {
      return await abortSwap(deps, { newId, name, oldId }, reason);
    } catch {
      log('[swap] abort failed');
      return reason;
    }
  };
  const busyAtCommit = (): boolean => {
    if (g.isDeleting(oldId) || g.isDeletingName(name) || g.isIngesting(oldId)) return true;
    try {
      g.rejectIfExtracting(deps.db, name);
      return false;
    } catch {
      return true;
    }
  };

  try {
    // Step 0: a committed/aborted row of the name still waiting for its vector cleanup.
    try {
      const pending = journalRow(db, name);
      if (pending) await cleanupVectors(deps, pending);
      if (journalRow(db, name)) throw new Error('swap: journal row pending');
    } catch {
      log('[swap] pending cleanup failed');
      deps.recordOutcome(newId, { outcome: 'rejected_error', kept_id: oldId });
      return 'rejected_error';
    }

    let journalWritten = false;
    const kept: { oldPdfSha: string | null } = { oldPdfSha: null };
    try {
      // Step 1: journal + placeholder (enabled carried) + disposable placeholders, one transaction.
      const deleted = db.transaction(() => {
        g.rejectIfDeletingName(name);
        const old = docRow(db, oldId);
        if (!old) throw new Error('swap: old row gone');
        kept.oldPdfSha = old.pdf_source_hash;
        const ids = disposablePlaceholderIds(db, name, g);
        for (const id of ids) db.prepare('DELETE FROM documents WHERE id = ?').run(id);
        const now = new Date().toISOString();
        db.prepare(
          `INSERT INTO documents (id, scope, source_name, filename, file_size_bytes, uploaded_at, status, enabled)
           VALUES (?, 'global', ?, ?, ?, ?, 'uploaded', ?)`,
        ).run(newId, name, input.filename, input.fileSizeBytes, now, old.enabled);
        db.prepare(
          `INSERT INTO swap_journal (name, old_id, new_id, new_pdf_sha, phase, updated_at)
           VALUES (?, ?, ?, ?, 'building', ?)`,
        ).run(name, oldId, newId, newPdfSha, now);
        return ids;
      })();
      journalWritten = true;
      for (const id of deleted) {
        try {
          await deps.vectors.removeVectorsByDocumentId(target(name), id);
        } catch {
          log('[swap] placeholder vector cleanup deferred');
        }
      }

      // Step 2: conversion (pdfStore.stage retains newPdfSha).
      retained = true;
      const conv = await deps.convert({ newId, name, newPdfSha });
      if (conv.status === 'busy') return await abort('rejected_busy');

      // Step 2b: identical derived text (LF-normalised hash, never a raw sha256).
      const derived = readCapped(fs, p.md.tmp, MAX_INDEX_MD_BYTES);
      if (derived === null) throw new Error('swap: derived md unreadable');
      const derivedHash = markdownFileHash(derived);
      const old = docRow(db, oldId);
      if (old && old.file_hash === derivedHash) {
        if (conv.textlayerStatus !== 'ok') return await abort('rejected_partial');
        if (busyAtCommit()) return await abort('rejected_busy');
        markAdoptedSidecar(deps, name);
        db.transaction(() => {
          const row = journalRow(db, name);
          if (!row || row.new_id !== newId) throw new Error('swap: journal row missing');
          setPhase(db, row, 'adopting');
          db.prepare('DELETE FROM documents WHERE id = ?').run(newId);
          db.prepare('UPDATE documents SET pdf_source_hash = ? WHERE id = ?').run(newPdfSha, oldId);
          conv.writeRegionRows(oldId);
        })();
        finishAdopt(deps, journalRow(db, name) as JournalRow, kept.oldPdfSha);
        releaseRetain();
        return 'adopted_same_text';
      }
      const dup = db.prepare(
        "SELECT 1 FROM documents WHERE scope = 'global' AND source_name = ? AND file_hash = ? AND id != ? LIMIT 1",
      ).get(name, derivedHash, newId);
      if (dup) return await abort('rejected_error');

      // Step 3: index inside indexingSlot; the md is read only after the acquire (B.6).
      const indexed = await deps.indexingSlot.run(async () => {
        const markdownText = readCapped(fs, p.md.tmp, MAX_INDEX_MD_BYTES);
        if (markdownText === null) throw new Error('swap: derived md unreadable');
        const { chunks } = await deps.markdownExtractor.processUpload(
          'global', null, name, p.md.tmp, input.filename.replace(/\.pdf$/i, '.md'), Buffer.byteLength(markdownText), newId,
          { blockNonce: conv.nonce, markdownText, leaveStatus: true },
        );
        conv.writeRegionRows(newId);
        await deps.vectors.vectorizeDocument(target(name), newId, chunks, input.filename);
      }, { waitMs: INDEXING_SLOT_WAIT_MS });
      if (indexed.status === 'timeout') return await abort('rejected_busy');

      // Step 4: self-test after the slot is released, no retry.
      const st = await deps.runSelfTest(newId, { retry: false, mdPath: p.md.tmp, sidecarPath: p.sidecar.tmp });
      if (st.result === 'busy') return await abort('rejected_busy');
      if (st.result === 'failed') return await abort('rejected_selftest');
      const building = journalRow(db, name);
      if (!building || building.new_id !== newId || building.phase !== 'building') throw new Error('swap: journal row missing');
      setPhase(db, building, 'tested');
    } catch {
      log('[swap] edition build failed');
      if (!journalWritten) {
        releaseRetain();
        deps.recordOutcome(newId, { outcome: 'rejected_error', kept_id: oldId });
        return 'rejected_error';
      }
      return await abort('rejected_error');
    }

    // Step 5: one synchronous block.
    if (busyAtCommit()) return await abort('rejected_busy');
    if (!deps.pdfStore.canCommit(newPdfSha)) return await abort('rejected_error');
    const tested = journalRow(db, name) as JournalRow;
    let committed: { renamesComplete: boolean; staged: boolean };
    try {
      committed = rollForward(deps, tested);
    } catch {
      log('[swap] commit failed');
      return await abort('rejected_error');
    }
    releaseRetain();

    // Step 6, each idempotent.
    try {
      await cleanupVectors(deps, journalRow(db, name) ?? { ...tested, phase: 'committed' });
    } catch {
      log('[swap] vector cleanup deferred');
    }
    if (kept.oldPdfSha && kept.oldPdfSha !== newPdfSha) {
      try {
        deps.pdfStore.releaseIfUnreferenced(kept.oldPdfSha);
      } catch {
        log('[swap] old pdf release failed');
      }
    }
    if (committed.staged && committed.renamesComplete) {
      try {
        g.rejectIfExtracting(deps.db, name);
        await deps.extract(newId, p.staging.final);
      } catch {
        log('[swap] extraction failed');
      }
    }
    return 'swapped';
  } finally {
    releaseRetain();
    g.endIngest(newId);
  }
}

// ---------------------------------------------------------------------------------------------------------------
// Phase S (D.5): synchronous replay, then the async vector cleanups
// ---------------------------------------------------------------------------------------------------------------

export interface JournalCleanup {
  name: string;
  /** `old_id` for `committed`, `new_id` for `aborted`; holds `beginIngest(cleanupId, name)` until it settles. */
  cleanupId: string;
  newId: string;
  phase: 'committed' | 'aborted';
}

export interface JournalReplayResult {
  /** Rows rolled forward from `building` (D.5): Phase R part 1 rebuilds them and re-runs the self-test. */
  forceRebuild: string[];
  cleanups: JournalCleanup[];
}

function validJournalRow(db: Database.Database, row: JournalRow): boolean {
  if (typeof row.name !== 'string' || !SOURCE_NAME_REGEX.test(row.name)) return false;
  if (!isValidUUID(row.old_id) || !isValidUUID(row.new_id)) return false;
  if (typeof row.new_pdf_sha !== 'string' || !SHA256_RE.test(row.new_pdf_sha)) return false;
  if (!(SWAP_PHASES as readonly string[]).includes(row.phase)) return false;
  for (const id of [row.old_id, row.new_id]) {
    const d = docRow(db, id);
    if (d && (d.scope !== 'global' || d.source_name !== row.name)) return false;
  }
  return true;
}

function allTmpPresent(deps: SwapCoreDeps, row: JournalRow): boolean {
  const fs = fsOf(deps);
  const p = swapPaths(deps.dirs, row.name);
  const files = [p.docling.tmp, p.textlayer.tmp, p.sidecar.tmp, p.md.tmp, p.staging.tmp];
  if (!files.every((f) => fs.existsSync(f))) return false;
  const pdf = confinedJoin(deps.dirs.pdfDir, `${row.new_pdf_sha}.pdf`);
  return fs.existsSync(`${pdf}.tmp`) || fs.existsSync(pdf);
}

/**
 * One journal row's D.5 rule. Returns the phase the row is left in (undefined when deleted). A rename that is still
 * pending after its retry throws, so the caller logs the row as skipped. #430 (A1): a `tested` row with both rows gone
 * rolls back; a `committed` row whose `new_id` row is gone (the new edition was deleted) unlinks the name's `.tmp` set
 * and drops the journal row with no cleanup, so the set never becomes finals of a name with no row (left-over `old_id`
 * vectors go with the same boot's orphan sweep).
 */
function replayRow(deps: SwapCoreDeps, row: JournalRow, forceRebuild: string[]): SwapPhase | undefined {
  const db = deps.db.getDatabase();
  const fs = fsOf(deps);
  const oldPresent = !!docRow(db, row.old_id);
  const newPresent = !!docRow(db, row.new_id);
  switch (row.phase) {
    case 'adopting':
      if (!finishAdopt(deps, row)) throw new Error('phase-s: rename pending');
      return undefined;
    case 'building':
      if (!oldPresent && newPresent && fs.existsSync(swapPaths(deps.dirs, row.name).md.tmp)) {
        forceRebuild.push(row.new_id);
        if (!rollForward(deps, row).renamesComplete) throw new Error('phase-s: rename pending');
        return 'committed';
      }
      rollBack(deps, row);
      return 'aborted';
    case 'tested':
      if ((oldPresent && !(newPresent && allTmpPresent(deps, row))) || (!oldPresent && !newPresent)) {
        rollBack(deps, row);
        return 'aborted';
      }
      if (!rollForward(deps, row).renamesComplete) throw new Error('phase-s: rename pending');
      return 'committed';
    case 'committed':
      if (!newPresent) {
        unlinkTmps(deps, row.name);
        deleteJournal(db, row, 'committed');
        logOf(deps)('[phase-s] journal row dropped: edition deleted');
        return undefined;
      }
      if (!renameAll(deps, row)) throw new Error('phase-s: rename pending');
      return 'committed';
    case 'aborted':
      return 'aborted';
  }
}

/**
 * The swap-journal step of the synchronous Phase S block (J.2 step 1 and step 4 claims). Each row runs in its own
 * try/catch: a throw logs `[phase-s] journal row skipped`; a failed `building` row is set to `aborted`, a failed
 * `adopting` row is deleted (R6 (ii)). Every row left with a vector cleanup gets `beginIngest(cleanupId, name)`.
 * Never hashes and never reads file contents.
 */
export function replayJournalSync(deps: SwapCoreDeps): JournalReplayResult {
  const db = deps.db.getDatabase();
  const log = logOf(deps);
  const g = guardsOf(deps);
  const forceRebuild: string[] = [];
  const cleanups: JournalCleanup[] = [];
  const rows = db.prepare('SELECT * FROM swap_journal ORDER BY name').all() as JournalRow[];
  for (const row of rows) {
    let phase: SwapPhase | undefined;
    try {
      if (!validJournalRow(db, row)) {
        log('[phase-s] journal row invalid, deleted');
        db.prepare('DELETE FROM swap_journal WHERE name = ?').run(row.name);
        continue;
      }
      phase = replayRow(deps, row, forceRebuild);
    } catch {
      log('[phase-s] journal row skipped');
      // Re-read: the rule may have committed before it threw (a rename), and a committed row is never aborted.
      phase = undefined;
      try {
        const cur = journalRow(db, row.name);
        if (cur && cur.new_id === row.new_id) {
          if (cur.phase === 'building') {
            setPhase(db, cur, 'aborted');
            phase = 'aborted';
          } else if (cur.phase === 'adopting') {
            deleteJournal(db, cur);
          } else {
            phase = cur.phase;
          }
        }
      } catch {
        log('[phase-s] journal row skipped');
      }
    }
    if (phase === 'committed' || phase === 'aborted') {
      cleanups.push({ name: row.name, newId: row.new_id, phase, cleanupId: phase === 'committed' ? row.old_id : row.new_id });
    }
  }
  for (const c of cleanups) g.beginIngest(c.cleanupId, c.name);
  return { forceRebuild, cleanups };
}

/**
 * J.3 / D.5 async part: per cleanup, wait for Chroma, remove the vectors by `document_id` and delete the journal
 * row; Chroma unhealthy or a throw keeps the row. `endIngest(cleanupId)` in `finally`. Returns one promise per name
 * (J.4 part 1 awaits the name's promise, R9); the promises never reject.
 */
export function runJournalCleanups(deps: SwapCleanupDeps, cleanups: JournalCleanup[]): Map<string, Promise<void>> {
  const db = deps.db.getDatabase();
  const log = logOf(deps);
  const g = guardsOf(deps);
  const out = new Map<string, Promise<void>>();
  for (const c of cleanups) {
    out.set(c.name, (async () => {
      try {
        if (!(await deps.waitForChromaDB())) {
          log('[phase-s] journal cleanup deferred: ChromaDB unavailable');
          return;
        }
        const row = journalRow(db, c.name);
        if (!row || row.new_id !== c.newId || row.phase !== c.phase) return;
        await cleanupVectors(deps, row);
      } catch {
        log('[phase-s] journal cleanup deferred');
      } finally {
        g.endIngest(c.cleanupId);
      }
    })());
  }
  return out;
}
