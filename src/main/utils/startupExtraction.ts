import fs from 'fs/promises';
import { constants as fsConstants } from 'fs';
import path from 'path';
import type Database from 'better-sqlite3';
import { CATALOG_CATEGORIES, type CatalogCategory } from '../../shared/types/gamedata.js';
import { sanitizeLog } from './sanitizeLog.js';
import { markdownFileHash } from '../services/markdown/MarkdownExtractor.js';
import { confinedPath } from '../services/sourcebooks/dirs.js';
import { gearNeedsTextsOnly, upgradeCategories } from './extractionUpgrade.js';
import { isPlainObject, isSnapshotShaped, reconcileExpansionMetadata } from './expansionMetadata.js';
import type { ExtractOutcome, GameDataExtractor } from '../services/GameDataExtractor.js'; // type-only: no runtime import cycle
import { MAX_EXPANSION_FILE_BYTES } from '../../shared/data/expansionLimits.js';
import { isHex64 } from '../../shared/utils/uuid.js';

export { upgradeCategories };

/** `categories` set: a #358 targeted upgrade of only those categories; absent: a full re-normalization.
 *  `reason: 'outage_retry'`: a #415 full re-extraction of a book an LLM outage left with no usable catalog file.
 *  `reason: 'md_change_retry'`: a #464 retry (all categories, keepSnapshotOnFailure) owed after an md change. */
export type RenormJob = {
  id: string; source_name: string; stagingFilePath: string; version: number; categories?: CatalogCategory[];
  reason?: 'outage_retry' | 'md_change_retry';
};

/** #464: automatic md-change retries per owed md version (`documents.gd_retry_count`). */
export const OUTAGE_RETRY_MAX_ATTEMPTS = 3;

/** #464: a well-formed owed record under the cap (A6). Read side: the DB CHECKs are not trusted alone. */
export function retryOwed(hash: unknown, count: unknown): boolean {
  return isHex64(hash) && typeof count === 'number' && Number.isSafeInteger(count) && count >= 0
    && count < OUTAGE_RETRY_MAX_ATTEMPTS;
}

/** #464: pass-2 candidate: the #415 no-file case, or a retry owed after an md change. claimForRenorm decides after its CAS. */
export function outageRetryCandidate(d: {
  game_data_status: string; enabled: number | null; gd_retry_md_hash: unknown; gd_retry_count: unknown;
}): boolean {
  return d.enabled === 1 && (d.game_data_status === 'extraction_failed' || retryOwed(d.gd_retry_md_hash, d.gd_retry_count));
}

/**
 * Startup Phase C (auto re-normalization): claim one book and decide whether it needs re-extraction.
 *
 * - The claim is a compare-and-swap on the status the caller read (`game_data_status = ?`), so a row that changed
 *   since the SELECT is skipped untouched, and a concurrent UI re-extract (which sets `extracting`) cannot be claimed.
 * - Every skip path puts the book's OWN status back (guarded by `= 'extracting'`, so it never overwrites a status
 *   another writer set in the meantime).
 * - An unexpected throw after the claim also restores the status (the book must not stay `extracting`).
 * - The expansion JSON path and the staging path must stay inside their directories.
 *
 * Returns the job to queue, or `null` when the book was skipped.
 *
 * `opts.outageRetry` (#415, Phase C pass 2): the version and upgrade logic is never reached. A full job
 * (`reason: 'outage_retry'`) is returned only when the book is `extraction_failed`, its catalog file is unusable
 * (missing, unreadable, over the size caps, unparseable or not snapshot-shaped: the phaseBResumeTargets read rule), it
 * is enabled per a FRESH read after the CAS (the pass-1 value is never trusted), it has no `<name>.json.disabled` and
 * its staging file is a regular file. No text marker is read, so a cleared `error_message` cannot lose the retry.
 * #464: with a usable file, a book (`extraction_complete` or `extraction_failed`) whose fresh record passes `retryOwed`
 * gets an all-categories job (`reason: 'md_change_retry'`); the attempt is counted synchronously after the last await
 * (`gd_retry_count + 1`, only while the row is still this claim's `extracting`), before the job runs.
 */
