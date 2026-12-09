// #273 P5: the import lifecycle behind `POST /api/sourcebooks/import` (plan §5.2-§5.5; appendix §B.6, §B.7, §D.3,
// §D.8, §H). The route decides (200 / 202 stale / 202 swap / 202 fresh / 409) and these functions run the background
// work: the fresh import (PDF after conversion, PDF conversion skip, `.md`), the stale same-hash rebuild (H path)
// and the edition swap (`runSwap` with the adapters built here). Every indexing path holds `indexingSlot` only
// around `processUpload` + `vectorizeDocument` and holds no markdown while it waits (B.6).
import fs from 'fs';
import fsp from 'fs/promises';
import path from 'path';
import type Database from 'better-sqlite3';
import { v4 as uuidv4 } from 'uuid';
import { publicErrorMessage } from '../../utils/publicError.js';
import { GAME_DATA_ERROR_MESSAGE } from '../../utils/expansionMetadata.js';
import { beginIngest, endIngest, rejectIfDeleting, rejectIfDeletingName, rejectIfExtracting } from '../../utils/extractionGuard.js';
import { indexingSlot } from '../../utils/isolatedChild.js';
import { sanitizeLog } from '../../utils/sanitizeLog.js';
import { markdownFileHash } from '../markdown/MarkdownExtractor.js';
import type { ServiceRequest } from '../../server.js';
import { createPdfConverter } from '../pdf/index.js';
import type { PdfConverter } from '../pdf/PdfConverter.js';
import { scheduleMapPass, type MapPassDeps } from '../maps/mapPass.js';
import { runSelfTest, type SelfTestDeps, type SelfTestOptions } from '../rag/SelfTest.js';
import { reloadAndSync } from '../rag/gameDataSync.js';
import { INDEXING_SLOT_WAIT_MS, MAX_INDEX_MD_BYTES } from '../recovery/caps.js';
import { conversionReusable, isSidecarCurrent } from '../recovery/types.js';
import { composeFromFiles, convertAndCompose, unlinkTmpCompanions, type ConversionDeps, type ConversionOk } from './conversion.js';
import { mapsDir, sourcebookDirs } from './dirs.js';
import {
  claimSwap, disposablePlaceholderIds, runSwap, swapPaths, type SwapCoreDeps, type SwapDeps, type SwapDirs, type SwapOutcome,
} from './editionSwap.js';
import { scheduleRegionAssist } from '../recovery/llmAssist/queue.js';
import { recordOutcome } from './importOutcomes.js';
import { createPdfStore, type PdfStore } from './pdfStore.js';
import { runQueued } from './queuedIds.js';
import { rebuildDocument, type RebuildDeps } from './rebuild.js';
import { isTransientPartial, readSidecar } from './sidecar.js';

type Services = ServiceRequest['services'];

/** Fixed text stored in `error_message` for the §A / B.7 over-cap and wait-timeout outcomes. */
export const IMPORT_BUSY_MESSAGE = 'Import could not be processed, re-upload the PDF later';
/** Fixed text stored in `error_message` when background import processing fails: no paths, no raw error text. */
export const IMPORT_ERROR_MESSAGE = 'Sourcebook processing failed. See server logs for details.';
// #415: defined with the other game-data owned texts (GD_OWNED_MESSAGES); re-exported for existing importers.
export { GAME_DATA_ERROR_MESSAGE };

/** The §A over-cap / wait-timeout outcome of a fresh import (mapped to `IMPORT_BUSY_MESSAGE` by the catch). */
export class ImportBusyError extends Error {
  constructor() {
    super(IMPORT_BUSY_MESSAGE);
    this.name = 'ImportBusyError';
  }
}

export const DIRS: SwapDirs = sourcebookDirs();
/** #50: rendered map crops, `<MAPS_DIR>/<pdf_sha>/<region_id>.png` (derived, regenerable). */
export const MAPS_DIR = mapsDir();

const pdfStores = new WeakMap<object, PdfStore>();

/** One kept-PDF store per database (the route's services carry the db). */
export function pdfStoreFor(db: { getDatabase(): Database.Database }): PdfStore {
  let store = pdfStores.get(db);
  if (!store) {
    store = createPdfStore({ pdfDir: DIRS.pdfDir, db, mapsDir: MAPS_DIR });
    pdfStores.set(db, store);
  }
  return store;
}

