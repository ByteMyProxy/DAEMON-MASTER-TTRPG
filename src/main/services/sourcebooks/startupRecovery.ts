// #273 P5: startup Phase S (synchronous, before Phase A, `app.listen` and `runBootstrap`; O9) and Phase R
// (plan §5.6; appendix §J, §G.2, §G.3, §D.5, hardening B). Phase S never hashes or reads file contents: SQLite,
// `statSync`, `readdirSync`, renames and unlinks only. Phase R rebuilds the `forceRebuild` rows first (B1), then the
// versioned rebuilds once the Phase C pool has drained, then the self-test-only rows.
import fs from 'fs';
import path from 'path';
import type Database from 'better-sqlite3';
import {
  beginIngest, deleteBlocker, endIngest, isDeleting, isDeletingName, isIngesting, isIngestingName,
} from '../../utils/extractionGuard.js';
import { markdownFileHash, type MarkdownExtractor } from '../markdown/MarkdownExtractor.js';
import type { PdfConverter } from '../pdf/PdfConverter.js';
import { SOURCE_NAME_REGEX, type VectorizationService } from '../rag/VectorizationService.js';
import { PHASE_R_MAX_ATTEMPTS, PHASE_S_CLEANUP_WAIT_MS } from '../recovery/caps.js';
import { isSidecarCurrent } from '../recovery/types.js';
import { RECOVERY_VERSION } from '../recovery/version.js';
import { composeFromFiles, convertAndCompose, unlinkTmpCompanions } from './conversion.js';
import {
  replayJournalSync, runJournalCleanups, swapInFlight, swapPaths, type JournalCleanup, type SwapCoreDeps, type SwapDirs,
} from './editionSwap.js';
import { recordOutcome } from './importOutcomes.js';
import type { PdfStore } from './pdfStore.js';
import { rebuildDocument, type RebuildDeps } from './rebuild.js';
import { isTransientPartial, markSidecarCrashed, readSidecar, writeSidecarSync } from './sidecar.js';

export const IMPORT_INTERRUPTED_MESSAGE = 'Import interrupted, re-upload the PDF';
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const CACHE_TMP_RE = /^([a-z0-9-]{1,45})\.(docling\.md|textlayer\.json\.gz|regions\.json|md)\.tmp$/;
const STAGING_TMP_RE = /^([a-z0-9-]{1,45})\.md\.tmp$/;
/** #332 (A12): the `.llm.tmp` files of a live LLM patch, in the cache and the staging dir. */
const LLM_TMP_RE = /^([a-z0-9-]{1,45})\.(md|regions\.json)\.llm\.tmp$/;

export interface StartupDeps {
  db: { getDatabase(): Database.Database };
  dirs: SwapDirs;
  pdfStore: PdfStore;
  vectorService: Pick<VectorizationService, 'removeVectorsByDocumentId' | 'listDocumentIds' | 'vectorizeDocument'>;
  markdownExtractor: Pick<MarkdownExtractor, 'reindexFromMarkdown'>;
  waitForChromaDB(): Promise<boolean>;
  /** The PDF converter for the Phase R O10 full conversion of a kept PDF. */
  converterFactory(): Promise<PdfConverter>;
  /** `runSelfTest(id)` (never inside a slot); errors are logged by the caller. */
  runSelfTest(id: string): Promise<unknown>;
  /** `extract(id, stagingPath)` + `reloadGameData()` + `syncGameData()`. */
  extract(id: string, stagingPath: string): Promise<void>;
  /** #50: passed to every rebuild as `RebuildDeps.onRebuilt` (schedules the map pass). */
  onRebuilt?: (id: string) => void;
  log?: (line: string) => void;
}

export interface PhaseSResult {
  forceRebuild: string[];
  cleanups: JournalCleanup[];
}

function coreDeps(deps: StartupDeps): SwapCoreDeps {
  return { db: deps.db, dirs: deps.dirs, pdfStore: deps.pdfStore, recordOutcome, log: deps.log };
}

function confined(dir: string, file: string): string | null {
  const root = path.resolve(dir); // nosemgrep: path-join-resolve-traversal -- this IS the confinement check: resolved, then startsWith(root + sep)
  const p = path.resolve(root, file); // nosemgrep: path-join-resolve-traversal -- this IS the confinement check: resolved, then startsWith(root + sep)
  return p.startsWith(root + path.sep) ? p : null;
}