export async function claimForRenorm(
  database: Database.Database,
  doc: { id: string; source_name: string; game_data_status: string },
  dirs: { expansionDir: string; stagingDir: string },
  currentVersion: number,
  currentUpgrade: number,
  opts?: { outageRetry?: boolean },
): Promise<RenormJob | null> {
  const claimed = database
    .prepare("UPDATE documents SET game_data_status='extracting' WHERE id=? AND game_data_status=?")
    .run(doc.id, doc.game_data_status);
  if (claimed.changes === 0) return null; // changed since it was read, or a UI re-extract is in flight

  const restore = () => {
    database
      .prepare("UPDATE documents SET game_data_status=? WHERE id=? AND game_data_status='extracting'")
      .run(doc.game_data_status, doc.id);
  };

  const check = async (): Promise<RenormJob | null> => {
    let jsonPath: string;
    try { jsonPath = confinedPath(dirs.expansionDir, doc.source_name + '.json'); } catch { return null; }
    if (opts?.outageRetry) return outageRetryJob(jsonPath);

    let version = 0;
    let parsed: unknown;
    // #358 security: the decoded size readExpansionSnapshot checks (Buffer.byteLength of the UTF-8 string), so a targeted
    // upgrade is never queued for a file whose snapshot read would throw and end the book 'error'. A full run (old
    // normalization_version) does not read a snapshot, so it keeps today's behaviour.
    let tooLargeForSnapshot = false;
    try {
      if ((await fs.stat(jsonPath)).size > 4 * MAX_EXPANSION_FILE_BYTES) return null; // never decode a huge file
      const raw = await fs.readFile(jsonPath, 'utf-8');
      tooLargeForSnapshot = Buffer.byteLength(raw, 'utf8') > MAX_EXPANSION_FILE_BYTES;
      parsed = JSON.parse(raw);
      version = (parsed as { extraction_metadata?: { normalization_version?: number } })
        ?.extraction_metadata?.normalization_version ?? 0;
    } catch {
      return null;
    }
    // #358: a file current by normalization_version may still need the categories its data shows are affected.
    const categories = version >= currentVersion ? upgradeCategories(parsed, currentUpgrade, doc.source_name) : undefined;
    if (categories !== undefined && (categories.length === 0 || tooLargeForSnapshot)) return null;

    let stagingFilePath: string;
    try { stagingFilePath = confinedPath(dirs.stagingDir, path.basename(doc.source_name) + '.md'); } catch { return null; }

    if (categories !== undefined) {
      // A missing staging file would end the book 'error' inside extract(); skip it and keep its status instead.
      try {
        if (!(await fs.stat(stagingFilePath)).isFile()) return null;
      } catch {
        return null;
      }
      return { id: doc.id, source_name: doc.source_name, stagingFilePath, version, categories };
    }
    return { id: doc.id, source_name: doc.source_name, stagingFilePath, version };
  };

  // #415: the no-file outage retry. Runs after the CAS: the row is 'extracting', so PATCH /:id/enabled answers 409
  // (rejectIfExtracting) from here on and the enabled value read below cannot change under the job.
  const outageRetryJob = async (jsonPath: string): Promise<RenormJob | null> => {
    if (doc.game_data_status !== 'extraction_failed' && doc.game_data_status !== 'extraction_complete') return null;
    const row = database.prepare('SELECT enabled, gd_retry_md_hash, gd_retry_count FROM documents WHERE id = ?').get(doc.id) as
      { enabled?: unknown; gd_retry_md_hash?: unknown; gd_retry_count?: unknown } | undefined;
    if (row?.enabled !== 1) return null;
    let unusable = false;
    try {
      if ((await fs.stat(jsonPath)).size > 4 * MAX_EXPANSION_FILE_BYTES) {
        unusable = true;
      } else {
        const raw = await fs.readFile(jsonPath, 'utf-8');
        unusable = Buffer.byteLength(raw, 'utf8') > MAX_EXPANSION_FILE_BYTES || !isSnapshotShaped(JSON.parse(raw));
      }
    } catch {
      unusable = true; // missing, unreadable or unparseable
    }
    // #415: no usable file -> a full re-extraction (extraction_failed only). #464: a usable file -> an owed retry only.
    let owed: { hash: string; count: number } | null = null;
    if (unusable) {
      if (doc.game_data_status !== 'extraction_failed') return null;
    } else if (retryOwed(row.gd_retry_md_hash, row.gd_retry_count)) {
      owed = { hash: row.gd_retry_md_hash as string, count: row.gd_retry_count as number };
    } else {
      return null;
    }
    // #359: a disabled book never gets an active <name>.json.
    let disabledPath: string;
    try { disabledPath = confinedPath(dirs.expansionDir, path.basename(doc.source_name) + '.json.disabled'); } catch { return null; }
    try {
      await fs.stat(disabledPath);
      return null;
    } catch (err) {
      if ((err as NodeJS.ErrnoException | null)?.code !== 'ENOENT') return null;
    }
    let stagingFilePath: string;
    try { stagingFilePath = confinedPath(dirs.stagingDir, path.basename(doc.source_name) + '.md'); } catch { return null; }
    try {
      if (!(await fs.stat(stagingFilePath)).isFile()) return null;
    } catch {
      return null;
    }
    if (!owed) return { id: doc.id, source_name: doc.source_name, stagingFilePath, version: 0, reason: 'outage_retry' };
    // #464 (A7): count the attempt before it runs (a crash mid-retry counts), after the last await of the claim.
    const counted = database
      .prepare("UPDATE documents SET gd_retry_count = gd_retry_count + 1 WHERE id = ? AND gd_retry_md_hash = ? AND gd_retry_count = ? AND game_data_status = 'extracting'")
      .run(doc.id, owed.hash, owed.count);
    if (counted.changes !== 1) return null;
    return {
      id: doc.id, source_name: doc.source_name, stagingFilePath, version: 0, categories: [...CATALOG_CATEGORIES], reason: 'md_change_retry',
    };
  };

  try {
    const job = await check();
    if (job === null) restore();
    return job;
  } catch (err: unknown) {
    restore();
    console.warn(`[Server] Re-normalization check failed for ${sanitizeLog(String(doc.source_name))}; status restored:`, // nosemgrep: unsafe-formatstring
      err instanceof Error ? sanitizeLog(err.message.slice(0, 200)) : 'unknown');
    return null;
  }
}