export function coreDepsFor(svc: Pick<Services, 'db'>): SwapCoreDeps {
  return { db: svc.db, dirs: DIRS, pdfStore: pdfStoreFor(svc.db), recordOutcome };
}

function conversionDeps(svc: Services, converter: PdfConverter): ConversionDeps {
  return { db: svc.db, dirs: DIRS, pdfStore: pdfStoreFor(svc.db), converter };
}

/** #50: the map pass dependencies (kept PDFs of this database, `MAPS_DIR`). */
export function mapDepsFor(db: { getDatabase(): Database.Database }): MapPassDeps {
  return { db, mapsDir: MAPS_DIR, pdfStore: pdfStoreFor(db) };
}

function rebuildDepsFor(svc: Services): RebuildDeps {
  return {
    db: svc.db, dirs: DIRS, markdownExtractor: svc.markdownExtractor, vectorService: svc.vectorService, pdfStore: pdfStoreFor(svc.db),
    onRebuilt: (id) => { void scheduleMapPass(mapDepsFor(svc.db), id); },
  };
}

/** The self-test dependencies (plan Phase 6; `bm25` wired to `selfTestBm25`); the retry rebuilds from `md_cache_path`. */
export function selfTestDepsFor(svc: Services): SelfTestDeps {
  return {
    db: svc.db,
    cacheDir: DIRS.cacheDir,
    vectors: svc.vectorService,
    search: svc.ragSearch,
    bm25: (docId, query, k) => Promise.resolve(svc.ragSearch.selfTestBm25(docId, query, k)),
    rebuild: async (docId) => {
      const row = svc.db.getDatabase().prepare(
        "SELECT source_name, md_cache_path, pdf_source_hash FROM documents WHERE id = ? AND scope = 'global'",
      ).get(docId) as { source_name: string | null; md_cache_path: string | null; pdf_source_hash: string | null } | undefined;
      if (!row?.source_name || !row.md_cache_path) return 'busy';
      const mdPath = path.resolve(DIRS.cacheDir, row.md_cache_path); // nosemgrep: path-join-resolve-traversal -- confined on the next line (startsWith cacheDir + sep), else busy
      if (!mdPath.startsWith(DIRS.cacheDir + path.sep)) return 'busy';
      return rebuildDocument(rebuildDepsFor(svc), docId, mdPath, { writeStaging: false, nonce: sidecarNonceFor(row.source_name, row.pdf_source_hash, mdPath) });
    },
  };
}

/** The sidecar nonce when the sidecar belongs to this PDF and this md (`md_sha`), else null (no blocks recognised). */
export function sidecarNonceFor(name: string, pdfSha: string | null, mdPath: string): string | null {
  const sc = readSidecar(swapPaths(DIRS, name).sidecar.final);
  if (!sc || sc.pdf_sha256 !== pdfSha || typeof sc.nonce !== 'string') return null;
  try {
    if (sc.md_sha !== markdownFileHash(fs.readFileSync(mdPath, 'utf8'))) return null;
  } catch {
    return null;
  }
  return sc.nonce;
}

export async function runSelfTestFor(svc: Services, id: string, opts: SelfTestOptions = {}): Promise<void> {
  try {
    await runSelfTest(selfTestDepsFor(svc), id, opts);
  } catch {
    console.warn('[Sourcebooks] self-test failed'); // nosemgrep: console-log-express
  }
}

/** Game-data extraction of a staged row (step 3b/4 of the pipeline) plus the catalog reload and sync. */
export async function extractStaged(svc: Services, id: string, sourceName: string, stagingPath: string): Promise<void> {
  let expectedCategories: Set<string> | undefined;
  try {
    expectedCategories = await svc.ragSearch.detectExpectedCategories(id, sourceName);
  } catch {
    console.warn('[Sourcebooks] RAG category detection failed (non-fatal)'); // nosemgrep: console-log-express
  }
  // Security run-2 (defence in depth for every caller): re-checked synchronously right before extract() marks the row
  // 'extracting', so an extraction never starts for a book a DELETE already holds.
  rejectIfDeleting(id);
  rejectIfDeletingName(sourceName);
  rejectIfExtracting(svc.db, sourceName);
  const outcome = await svc.gameDataExtractor.extract(id, stagingPath, undefined, expectedCategories);
  if (outcome?.wrote !== false) void reloadAndSync(svc); // #464: an outage wrote nothing, so there is nothing to reload
}