function isReadableFile(p: string | null): boolean {
  if (!p) return false;
  try {
    return fs.statSync(p).isFile();
  } catch {
    return false;
  }
}

function unlinkQuiet(p: string): void {
  try {
    fs.unlinkSync(p);
  } catch {
    /* absent */
  }
}

/** Exact-suffix sweeps (appendix §G.2, §G.3). */
export function sweepTmpFiles(deps: Pick<StartupDeps, 'dirs' | 'pdfStore'>): void {
  const sweepDir = (dir: string, re: RegExp): void => {
    let names: string[];
    try {
      names = fs.readdirSync(dir);
    } catch {
      return;
    }
    for (const name of names) {
      const m = re.exec(name);
      if (!m || !SOURCE_NAME_REGEX.test(m[1])) continue;
      const p = confined(dir, name);
      if (p) unlinkQuiet(p);
    }
  };
  sweepDir(deps.dirs.cacheDir, CACHE_TMP_RE);
  sweepDir(deps.dirs.stagingDir, STAGING_TMP_RE);
  sweepDir(deps.dirs.cacheDir, LLM_TMP_RE);
  sweepDir(deps.dirs.stagingDir, LLM_TMP_RE);
  deps.pdfStore.sweepSync();
}

/**
 * The synchronous Phase S block (appendix §J.2): journal decisions, sweeps, stuck rows, stranded placeholders.
 * Returns a plain object, never a Promise.
 */
export function runPhaseSSync(deps: StartupDeps): PhaseSResult {
  const log = deps.log ?? ((l: string) => console.log(l)); // nosemgrep: console-log-express
  const database = deps.db.getDatabase();
  // 1. Journal decisions (each row in its own try/catch inside replayJournalSync).
  const replay = replayJournalSync(coreDeps(deps));
  const forceRebuild = new Set(replay.forceRebuild);
  // 2. Sweeps.
  sweepTmpFiles(deps);
  // 3. Stuck rows.
  const stuck = database.prepare(
    "SELECT id, md_cache_path FROM documents WHERE scope = 'global' AND status IN ('chunking', 'vectorizing')",
  ).all() as Array<{ id: string; md_cache_path: string | null }>;
  for (const row of stuck) {
    const mdPath = row.md_cache_path ? confined(deps.dirs.cacheDir, row.md_cache_path) : null;
    if (isReadableFile(mdPath)) {
      const cas = database.prepare(
        "UPDATE documents SET status = 'ready' WHERE id = ? AND status IN ('chunking', 'vectorizing')",
      ).run(row.id);
      if (cas.changes === 1) forceRebuild.add(row.id);
    } else {
      database.prepare(
        "UPDATE documents SET status = 'error', error_message = ? WHERE id = ? AND status IN ('chunking', 'vectorizing')",
      ).run(IMPORT_INTERRUPTED_MESSAGE, row.id);
    }
  }
  // 3b. Stranded placeholders (B2).
  const stranded = database.prepare(
    `SELECT d.id FROM documents d
     WHERE d.scope = 'global' AND d.status = 'uploaded' AND d.file_hash IS NULL
       AND NOT EXISTS (SELECT 1 FROM swap_journal j WHERE j.old_id = d.id OR j.new_id = d.id)`,
  ).all() as Array<{ id: string }>;
  for (const row of stranded) {
    if (forceRebuild.has(row.id)) continue;
    database.prepare(
      "UPDATE documents SET status = 'error', error_message = ? WHERE id = ? AND status = 'uploaded'",
    ).run(IMPORT_INTERRUPTED_MESSAGE, row.id);
  }
  if (forceRebuild.size > 0) log('[phase-s] rows queued for rebuild');
  return { forceRebuild: [...forceRebuild], cleanups: replay.cleanups };
}

export interface PhaseSAsync {
  /** The pending journal vector cleanup per name (Phase R part 1 awaits the name's promise, R9). */
  cleanupByName: Map<string, Promise<void>>;
  orphanSweep: Promise<void>;
}