/**
 * Startup Phase C: at most ONE row per source_name, because every same-name row extracts from the same
 * staging/<name>.md into the same <name>.json. Per name, the row whose `file_hash` equals the staging file's hash
 * (`hashOf(name)`, null when unreadable: never a match) wins, else the newest (`uploaded_at DESC, id`). Rows not picked
 * are never claimed, so they keep their own status. Order follows each name's first appearance in `rows`.
 */
export function pickRenormRows<T extends { id: string; source_name: string; file_hash: string | null; uploaded_at: string | null }>(
  rows: readonly T[], hashOf: (sourceName: string) => string | null,
): T[] {
  const byName = new Map<string, T[]>();
  for (const r of rows) {
    const group = byName.get(r.source_name);
    if (group) group.push(r);
    else byName.set(r.source_name, [r]);
  }
  const newestFirst = (a: T, b: T): number => {
    const ua = a.uploaded_at ?? '';
    const ub = b.uploaded_at ?? '';
    if (ua !== ub) return ua < ub ? 1 : -1;
    return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
  };
  const picked: T[] = [];
  for (const [name, group] of byName) {
    const hash = hashOf(name);
    const sorted = [...group].sort(newestFirst);
    picked.push((hash !== null && sorted.find(r => r.file_hash === hash)) || sorted[0]);
  }
  return picked;
}

/**
 * sha256 of staging/<name>.md as MarkdownExtractor stores it (`markdownFileHash`); null when missing, not UTF-8 or
 * larger than `maxBytes` (SEC: the same cap DELETE uses, MarkdownExtractor `maxExtractedTextBytes`; never read into memory).
 */
