// #273 P5: startup Phase S (synchronous, before Phase A and `app.listen`; O9) and Phase R
// (plan §5.6; appendix §J, §G.2, §G.3, §D.5, hardening B). Phase S never hashes or reads file contents: SQLite,
// `statSync`, `readdirSync`, renames and unlinks only. Phase R rebuilds the `forceRebuild` rows first (B1), then the
// versioned rebuilds once the Phase C pool has drained, then the self-test-only rows. #333: Phase D
// (`runReconversions`) runs between the Phase C pool and Phase R part 2; ownership: Phase D skips the ids Phase R
// part 1 rebuilt, Phase R part 2 skips the ids Phase D claimed, Phase R part 3 skips the ids Phase D self-tested.
import fs from 'fs';
import path from 'path';
import type Database from 'better-sqlite3';
import {
  beginIngest, deleteBlocker, endIngest, isDeleting, isDeletingName, isIngesting, isIngestingName,
} from '../../utils/extractionGuard.js';
import { markdownFileHash, type MarkdownExtractor } from '../markdown/MarkdownExtractor.js';
import type { PdfConverter } from '../pdf/PdfConverter.js';
import { SOURCE_NAME_REGEX, type VectorizationService } from '../rag/VectorizationService.js';
import { PHASE_D_SLOT_WAIT_MS, PHASE_R_MAX_ATTEMPTS, PHASE_S_CLEANUP_WAIT_MS } from '../recovery/caps.js';
import {
  conversionSignature, isConversionCurrent, isSidecarCurrent, phaseDAttempts, phaseDSkipped, phaseRAttempts,
} from '../recovery/types.js';
import { CONVERSION_BASELINE, RECOVERY_VERSION } from '../recovery/version.js';
import { composeFromFiles, convertAndCompose, unlinkTmpCompanions, type ConversionOutcome } from './conversion.js';
import {
  replayJournalSync, runJournalCleanups, swapInFlight, swapPaths, type JournalCleanup, type SwapCoreDeps, type SwapDirs,
} from './editionSwap.js';
import { recordOutcome } from './importOutcomes.js';
import type { PdfStore } from './pdfStore.js';
import { REBUILD_ERROR_MESSAGE, rebuildDocument, type RebuildDeps } from './rebuild.js';
import { isTransientPartial, markSidecarCrashed, readSidecar, writeSidecarSync } from './sidecar.js';
import { confinedPath } from './dirs.js';
import { strandedDoneStatus } from '../../utils/startupExtraction.js';
import { MAX_EXPANSION_FILE_BYTES } from '../../../shared/data/expansionLimits.js';
import { doclingHangSeen } from '../pdf/doclingHang.js';

export const IMPORT_INTERRUPTED_MESSAGE = 'Import interrupted, re-upload the PDF';
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const CACHE_TMP_RE = /^([a-z0-9-]{1,45})\.(docling\.md|textlayer\.json\.gz|regions\.json|md)\.tmp$/;
const STAGING_TMP_RE = /^([a-z0-9-]{1,45})\.md\.tmp$/;
/** #332 (A12): the `.llm.tmp` files of a live LLM patch, in the cache and the staging dir. */
const LLM_TMP_RE = /^([a-z0-9-]{1,45})\.(md|regions\.json)\.llm\.tmp$/;
/** #335 (TIER 1 item 1): the `.ocr` temp files of a second (OCR) compose, in the cache and the staging dir. */
const OCR_TMP_RE = /^([a-z0-9-]{1,45})\.md\.tmp\.ocr$/;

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
  /** #333 Phase D: one docling-serve health probe (fixed result, never throws); false skips Phase D or stops its loop. */
  doclingHealthy(): Promise<boolean>;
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

/**
 * Exact-suffix sweeps (appendix §G.2, §G.3). #335: a crash between the write and the rename/unlink of a second
 * compose can leave `<name>.md.tmp.ocr` and `staging/<name>.md.tmp.ocr`; they are never read and are removed by the
 * next `unlinkTmpCompanions` for that name, by `editionSwap.unlinkTmps`, or here at boot (Phase S).
 */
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
  sweepDir(deps.dirs.cacheDir, OCR_TMP_RE);
  sweepDir(deps.dirs.stagingDir, OCR_TMP_RE);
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

/**
 * Part 1 (B1): rebuild every `forceRebuild` id, whatever its sidecar and status. Returns the ids whose rebuild
 * returned `ok` (#333: Phase D skips them this boot).
 */