/** `extractStaged` with the game-data error bookkeeping (RAG succeeded; the row stays searchable). */
export async function extractStagedSafely(svc: Services, id: string, sourceName: string, stagingPath: string): Promise<void> {
  try {
    await extractStaged(svc, id, sourceName, stagingPath);
  } catch (err) {
    try {
      svc.db.getDatabase().prepare(
        "UPDATE documents SET game_data_status = 'error', error_message = ? WHERE id = ?",
      ).run(publicErrorMessage(err, GAME_DATA_ERROR_MESSAGE), id);
    } catch {
      console.error('[Sourcebooks] Failed to update game_data_status'); // nosemgrep: console-log-express
    }
    console.error(`[Sourcebooks] GameData pipeline failed for ${sanitizeLog(sourceName)} (RAG succeeded):`, err); // nosemgrep: console-log-express, unsafe-formatstring
  }
}

// ---------------------------------------------------------------------------------------------------------------
// Fresh import (plan §5.2 last rows, §5.3; appendix §D.8 (c), B-1, B-2)
// ---------------------------------------------------------------------------------------------------------------

/**
 * The one shared placeholder transaction of every fresh-import path (B-2): `rejectIfDeletingName`, DELETE of the
 * name's disposable placeholder rows, INSERT of the `uploaded` placeholder. Returns the deleted ids (their vectors
 * are removed best-effort by the caller).
 */
export function freshImportPlaceholder(
  db: { getDatabase(): Database.Database }, id: string, sourceName: string, filename: string, fileSize: number,
): string[] {
  const database = db.getDatabase();
  return database.transaction(() => {
    rejectIfDeletingName(sourceName);
    const ids = disposablePlaceholderIds(database, sourceName);
    for (const did of ids) database.prepare('DELETE FROM documents WHERE id = ?').run(did);
    database.prepare(
      `INSERT INTO documents (id, scope, source_name, filename, file_size_bytes, uploaded_at, status)
       VALUES (?, 'global', ?, ?, ?, ?, 'uploaded')`,
    ).run(id, sourceName, filename, fileSize, new Date().toISOString());
    return ids;
  })();
}

async function dropPlaceholderVectors(svc: Services, sourceName: string, ids: string[]): Promise<void> {
  for (const id of ids) {
    try {
      await svc.vectorService.removeVectorsByDocumentId({ scope: 'global', sourceName }, id);
    } catch {
      console.warn('[Sourcebooks] placeholder vector cleanup deferred'); // nosemgrep: console-log-express
    }
  }
}

/**
 * Writes the staging file for the game-data pipeline under the extractor guard (a same-name extractor owns
 * `staging/<name>.md`). A refusal or write failure is a game-data failure (fixed/AppError text), never a RAG failure.
 */
function stageStaging(svc: Services, sourceName: string, write: () => void): { ok: true } | { ok: false; message: string } {
  try {
    rejectIfExtracting(svc.db, sourceName);
    write();
    return { ok: true };
  } catch (err) {
    console.error(`[Sourcebooks] Staging failed for ${sanitizeLog(sourceName)}:`, err); // nosemgrep: console-log-express, unsafe-formatstring
    return { ok: false, message: publicErrorMessage(err, GAME_DATA_ERROR_MESSAGE) };
  }
}

/** The fresh import lost its row INSERT to a DELETE claim: the never-adopted placeholder goes (no row, no files). */
export function dropUnadoptedPlaceholder(svc: Services, sourcebookId: string): void {
  try {
    svc.db.getDatabase().prepare("DELETE FROM documents WHERE id = ? AND scope = 'global' AND file_hash IS NULL AND status = 'uploaded'").run(sourcebookId);
  } catch {
    console.error('[Sourcebooks] Failed to drop the placeholder'); // nosemgrep: console-log-express
  }
}

function stagedValue(db: Database.Database, id: string, disabledPath: string): boolean {
  const row = db.prepare('SELECT enabled FROM documents WHERE id = ?').get(id) as { enabled: number } | undefined;
  return (row?.enabled ?? 1) !== 0 && !fs.existsSync(disabledPath);
}