export async function readStagingHash(stagingDir: string, sourceName: string, maxBytes: number): Promise<string | null> {
  try {
    // confinedPath throws on an escape; the catch below returns null.
    const file = confinedPath(stagingDir, path.basename(sourceName) + '.md');
    const { size } = await fs.stat(file);
    if (size > maxBytes) return null;
    const buf = await fs.readFile(file);
    return markdownFileHash(new TextDecoder('utf-8', { fatal: true }).decode(buf));
  } catch {
    return null;
  }
}

/**
 * Startup Phase B: split a stranded book's categories by its file's metadata. `success` entries are kept, every other
 * catalog category (including one the file predates, such as lifepath in a pre-#260 file) is re-extracted.
 * Only own properties of the fixed category list are read.
 */
export function phaseBSplit(meta: unknown): { done: CatalogCategory[]; pending: CatalogCategory[] } {
  const m = typeof meta === 'object' && meta !== null && !Array.isArray(meta) ? meta as Record<string, unknown> : {};
  const ok = (cat: CatalogCategory): boolean => {
    const entry = Object.hasOwn(m, cat) ? m[cat] : undefined;
    return typeof entry === 'object' && entry !== null && (entry as { status?: unknown }).status === 'success';
  };
  return { done: CATALOG_CATEGORIES.filter(ok), pending: CATALOG_CATEGORIES.filter(c => !ok(c)) };
}

/**
 * Startup Phase B status for a stranded book whose extraction is already done (Phase B all-done branch), and for a
 * disabled book's `.json.disabled` (parkDisabledExtracting, any metadata). Same rule as the extractor's final status,
 * over the reconciled metadata (#307):
 * - any category array holds an item -> `extraction_complete`;
 * - all empty and every present metadata entry is `success` after reconcileExpansionMetadata -> `no_game_data`
 *   (a missing metadata container or a missing entry counts as clean: legacy and pre-#260 files);
 * - all empty otherwise -> `extraction_failed`.
 * An unparsable shape never claims "no data". The input is never mutated (reconcile runs on a shallow copy).
 */
export function strandedDoneStatus(parsed: unknown): 'no_game_data' | 'extraction_complete' | 'extraction_failed' {
  if (!isPlainObject(parsed)) return 'extraction_complete';
  const file: Record<string, unknown> = { ...parsed };
  const allEmpty = CATALOG_CATEGORIES.every(cat => {
    const items = Object.hasOwn(file, cat) ? file[cat] : undefined;
    return items === undefined || (Array.isArray(items) && items.length === 0);
  });
  if (!allEmpty) return 'extraction_complete';
  reconcileExpansionMetadata(file); // #307: reassigns file.extraction_metadata only; the caller's object is untouched
  const meta = Object.hasOwn(file, 'extraction_metadata') ? file.extraction_metadata : undefined;
  if (!isPlainObject(meta)) return 'no_game_data';
  const clean = CATALOG_CATEGORIES.every(cat => {
    const entry = Object.hasOwn(meta, cat) ? meta[cat] : undefined;
    return !isPlainObject(entry) || entry.status === 'success';
  });
  return clean ? 'no_game_data' : 'extraction_failed';
}

/**
 * #364: options of every startup Phase B resume. A resume follows a crash over a file that held good rows, so a run
 * category that fails, or comes back empty, keeps the previous rows (same rule as #358 upgrade runs). Needs a snapshot:
 * a no-op in a full run (targets undefined).
 */
export const PHASE_B_RESUME_OPTIONS = Object.freeze({ keepSnapshotOnFailure: true } as const);

/**
 * #364: Phase B targets for a stranded book whose expansion JSON parsed. Returns the pending categories (a targeted run,
 * which reads the file as its snapshot, also when no category is `success`, so a failed category keeps its rows), or
 * `undefined` (today's full run) when the extractor's snapshot read would refuse the file: over
 * MAX_EXPANSION_FILE_BYTES, not a plain object, non-object extraction_metadata, or a category that is not an array.
 */
export function phaseBResumeTargets(
  parsed: unknown, pending: readonly CatalogCategory[], fileBytes: number,
): CatalogCategory[] | undefined {
  if (pending.length === 0 || !(fileBytes <= MAX_EXPANSION_FILE_BYTES) || !isSnapshotShaped(parsed)) return undefined;
  return [...pending];
}