export async function runForceRebuilds(deps: StartupDeps, ids: string[], cleanupByName: Map<string, Promise<void>>): Promise<Set<string>> {
  const log = deps.log ?? ((l: string) => console.log(l)); // nosemgrep: console-log-express
  const database = deps.db.getDatabase();
  const okIds = new Set<string>();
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
        okIds.add(row.id);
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
  return okIds;
}

function bumpAttempts(sidecarPath: string, restoreMarker?: unknown): void {
  const sc = readSidecar(sidecarPath);
  if (!sc) return;
  const count = phaseRAttempts(sc) + 1; // #334: validated, fails closed (a string count no longer gives NaN)
  const next: Record<string, unknown> = { ...sc, phase_r_attempts: { version: RECOVERY_VERSION, count } };
  if (restoreMarker === undefined) delete next.phase_r_partial_retry_version;
  else next.phase_r_partial_retry_version = restoreMarker;
  if (count >= PHASE_R_MAX_ATTEMPTS) next.phase_r_skipped_version = RECOVERY_VERSION;
  writeSidecarSync(sidecarPath, next);
}

/**
 * #334: puts the raw `phase_r_attempts` / `phase_r_skipped_version` back (deleting a value that was absent) after a
 * pre-counted attempt that turned out not to be one (rebuild `busy`, ChromaDB down, compose contention). Removes the
 * tmp companions first; the read-modify-write is guarded by the PDF sha.
 */
function restorePhaseR(deps: StartupDeps, name: string, sidecarPath: string, sha: string, prevAttempts: unknown, prevSkipped: unknown): void {
  unlinkTmpCompanions(deps.dirs, name);
  const cur = readSidecar(sidecarPath);
  if (!cur || cur.pdf_sha256 !== sha) return;
  const next: Record<string, unknown> = { ...cur };
  if (prevAttempts === undefined) delete next.phase_r_attempts;
  else next.phase_r_attempts = prevAttempts;
  if (prevSkipped === undefined) delete next.phase_r_skipped_version;
  else next.phase_r_skipped_version = prevSkipped;
  writeSidecarSync(sidecarPath, next);
}

/** #334 (transient branch): puts `phase_r_partial_retry_version` back as if the boot never tried (absent stays absent). */
function restoreMarker(deps: StartupDeps, name: string, sidecarPath: string, previousMarker: unknown): void {
  unlinkTmpCompanions(deps.dirs, name);
  const cur = readSidecar(sidecarPath);
  if (!cur) return;
  const next: Record<string, unknown> = { ...cur };
  if (previousMarker === undefined) delete next.phase_r_partial_retry_version;
  else next.phase_r_partial_retry_version = previousMarker;
  writeSidecarSync(sidecarPath, next);
}

/**
 * Part 2: versioned rebuilds of `ready` rows whose sidecar is stale for the same PDF. `skipIds` (#333): the ids
 * Phase D claimed this boot; every other recovery-stale row is rebuilt (file mode carries its conversion stamps).
 * Each row is re-read right before its claim (#430 A8: skipped unless still `ready` with the same sha) and rebuilt with
 * `expect: { pdfSha }`. Transient (O10) books: a `convertAndCompose` throw unlinks the tmp companions, puts the marker
 * back and counts. #430 (A7, A12): for a docling-http converter only, Docling down, the hang record, a Phase D throw
 * this boot (`doclingFailed`) or a Phase D give-up at the current signature (Adv-2) skip transient books uncounted, and
 * the first throw stops them for this boot; other converters count every throw and continue.
 */