export interface FreshImportInput {
  svc: Services;
  sourcebookId: string;
  sourceName: string;
  filePath: string;
  filename: string;
  fileSize: number;
  fileExt: string;
}

/** Hooks for tests (converter factory, self-test and extraction are injectable). */
export const pipelineHooks: {
  converterFactory: () => Promise<PdfConverter>;
} = { converterFactory: () => createPdfConverter() };

/** The fresh-import background job. Throws `ImportBusyError` for the §A fixed-text outcomes. */
export async function runFreshImport(input: FreshImportInput): Promise<void> {
  const { svc, sourcebookId, sourceName, filePath, filename, fileSize, fileExt } = input;
  const database = svc.db.getDatabase();
  const pipelineStart = Date.now();
  const p = swapPaths(DIRS, sourceName);
  const store = pdfStoreFor(svc.db);
  const mdFilename = filename.replace(/\.pdf$/i, '.md');
  let retainedSha: string | null = null;
  let committed = false;
  try {
    const deleted = freshImportPlaceholder(svc.db, sourcebookId, sourceName, mdFilename, fileSize);
    await dropPlaceholderVectors(svc, sourceName, deleted);

    if (fileExt === '.pdf') {
      const pdfStart = Date.now();
      const pdfHash = await hashFile(filePath);
      // Conversion skip: a current sidecar and its companions already on disk for this PDF (no row needed).
      const sc = readSidecar(p.sidecar.final);
      let conv: ConversionOk | null = null;
      // #333: one converter for both sites; its kind decides whether a conversion-stale sidecar may be reused.
      const converter = await pipelineHooks.converterFactory();
      if (
        isSidecarCurrent(sc, pdfHash, { gzExists: fs.existsSync(p.textlayer.final) })
        && conversionReusable(sc, converter.kind)
        && fs.existsSync(p.docling.final)
      ) {
        const composed = await composeFromFiles(conversionDeps(svc, converter), { name: sourceName, expectSha: pdfHash });
        if (composed.status === 'ok') conv = composed;
      }
      if (!conv) {
        retainedSha = pdfHash;
        const full = await convertAndCompose(conversionDeps(svc, converter), { id: sourcebookId, name: sourceName, pdfPath: filePath, pdfSha: pdfHash, carry: null });
        if (full.status !== 'ok') throw new ImportBusyError();
        conv = full;
      } else {
        await store.stage(pdfHash, filePath).catch(() => undefined);
        retainedSha = pdfHash;
      }
      const pdfMs = Date.now() - pdfStart;
      if (fs.statSync(p.md.tmp).size > MAX_INDEX_MD_BYTES) throw new ImportBusyError();
      // The working copy (processUpload reads and deletes it); never read into a string here.
      const mdTempPath = filePath.replace(/\.pdf$/i, '.md');
      await fsp.copyFile(p.md.tmp, mdTempPath);
      await fsp.unlink(filePath).catch(() => undefined);
      const slot = await runQueued(sourcebookId, indexingSlot, async () => {
        const chunkStart = Date.now();
        const stat = await fsp.stat(mdTempPath);
        const result = await svc.markdownExtractor.processUpload(
          'global', null, sourceName, mdTempPath, mdFilename, stat.size, sourcebookId, { blockNonce: conv.nonce, leaveStatus: true },
        );
        const chunkMs = Date.now() - chunkStart;
        const docId = result.document.id;
        // Companion renames and the sidecar before vectorize (B1): `.tmp` -> final, `<name>.md` last; staging after
        // vectorize (below), under the same extractor guard as before #273.
        for (const pair of [p.docling, p.textlayer, p.sidecar, p.md]) {
          if (fs.existsSync(pair.tmp)) fs.renameSync(pair.tmp, pair.final);
        }
        store.renameTmp(pdfHash);
        if (!store.canCommit(pdfHash)) throw new Error('kept PDF missing');
        database.transaction(() => {
          conv.writeRegionRows(docId);
          database.prepare('UPDATE documents SET processing_started_at = ? WHERE id = ?').run(new Date(pipelineStart).toISOString(), docId);
        })();
        const vecStart = Date.now();
        await svc.vectorService.vectorizeDocument({ scope: 'global', sourceName }, docId, result.chunks, filename, { leaveStatus: true });
        const vecMs = Date.now() - vecStart;
        const staging = stageStaging(svc, sourceName, () => { fs.renameSync(p.staging.tmp, p.staging.final); });
        const staged = staging.ok && stagedValue(database, docId, p.disabled);
        database.transaction(() => {
          database.prepare(
            `UPDATE documents SET status = 'ready', error_message = ?, md_cache_path = ?, pdf_source_hash = ?, file_size_bytes = ?,
               game_data_status = CASE WHEN ? THEN 'staged' WHEN ? THEN 'error' ELSE game_data_status END,
               stage_timings_json = ? WHERE id = ?`,
          ).run(
            staging.ok ? null : staging.message, path.relative(DIRS.cacheDir, p.md.final), pdfHash, fs.statSync(p.md.final).size,
            staged ? 1 : 0, staging.ok ? 0 : 1,
            JSON.stringify({ pdf_conversion_ms: pdfMs, chunking_ms: chunkMs, vectorization_ms: vecMs, game_data_ms: 0, total_ms: Date.now() - pipelineStart }),
            docId,
          );
        })();
        committed = true;
        return { chunks: result.chunks.length, staged, docId };
      }, { waitMs: INDEXING_SLOT_WAIT_MS });
      if (slot.status === 'timeout') {
        await fsp.unlink(mdTempPath).catch(() => undefined);
        throw new ImportBusyError();
      }
      store.release(pdfHash);
      retainedSha = null;
      void scheduleMapPass(mapDepsFor(svc.db), slot.value.docId);
      console.log(`[Sourcebooks] RAG pipeline complete for ${sanitizeLog(sourceName)}: ${slot.value.chunks} chunks`); // nosemgrep: console-log-express
      await runSelfTestFor(svc, slot.value.docId);
      if (slot.value.staged) await extractStagedSafely(svc, slot.value.docId, sourceName, p.staging.final);
      return;
    }

    // `.md` upload: the size by statSync before any wait; the text is read only after the acquire (B.6).
    if (fs.statSync(filePath).size > MAX_INDEX_MD_BYTES) throw new ImportBusyError();
    const slot = await runQueued(sourcebookId, indexingSlot, async () => {
      const chunkStart = Date.now();
      const markdownText = await fsp.readFile(filePath, 'utf-8');
      const result = await svc.markdownExtractor.processUpload(
        'global', null, sourceName, filePath, filename, fileSize, sourcebookId, { blockNonce: null, markdownText, leaveStatus: true },
      );
      const chunkMs = Date.now() - chunkStart;
      const docId = result.document.id;
      await fsp.unlink(filePath).catch(() => undefined);
      database.prepare('UPDATE documents SET processing_started_at = ? WHERE id = ?').run(new Date(pipelineStart).toISOString(), docId);
      const vecStart = Date.now();
      await svc.vectorService.vectorizeDocument({ scope: 'global', sourceName }, docId, result.chunks, filename, { leaveStatus: true });
      const vecMs = Date.now() - vecStart;
      const staging = stageStaging(svc, sourceName, () => {
        fs.mkdirSync(DIRS.stagingDir, { recursive: true });
        fs.writeFileSync(p.staging.tmp, markdownText);
        fs.renameSync(p.staging.tmp, p.staging.final);
      });
      const staged = staging.ok && stagedValue(database, docId, p.disabled);
      database.transaction(() => {
        database.prepare(
          `UPDATE documents SET status = 'ready', error_message = ?,
             game_data_status = CASE WHEN ? THEN 'staged' WHEN ? THEN 'error' ELSE game_data_status END, stage_timings_json = ? WHERE id = ?`,
        ).run(
          staging.ok ? null : staging.message, staged ? 1 : 0, staging.ok ? 0 : 1,
          JSON.stringify({ pdf_conversion_ms: 0, chunking_ms: chunkMs, vectorization_ms: vecMs, game_data_ms: 0, total_ms: Date.now() - pipelineStart }),
          docId,
        );
      })();
      committed = true;
      return { chunks: result.chunks.length, staged, docId };
    }, { waitMs: INDEXING_SLOT_WAIT_MS });
    if (slot.status === 'timeout') throw new ImportBusyError();
    console.log(`[Sourcebooks] RAG pipeline complete for ${sanitizeLog(sourceName)}: ${slot.value.chunks} chunks`); // nosemgrep: console-log-express
    await runSelfTestFor(svc, slot.value.docId);
    if (slot.value.staged) await extractStagedSafely(svc, slot.value.docId, sourceName, p.staging.final);
  } finally {
    if (!committed) {
      unlinkTmpCompanions(DIRS, sourceName);
      await fsp.unlink(filePath).catch(() => undefined);
    }
    if (retainedSha) {
      store.release(retainedSha);
      store.releaseIfUnreferenced(retainedSha);
    }
  }
}