/** The async part of Phase S (appendix §J.3): journal vector cleanups and the orphan-vector sweep. */
export function startPhaseSAsync(deps: StartupDeps, pending: PhaseSResult): PhaseSAsync {
  const cleanupByName = runJournalCleanups(
    { ...coreDeps(deps), vectors: deps.vectorService, waitForChromaDB: deps.waitForChromaDB },
    pending.cleanups,
  );
  const orphanSweep = runOrphanSweep(deps).catch(() => {
    (deps.log ?? ((l: string) => console.log(l)))('[phase-s] orphan sweep failed'); // nosemgrep: console-log-express
  });
  return { cleanupByName, orphanSweep };
}

/** Collects every id of each global collection first, then deletes the orphans (UUID ids with no row). */
export async function runOrphanSweep(deps: Pick<StartupDeps, 'db' | 'vectorService' | 'waitForChromaDB'>): Promise<void> {
  if (!(await deps.waitForChromaDB())) return;
  const database = deps.db.getDatabase();
  const names = (database.prepare(
    "SELECT DISTINCT source_name FROM documents WHERE scope = 'global' AND source_name IS NOT NULL",
  ).all() as Array<{ source_name: string }>).map((r) => r.source_name).filter((n) => SOURCE_NAME_REGEX.test(n));
  for (const name of names) {
    const target = { scope: 'global' as const, sourceName: name };
    const ids = new Set<string>();
    let offset = 0;
    for (;;) {
      const page = await deps.vectorService.listDocumentIds(target, { offset, limit: 1000 });
      for (const id of page.documentIds) ids.add(id);
      if (!page.hasMore) break;
      offset += 1000;
    }
    for (const id of ids) {
      if (!UUID_RE.test(id)) continue;
      const row = database.prepare('SELECT 1 FROM documents WHERE id = ?').get(id);
      if (row) continue;
      await deps.vectorService.removeVectorsByDocumentId(target, id);
    }
  }
}

// ---------------------------------------------------------------------------------------------------------------
// Phase R (appendix §J.4)
// ---------------------------------------------------------------------------------------------------------------

interface DocRow {
  id: string;
  source_name: string;
  status: string;
  enabled: number;
  game_data_status: string;
  md_cache_path: string | null;
  pdf_source_hash: string | null;
  file_hash: string | null;
}

function rebuildDeps(deps: StartupDeps): RebuildDeps {
  return { db: deps.db, dirs: deps.dirs, markdownExtractor: deps.markdownExtractor, vectorService: deps.vectorService, pdfStore: deps.pdfStore, log: deps.log, onRebuilt: deps.onRebuilt };
}

function docRow(database: Database.Database, id: string): DocRow | undefined {
  return database.prepare(
    "SELECT id, source_name, status, enabled, game_data_status, md_cache_path, pdf_source_hash, file_hash FROM documents WHERE id = ? AND scope = 'global'",
  ).get(id) as DocRow | undefined;
}

/** The J.4 skip rule: deleting, a delete blocker, an ingesting name or a swap in flight. */
function busyName(deps: StartupDeps, row: DocRow): boolean {
  return isDeleting(row.id) || isDeletingName(row.source_name) || deleteBlocker(deps.db, row.source_name, row.id) !== null
    || isIngestingName(row.source_name) || swapInFlight(deps.db.getDatabase(), row.source_name);
}