/** #395: Phase B read of a stranded book's `<name>.json`. */
export type StrandedExpansionRead =
  | { kind: 'absent' } | { kind: 'unreadable' } | { kind: 'oversize' } | { kind: 'parsed'; value: unknown; bytes: number };

/**
 * #395: reads `<name>.json` for startup Phase B through one fd (as pdf/doclingHang.ts): O_NOFOLLOW (a symlink is
 * unreadable), O_NONBLOCK (a FIFO never blocks the boot), regular files only, at most MAX_EXPANSION_FILE_BYTES + 1 bytes
 * read (until EOF or past the cap), and the decoded size checked against the cap (invalid UTF-8 grows on decode; the
 * same measure as claimForRenorm and phaseBResumeTargets). Never throws.
 */
export async function readStrandedExpansion(jsonPath: string): Promise<StrandedExpansionRead> {
  let fh: fs.FileHandle | undefined;
  try {
    fh = await fs.open(jsonPath, fsConstants.O_RDONLY | fsConstants.O_NOFOLLOW | fsConstants.O_NONBLOCK);
    const st = await fh.stat();
    if (!st.isFile()) return { kind: 'unreadable' };
    if (st.size > MAX_EXPANSION_FILE_BYTES) return { kind: 'oversize' };
    const buf = Buffer.alloc(MAX_EXPANSION_FILE_BYTES + 1);
    let total = 0;
    while (total < buf.length) {
      const { bytesRead } = await fh.read(buf, total, buf.length - total, total);
      if (bytesRead === 0) break;
      total += bytesRead;
    }
    if (total > MAX_EXPANSION_FILE_BYTES) return { kind: 'oversize' };
    const raw = buf.toString('utf8', 0, total);
    const bytes = Buffer.byteLength(raw, 'utf8');
    if (bytes > MAX_EXPANSION_FILE_BYTES) return { kind: 'oversize' };
    try {
      return { kind: 'parsed', value: JSON.parse(raw) as unknown, bytes };
    } catch {
      return { kind: 'unreadable' };
    }
  } catch (err) {
    return (err as NodeJS.ErrnoException | null)?.code === 'ENOENT' ? { kind: 'absent' } : { kind: 'unreadable' };
  } finally {
    await fh?.close().catch(() => undefined);
  }
}

/** #395: what startup Phase B does with one stranded book (server.ts logs and applies it). */
export type PhaseBPlan =
  | { action: 'status'; status: ReturnType<typeof strandedDoneStatus> }
  | { action: 'targeted'; categories: CatalogCategory[]; done: CatalogCategory[]; pending: CatalogCategory[] }
  | { action: 'full'; why: 'absent' | 'unreadable' | 'unusable' };

/**
 * #395: Phase B for one stranded book. An oversize file gets a full run without being parsed (phaseBResumeTargets
 * refuses a > cap file as a snapshot too), also when every category would be done: it pays one full extraction.
 */
export function phaseBPlan(read: StrandedExpansionRead): PhaseBPlan {
  if (read.kind === 'absent' || read.kind === 'unreadable') return { action: 'full', why: read.kind };
  if (read.kind === 'oversize') return { action: 'full', why: 'unusable' };
  const meta = isPlainObject(read.value) && Object.hasOwn(read.value, 'extraction_metadata') ? read.value.extraction_metadata : undefined;
  const { done, pending } = phaseBSplit(meta);
  if (pending.length === 0) return { action: 'status', status: strandedDoneStatus(read.value) };
  const categories = phaseBResumeTargets(read.value, pending, read.bytes);
  return categories ? { action: 'targeted', categories, done, pending } : { action: 'full', why: 'unusable' };
}

/** #364: the one Phase B resume call (server.ts); always passes PHASE_B_RESUME_OPTIONS. */
export function resumeStrandedExtraction(
  extractor: Pick<GameDataExtractor, 'extract'>,
  id: string,
  stagingPath: string,
  targets: CatalogCategory[] | undefined,
): Promise<ExtractOutcome> {
  return extractor.extract(id, stagingPath, targets, undefined, PHASE_B_RESUME_OPTIONS);
}