/** The fresh import's catch (the route's background `.catch`): fixed texts only. */
export function recordImportFailure(svc: Services, sourcebookId: string, sourceName: string, err: unknown): void {
  const message = err instanceof ImportBusyError ? IMPORT_BUSY_MESSAGE : publicErrorMessage(err, IMPORT_ERROR_MESSAGE);
  console.error(`[Sourcebooks] Background processing error for ${sanitizeLog(sourceName)}:`, err); // nosemgrep: console-log-express, unsafe-formatstring
  try {
    svc.db.getDatabase().prepare(
      "UPDATE documents SET status = 'error', error_message = ? WHERE id = ? AND scope = 'global' AND status NOT IN ('ready', 'error')",
    ).run(message, sourcebookId);
  } catch {
    console.error('[Sourcebooks] Failed to update error status'); // nosemgrep: console-log-express
  }
}

// ---------------------------------------------------------------------------------------------------------------
// Stale same-hash path (appendix §H)
// ---------------------------------------------------------------------------------------------------------------

export interface StalePathInput {
  svc: Services;
  id: string;
  sourceName: string;
  pdfPath: string;
  pdfHash: string;
}

/** The H path: file-mode compose when possible, else a full conversion; then `rebuildDocument` and H.4. */
export async function runStalePath(input: StalePathInput): Promise<void> {
  const { svc, id, sourceName, pdfPath, pdfHash } = input;
  const p = swapPaths(DIRS, sourceName);
  const store = pdfStoreFor(svc.db);
  let retained = false;
  try {
    const sc = readSidecar(p.sidecar.final);
    let conv: ConversionOk | null = null;
    // #333: one converter for both calls; a conversion-stale sidecar is re-converted only on a docling-http host.
    const converter = await pipelineHooks.converterFactory();
    if (sc && sc.pdf_sha256 === pdfHash && conversionReusable(sc, converter.kind) && !isTransientPartial(sc) && fs.existsSync(p.docling.final)) {
      const composed = await composeFromFiles(conversionDeps(svc, converter), { name: sourceName, expectSha: pdfHash });
      if (composed.status === 'ok') conv = composed;
    }
    if (!conv) {
      retained = true;
      const full = await convertAndCompose(conversionDeps(svc, converter), {
        id, name: sourceName, pdfPath, pdfSha: pdfHash, carry: sc && sc.pdf_sha256 === pdfHash ? sc : null,
      });
      if (full.status !== 'ok') {
        unlinkTmpCompanions(DIRS, sourceName);
        console.log('[import] rebuild skipped: indexing busy'); // nosemgrep: console-log-express
        return;
      }
      conv = full;
    } else {
      await store.stage(pdfHash, pdfPath).catch(() => undefined);
      retained = true;
    }
    const result = await rebuildDocument(rebuildDepsFor(svc), id, conv.paths.md.tmp, {
      writeStaging: true, nonce: conv.nonce, writeRegionRows: conv.writeRegionRows, pdfSha: pdfHash,
    });
    if (result === 'busy') {
      unlinkTmpCompanions(DIRS, sourceName);
      console.log('[import] rebuild skipped: indexing busy'); // nosemgrep: console-log-express
      return;
    }
    if (result !== 'ok') return;
    store.release(pdfHash);
    retained = false;
    await runSelfTestFor(svc, id);
    const row = svc.db.getDatabase().prepare('SELECT game_data_status, enabled FROM documents WHERE id = ?').get(id) as { game_data_status: string; enabled: number } | undefined;
    if (row && row.game_data_status === 'staged' && row.enabled !== 0 && !fs.existsSync(p.disabled)) {
      await extractStagedSafely(svc, id, sourceName, p.staging.final);
    }
  } catch (err) {
    console.error(`[Sourcebooks] Rebuild error for ${sanitizeLog(sourceName)}:`, err); // nosemgrep: console-log-express, unsafe-formatstring
    unlinkTmpCompanions(DIRS, sourceName);
  } finally {
    if (retained) store.release(pdfHash);
    await fsp.unlink(pdfPath).catch(() => undefined);
  }
}