async function raceCleanup(promise: Promise<void> | undefined): Promise<boolean> {
  if (!promise) return true;
  let timer: NodeJS.Timeout | null = null;
  const timeout = new Promise<false>((r) => { timer = setTimeout(() => r(false), PHASE_S_CLEANUP_WAIT_MS); });
  try {
    return await Promise.race([promise.then(() => true, () => true), timeout]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

function fileHashOrNull(p: string): string | null {
  try {
    return markdownFileHash(fs.readFileSync(p, 'utf8'));
  } catch {
    return null;
  }
}

async function afterRebuild(deps: StartupDeps, id: string, log: (l: string) => void): Promise<void> {
  const database = deps.db.getDatabase();
  try {
    await deps.runSelfTest(id);
  } catch {
    log('[phase-r] self-test failed');
  }
  const row = docRow(database, id);
  if (row && row.game_data_status === 'staged' && row.enabled !== 0) {
    const p = swapPaths(deps.dirs, row.source_name);
    if (!fs.existsSync(p.disabled)) {
      try {
        await deps.extract(id, p.staging.final);
      } catch {
        log('[phase-r] extraction failed');
      }
    }
  }
}

/** Part 1 (B1): rebuild every `forceRebuild` id, whatever its sidecar and status. */
export async function runForceRebuilds(deps: StartupDeps, ids: string[], cleanupByName: Map<string, Promise<void>>): Promise<void> {
  const log = deps.log ?? ((l: string) => console.log(l)); // nosemgrep: console-log-express
  const database = deps.db.getDatabase();
  for (const id of ids) {
    try {
      const row = docRow(database, id);
      if (!row || !row.source_name || !row.md_cache_path) continue;
      const p = swapPaths(deps.dirs, row.source_name);
      const sc = readSidecar(p.sidecar.final);
      const sidecarMatches = sc !== null && sc.pdf_sha256 === row.pdf_source_hash;
      if (!(await raceCleanup(cleanupByName.get(row.source_name)))) {
        log('[phase-r] cleanup wait timed out, row skipped');
        if (sidecarMatches) markSidecarCrashed(p.sidecar.final);
        continue;
      }
      if (busyName(deps, row)) continue;
      beginIngest(row.id, row.source_name);
      try {
        const mdPath = confined(deps.dirs.cacheDir, row.md_cache_path);
        if (!mdPath || !isReadableFile(mdPath)) continue;
        const mdHash = fileHashOrNull(mdPath);
        let derivedPath = mdPath;
        let nonce: string | null = null;
        let writeRegionRows: ((docId: string) => void) | undefined;
        if (sidecarMatches && sc && sc.md_sha === mdHash) {
          nonce = typeof sc.nonce === 'string' ? sc.nonce : null;
        } else if (sidecarMatches) {
          const composed = await composeFromFiles(
            { db: deps.db, dirs: deps.dirs, pdfStore: deps.pdfStore, converter: await deps.converterFactory(), log },
            { name: row.source_name, expectSha: row.pdf_source_hash as string },
          );
          if (composed.status === 'ok') {
            derivedPath = composed.paths.md.tmp;
            nonce = composed.nonce;
            writeRegionRows = composed.writeRegionRows;
          } else {
            markSidecarCrashed(p.sidecar.final);
          }
        }
        const rebuiltHash = derivedPath === mdPath ? mdHash : fileHashOrNull(derivedPath);
        const writeStaging = row.game_data_status === 'pending' || fileHashOrNull(p.staging.final) !== rebuiltHash;
        const result = await rebuildDocument(rebuildDeps(deps), row.id, derivedPath, {
          writeStaging, nonce, writeRegionRows, pdfSha: row.pdf_source_hash,
        });
        if (result !== 'ok') {
          log('[phase-r] rebuild skipped');
          unlinkTmpCompanions(deps.dirs, row.source_name);
          if (sidecarMatches) markSidecarCrashed(p.sidecar.final);
          continue;
        }
        // Security run-2: the self-test (with its retry rebuild) and the extraction run under this row's ingest
        // claim, so a DELETE of the book answers 409 until they settle.
        await afterRebuild(deps, row.id, log);
      } finally {
        endIngest(row.id);
      }
    } catch {
      log('[phase-r] row failed');
    }
  }
}

function bumpAttempts(sidecarPath: string, restoreMarker?: unknown): void {
  const sc = readSidecar(sidecarPath);
  if (!sc) return;
  const prev = sc.phase_r_attempts;
  const count = prev && typeof prev === 'object' && (prev as { version?: unknown }).version === RECOVERY_VERSION
    ? Number((prev as { count?: unknown }).count ?? 0) + 1 : 1;
  const next: Record<string, unknown> = { ...sc, phase_r_attempts: { version: RECOVERY_VERSION, count } };
  if (restoreMarker === undefined) delete next.phase_r_partial_retry_version;
  else next.phase_r_partial_retry_version = restoreMarker;
  if (count >= PHASE_R_MAX_ATTEMPTS) next.phase_r_skipped_version = RECOVERY_VERSION;
  writeSidecarSync(sidecarPath, next);
}

/** Part 2: versioned rebuilds of `ready` rows whose sidecar is stale for the same PDF. */
export async function runVersionedRebuilds(deps: StartupDeps): Promise<void> {
  const log = deps.log ?? ((l: string) => console.log(l)); // nosemgrep: console-log-express
  const database = deps.db.getDatabase();
  const rows = database.prepare(
    "SELECT id, source_name, status, enabled, game_data_status, md_cache_path, pdf_source_hash, file_hash FROM documents WHERE scope = 'global' AND status = 'ready' AND pdf_source_hash IS NOT NULL ORDER BY uploaded_at DESC",
  ).all() as DocRow[];
  const seen = new Set<string>();
  for (const row of rows) {
    if (!row.source_name || seen.has(row.source_name)) continue;
    seen.add(row.source_name);
    try {
      const p = swapPaths(deps.dirs, row.source_name);
      const sc = readSidecar(p.sidecar.final);
      if (!sc || sc.pdf_sha256 !== row.pdf_source_hash) continue;
      if (isSidecarCurrent(sc as unknown, row.pdf_source_hash as string, { gzExists: fs.existsSync(p.textlayer.final) })) continue;
      if (sc.phase_r_skipped_version === RECOVERY_VERSION) continue;
      if (busyName(deps, row)) continue;
      const transient = isTransientPartial(sc);
      if (transient && sc.phase_r_partial_retry_version === RECOVERY_VERSION) continue;
      const sha = row.pdf_source_hash as string;
      const keptPdf = deps.pdfStore.pdfPath(sha);
      if (transient && !fs.existsSync(keptPdf)) continue;
      beginIngest(row.id, row.source_name);
      let rebuilt = false;
      try {
        const stagingHash = fileHashOrNull(p.staging.final);
        if (transient) {
          const previousMarker = sc.phase_r_partial_retry_version;
          writeSidecarSync(p.sidecar.final, { ...sc, phase_r_partial_retry_version: RECOVERY_VERSION });
          const converter = await deps.converterFactory();
          let conv: Awaited<ReturnType<typeof convertAndCompose>>;
          try {
            conv = await convertAndCompose({ db: deps.db, dirs: deps.dirs, pdfStore: deps.pdfStore, converter, log },
              { id: row.id, name: row.source_name, pdfPath: keptPdf, pdfSha: sha, carry: sc });
          } finally {
            deps.pdfStore.release(sha);
          }
          if (conv.status !== 'ok') {
            unlinkTmpCompanions(deps.dirs, row.source_name);
            bumpAttempts(p.sidecar.final, previousMarker);
            continue;
          }
          const writeStaging = row.game_data_status === 'pending' || stagingHash !== fileHashOrNull(conv.paths.md.tmp);
          const result = await rebuildDocument(rebuildDeps(deps), row.id, conv.paths.md.tmp, {
            writeStaging, nonce: conv.nonce, writeRegionRows: conv.writeRegionRows, pdfSha: sha,
          });
          if (result !== 'ok') {
            unlinkTmpCompanions(deps.dirs, row.source_name);
            bumpAttempts(p.sidecar.final, previousMarker);
            continue;
          }
          rebuilt = true;
        } else {
          const composed = await composeFromFiles(
            { db: deps.db, dirs: deps.dirs, pdfStore: deps.pdfStore, converter: await deps.converterFactory(), log },
            { name: row.source_name, expectSha: sha },
          );
          if (composed.status === 'unreadable') {
            writeSidecarSync(p.sidecar.final, { ...sc, phase_r_skipped_version: RECOVERY_VERSION });
            continue;
          }
          if (composed.status !== 'ok') {
            bumpAttempts(p.sidecar.final, sc.phase_r_partial_retry_version);
            continue;
          }
          const writeStaging = row.game_data_status === 'pending' || stagingHash !== fileHashOrNull(composed.paths.md.tmp);
          const result = await rebuildDocument(rebuildDeps(deps), row.id, composed.paths.md.tmp, {
            writeStaging, nonce: composed.nonce, writeRegionRows: composed.writeRegionRows, pdfSha: sha,
          });
          if (result !== 'ok') {
            unlinkTmpCompanions(deps.dirs, row.source_name);
            bumpAttempts(p.sidecar.final, sc.phase_r_partial_retry_version);
            continue;
          }
          rebuilt = true;
        }
        // Security run-2: the post-rebuild self-test and extraction run under this row's ingest claim.
        if (rebuilt) await afterRebuild(deps, row.id, log);
      } finally {
        endIngest(row.id);
      }
    } catch {
      log('[phase-r] row failed');
    }
  }
}

/**
 * Startup Phase A/B (security run-3): a stranded row seen by the boot-time scan is resumed only if it still has the
 * status the scan saw and no ingest run (import, PATCH /enabled, re-index, swap, Phase R) or DELETE holds it or its
 * name; for 'staged', no same-name row may be extracting either. Phase A/B run after Phase R part 1 while the server
 * already listens, so a row can be picked up by a request in between. Call it synchronously right before the write.
 */
export function strandedRowIdle(
  db: StartupDeps['db'], id: string, sourceName: string, expected: 'staged' | 'extracting',
): boolean {
  const row = db.getDatabase().prepare("SELECT game_data_status FROM documents WHERE id = ? AND scope = 'global'")
    .get(id) as { game_data_status: string } | undefined;
  if (!row || row.game_data_status !== expected) return false;
  if (isDeleting(id) || isDeletingName(sourceName) || isIngesting(id) || isIngestingName(sourceName)) return false;
  if (expected === 'staged' && deleteBlocker(db, sourceName, id) !== null) return false;
  return true;
}

/**
 * Startup Phase A (security run-4 hardening): a stranded 'staged' row whose book is now disabled (enabled = 0 or a
 * `<name>.json.disabled` exists) is not extracted; it goes back to 'pending' like every disabled import, so enabling
 * it later extracts it once (PATCH /:id/enabled). Returns true when the row was set 'pending'. Synchronous.
 */
export function parkDisabledStaged(db: StartupDeps['db'], id: string, disabledPath: string): boolean {
  const row = db.getDatabase().prepare('SELECT enabled FROM documents WHERE id = ?').get(id) as { enabled: number } | undefined;
  if (!row || (row.enabled !== 0 && !fs.existsSync(disabledPath))) return false;
  db.getDatabase().prepare("UPDATE documents SET game_data_status = 'pending' WHERE id = ? AND game_data_status = 'staged'").run(id);
  return true;
}

/** Part 3: self-test only for `ready` rows with a current sidecar and no check at `RECOVERY_VERSION`. */
export async function runSelfTestsOnly(deps: StartupDeps): Promise<void> {
  const log = deps.log ?? ((l: string) => console.log(l)); // nosemgrep: console-log-express
  const database = deps.db.getDatabase();
  const rows = database.prepare(
    `SELECT id, source_name, status, enabled, game_data_status, md_cache_path, pdf_source_hash, file_hash FROM documents d
     WHERE scope = 'global' AND status = 'ready' AND pdf_source_hash IS NOT NULL
       AND NOT EXISTS (SELECT 1 FROM document_retrieval_checks c WHERE c.document_id = d.id AND c.recovery_version = ?)`,
  ).all(RECOVERY_VERSION) as DocRow[];
  for (const row of rows) {
    try {
      if (!row.source_name) continue;
      const p = swapPaths(deps.dirs, row.source_name);
      const sc = readSidecar(p.sidecar.final);
      if (!isSidecarCurrent(sc as unknown, row.pdf_source_hash as string, { gzExists: fs.existsSync(p.textlayer.final) })) continue;
      if (busyName(deps, row)) continue;
      // Security run-2: the self-test's retry rebuild runs under an ingest claim taken in the same synchronous
      // block as the busy check, so a DELETE of the book answers 409 meanwhile.
      beginIngest(row.id, row.source_name);
      try {
        await deps.runSelfTest(row.id);
      } finally {
        endIngest(row.id);
      }
    } catch {
      log('[phase-r] self-test failed');
    }
  }
}

/**
 * `bootSequence` (appendix §J.1): the synchronous Phase S block, then the startup IIFE (fire-and-forget), then
 * `listen`. `phaseS` must return a plain object (a Promise is a bug and throws).
 */
export function bootSequence<T>(steps: { phaseS: () => T; startIife: (phaseS: T) => void; listen: () => void }): T {
  const result = steps.phaseS();
  if (result instanceof Promise) throw new Error('bootSequence: Phase S must be synchronous');
  steps.startIife(result);
  steps.listen();
  return result;
}