export async function runVersionedRebuilds(
  deps: StartupDeps, opts: { skipIds?: ReadonlySet<string>; doclingFailed?: boolean } = {},
): Promise<void> {
  const log = deps.log ?? ((l: string) => console.log(l)); // nosemgrep: console-log-express
  // #334: a RECOVERY_VERSION bump makes every book stale at once; a boot with ChromaDB down must not burn attempts.
  if (!(await deps.waitForChromaDB())) {
    log('[phase-r] chroma unavailable');
    return;
  }
  const database = deps.db.getDatabase();
  const rows = database.prepare(
    "SELECT id, source_name, status, enabled, game_data_status, md_cache_path, pdf_source_hash, file_hash FROM documents WHERE scope = 'global' AND status = 'ready' AND pdf_source_hash IS NOT NULL ORDER BY uploaded_at DESC",
  ).all() as DocRow[];
  const seen = new Set<string>();
  // #430 (A7): one counted docling-http throw per boot (Phase D's counts); later docling-http transient books wait.
  let doclingDown = opts.doclingFailed === true;
  for (const row of rows) {
    if (!row.source_name || seen.has(row.source_name)) continue;
    seen.add(row.source_name);
    try {
      const p = swapPaths(deps.dirs, row.source_name);
      const sc = readSidecar(p.sidecar.final);
      if (!sc || sc.pdf_sha256 !== row.pdf_source_hash) continue;
      if (isSidecarCurrent(sc as unknown, row.pdf_source_hash as string, { gzExists: fs.existsSync(p.textlayer.final) })) continue;
      if (opts.skipIds?.has(row.id)) continue;
      if (sc.phase_r_skipped_version === RECOVERY_VERSION) continue;
      // #430 (A8): the snapshot above is from before earlier rows' awaits; re-read synchronously before the claim.
      const fresh = docRow(database, row.id);
      if (!fresh || fresh.status !== 'ready' || fresh.pdf_source_hash !== row.pdf_source_hash || busyName(deps, fresh)) continue;
      const transient = isTransientPartial(sc);
      if (transient && sc.phase_r_partial_retry_version === RECOVERY_VERSION) continue;
      const sha = row.pdf_source_hash as string;
      const keptPdf = deps.pdfStore.pdfPath(sha);
      if (transient && !fs.existsSync(keptPdf)) continue;
      // #334: the file-mode attempt is counted before the rebuild (an OOM crash still counts), synchronously and before
      // the claim (a failed write throws with no claim held). A successful 3rd attempt keeps the pre-written
      // `phase_r_skipped_version` (carried into the new sidecar); harmless: it is read only after `isSidecarCurrent`
      // and the next bump makes it stale.
      const prevAttempts = sc.phase_r_attempts;
      const prevSkipped = sc.phase_r_skipped_version;
      if (!transient) {
        if (phaseRAttempts(sc) >= PHASE_R_MAX_ATTEMPTS) {
          writeSidecarSync(p.sidecar.final, { ...sc, phase_r_skipped_version: RECOVERY_VERSION });
          continue;
        }
        bumpAttempts(p.sidecar.final, sc.phase_r_partial_retry_version);
      }
      beginIngest(row.id, row.source_name);
      let rebuilt = false;
      try {
        const stagingHash = fileHashOrNull(p.staging.final);
        if (transient) {
          const converter = await deps.converterFactory();
          const docling = converter.kind === 'docling-http';
          // #430: uncounted, nothing written. Adv-2: a book Phase D gave up on at this signature is charged by Phase D's
          // counter only.
          if (docling && (doclingDown || doclingHangSeen() || phaseDSkipped(sc, conversionSignature()))) continue;
          if (docling && !(await deps.doclingHealthy().catch(() => false))) {
            doclingDown = true;
            log('[phase-r] docling unavailable');
            continue;
          }
          const cur = readSidecar(p.sidecar.final);
          if (!cur || cur.pdf_sha256 !== sha) continue;
          const previousMarker = cur.phase_r_partial_retry_version;
          writeSidecarSync(p.sidecar.final, { ...cur, phase_r_partial_retry_version: RECOVERY_VERSION });
          let conv: Awaited<ReturnType<typeof convertAndCompose>>;
          try {
            try {
              // #333: same-sha re-conversion (sha checked above), so the previous nonce is reused; the 30 s slot wait
              // keeps this boot claim from being held behind a 6 h import wait (S3).
              conv = await convertAndCompose({ db: deps.db, dirs: deps.dirs, pdfStore: deps.pdfStore, converter, log }, {
                id: row.id, name: row.source_name, pdfPath: keptPdf, pdfSha: sha, carry: cur,
                nonce: typeof cur.nonce === 'string' ? cur.nonce : undefined, slotWaitMs: PHASE_D_SLOT_WAIT_MS,
                stopOnDoclingHang: docling,
              });
            } finally {
              deps.pdfStore.release(sha);
            }
          } catch {
            // #430 (A6): a converter or compose throw is an attempt (capped). Counted before the probe, so a rejecting
            // probe cannot skip it; the probe only picks the log line.
            unlinkTmpCompanions(deps.dirs, row.source_name);
            if (docling) doclingDown = true;
            bumpAttempts(p.sidecar.final, previousMarker);
            const down = docling && !(await deps.doclingHealthy().catch(() => false));
            log(down ? '[phase-r] docling failed during conversion' : '[phase-r] conversion failed');
            continue;
          }
          if (conv.status === 'busy') {
            // Docling slot held (e.g. an import at boot): not an attempt; put the marker back as if never tried.
            unlinkTmpCompanions(deps.dirs, row.source_name);
            const cur = readSidecar(p.sidecar.final);
            if (cur) {
              const next: Record<string, unknown> = { ...cur };
              if (previousMarker === undefined) delete next.phase_r_partial_retry_version;
              else next.phase_r_partial_retry_version = previousMarker;
              writeSidecarSync(p.sidecar.final, next);
            }
            continue;
          }
          if (conv.status !== 'ok') {
            unlinkTmpCompanions(deps.dirs, row.source_name);
            bumpAttempts(p.sidecar.final, previousMarker);
            continue;
          }
          const writeStaging = fresh.game_data_status === 'pending' || stagingHash !== fileHashOrNull(conv.paths.md.tmp);
          const result = await rebuildDocument(rebuildDeps(deps), row.id, conv.paths.md.tmp, {
            writeStaging, nonce: conv.nonce, writeRegionRows: conv.writeRegionRows, pdfSha: sha, expect: { pdfSha: sha },
          });
          if (result === 'busy') {
            restoreMarker(deps, row.source_name, p.sidecar.final, previousMarker); // not an attempt
            continue;
          }
          if (result === 'chroma_unavailable' && !(await deps.waitForChromaDB())) {
            restoreMarker(deps, row.source_name, p.sidecar.final, previousMarker); // ChromaDB down: not an attempt
            log('[phase-r] chroma unavailable');
            return;
          }
          if (result !== 'ok') {
            // `error`, or `chroma_unavailable` with ChromaDB healthy (a persistent per-document failure): counted.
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
            writeSidecarSync(p.sidecar.final, { ...(readSidecar(p.sidecar.final) ?? sc), phase_r_skipped_version: RECOVERY_VERSION });
            continue;
          }
          if (composed.status === 'queue_timeout' || composed.status === 'budget') {
            // Contention (child queue wait, import budget), not an attempt. `budget` is unreachable in R2 in practice.
            restorePhaseR(deps, row.source_name, p.sidecar.final, sha, prevAttempts, prevSkipped);
            continue;
          }
          if (composed.status !== 'ok') continue; // counted before the rebuild
          const writeStaging = fresh.game_data_status === 'pending' || stagingHash !== fileHashOrNull(composed.paths.md.tmp);
          const result = await rebuildDocument(rebuildDeps(deps), row.id, composed.paths.md.tmp, {
            writeStaging, nonce: composed.nonce, writeRegionRows: composed.writeRegionRows, pdfSha: sha, expect: { pdfSha: sha },
          });
          if (result === 'busy') {
            restorePhaseR(deps, row.source_name, p.sidecar.final, sha, prevAttempts, prevSkipped);
            continue;
          }
          if (result === 'chroma_unavailable' && !(await deps.waitForChromaDB())) {
            restorePhaseR(deps, row.source_name, p.sidecar.final, sha, prevAttempts, prevSkipped);
            log('[phase-r] chroma unavailable');
            return;
          }
          if (result !== 'ok') {
            // `error`, or `chroma_unavailable` with ChromaDB healthy: the pre-count stands.
            unlinkTmpCompanions(deps.dirs, row.source_name);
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

// ---------------------------------------------------------------------------------------------------------------
// Phase D (#333): re-conversion from the kept PDF when the conversion stamps are stale
// ---------------------------------------------------------------------------------------------------------------

export interface ReconversionResult {
  /** Ids Phase D claimed this boot (Phase R part 2 skips them). */
  claimed: Set<string>;
  /** Ids that reached `afterRebuild` (its self-test ran; Phase R part 3 skips them). */
  selfTestedIds: Set<string>;
  /** #430 (A7): a conversion threw this boot; R2 then skips its docling-http transient books uncounted. */
  doclingFailed: boolean;
}

/**
 * Whether Phase D owns a row (synchronous): the sidecar is bound to the row's sha and conversion-stale, the
 * conversion (absent kind = baseline) and the active converter are docling-http, Phase D has not given up on the
 * current signature, and the kept `<sha>.pdf` exists.
 */
export function phaseDOwns(
  deps: Pick<StartupDeps, 'pdfStore'>, row: { pdf_source_hash: string | null }, sc: unknown, activeKind: string,
): boolean {
  if (activeKind !== 'docling-http') return false;
  if (!sc || typeof sc !== 'object' || Array.isArray(sc)) return false;
  const s = sc as Record<string, unknown>;
  const sha = row.pdf_source_hash;
  if (typeof sha !== 'string' || s.pdf_sha256 !== sha) return false;
  if (isConversionCurrent(sc)) return false;
  const kind = s.converter_kind === undefined ? CONVERSION_BASELINE.converter_kind : s.converter_kind;
  if (kind !== 'docling-http') return false;
  if (phaseDSkipped(sc, conversionSignature())) return false;
  try {
    return fs.existsSync(deps.pdfStore.pdfPath(sha));
  } catch {
    return false;
  }
}

/**
 * Phase D: re-runs Docling + the text layer on the kept PDF of every `ready` docling-http book whose conversion is
 * stale, one book at a time, with the book's previous nonce. Attempts are counted before Docling runs and keyed by
 * the conversion signature; 3 attempts or `over_cap` give up. Not counted (the count is put back): a rebuild `busy`,
 * a rebuild `chroma_unavailable` with ChromaDB down at the re-probe (the loop stops), and Docling down or the Docling
 * hang record (`pdf/doclingHang.ts`) before a conversion (the loop stops). A rebuild `chroma_unavailable` with ChromaDB
 * healthy is counted. #430 (A7): a converter throw is counted and stops the loop for this boot whatever the
 * after-probe says (one counted Docling throw per boot), and `doclingFailed` makes R2 skip its docling-http transient
 * books. The caller wraps the whole call in a try.
 */
export async function runReconversions(deps: StartupDeps, opts: { skipIds?: ReadonlySet<string> } = {}): Promise<ReconversionResult> {
  const log = deps.log ?? ((l: string) => console.log(l)); // nosemgrep: console-log-express
  const database = deps.db.getDatabase();
  const claimed = new Set<string>();
  const selfTestedIds = new Set<string>();
  const state = { doclingFailed: false };
  const result = (): ReconversionResult => ({ claimed, selfTestedIds, doclingFailed: state.doclingFailed });
  const converter = await deps.converterFactory();
  if (converter.kind !== 'docling-http') return result(); // A3: no write
  if (!(await deps.waitForChromaDB())) return result(); // outages do not burn attempts
  if (!(await deps.doclingHealthy().catch(() => false))) {
    log('[phase-d] docling unavailable');
    return result();
  }
  if (doclingHangSeen()) {
    log('[phase-d] docling hang seen');
    return result();
  }
  const sig = conversionSignature();
  const rows = database.prepare(
    "SELECT id, source_name, status, enabled, game_data_status, md_cache_path, pdf_source_hash, file_hash FROM documents WHERE scope = 'global' AND status = 'ready' AND pdf_source_hash IS NOT NULL ORDER BY uploaded_at DESC",
  ).all() as DocRow[];
  const seen = new Set<string>();
  for (const row of rows) {
    if (!row.source_name || seen.has(row.source_name)) continue;
    seen.add(row.source_name);
    if (opts.skipIds?.has(row.id)) continue; // Phase R part 1 rebuilt it this boot
    let stop = false;
    try {
      const p = swapPaths(deps.dirs, row.source_name);
      // ---- synchronous claim block: no await from here to beginIngest + the attempt write ----
      const sc = readSidecar(p.sidecar.final);
      if (!sc || !phaseDOwns(deps, row, sc, converter.kind)) continue; // includes the kept-PDF check (A7: no write)
      const fresh = docRow(database, row.id);
      if (!fresh || fresh.status !== 'ready' || fresh.pdf_source_hash !== row.pdf_source_hash || busyName(deps, fresh)) continue;
      const sha = row.pdf_source_hash as string;
      const keptPdf = deps.pdfStore.pdfPath(sha);
      const prevAttempts = sc.phase_d_attempts; // raw value, put back verbatim on 'busy'
      const prevCount = phaseDAttempts(sc, sig); // validated (fails closed to the cap)
      if (prevCount >= PHASE_R_MAX_ATTEMPTS) {
        // A crash after the last counted attempt: give up without converting.
        writeSidecarSync(p.sidecar.final, { ...sc, phase_d_skipped_signature: sig });
        log('[phase-d] gave up');
        continue;
      }
      const count = prevCount + 1;
      // #430 (Adv-4): a timeout recorded since the previous book (e.g. by an import) stops the loop before any write.
      if (doclingHangSeen()) break;
      // Counted before Docling (A5), and before the claim: a failed write (ENOSPC, EACCES) throws with no ingest claim
      // held, so the book is never left answering 409 until restart.
      writeSidecarSync(p.sidecar.final, { ...sc, phase_d_attempts: { signature: sig, count } });
      beginIngest(row.id, row.source_name);
      claimed.add(row.id);
      // ---- end of the synchronous claim block ----
      try {
        stop = await reconvertClaimed(deps, { row: fresh, sha, keptPdf, nonce: sc.nonce, prevAttempts, count, sig, converter, log }, selfTestedIds, state);
      } finally {
        endIngest(row.id);
      }
    } catch {
      log('[phase-d] row failed');
    }
    if (stop) break;
  }
  return result();
}

/** The claimed part of one Phase D row (the caller holds `beginIngest`). Returns true to stop the loop. */
async function reconvertClaimed(
  deps: StartupDeps,
  c: {
    row: DocRow; sha: string; keptPdf: string; nonce: unknown; prevAttempts: unknown; count: number; sig: string;
    converter: PdfConverter; log: (l: string) => void;
  },
  selfTestedIds: Set<string>,
  state: { doclingFailed: boolean },
): Promise<boolean> {
  const { row, sha, log } = c;
  const database = deps.db.getDatabase();
  const p = swapPaths(deps.dirs, row.source_name);
  // Sidecar writes under the claim: only when the sidecar is still bound to this sha (defence in depth).
  const rewrite = (mutate: (s: Record<string, unknown>) => void): void => {
    const cur = readSidecar(p.sidecar.final);
    if (!cur || cur.pdf_sha256 !== sha) return;
    mutate(cur);
    writeSidecarSync(p.sidecar.final, cur);
  };
  const restoreAttempts = (): void => rewrite((s) => {
    if (c.prevAttempts === undefined) delete s.phase_d_attempts;
    else s.phase_d_attempts = c.prevAttempts;
  });
  const fail = (): void => {
    if (c.count >= PHASE_R_MAX_ATTEMPTS) rewrite((s) => { s.phase_d_skipped_signature = c.sig; });
  };
  const giveUp = (): void => rewrite((s) => { s.phase_d_skipped_signature = c.sig; });
  // A fallback/retry rebuild that returned busy / chroma_unavailable may leave a hollow 'ready' row (its vectors
  // were removed by the failed rebuild): force it to 'error'. No-op when the row is already 'error'.
  const forceError = (): void => {
    database.prepare("UPDATE documents SET status = 'error', error_message = ? WHERE id = ? AND status = 'ready' AND pdf_source_hash = ?")
      .run(REBUILD_ERROR_MESSAGE, row.id, sha);
  };

  try {
    const stagingHash = fileHashOrNull(p.staging.final);
    // #430 (A7, A12): Docling down or the hang record set before the conversion is an outage, not the book's fault:
    // put the attempt back and stop the loop, even when the restore itself fails (ENOSPC).
    const hang = doclingHangSeen();
    if (hang || !(await deps.doclingHealthy().catch(() => false))) {
      try {
        restoreAttempts();
      } catch {
        log('[phase-d] attempt not restored');
      }
      log(hang ? '[phase-d] docling hang seen' : '[phase-d] docling unavailable');
      return true;
    }
    let conv: ConversionOutcome;
    try {
      try {
        conv = await convertAndCompose({ db: deps.db, dirs: deps.dirs, pdfStore: deps.pdfStore, converter: c.converter, log }, {
          id: row.id, name: row.source_name, pdfPath: c.keptPdf, pdfSha: sha, carry: readSidecar(p.sidecar.final),
          nonce: typeof c.nonce === 'string' ? c.nonce : undefined, slotWaitMs: PHASE_D_SLOT_WAIT_MS, stopOnDoclingHang: true,
        });
      } finally {
        deps.pdfStore.release(sha);
      }
    } catch {
      unlinkTmpCompanions(deps.dirs, row.source_name);
      state.doclingFailed = true; // R2 skips its docling-http transient books this boot
      // #430 (S1): one counted Docling throw per boot, then stop. Probed before fail(), so an ENOSPC in fail() cannot
      // skip the stop; the probe only picks the log line.
      const up = await deps.doclingHealthy().catch(() => false);
      try {
        fail();
      } catch {
        log('[phase-d] attempt not recorded');
      }
      log(up ? '[phase-d] row failed' : '[phase-d] docling failed during conversion');
      return true;
    }
    if (conv.status === 'busy') {
      unlinkTmpCompanions(deps.dirs, row.source_name);
      restoreAttempts();
      log('[phase-d] rebuild skipped');
      return false;
    }
    if (conv.status === 'over_cap') {
      unlinkTmpCompanions(deps.dirs, row.source_name);
      giveUp();
      log('[phase-d] gave up');
      return false;
    }
    // INVARIANT: no sidecar write from here to the (retried) commit: writeSidecarSync goes through `${final}.tmp`,
    // which is `sidecar.tmp`, the new conversion's sidecar.
    const writeStaging = row.game_data_status === 'pending' || stagingHash !== fileHashOrNull(conv.paths.md.tmp);
    const result = await rebuildDocument(rebuildDeps(deps), row.id, conv.paths.md.tmp, {
      writeStaging, nonce: conv.nonce, writeRegionRows: conv.writeRegionRows, pdfSha: sha, expect: { pdfSha: sha },
    });
    if (result === 'busy') {
      unlinkTmpCompanions(deps.dirs, row.source_name);
      restoreAttempts();
      log('[phase-d] rebuild skipped');
      return false;
    }
    if (result === 'chroma_unavailable') {
      // #430 (A5): re-probe. ChromaDB down -> not an attempt, stop (the next books would be converted for nothing);
      // healthy -> a persistent per-document failure, counted.
      unlinkTmpCompanions(deps.dirs, row.source_name);
      if (!(await deps.waitForChromaDB())) {
        try {
          restoreAttempts();
        } catch {
          log('[phase-d] attempt not restored');
        }
        log('[phase-d] chroma unavailable');
        return true;
      }
      fail();
      log('[phase-d] rebuild failed');
      return false;
    }
    if (result === 'error') {
      // The row is now 'error' with its vectors removed. Evaluated first, before any unlink or sidecar write:
      // convertAndCompose always writes docling.tmp on 'ok', and only rebuild step 2 renames it (first rename).
      const renamed = !fs.existsSync(conv.paths.docling.tmp);
      if (!renamed) {
        // (a) Failed before the renames: the old companions are untouched. ORDER IS FIXED: unlink (a leftover new
        // docling.tmp would be renamed over the old final by the fallback rebuild), then fail() (it writes through
        // sidecar.tmp, so after composeFromFiles it would overwrite the composed tmp sidecar), then the file-mode
        // fallback from the old companions.
        unlinkTmpCompanions(deps.dirs, row.source_name);
        fail();
        const composed = await composeFromFiles(
          { db: deps.db, dirs: deps.dirs, pdfStore: deps.pdfStore, converter: c.converter, log },
          { name: row.source_name, expectSha: sha },
        );
        if (composed.status !== 'ok') {
          unlinkTmpCompanions(deps.dirs, row.source_name);
          log('[phase-d] fallback failed');
          return false;
        }
        const fb = await rebuildDocument(rebuildDeps(deps), row.id, composed.paths.md.tmp, {
          writeStaging: row.game_data_status === 'pending' || stagingHash !== fileHashOrNull(composed.paths.md.tmp),
          nonce: composed.nonce, writeRegionRows: composed.writeRegionRows, pdfSha: sha,
        }); // no expect: the default CAS accepts the 'error' row
        if (fb !== 'ok') {
          forceError();
          unlinkTmpCompanions(deps.dirs, row.source_name);
          log('[phase-d] fallback failed');
          return false;
        }
        // Ready again on the old conversion (stamps carried, the attempt kept: retried next boot until the cap).
        selfTestedIds.add(row.id);
        await afterRebuild(deps, row.id, log);
        return false;
      }
      // (b) Failed in step 2 after the renames: the new companions are final, the region rows and file_hash were
      // rolled back. No unlink, no compose, no sidecar write: retry the commit with the SAME writeStaging (never
      // recompute it: staging.final may already hold the new md while 'staged' was rolled back).
      const retry = await rebuildDocument(rebuildDeps(deps), row.id, fs.existsSync(p.md.tmp) ? p.md.tmp : p.md.final, {
        writeStaging, nonce: conv.nonce, writeRegionRows: conv.writeRegionRows, pdfSha: sha,
      });
      if (retry !== 'ok') {
        forceError();
        unlinkTmpCompanions(deps.dirs, row.source_name);
        fail();
        log('[phase-d] fallback failed');
        return false;
      }
    }
    // Converted: the commit renamed the new sidecar (carrying phase_d_attempts); drop the attempt record.
    rewrite((s) => { delete s.phase_d_attempts; });
    selfTestedIds.add(row.id);
    log('[phase-d] converted');
    await afterRebuild(deps, row.id, log);
    return false;
  } catch {
    unlinkTmpCompanions(deps.dirs, row.source_name);
    fail();
    log('[phase-d] row failed');
    return false;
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

/** What startup Phase B found at `<name>.json.disabled` (#359): read before the idle check, size-capped. */
export type DisabledExpansionRead = { kind: 'absent' } | { kind: 'parsed'; value: unknown } | { kind: 'invalid' };

/** Size-capped read of `<name>.json.disabled`: absent, parsed JSON, or invalid (unreadable, over the cap, bad JSON). */
export async function readDisabledExpansion(disabledPath: string): Promise<DisabledExpansionRead> {
  try {
    const { size } = await fs.promises.stat(disabledPath);
    if (size > MAX_EXPANSION_FILE_BYTES) return { kind: 'invalid' };
    return { kind: 'parsed', value: JSON.parse(await fs.promises.readFile(disabledPath, 'utf-8')) };
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === 'ENOENT' ? { kind: 'absent' } : { kind: 'invalid' };
  }
}

/**
 * Startup Phase B (#359, decision 5): a stranded 'extracting' row whose book is disabled (its own enabled = 0, or a
 * `<name>.json.disabled` exists) is not extracted. Its status is restored from `.json.disabled` (strandedDoneStatus;
 * unreadable/invalid -> 'extraction_failed'; absent -> 'pending', so enabling extracts it once). When the row's OWN
 * enabled = 0 and no same-name row is enabled, a stray active `<name>.json` (left by a pre-#359 re-extract of a
 * disabled book) is moved to `<name>.json.stray-<ms>`, never deleted; GameDataService loads only `*.json`.
 * Synchronous: call it right after strandedRowIdle, with `disabled` read before that check. Returns true when parked
 * (the caller skips extract()).
 */
export function parkDisabledExtracting(
  db: StartupDeps['db'], row: { id: string; source_name: string }, paths: { expansionsDir: string }, disabled: DisabledExpansionRead,
): boolean {
  const database = db.getDatabase();
  const own = database.prepare('SELECT enabled FROM documents WHERE id = ?').get(row.id) as { enabled: number } | undefined;
  if (!own || (own.enabled !== 0 && disabled.kind === 'absent')) return false;
  const status = disabled.kind === 'parsed' ? strandedDoneStatus(disabled.value)
    : disabled.kind === 'invalid' ? 'extraction_failed' : 'pending';
  const cas = database.prepare("UPDATE documents SET game_data_status = ? WHERE id = ? AND game_data_status = 'extracting'").run(status, row.id);
  console.log('[startup] Phase B: disabled sourcebook not re-extracted, status restored'); // nosemgrep: console-log-express
  if (cas.changes !== 1 || own.enabled !== 0) return true;
  const enabledSibling = database.prepare(
    "SELECT 1 FROM documents WHERE scope = 'global' AND source_name = ? AND id != ? AND enabled = 1 LIMIT 1",
  ).get(row.source_name, row.id);
  if (enabledSibling) return true;
  try {
    const base = path.basename(row.source_name);
    const active = confinedPath(paths.expansionsDir, `${base}.json`);
    if (fs.existsSync(active)) {
      fs.renameSync(active, confinedPath(paths.expansionsDir, `${base}.json.stray-${Date.now()}`));
      console.warn('[startup] Phase B: moved a stray active expansion file of a disabled sourcebook aside');
    }
  } catch {
    console.warn('[startup] Phase B: could not move a stray active expansion file aside');
  }
  return true;
}

/**
 * Part 3: self-test only for `ready` rows with a current sidecar and no check at `RECOVERY_VERSION`. `skipIds`
 * (#333): the ids Phase D already self-tested this boot (`afterRebuild` ran).
 */
export async function runSelfTestsOnly(deps: StartupDeps, opts: { skipIds?: ReadonlySet<string> } = {}): Promise<void> {
  const log = deps.log ?? ((l: string) => console.log(l)); // nosemgrep: console-log-express
  const database = deps.db.getDatabase();
  const rows = database.prepare(
    `SELECT id, source_name, status, enabled, game_data_status, md_cache_path, pdf_source_hash, file_hash FROM documents d
     WHERE scope = 'global' AND status = 'ready' AND pdf_source_hash IS NOT NULL
       AND NOT EXISTS (SELECT 1 FROM document_retrieval_checks c WHERE c.document_id = d.id AND c.recovery_version = ?)`,
  ).all(RECOVERY_VERSION) as DocRow[];
  for (const row of rows) {
    try {
      if (!row.source_name || opts.skipIds?.has(row.id)) continue;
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