// ---------------------------------------------------------------------------------------------------------------
// Edition swap (appendix §D; the adapters of plan §5.5)
// ---------------------------------------------------------------------------------------------------------------

export interface SwapPathInput {
  svc: Services;
  newId: string;
  oldId: string;
  sourceName: string;
  pdfPath: string;
  pdfHash: string;
  filename: string;
  fileSize: number;
}

export function swapDepsFor(svc: Services, pdfPath: string): SwapDeps {
  return {
    ...coreDepsFor(svc),
    vectors: svc.vectorService,
    convert: async ({ newId, name, newPdfSha }) => {
      const conv = await convertAndCompose(conversionDeps(svc, await pipelineHooks.converterFactory()), {
        id: newId, name, pdfPath, pdfSha: newPdfSha, carry: null,
      });
      if (conv.status === 'busy') return { status: 'busy' };
      if (conv.status === 'over_cap') throw new Error('swap: derived markdown over cap');
      return { status: 'ok', textlayerStatus: conv.textlayerStatus, nonce: conv.nonce, writeRegionRows: conv.writeRegionRows };
    },
    markdownExtractor: svc.markdownExtractor,
    indexingSlot,
    runSelfTest: async (id, opts) => {
      const outcome = await runSelfTest(selfTestDepsFor(svc), id, opts);
      return { result: outcome.result };
    },
    extract: (newId, stagingPath) => extractStaged(svc, newId, sourceName(svc, newId), stagingPath),
  };
}