/** #464: Phase A resume of a book stranded at 'staged' (a full run); `onWrote` (the catalog reload) runs unless the
 *  run wrote nothing (`wrote === false`, an outage). */
export async function resumeStagedExtraction(
  extractor: Pick<GameDataExtractor, 'extract'>,
  id: string,
  stagingPath: string,
  onWrote: () => void,
): Promise<void> {
  const outcome = await extractor.extract(id, stagingPath);
  if (outcome?.wrote !== false) onWrote();
}

/** #415: per-boot Phase C state. `outageSeen`: some Phase C job (pool or retry) hit an LLM outage this boot. */
export interface PhaseCState { outageSeen: boolean }

/** #415: records one Phase C extraction outcome; the catalog is reloaded only when a file was written. */
function noteOutcome(outcome: ExtractOutcome, state: PhaseCState, onWrote: () => void): void {
  if (outcome.outage) state.outageSeen = true;
  if (outcome.wrote) onWrote();
}

/** Phase C pool job (#358 upgrade or full re-normalization); #415: records its outcome in `state`. */
export async function runRenormJob(
  job: RenormJob,
  deps: { extractor: Pick<GameDataExtractor, 'extract'>; state: PhaseCState; onWrote: () => void },
): Promise<void> {
  const outcome = await deps.extractor.extract(job.id, job.stagingFilePath, job.categories, undefined,
    job.categories ? { keepSnapshotOnFailure: true, ...(gearNeedsTextsOnly(job.categories) ? { gearTextsOnly: true } : {}) } : undefined);
  noteOutcome(outcome, deps.state, deps.onWrote);
}

/**
 * #415 Phase C pass 2, after the pool: one full re-extraction per book an LLM outage left with no usable catalog file
 * (claimForRenorm `outageRetry`), and (#464) one all-categories retry per book owed after an md change, one at a time. Stops at the first outage of this boot (pool jobs included), so at
 * most one failing retry runs per boot; candidates after it are never claimed (their status is untouched).
 *
 * Race safety (pass 2 runs minutes after pass 1, with HTTP listening): `busy` runs the delete guards synchronously and
 * claimForRenorm's CAS follows with no await in between. A PATCH /:id/enabled in flight holds beginIngest(id, name)
 * across its awaits, so deleteBlocker reports 'import' and the book is skipped; after the CAS the row is 'extracting'
 * and PATCH answers 409 (rejectIfExtracting), and claimForRenorm re-reads `enabled` after the CAS.
 */
export async function runOutageRetries(
  candidates: ReadonlyArray<{ id: string; source_name: string; game_data_status: string }>,
  deps: {
    database: Database.Database;
    dirs: { expansionDir: string; stagingDir: string };
    extractor: Pick<GameDataExtractor, 'extract'>;
    state: PhaseCState;
    busy: (doc: { id: string; source_name: string }) => boolean;
    onWrote: () => void;
  },
): Promise<void> {
  for (const doc of candidates) {
    if (deps.state.outageSeen) return;
    if (deps.busy(doc)) continue;
    // The version arguments are not read in outageRetry mode.
    const job = await claimForRenorm(deps.database, doc, deps.dirs, 0, 0, { outageRetry: true });
    if (!job) continue;
    console.log(`[Server] Retrying game data extraction for ${sanitizeLog(doc.source_name)} after an unavailable extractor`); // nosemgrep: unsafe-formatstring
    try {
      // #464: an owed md-change retry covers every category and keeps a category's rows on a failed or empty answer.
      const outcome = job.categories
        ? await deps.extractor.extract(job.id, job.stagingFilePath, job.categories, undefined, { keepSnapshotOnFailure: true })
        : await deps.extractor.extract(job.id, job.stagingFilePath);
      noteOutcome(outcome, deps.state, deps.onWrote);
    } catch (err: unknown) {
      console.error(`[Server] Outage retry failed for ${sanitizeLog(doc.source_name)}:`, // nosemgrep: unsafe-formatstring
        err instanceof Error ? sanitizeLog(err.message.slice(0, 200)) : 'unknown');
    }
  }
}