function sourceName(svc: Services, id: string): string {
  const row = svc.db.getDatabase().prepare('SELECT source_name FROM documents WHERE id = ?').get(id) as { source_name: string } | undefined;
  return row?.source_name ?? '';
}

/** Runs the swap in the background; `runSwap`'s own catch maps every throw to ABORT, never to an `error` row. */
export async function runSwapPath(input: SwapPathInput): Promise<void> {
  const { svc, newId, oldId, sourceName: name, pdfPath, pdfHash, filename, fileSize } = input;
  let outcome: SwapOutcome | undefined;
  try {
    outcome = await runSwap(swapDepsFor(svc, pdfPath), { newId, name, oldId, newPdfSha: pdfHash, filename, fileSizeBytes: fileSize });
    if (outcome === 'swapped') void scheduleMapPass(mapDepsFor(svc.db), newId);
    else if (outcome === 'adopted_same_text') void scheduleMapPass(mapDepsFor(svc.db), oldId);
    console.log(`[Sourcebooks] Swap for ${sanitizeLog(name)}: ${outcome}`); // nosemgrep: console-log-express
  } catch (err) {
    console.error(`[Sourcebooks] Swap error for ${sanitizeLog(name)}:`, err); // nosemgrep: console-log-express, unsafe-formatstring
  } finally {
    endIngest(newId);
    // #332: after the claim ends; the doc the swap left live.
    if (outcome === 'swapped') void scheduleRegionAssist(newId);
    else if (outcome === 'adopted_same_text') void scheduleRegionAssist(oldId);
    await fsp.unlink(pdfPath).catch(() => undefined);
  }
}

/** Step 0 of the swap (synchronous guards + claim); null when the upload is a fresh import. */
export function claimSwapFor(svc: Services, newId: string, name: string): string | null {
  return claimSwap(coreDepsFor(svc), newId, name);
}

/** Stream-hash a file with SHA-256. */
export async function hashFile(filePath: string): Promise<string> {
  const { createHash } = await import('crypto');
  return new Promise((resolve, reject) => {
    const hash = createHash('sha256');
    const stream = fs.createReadStream(filePath);
    stream.on('error', reject);
    stream.on('data', (chunk: string | Buffer) => hash.update(chunk));
    stream.on('end', () => resolve(hash.digest('hex')));
  });
}

export { beginIngest, uuidv4 };
