import { Router, Request, Response, NextFunction } from 'express';
import { importAuthMiddleware } from '../middleware/importAuth.js';
import multer from 'multer';

/** multer 2.x accepts `defParamCharset` (passed to busboy); @types/multer does not declare it yet. */
type MulterOptionsWithCharset = multer.Options & { defParamCharset?: string };
import rateLimit from 'express-rate-limit';
import path from 'path';
import { v4 as uuidv4 } from 'uuid';
import fs from 'fs/promises';
import { ValidationError, NotFoundError, ConflictError, PayloadTooLargeError } from '../../shared/errors.js';
import type { ServiceRequest } from '../server.js';
import Ajv from 'ajv';
import { getDataDir } from '../utils/dataDir.js';
import { markdownFileHash } from '../services/markdown/MarkdownExtractor.js';
import {
  DIRS, claimSwapFor, dropUnadoptedPlaceholder, extractStaged, hashFile, mapDepsFor, pdfStoreFor, recordImportFailure, runFreshImport,
  runStalePath, runSwapPath, sidecarNonceFor,
} from '../services/sourcebooks/importPipeline.js';
import { disposablePlaceholderIds, dropCommittedJournalFor, swapInFlight, swapPaths } from '../services/sourcebooks/editionSwap.js';
import { unlinkTmpCompanions } from '../services/sourcebooks/conversion.js';
import { supersededReply } from '../services/sourcebooks/importOutcomes.js';
import { stageOf } from '../services/sourcebooks/queuedIds.js';
import { rebuildDocument } from '../services/sourcebooks/rebuild.js';
import { scheduleMapPass } from '../services/maps/mapPass.js';
import { readSidecar } from '../services/sourcebooks/sidecar.js';
import {
  SHA256_RE, conversionReusable, conversionSignature, isConversionCurrent, isSidecarCurrent, phaseDSkipped, recoveryWord,
} from '../services/recovery/types.js';
import { activeConverterKind } from '../services/pdf/index.js';
import { RECOVERY_VERSION } from '../services/recovery/version.js';
import { existsSync } from 'fs';
import { confinedPath } from '../services/sourcebooks/dirs.js';

import { isValidUUID } from '../../shared/utils/uuid.js';
import { SOURCE_NAME_REGEX, RESERVED_IMPORT_NAMES } from '../services/rag/VectorizationService.js';
import { projectFilename } from '../utils/projectFilename.js';
import { reloadAndSync, reloadAndSyncWithRetry } from '../services/rag/gameDataSync.js';
import type { RAGDocument, GameDataStatus, SourcebookStageTimings, ExtractionMetadata } from '../../shared/types/rag.js';
import { isGameDataFinished } from '../../shared/types/rag.js';
import { redactCategoryErrors, projectStatusMetadata, projectSummaryMetadata } from '../utils/expansionMetadata.js';
import { CATALOG_CATEGORIES, CATEGORY_ERROR, type CatalogCategory } from '../../shared/types/gamedata.js';
import { MAX_EXPANSION_FILE_BYTES } from '../../shared/data/expansionLimits.js';
import { sweepOrphanAnswers } from '../services/recovery/llmAssist/cache.js';
import { sweepOrphanOcr } from '../services/recovery/ocr/ocrStore.js';
import { OCR_ENGINE_KEY } from '../services/recovery/ocr/version.js';
import { regionAssistStatus, scheduleRegionAssist } from '../services/recovery/llmAssist/queue.js';
import {
  rejectIfExtracting, rejectIfDeleting, beginDelete, endDelete, rejectIfDeletingName, rejectIfNameBusyForDelete,
  deleteBlocker, beginIngest, endIngest, isIngesting, isIngestingName, SOURCEBOOK_DELETING_ERROR,
  SOURCEBOOK_IMPORT_IN_PROGRESS_ERROR, SOURCEBOOK_DISABLED_ERROR, SOURCEBOOK_REINDEX_DISABLED_ERROR, rejectIfPdfEdition,
} from '../utils/extractionGuard.js';
import type Database from 'better-sqlite3';

const uploadDir = process.env.UPLOAD_TEMP_DIR || './temp-uploads';
const EXPANSIONS_DIR = `${getDataDir()}/expansions`;
const STAGING_DIR = `${EXPANSIONS_DIR}/staging`;
const STAGING_DIR_RESOLVED = path.resolve(STAGING_DIR);
const EXPANSIONS_DIR_RESOLVED = path.resolve(EXPANSIONS_DIR);
const CACHE_DIR = `${getDataDir()}/sourcebook-md`;
const CACHE_DIR_RESOLVED = path.resolve(CACHE_DIR);
/** SEC: guard against unexpectedly large expansion files before reading into memory. */
const MAX_EXPANSION_READ_BYTES = MAX_EXPANSION_FILE_BYTES;

const EXTRACTION_METADATA_NOT_AVAILABLE = 'extraction_metadata not available';

const ajv = new Ajv({ allErrors: false });
const EXTRACTION_CATEGORY_SCHEMA = {
  type: 'object' as const,
  properties: {
    count:    { type: 'number' },
    status:   { type: 'string' },
    incomplete_reason: { type: 'string' },                       // #259: fewer rows than the book prints
    derived_fields:    { type: 'array', items: { type: 'string' } }, // #259: fields set in code, not by the LLM
    // #261 (programs): names only, bounded
    table_conflict_names:   { type: 'array', maxItems: 50, items: { type: 'string', maxLength: 200 } },
    unverified_stats_names: { type: 'array', maxItems: 50, items: { type: 'string', maxLength: 200 } },
    // #475 (weapons): admin-only, names only, bounded; never projected to the public routes
    unresolved_counterpart_names: { type: 'array', maxItems: 50, items: { type: 'string', maxLength: 200 } },
  },
  required: ['count', 'status'],
};
const validateExtractionMetadata = ajv.compile({
  type: 'object',
  properties: {
    // One entry per catalog category (#260: generated so a new category cannot be rejected by additionalProperties)
    ...Object.fromEntries(CATALOG_CATEGORIES.map(c => [c, EXTRACTION_CATEGORY_SCHEMA])),
    extracted_at:            { type: 'string' },
    expected_categories:     { type: 'array', items: { type: 'string' } },
    normalization_version:   { type: 'number' },
    upgrade_version:         { type: 'number' },   // #358
    // epic #361 (C3): failed automatic upgrade runs at one UPGRADE_VERSION
    upgrade_attempts:        {
      type: 'object',
      properties: { version: { type: 'number' }, count: { type: 'number' } },
      required: ['version', 'count'],
      additionalProperties: false,
    },
    normalization_warnings:  { type: 'array' },
    // #464 (A13): the md the catalog was extracted from; never projected to the public routes
    source_md_hash:          { type: 'string', maxLength: 64 },
  },
  required: ['weapons', 'cyberware', 'gear', 'armor', 'fashion', 'extracted_at'],
  additionalProperties: false,
});

/** Sanitize a value for use in log messages — strips control characters to prevent log injection */
function sanitizeLog(value: string): string {
  return value.replace(/[\r\n\x00-\x1f\x7f]/g, '_');
}

const storage = multer.diskStorage({
  destination: (_req, _file, cb) => {
    fs.mkdir(uploadDir, { recursive: true })
      .then(() => cb(null, uploadDir))
      .catch((err) => cb(err, uploadDir));
  },
  filename: (_req, file, cb) => {
    const uuid = uuidv4();
    const ext = path.extname(file.originalname).toLowerCase();
    const safeExt = ['.pdf', '.md', '.markdown'].includes(ext) ? ext : '.pdf';
    cb(null, `${uuid}${safeExt}`);
  }
});

const upload = multer({
  storage,
  // Browsers send the multipart filename as raw UTF-8; multer's default (latin1) stored mojibake, which #255 now
  // shows as the book name and compares in the upload gate (epic #249 final review).
  defParamCharset: 'utf8',
  limits: { fileSize: parseInt(process.env.MAX_PDF_SIZE_MB || '500', 10) * 1024 * 1024, files: 1 },
  fileFilter: (_req, file, cb) => {
    const ext = path.extname(file.originalname).toLowerCase();
    if (ext === '.pdf' && file.mimetype === 'application/pdf') {
      cb(null, true);
    } else if ((ext === '.md' || ext === '.markdown') &&
               ['text/plain', 'text/markdown', 'text/x-markdown'].includes(file.mimetype)) {
      cb(null, true);
    } else {
      cb(new ValidationError('Only PDF and Markdown files are accepted'));
    }
  }
} as MulterOptionsWithCharset);

/** Fixed text stored in documents.error_message for a duplicate upload's orphan placeholder row. */
const DUPLICATE_IMPORT_MESSAGE = 'This sourcebook has already been imported.';

const importRateLimit = rateLimit({
  windowMs: 60000,
  max: parseInt(process.env.RATE_LIMIT_IMPORT_MAX || '15', 10),
  message: { error: 'Sourcebook import rate limit exceeded. Try again later.' }
});

const router = Router();

router.post('/import',
  importAuthMiddleware,
  importRateLimit,
  upload.single('file'),
  async (req: Request, res: Response, next: NextFunction) => {
    let tempFilePath: string | undefined = req.file?.path;
    try {
      const svc = (req as ServiceRequest).services;

      const source_name = req.body.source_name;
      if (!source_name || typeof source_name !== 'string') {
        throw new ValidationError('source_name required');
      }
      if (!SOURCE_NAME_REGEX.test(source_name)) {
        throw new ValidationError('source_name must be lowercase alphanumeric with hyphens, max 45 chars');
      }
      if (RESERVED_IMPORT_NAMES.has(source_name)) {
        throw new ValidationError('source_name cannot be a reserved word');
      }
      // SEC (#289 NEW-1): a DELETE holding this name is removing its shared files and collection; refuse before any work.
      // The row INSERT re-checks synchronously (insertImportPlaceholder, MarkdownExtractor) for a claim made after this.
      rejectIfDeletingName(source_name);

      if (!req.file) {
        throw new ValidationError('file required');
      }

      // ---- #273 decision table (plan §5.2): same hash -> 200 (current) or 202 in-place rebuild (H path); new hash ->
      // 202 swap when a kept edition exists; otherwise a fresh import. Every guard runs synchronously after the hash.
      const fileExt = path.extname(req.file.originalname).toLowerCase();
      if (fileExt === '.pdf') {
        const pdfHash = await hashFile(req.file.path);
        const sameHash = svc.db.getDatabase().prepare(
          "SELECT id, status FROM documents WHERE source_name = ? AND scope = 'global' AND pdf_source_hash = ? ORDER BY uploaded_at DESC LIMIT 1"
        ).get(source_name, pdfHash) as { id: string; status: string } | undefined;
        if (sameHash) {
          const p = swapPaths(DIRS, source_name);
          const sc = readSidecar(p.sidecar.final);
          if (
            sameHash.status === 'ready'
            && isSidecarCurrent(sc, pdfHash, { gzExists: existsSync(p.textlayer.final) }) // nosemgrep: express-fs-filename -- p from swapPaths: source_name checked by SOURCE_NAME_REGEX here and in swapPaths, joined by confinedJoin
            && conversionReusable(sc, activeConverterKind()) // #333: conversion-stale -> re-convert, only on a docling-http host
          ) {
            console.log(`[Sourcebooks] Already imported ${sanitizeLog(source_name)} with same PDF hash — skipping`); // nosemgrep: console-log-express
            await fs.unlink(req.file.path).catch(() => {});
            tempFilePath = undefined;
            res.status(200).json({ message: 'Sourcebook already imported with identical PDF', id: sameHash.id, cached: true });
            return;
          }
          // H path (appendix §H.1): no CAS, the row stays searchable during the conversion.
          if (isIngestingName(source_name)) throw new ConflictError(SOURCEBOOK_IMPORT_IN_PROGRESS_ERROR);
          rejectIfExtracting(svc.db, source_name);
          if (swapInFlight(svc.db.getDatabase(), source_name)) throw new ConflictError(SOURCEBOOK_IMPORT_IN_PROGRESS_ERROR);
          rejectIfDeleting(sameHash.id);
          rejectIfDeletingName(source_name);
          beginIngest(sameHash.id, source_name);
          res.status(202).json({ id: sameHash.id, source_name, rag: { status: 'processing' }, game_data: { status: 'processing' } });
          tempFilePath = undefined;
          void runStalePath({ svc, id: sameHash.id, sourceName: source_name, pdfPath: req.file.path, pdfHash })
            .finally(() => { endIngest(sameHash.id); void scheduleRegionAssist(sameHash.id); });
          return;
        }
        const newId = uuidv4();
        const oldId = claimSwapFor(svc, newId, source_name);
        if (oldId !== null) {
          res.status(202).json({ id: newId, source_name, rag: { status: 'processing' }, game_data: { status: 'processing' } });
          tempFilePath = undefined;
          void runSwapPath({
            svc, newId, oldId, sourceName: source_name, pdfPath: req.file.path, pdfHash,
            filename: req.file.originalname.replace(/\.pdf$/i, '.md'), fileSize: req.file.size,
          });
          return;
        }
      } else {
        // L4: a markdown upload never replaces or parses next to a PDF edition.
        rejectIfPdfEdition(svc.db, source_name);
      }
      if (isIngestingName(source_name)) throw new ConflictError(SOURCEBOOK_IMPORT_IN_PROGRESS_ERROR);

      const sourcebookId = uuidv4();

      // Respond immediately with 202
      res.status(202).json({
        id: sourcebookId,
        source_name,
        rag: { status: 'processing' },
        game_data: { status: 'processing' }
      });

      // Fire-and-forget background processing. The catch writes fixed text only.
      // SEC (#289 N-2): the row's own run (extraction included) is claimed until it settles, so a DELETE of this row 409s.
      beginIngest(sourcebookId, source_name);
      runFreshImport({
        svc,
        sourcebookId,
        sourceName: source_name,
        filePath: req.file.path,
        filename: req.file.originalname,
        fileSize: req.file.size,
        fileExt
      }).catch((err: unknown) => {
        // #289: the row INSERT lost to a DELETE claim on this name. No row, staging, cache or vector write exists for
        // this id; the user re-imports after the DELETE.
        if (err instanceof ConflictError && err.message === SOURCEBOOK_DELETING_ERROR) {
          console.log(`[Sourcebooks] Import for ${sanitizeLog(source_name)} abandoned: the name is being deleted`); // nosemgrep: console-log-express
          dropUnadoptedPlaceholder(svc, sourcebookId);
          return;
        }
        if (err instanceof ConflictError ||
            (err instanceof Error && 'code' in err && err.code === 'SQLITE_CONSTRAINT_UNIQUE')) {
          console.log(`[Sourcebooks] Duplicate upload detected for ${sanitizeLog(source_name)} — ignoring`); // nosemgrep: console-log-express
          try {
            svc.db.getDatabase().prepare(
              "UPDATE documents SET status = 'error', error_message = ? WHERE id = ? AND scope = 'global' AND file_hash IS NULL"
            ).run(DUPLICATE_IMPORT_MESSAGE, sourcebookId);
          } catch (dbErr) {
            console.error(`[Sourcebooks] Failed to mark duplicate placeholder for ${sanitizeLog(source_name)}:`, dbErr); // nosemgrep: console-log-express, unsafe-formatstring
          }
          return;
        }
        recordImportFailure(svc, sourcebookId, source_name, err);
      }).finally(() => { endIngest(sourcebookId); void scheduleRegionAssist(sourcebookId); });

      // Clear tempFilePath so the catch block doesn't clean up prematurely
      // (background task owns the file now)
      tempFilePath = undefined;

    } catch (error) {
      if (tempFilePath) {
        fs.unlink(tempFilePath).catch(() => {});
      }
      next(error);
    }
  }
);

/**
 * Insert the import placeholder row (status 'uploaded', file_hash NULL) shown while Docling converts.
 * SEC (#289 L-1): the name check and the INSERT are one synchronous block, so a DELETE that claimed the name after the
 * route's check either wins here (409, no row) or sees this row as an import in progress.
 */
export function insertImportPlaceholder(
  db: { getDatabase(): Database.Database }, id: string, sourceName: string, filename: string, fileSize: number,
): void {
  rejectIfDeletingName(sourceName);
  db.getDatabase().prepare(
    `INSERT INTO documents (id, scope, source_name, filename, file_size_bytes, uploaded_at, status)
     VALUES (?, 'global', ?, ?, ?, ?, 'uploaded')`
  ).run(id, sourceName, filename, fileSize, new Date().toISOString());
}

// GET /api/sourcebooks/catalog?category=<one of CATALOG_CATEGORIES>
// MUST be registered before /:id/status to avoid matching "catalog" as :id
router.get('/catalog', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const svc = (req as ServiceRequest).services;
    const category = req.query.category as string;

    if (!category || !(CATALOG_CATEGORIES as readonly string[]).includes(category)) {
      throw new ValidationError(CATEGORY_ERROR);
    }

    const data = svc.gameDataService.getAll()[category as CatalogCategory] ?? [];

    // Belt-and-suspenders: filter to enabled expansion sources only.
    // Core items (no source field) always pass through; a 'template' row (never produced at runtime, #353) is filtered
    // like any other disabled source.
    const enabledRows = svc.db.getDatabase().prepare(
      "SELECT source_name FROM documents WHERE scope = 'global' AND enabled = 1 AND source_name IS NOT NULL LIMIT 200"
    ).all() as { source_name: string }[];
    const enabledSources = new Set(enabledRows.map(r => r.source_name));
    const filtered = data.filter((item) => {
      const src = (item as Record<string, unknown>).source;
      return src === undefined || enabledSources.has(src as string);
    });

    res.json({ category, count: filtered.length, items: filtered });
  } catch (error) {
    next(error);
  }
});

// GET /api/sourcebooks/cache
// Returns all sourcebooks that have a cached markdown file, with file metadata.
// MUST be registered before /:id/status to avoid matching "cache" as :id
router.get('/cache', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const svc = (req as ServiceRequest).services;
    const rows = svc.db.getDatabase().prepare(
      "SELECT id, source_name, md_cache_path FROM documents WHERE scope = 'global' AND md_cache_path IS NOT NULL ORDER BY source_name ASC"
    ).all() as { id: string; source_name: string; md_cache_path: string }[];

    const entries = await Promise.all(rows.map(async (row) => {
      try {
        const cp = path.resolve(CACHE_DIR_RESOLVED, row.md_cache_path);  // nosemgrep: path-join-resolve-traversal -- relative DB path anchored to CACHE_DIR_RESOLVED; startsWith confinement check on next line
        if (!cp.startsWith(CACHE_DIR_RESOLVED + path.sep)) return null;  // skip invalid paths
        const stat = await fs.stat(cp);
        return {
          id: row.id,
          source_name: row.source_name,
          cache_size_bytes: stat.size,
          cached_at: stat.mtime.toISOString(),
        };
      } catch {
        return null;  // file missing on disk — skip
      }
    }));

    res.json({ cache: entries.filter(Boolean) });
  } catch (err) { next(err); }
});

// DELETE /api/sourcebooks/:id/cache
// Deletes the cached markdown file and clears the DB columns for one sourcebook.
router.delete('/:id/cache',
  importAuthMiddleware,
  async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { id } = req.params;
    if (!isValidUUID(id)) throw new ValidationError('Invalid sourcebook ID format');
    const svc = (req as ServiceRequest).services;
    const doc = svc.db.getDatabase()
      .prepare("SELECT id, source_name, md_cache_path FROM documents WHERE id = ? AND scope = 'global'")
      .get(id) as { id: string; source_name: string | null; md_cache_path: string | null } | undefined;
    if (!doc) throw new NotFoundError('Sourcebook');
    if (!doc.md_cache_path) {
      res.status(204).send();
      return;
    }
    // A same-name import or re-index reads or writes this cache file (#289)
    if (doc.source_name && isIngestingName(doc.source_name)) throw new ConflictError(SOURCEBOOK_IMPORT_IN_PROGRESS_ERROR);
    const cp = path.resolve(CACHE_DIR_RESOLVED, doc.md_cache_path);  // nosemgrep: path-join-resolve-traversal -- relative DB path anchored to CACHE_DIR_RESOLVED; startsWith confinement check immediately below
    if (!cp.startsWith(CACHE_DIR_RESOLVED + path.sep)) {
      throw new ValidationError('Invalid sourcebook path');
    }
    // Hold the name claim across the unlink await (no await since the ingest check above), so a same-name import
    // answers 409 instead of rewriting the same cache path mid-delete.
    const claimName = doc.source_name;
    if (claimName) beginDelete(doc.id, claimName);
    try {
      try { await fs.unlink(cp); } catch { /* file may already be gone */ }
      // #273 (plan §5.7): the recovery companions go with the cache
      if (doc.source_name && SOURCE_NAME_REGEX.test(doc.source_name)) {
        const cps = swapPaths(DIRS, doc.source_name);
        for (const p of [cps.docling.final, cps.textlayer.final, cps.sidecar.final]) { try { await fs.unlink(p); } catch { /* absent */ } }
      }
      // Only clear md_cache_path. Preserve pdf_source_hash so the
      // already-imported check in POST /import still detects the same PDF on re-upload.
      // Conditional on the path we unlinked: an ingest that rewrote md_cache_path keeps its new one.
      svc.db.getDatabase().prepare(
        'UPDATE documents SET md_cache_path = NULL WHERE id = ? AND md_cache_path = ?'
      ).run(doc.id, doc.md_cache_path);
    } finally {
      if (claimName) endDelete(doc.id, claimName);
    }
    res.status(204).send();
  } catch (err) { next(err); }
});

// GET /api/sourcebooks/extraction-summary
// Returns extraction metadata for all global sourcebooks.
// MUST be registered before GET / to avoid being shadowed by /:id routes.
router.get('/extraction-summary', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const svc = (req as ServiceRequest).services;
    const docs = svc.db.getDatabase().prepare(
      "SELECT id, source_name, game_data_status FROM documents " +
      "WHERE scope = 'global' ORDER BY uploaded_at DESC LIMIT 50"
    ).all() as { id: string; source_name: string; game_data_status: string }[];

    // Cap concurrency to 10 to prevent I/O fan-out
    const summaries: unknown[] = [];
    for (let i = 0; i < docs.length; i += 10) {
      const batch = docs.slice(i, i + 10);
      const batchResults = await Promise.all(batch.map(async (doc) => {
        let extractionMetadata = null;
        const isExtracted = isGameDataFinished(doc.game_data_status);
        if (isExtracted && doc.source_name) {
          try {
            const safeBaseName = path.basename(doc.source_name) + '.json';
            const expansionPath = path.resolve(EXPANSIONS_DIR_RESOLVED, safeBaseName); // nosemgrep: javascript.lang.security.audit.path-traversal.path-join-resolve-traversal.path-join-resolve-traversal
            if (!expansionPath.startsWith(EXPANSIONS_DIR_RESOLVED + path.sep)) return null;
            const stat = await fs.stat(expansionPath); // nosemgrep: express-fs-filename
            if (stat.size <= MAX_EXPANSION_READ_BYTES) {
              const raw = await fs.readFile(expansionPath, 'utf-8'); // nosemgrep: express-fs-filename
              const parsed = JSON.parse(raw) as { extraction_metadata?: unknown };
              if (parsed.extraction_metadata && validateExtractionMetadata(parsed.extraction_metadata)) {
                // #359 (S1): unauthenticated: count and status per category only
                extractionMetadata = projectSummaryMetadata(redactCategoryErrors(parsed.extraction_metadata as ExtractionMetadata));
              }
            }
          } catch { /* file may not exist */ }
        }
        return { id: doc.id, source_name: doc.source_name, game_data_status: doc.game_data_status, extraction_metadata: extractionMetadata };
      }));
      summaries.push(...batchResults.filter(Boolean));
    }

    res.json({ summaries });
  } catch (err) { next(err); }
});

// GET /api/sourcebooks/onboarding (#254): one fixed word from what GameDataService loaded; reads no rows.
router.get('/onboarding', (req: Request, res: Response, next: NextFunction) => {
  try {
    const svc = (req as ServiceRequest).services;
    // no-store: the word changes when the core import finishes; never serve a cached one.
    res.set('Cache-Control', 'no-store').json({ core_rulebook: svc.gameDataService.getCoreStatus() });
  } catch (error) {
    next(error);
  }
});

// GET /api/sourcebooks
router.get('/', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const svc = (req as ServiceRequest).services;
    // SEC: Enumerate specific columns to avoid exposing internal fields (file_hash, campaign_id, etc.)
    const documents = svc.db.getDatabase().prepare(
      "SELECT id, source_name, filename, status, game_data_status, enabled, error_message, uploaded_at, extraction_categories_done, extraction_categories_total FROM documents WHERE scope = 'global' ORDER BY uploaded_at DESC LIMIT 200"
    ).all() as Pick<RAGDocument, 'id' | 'source_name' | 'filename' | 'status' | 'game_data_status' | 'enabled' | 'error_message' | 'uploaded_at' | 'extraction_categories_done' | 'extraction_categories_total'>[];
    // #273 (O24): `stage` is 'queued' while the id waits on doclingSlot/indexingSlot, 'active' while its ingest claim
    // is live, else absent; only these two fixed words are ever emitted.
    // #255 (S2): the raw filename never leaves the server; only its projection (invisible chars stripped, 120 code
    // points, null when empty).
    res.json({ sourcebooks: documents.map((d) => {
      const row = { ...d, filename: projectFilename(d.filename) };
      const stage = stageOf(d.id);
      return stage ? { ...row, stage } : row;
    }) });
  } catch (error) {
    next(error);
  }
});

// GET /api/sourcebooks/:id/status
router.get('/:id/status', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const svc = (req as ServiceRequest).services;
    const { id } = req.params;

    if (!isValidUUID(id)) {
      throw new ValidationError('Invalid sourcebook ID format');
    }

    const doc = svc.db.getDatabase().prepare(
      "SELECT id, source_name, status, game_data_status, error_message, uploaded_at, processing_started_at, stage_timings_json FROM documents WHERE id = ? AND scope = 'global'"
    ).get(id) as RAGDocument | undefined;

    if (!doc) {
      // #273 (appendix §D.7, B3): a swapped-away or rejected new edition answers with its outcome while the entry lives.
      const superseded = supersededReply(id);
      if (superseded) { res.json(superseded); return; }
      throw new NotFoundError('Sourcebook');
    }

    // Parse stage timings if available
    let stageTimings: SourcebookStageTimings | null = null;
    if (doc.stage_timings_json) {
      try { stageTimings = JSON.parse(doc.stage_timings_json); } catch { /* ignore invalid JSON */ }
    }

    // elapsed_seconds: from stored total when complete; live-computed while in-progress
    let elapsed_seconds: number | null = null;
    if (doc.processing_started_at) {
      elapsed_seconds = stageTimings?.total_ms !== undefined
        ? Math.round(stageTimings.total_ms / 1000)
        : Math.round((Date.now() - new Date(doc.processing_started_at).getTime()) / 1000);
    }

    // Read extraction_metadata from expansion JSON (available after extraction_complete)
    let extractionMetadata: ExtractionMetadata | null = null;
    if (isGameDataFinished(doc.game_data_status) && doc.source_name) {
      try {
        const safeBaseName = path.basename(doc.source_name) + '.json';
        const expansionPath = path.resolve(EXPANSIONS_DIR_RESOLVED, safeBaseName); // nosemgrep: path-join-resolve-traversal, express-path-join-resolve-traversal
        // SEC: defense-in-depth confinement check (source_name validated at import, but belt-and-suspenders).
        if (!expansionPath.startsWith(EXPANSIONS_DIR_RESOLVED + path.sep)) {
          throw new Error('Expansion path escapes directory');
        }
        const stat = await fs.stat(expansionPath); // nosemgrep: express-fs-filename, fs-express
        if (stat.size <= MAX_EXPANSION_READ_BYTES) {
          const raw = await fs.readFile(expansionPath, 'utf-8'); // nosemgrep: express-fs-filename, fs-express
          const parsed = JSON.parse(raw) as { extraction_metadata?: unknown };
          const meta = parsed.extraction_metadata ?? null;
          // #359 (S1): unauthenticated: counts, enum words and fixed text only (the Ajv gate runs first)
          extractionMetadata = (meta && validateExtractionMetadata(meta))
            ? projectStatusMetadata(redactCategoryErrors(meta as ExtractionMetadata))
            : null;
        }
      } catch { /* file may not exist yet */ }
    }

    res.json({
      id: doc.id,
      source_name: doc.source_name,
      status: doc.status,
      game_data_status: doc.game_data_status,
      error_message: doc.error_message,
      elapsed_seconds,
      stage_timings: stageTimings,
      extraction_metadata: extractionMetadata,
      ...(stageOf(doc.id) ? { stage: stageOf(doc.id) } : {}),
    });
  } catch (error) {
    next(error);
  }
});

/**
 * #335: the OCR counts of a book (fixed keys, non-negative integers): mappings of its PDF at the current engine key
 * by verdict, `recovered` = its regions with outcome `text_ocr`, `rejected` = candidate mappings whose result was
 * rejected, `waiting` = accepted texts whose region is still class `unknown` / `no_text` (applied at the next compose).
 */
function ocrCounts(database: ReturnType<ServiceRequest['services']['db']['getDatabase']>, docId: string, sha: string | null) {
  const out = { art: 0, map_like: 0, candidate: 0, recovered: 0, rejected: 0, failed: 0, capped: 0, waiting: 0 };
  out.recovered = (database.prepare(
    "SELECT COUNT(*) AS n FROM document_picture_regions WHERE document_id = ? AND outcome = 'text_ocr'",
  ).get(docId) as { n: number }).n;
  if (typeof sha !== 'string' || !SHA256_RE.test(sha)) return out;
  const rows = database.prepare(
    'SELECT verdict, COUNT(*) AS n FROM region_ocr_regions WHERE pdf_sha = ? AND engine_key = ? GROUP BY verdict',
  ).all(sha, OCR_ENGINE_KEY) as Array<{ verdict: string; n: number }>;
  for (const r of rows) {
    const word = recoveryWord(r.verdict);
    if (word === 'art' || word === 'map_like' || word === 'failed' || word === 'capped') out[word] += r.n;
    else if (r.verdict === 'candidate') out.candidate += r.n;
  }
  out.rejected = (database.prepare(
    `SELECT COUNT(*) AS n FROM region_ocr_regions m JOIN region_ocr_results r ON r.crop_hash = m.crop_hash AND r.engine_key = m.engine_key
      WHERE m.pdf_sha = ? AND m.engine_key = ? AND m.verdict = 'candidate' AND r.status = 'rejected'`,
  ).get(sha, OCR_ENGINE_KEY) as { n: number }).n;
  out.waiting = (database.prepare(
    `SELECT COUNT(*) AS n FROM region_ocr_regions m
       JOIN region_ocr_results r ON r.crop_hash = m.crop_hash AND r.engine_key = m.engine_key
       JOIN document_picture_regions d ON d.id = m.region_id AND d.document_id = ?
      WHERE m.pdf_sha = ? AND m.engine_key = ? AND m.verdict = 'candidate' AND r.status = 'accepted'
        AND d.class = 'unknown' AND d.outcome = 'no_text'`,
  ).get(docId, sha, OCR_ENGINE_KEY) as { n: number }).n;
  return out;
}

// GET /api/sourcebooks/:id/recovery (#273 P6 route, plan Phase 6): fixed words and counts only. Every word goes
// through RECOVERY_WORDS (unknown -> 'unknown'); never lines_json, features_json, region text or exception text.
router.get('/:id/recovery', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const svc = (req as ServiceRequest).services;
    const { id } = req.params;
    if (!isValidUUID(id)) throw new ValidationError('Invalid sourcebook ID format');
    const doc = svc.db.getDatabase().prepare(
      "SELECT id, source_name, pdf_source_hash FROM documents WHERE id = ? AND scope = 'global'"
    ).get(id) as { id: string; source_name: string | null; pdf_source_hash: string | null } | undefined;
    if (!doc) throw new NotFoundError('Sourcebook');
    const sc = doc.source_name && SOURCE_NAME_REGEX.test(doc.source_name) ? readSidecar(swapPaths(DIRS, doc.source_name).sidecar.final) : null;
    const counts = (obj: unknown): Record<string, number> => {
      const out: Record<string, number> = Object.create(null) as Record<string, number>;
      if (obj && typeof obj === 'object' && !Array.isArray(obj)) {
        for (const [k, v] of Object.entries(obj as Record<string, unknown>)) {
          if (typeof v === 'number' && Number.isInteger(v) && v >= 0) out[recoveryWord(k)] = (out[recoveryWord(k)] ?? 0) + v;
        }
      }
      return { ...out };
    };
    const check = svc.db.getDatabase().prepare(
      'SELECT result, reason, attempt FROM document_retrieval_checks WHERE document_id = ? ORDER BY recovery_version DESC, attempt DESC LIMIT 1'
    ).get(id) as { result: string; reason: string | null; attempt: number } | undefined;
    const regionRows = (svc.db.getDatabase().prepare(
      'SELECT outcome, COUNT(*) AS n FROM document_picture_regions WHERE document_id = ? GROUP BY outcome'
    ).all(id) as Array<{ outcome: string; n: number }>);
    const regionCounts: Record<string, number> = {};
    for (const r of regionRows) regionCounts[recoveryWord(r.outcome)] = (regionCounts[recoveryWord(r.outcome)] ?? 0) + r.n;
    // #332 (Phase 5): counts and an allowlisted word only
    const llmAssisted = regionCounts['table_llm'] ?? 0;
    // #335 (Phase 5): OCR counts only, at the current engine key; never OCR text
    const ocr = ocrCounts(svc.db.getDatabase(), id, doc.pdf_source_hash);
    const llmQueue = recoveryWord(regionAssistStatus());
    // #333 (Phase 4): booleans only; no path, sha or version string leaves the server (the sha comes from the DB).
    const sourcePdfKept = typeof doc.pdf_source_hash === 'string' && SHA256_RE.test(doc.pdf_source_hash)
      && existsSync(pdfStoreFor(svc.db).pdfPath(doc.pdf_source_hash));
    if (!sc || sc.pdf_sha256 !== doc.pdf_source_hash) {
      res.json({ id: doc.id, recovery: 'not_run', regions: regionCounts, llm_assisted: llmAssisted, llm_queue: llmQueue, ocr, self_test: check ? { result: recoveryWord(check.result), reason: check.reason === null ? null : recoveryWord(check.reason), attempt: check.attempt } : null, source_pdf_kept: sourcePdfKept });
      return;
    }
    res.json({
      id: doc.id,
      recovery: recoveryWord(sc.textlayer_status),
      recovery_version: typeof sc.recovery_version === 'number' ? sc.recovery_version : null,
      current: isSidecarCurrent(sc as unknown, doc.pdf_source_hash as string, { gzExists: existsSync(swapPaths(DIRS, doc.source_name!).textlayer.final) }) && sc.recovery_version === RECOVERY_VERSION,
      compose: recoveryWord(sc.compose),
      partial_reasons: Array.isArray(sc.partial_reasons) ? sc.partial_reasons.map(recoveryWord) : [],
      counts: counts(sc.counts),
      hidden_counts: counts(sc.hidden_counts),
      regions: regionCounts,
      llm_assisted: llmAssisted,
      llm_queue: llmQueue,
      ocr,
      page_box_mismatch_pages: typeof sc.page_box_mismatch_pages === 'number' ? sc.page_box_mismatch_pages : 0,
      suppressed_content_words: typeof sc.suppressed_content_words === 'number' ? sc.suppressed_content_words : 0,
      last_upload: sc.last_upload === undefined ? null : recoveryWord(sc.last_upload),
      self_test: check ? { result: recoveryWord(check.result), reason: check.reason === null ? null : recoveryWord(check.reason), attempt: check.attempt } : null,
      source_pdf_kept: sourcePdfKept,
      conversion_current: isConversionCurrent(sc),
      conversion_retry_stopped: phaseDSkipped(sc, conversionSignature()),
      conversion_runs_here: activeConverterKind() === 'docling-http',
    });
  } catch (error) {
    next(error);
  }
});

// GET /api/sourcebooks/:id/overlap
// Returns chunk-level content overlap between this sourcebook and all others.
// Only considers chunks that have been hashed (vectorized after V28 migration).
router.get('/:id/overlap', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { id } = req.params;
    if (!isValidUUID(id)) throw new ValidationError('Invalid sourcebook ID format');
    const svc = (req as ServiceRequest).services;
    const db = svc.db.getDatabase();

    const doc = db.prepare(
      "SELECT id, source_name FROM documents WHERE id = ? AND scope = 'global'"
    ).get(id) as { id: string; source_name: string } | undefined;
    if (!doc) throw new NotFoundError('Sourcebook');

    const { total } = db.prepare(
      'SELECT COUNT(*) as total FROM text_chunks WHERE document_id = ? AND content_hash IS NOT NULL'
    ).get(id) as { total: number };

    if (total === 0) {
      return res.json({ total_chunks: 0, overlaps: [] });
    }

    const rows = db.prepare(`
      SELECT d2.id AS document_id, d2.source_name, COUNT(*) AS shared_chunks
      FROM text_chunks t1
      JOIN text_chunks t2 ON t1.content_hash = t2.content_hash AND t2.document_id != t1.document_id
      JOIN documents d2 ON t2.document_id = d2.id AND d2.scope = 'global'
      WHERE t1.document_id = ? AND t1.content_hash IS NOT NULL
      GROUP BY d2.id, d2.source_name
      ORDER BY shared_chunks DESC
      LIMIT 50
    `).all(id) as Array<{ document_id: string; source_name: string; shared_chunks: number }>;

    res.json({
      total_chunks: total,
      overlaps: rows.map(r => ({
        document_id: r.document_id,
        source_name: r.source_name,
        shared_chunks: r.shared_chunks,
        overlap_pct: Math.round((r.shared_chunks / total) * 100),
      })),
    });
  } catch (error) {
    next(error);
  }
});

// GET /api/sourcebooks/:id/items
// Returns extracted game data items for a sourcebook, optionally filtered by category.
router.get('/:id/items', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { id } = req.params;
    if (!isValidUUID(id)) throw new ValidationError('Invalid sourcebook ID format');
    const svc = (req as ServiceRequest).services;

    const VALID_CATS = CATALOG_CATEGORIES;
    const filterCat = req.query.category as string | undefined;
    if (filterCat && !(VALID_CATS as readonly string[]).includes(filterCat)) {
      throw new ValidationError(CATEGORY_ERROR);
    }

    const doc = svc.db.getDatabase()
      .prepare("SELECT source_name, game_data_status FROM documents WHERE id = ? AND scope = 'global'")
      .get(id) as { source_name: string; game_data_status: string } | undefined;
    if (!doc) throw new NotFoundError('Sourcebook');

    type ExpansionItems = Partial<Record<CatalogCategory, unknown[]>> & { extraction_metadata?: unknown };

    const empty = Object.fromEntries(VALID_CATS.map(c => [c, []]));
    if (doc.game_data_status !== 'extraction_complete' || !doc.source_name) {
      res.json(empty);
      return;
    }

    const safeBaseName = path.basename(doc.source_name) + '.json';
    const expansionPath = path.resolve(EXPANSIONS_DIR_RESOLVED, safeBaseName); // nosemgrep: javascript.lang.security.audit.path-traversal.path-join-resolve-traversal.path-join-resolve-traversal, javascript.express.security.audit.express-path-join-resolve-traversal.express-path-join-resolve-traversal
    if (!expansionPath.startsWith(EXPANSIONS_DIR_RESOLVED + path.sep)) {
      throw new ValidationError('Invalid source name');
    }
    const stat = await fs.stat(expansionPath); // nosemgrep: express-fs-filename
    if (stat.size > MAX_EXPANSION_READ_BYTES) throw new PayloadTooLargeError();

    const raw = await fs.readFile(expansionPath, 'utf-8'); // nosemgrep: express-fs-filename
    const parsed = JSON.parse(raw) as ExpansionItems;

    // Validate extraction_metadata shape if present (corrupted files return empty)
    if (parsed.extraction_metadata && !validateExtractionMetadata(parsed.extraction_metadata)) {
      res.json(empty);
      return;
    }

    const result: Partial<Record<CatalogCategory, unknown[]>> = {};
    for (const cat of VALID_CATS) {
      if (!filterCat || filterCat === cat) {
        const catItems = parsed[cat];
        const rawItems = Array.isArray(catItems) ? catItems : [];
        // SEC: Strip prototype-polluting keys from each item before returning to client.
        // Mirrors the guard in GameDataService.loadAll() — prevents A08 data integrity failures.
        result[cat] = rawItems.map((item) => {
          if (typeof item !== 'object' || item === null) return item;
          const safe: Record<string, unknown> = {};
          for (const k of Object.keys(item as Record<string, unknown>)) {
            if (k !== '__proto__' && k !== 'constructor' && k !== 'prototype') {
              safe[k] = (item as Record<string, unknown>)[k];
            }
          }
          return safe;
        });
      }
    }
    res.json(result);
  } catch (err) { next(err); }
});

/**
 * Background extraction of a row already CAS-set to 'extracting' (re-extract, DELETE survivor run). Never rejects and
 * never leaves the row 'extracting': any throw ends in a guarded 'error' (a no-op when the extractor's finally already
 * wrote a status) plus a reload. Raw error text goes to the server log only (#289).
 */
async function startExtraction(
  svc: ServiceRequest['services'], id: string, sourceName: string, stagingPath: string,
  targetCategories?: CatalogCategory[], maxItemsPerCategory?: number,
): Promise<void> {
  try {
    // Non-fatal RAG category detection before extraction
    let expectedCategories: Set<string> | undefined;
    try {
      expectedCategories = await svc.ragSearch.detectExpectedCategories(id, sourceName);
      console.log(
        `[Sourcebooks] RAG category detection for re-extract ${sanitizeLog(sourceName)}: ` +
        `[${[...expectedCategories].join(', ')}]`
      );
    } catch (err) {
      console.warn(`[Sourcebooks] RAG category detection failed (non-fatal):`, err instanceof Error ? err.message.slice(0, 200) : String(err).slice(0, 200));
    }

    // extract() manages game_data_status internally via try/finally; no await between its final write and the reload (#250)
    const outcome = await svc.gameDataExtractor.extract(id, stagingPath, targetCategories, expectedCategories, { maxItemsPerCategory });
    if (outcome?.wrote !== false) void reloadAndSync(svc); // #464: an outage wrote nothing, so there is nothing to reload
  } catch (err) {
    console.error(`[Sourcebooks] Re-extraction error for ${sanitizeLog(sourceName)}:`, err); // nosemgrep: console-log-express, unsafe-formatstring
    try {
      svc.db.getDatabase().prepare(
        "UPDATE documents SET game_data_status = 'error' WHERE id = ? AND scope = 'global' AND game_data_status = 'extracting'"
      ).run(id);
    } catch (dbErr) {
      console.error(`[Sourcebooks] Failed to set game_data_status=error for ${sanitizeLog(sourceName)}:`, // nosemgrep: console-log-express, unsafe-formatstring
        dbErr instanceof Error ? dbErr.message : String(dbErr));
    }
    try {
      // #253: the error path re-syncs too (a partial run may have written the expansion file).
      // This try only catches a synchronous reloadGameData() throw; keep the sync un-awaited (void) here.
      void reloadAndSync(svc);
    } catch (reloadErr) {
      console.error(`[Sourcebooks] Game data reload failed for ${sanitizeLog(sourceName)}:`, // nosemgrep: console-log-express, unsafe-formatstring
        reloadErr instanceof Error ? reloadErr.message : String(reloadErr));
    }
  }
}

// POST /api/sourcebooks/:id/re-extract
// Triggers re-extraction of game data from the staged markdown file.
// Requires importAuthMiddleware to prevent unauthorized LLM calls.
// Rate-limited by llmRateLimit in server.ts.
router.post('/:id/re-extract',
  importAuthMiddleware,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const svc = (req as ServiceRequest).services;
      const { id } = req.params;

      if (!isValidUUID(id)) {
        throw new ValidationError('Invalid sourcebook ID format');
      }

      // Validate optional categories array and per-book item cap override
      const { categories, max_items_per_category } = req.body as { categories?: unknown; max_items_per_category?: unknown };
      let targetCategories: CatalogCategory[] | undefined;
      if (categories !== undefined) {
        const VALID_CATEGORY_SET = new Set<string>(CATALOG_CATEGORIES);
        if (!Array.isArray(categories) || categories.some((c: unknown) => !VALID_CATEGORY_SET.has(c as string))) {
          throw new ValidationError('categories must be an array of valid category names');
        }
        targetCategories = categories as CatalogCategory[];
      }
      let maxItemsPerCategory: number | undefined;
      if (max_items_per_category !== undefined) {
        const parsed = Number(max_items_per_category);
        if (!Number.isInteger(parsed) || parsed < 1 || parsed > 10000) {
          throw new ValidationError('max_items_per_category must be an integer between 1 and 10000');
        }
        maxItemsPerCategory = parsed;
      }

      // Fetch document to get source_name for staging path
      const doc = svc.db.getDatabase().prepare(
        "SELECT id, source_name, game_data_status, enabled FROM documents WHERE id = ? AND scope = 'global'"
      ).get(id) as Pick<RAGDocument, 'id' | 'source_name' | 'game_data_status' | 'enabled'> | undefined;

      if (!doc) {
        throw new NotFoundError('Sourcebook');
      }

      rejectIfDeleting(doc.id);
      // SEC (#289): a DELETE of a same-name row is removing the shared files; and two extractors must never write
      // one <name>.json. All checks run before the CAS, with no await before it.
      rejectIfDeletingName(doc.source_name!);
      rejectIfExtracting(svc.db, doc.source_name!);
      // #359 (decision 5): a disabled book stays offline; re-extracting it would write an active <name>.json. Synchronous,
      // before the ingest check and the CAS.
      if (doc.enabled === 0 || existsSync(confinedPath(EXPANSIONS_DIR_RESOLVED, path.basename(doc.source_name!) + '.json.disabled'))) { // nosemgrep: express-fs-filename -- source_name is DB-internal (validated at import) and confinedPath-checked
        throw new ConflictError(SOURCEBOOK_DISABLED_ERROR);
      }
      // A live import/re-index of this row or name is about to (re)write staging/<name>.md or start its own extractor
      if (isIngesting(doc.id) || isIngestingName(doc.source_name!)) {
        throw new ConflictError(SOURCEBOOK_IMPORT_IN_PROGRESS_ERROR);
      }

      // Derive staging path from source_name (must exist from prior import)
      const safeBaseName = path.basename(doc.source_name!) + '.md';
      const stagingPath = path.join(STAGING_DIR_RESOLVED, safeBaseName); // nosemgrep: path-join-resolve-traversal, express-path-join-resolve-traversal
      // SEC: defense-in-depth confinement check (source_name validated by SOURCE_NAME_REGEX at import, but belt-and-suspenders).
      // Checked before the CAS so a throw here cannot leave the row 'extracting'.
      if (!path.resolve(stagingPath).startsWith(STAGING_DIR_RESOLVED + path.sep)) { // nosemgrep: path-join-resolve-traversal, express-path-join-resolve-traversal
        throw new ValidationError('Invalid sourcebook path');
      }

      // Atomic concurrency guard: only proceed if not already extracting
      const result = svc.db.getDatabase().prepare(
        "UPDATE documents SET game_data_status = 'extracting' WHERE id = ? AND scope = 'global' AND game_data_status != 'extracting'"
      ).run(id);

      if (result.changes === 0) {
        throw new ConflictError('Re-extraction already in progress');
      }

      res.status(202).json({ message: 'Re-extraction started', id: id });

      void startExtraction(svc, id, doc.source_name!, stagingPath, targetCategories, maxItemsPerCategory);
    } catch (error) {
      next(error);
    }
  }
);

// POST /api/sourcebooks/:id/re-index
// Re-runs chunking + vectorization from the cached markdown file, skipping PDF conversion.
// Use this to apply updated chunking logic (e.g. whitespace normalization) to existing sourcebooks
// without re-uploading the PDF. Returns 409 if no markdown cache exists for this sourcebook.
router.post('/:id/re-index',
  importAuthMiddleware,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const svc = (req as ServiceRequest).services;
      const { id } = req.params;

      if (!isValidUUID(id)) {
        throw new ValidationError('Invalid sourcebook ID format');
      }

      // Fetch document metadata including cached markdown path
      const doc = svc.db.getDatabase().prepare(
        "SELECT id, source_name, filename, status, md_cache_path FROM documents WHERE id = ? AND scope = 'global'"
      ).get(id) as { id: string; source_name: string; filename: string; status: string; md_cache_path: string | null } | undefined;

      if (!doc) {
        throw new NotFoundError('Sourcebook');
      }

      // Guard: markdown cache must exist (set at import time)
      if (!doc.md_cache_path) {
        return res.status(409).json({
          error: 'Markdown cache not found for this sourcebook. Re-upload the PDF to regenerate the cache before re-indexing.',
        });
      }

      // SEC: Resolve relative cache path anchored to CACHE_DIR_RESOLVED; confinement check prevents traversal
      const cachePath = path.resolve(CACHE_DIR_RESOLVED, doc.md_cache_path); // nosemgrep: path-join-resolve-traversal -- relative DB path anchored to CACHE_DIR_RESOLVED; startsWith confinement check immediately below
      if (!cachePath.startsWith(CACHE_DIR_RESOLVED + path.sep)) {
        throw new ValidationError('Invalid cache path');
      }

      // Guard: cache file must be present on disk
      try {
        await fs.access(cachePath);
      } catch {
        return res.status(409).json({
          error: 'Cached markdown file not found on disk. Re-upload the PDF to regenerate the cache before re-indexing.',
        });
      }

      // #273 (plan §5.1, H.3): the guards run synchronously; `rebuildDocument` does the only CAS after its slot acquire.
      // A concurrent re-index of the name is refused by `isIngestingName`, never by a route CAS.
      // #438 item 7: a disabled book stays offline. `enabled` is re-read here, after the `fs.access` await, so a PATCH
      // disable during that await cannot slip past.
      const live = svc.db.getDatabase().prepare('SELECT enabled FROM documents WHERE id = ?').get(id) as { enabled: number } | undefined;
      if (!live) throw new NotFoundError('Sourcebook');
      if (live.enabled === 0 || existsSync(confinedPath(EXPANSIONS_DIR_RESOLVED, path.basename(doc.source_name) + '.json.disabled'))) { // nosemgrep: express-fs-filename -- source_name is DB-internal (validated at import) and confinedPath-checked
        throw new ConflictError(SOURCEBOOK_REINDEX_DISABLED_ERROR);
      }
      rejectIfDeleting(doc.id);
      rejectIfDeletingName(doc.source_name);
      rejectIfExtracting(svc.db, doc.source_name);
      if (swapInFlight(svc.db.getDatabase(), doc.source_name)) throw new ConflictError(SOURCEBOOK_IMPORT_IN_PROGRESS_ERROR);
      if (isIngestingName(doc.source_name)) throw new ConflictError(SOURCEBOOK_IMPORT_IN_PROGRESS_ERROR);

      res.status(202).json({ message: 'Re-index started', id });

      // SEC (#289 N-2): claim the row's own run until the rebuild settles, so a DELETE of this row 409s
      beginIngest(id, doc.source_name);
      void (async () => {
        try {
          const row = svc.db.getDatabase().prepare('SELECT pdf_source_hash FROM documents WHERE id = ?').get(id) as { pdf_source_hash: string | null } | undefined;
          const nonce = sidecarNonceFor(doc.source_name, row?.pdf_source_hash ?? null, cachePath);
          const result = await rebuildDocument(
            {
              db: svc.db, dirs: DIRS, markdownExtractor: svc.markdownExtractor, vectorService: svc.vectorService, pdfStore: pdfStoreFor(svc.db),
              onRebuilt: (rebuiltId) => { void scheduleMapPass(mapDepsFor(svc.db), rebuiltId); },
            },
            id, cachePath, { writeStaging: false, nonce },
          );
          if (result === 'busy') console.log('[re-index] skipped: indexing busy'); // nosemgrep: console-log-express
          else if (result === 'ok') console.log(`[Sourcebooks] Re-index complete for ${sanitizeLog(doc.source_name)}`); // nosemgrep: console-log-express
        } catch (err) {
          console.error(`[Sourcebooks] Re-index error for ${sanitizeLog(doc.source_name)}:`, err); // nosemgrep: console-log-express, unsafe-formatstring
        } finally {
          endIngest(id);
          void scheduleRegionAssist(id);
        }
      })();
    } catch (error) {
      next(error);
    }
  }
);

// DELETE /api/sourcebooks/:id
router.delete('/:id',
  importAuthMiddleware,
  async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { id } = req.params;
    if (!isValidUUID(id)) throw new ValidationError('Invalid sourcebook ID format');
    const svc = (req as ServiceRequest).services;
    const doc = svc.db.getDatabase()
      .prepare("SELECT id, source_name, md_cache_path, file_hash, pdf_source_hash FROM documents WHERE id = ? AND scope = 'global'")
      .get(id) as { id: string; source_name: string; md_cache_path: string | null; file_hash?: string | null; pdf_source_hash?: string | null } | undefined;
    if (!doc) throw new NotFoundError('Sourcebook');
    const sourceName = path.basename(doc.source_name ?? '');
    // #273 (plan §5.7): the recovery companions share the name; the kept PDF is released by hash after the row DELETE.
    const companions = SOURCE_NAME_REGEX.test(sourceName)
      ? (() => { const cp = swapPaths(DIRS, sourceName); return [cp.docling.final, cp.textlayer.final, cp.sidecar.final]; })()
      : [];
    const sidecarForDeleted = SOURCE_NAME_REGEX.test(sourceName) ? readSidecar(swapPaths(DIRS, sourceName).sidecar.final) : null;
    if (!sourceName) throw new ValidationError('Sourcebook missing source_name');
    // SEC (#259, #289): a running extraction would re-create <slug>.json after the unlink below (orphaned rows the UI
    // cannot remove), and a same-name import/re-index (or this row's own live ingest run) would write into the shared
    // files and collection. One query, then the claim by id and name.
    rejectIfNameBusyForDelete(svc.db, doc.source_name, doc.id);
    // No await between the guard and the claim, so a re-extract, import or sibling DELETE cannot interleave
    beginDelete(doc.id, doc.source_name);
    try {
      // #430 (A3): an edition swap that committed this row as its new edition but whose renames are still pending
      // (journal kept for startup). Read now; the row is dropped in the row-DELETE transaction below.
      const committedSwap = (svc.db.getDatabase()
        .prepare("SELECT old_id FROM swap_journal WHERE name = ? AND new_id = ? AND phase = 'committed'")
        .all(doc.source_name, doc.id) as Array<{ old_id: string }>)[0]; // `name` is the PK: at most one row

      // SEC: belt-and-suspenders confinement checks, run before any destructive
      // step and inside this try so a throw releases the claim
      const jsonPath = path.join(EXPANSIONS_DIR_RESOLVED, path.basename(sourceName) + '.json'); // nosemgrep: path-join-resolve-traversal
      const disabledPath = path.join(EXPANSIONS_DIR_RESOLVED, path.basename(sourceName) + '.json.disabled'); // nosemgrep: path-join-resolve-traversal
      const stagingPath = path.join(STAGING_DIR_RESOLVED, path.basename(sourceName) + '.md'); // nosemgrep: path-join-resolve-traversal
      for (const p of [jsonPath, disabledPath]) {
        if (!path.resolve(p).startsWith(EXPANSIONS_DIR_RESOLVED + path.sep)) { // nosemgrep: path-join-resolve-traversal
          throw new ValidationError('Path escapes allowed directory');
        }
      }
      if (!path.resolve(stagingPath).startsWith(STAGING_DIR_RESOLVED + path.sep)) { // nosemgrep: path-join-resolve-traversal
        throw new ValidationError('Path escapes allowed directory');
      }

      // #283: cleanup below is keyed by source_name. When another row that owns data (file_hash set) shares it,
      // e.g. the real book behind the red "already imported" card left by a duplicate upload, keep the shared
      // collection, files and cache and drop only this row (and its own chunks). A placeholder (file_hash NULL)
      // owns nothing, so it never protects the data of the real book being deleted.
      // `sibling` is the newest data-owning sibling (#289: it gets the `error` bookkeeping when no survivor run starts).
      type DataRow = { id: string; file_hash: string; enabled: number };
      const sibling = svc.db.getDatabase()
        .prepare("SELECT id, file_hash, enabled FROM documents WHERE scope = 'global' AND source_name = ? AND id != ? AND file_hash IS NOT NULL ORDER BY uploaded_at DESC, id LIMIT 1")
        .get(doc.source_name, doc.id) as DataRow | null | undefined;
      // #289 decision 2: set by the survivor checks below, applied in the synchronous section after the row DELETE
      let errorSiblingId: string | null = null;
      let runCandidateId: string | null = null;
      // #359: true only when the no-sibling branch removed the name's files (the #289 re-check passed)
      let filesRemoved = false;
      if (sibling != null) {
        try {
          await svc.vectorService.removeDocument({ scope: 'global', sourceName }, doc.id);
          // #430 (A4): dropping the committed journal row drops its queued cleanup of the previous edition's vectors;
          // remove them here (best effort; Phase S's orphan sweep catches a miss). Only an id that has no row.
          const oldId = committedSwap?.old_id;
          if (oldId && isValidUUID(oldId) && !svc.db.getDatabase().prepare('SELECT 1 FROM documents WHERE id = ?').get(oldId)) {
            await svc.vectorService.removeVectorsByDocumentId({ scope: 'global', sourceName }, oldId);
          }
        } catch (chromaErr) {
          console.warn(`[Sourcebooks] Chunk cleanup failed for ${sanitizeLog(sourceName)}:`, // nosemgrep: unsafe-formatstring
            chromaErr instanceof Error ? chromaErr.message : String(chromaErr));
        }
        // #289 decision 2: the deleted row owned data, so the shared <name>.json may hold its items. Only the markdown in
        // staging can be re-extracted, and only for the remaining row whose file_hash equals the staging hash.
        if (doc.file_hash != null) {
          // 1. Hash the staging file exactly as MarkdownExtractor stored file_hash (fatal UTF-8 decode, LF-normalized)
          let staging: { kind: 'hash'; hash: string } | { kind: 'missing' } | { kind: 'unreadable' };
          try {
            // SEC (#289 review): never read a staging file larger than the import's text cap into memory; it is handled
            // as unreadable (error-foreign: staging removed, json kept)
            const { size } = await fs.stat(stagingPath);
            if (size > svc.markdownExtractor.maxExtractedTextBytes) {
              staging = { kind: 'unreadable' };
              console.warn(`[Sourcebooks] Staging file for ${sanitizeLog(sourceName)} exceeds the extracted text limit`);
            } else {
              const buf = await fs.readFile(stagingPath);
              staging = { kind: 'hash', hash: markdownFileHash(new TextDecoder('utf-8', { fatal: true }).decode(buf)) };
            }
          } catch (readErr) {
            if ((readErr as NodeJS.ErrnoException).code === 'ENOENT') {
              staging = { kind: 'missing' };
            } else {
              staging = { kind: 'unreadable' };
              console.warn(`[Sourcebooks] Staging file for ${sanitizeLog(sourceName)} is unreadable:`, // nosemgrep: unsafe-formatstring
                readErr instanceof Error ? readErr.message : String(readErr));
            }
          }
          // 2. Whether the expansion is disabled (<name>.json.disabled exists)
          const disabledExists = await fs.access(disabledPath).then(() => true, () => false);
          // 3. No await from here to the step 5 re-check
          const matched = staging.kind === 'hash'
            ? svc.db.getDatabase()
              .prepare("SELECT id, file_hash, enabled FROM documents WHERE scope = 'global' AND source_name = ? AND id != ? AND file_hash = ? LIMIT 1")
              .get(doc.source_name, doc.id, staging.hash) as DataRow | undefined
            : undefined;
          // 4. First match wins
          let action: 'skip-disabled' | 'run' | 'error-deleted' | 'error-foreign' | 'error-missing' | 'skip-busy';
          if (matched && (matched.enabled === 0 || disabledExists)) action = 'skip-disabled';
          else if (matched) action = 'run';
          else if (staging.kind === 'hash' && staging.hash === doc.file_hash) action = 'error-deleted';
          else if (staging.kind === 'missing') action = 'error-missing';
          else action = 'error-foreign';
          // 5. SEC (#289 NEW-1): synchronous re-check after the last read await, before the first unlink or the CAS. A
          // same-name import or extraction that became visible during the awaits owns staging: change nothing.
          if (action !== 'skip-disabled' && deleteBlocker(svc.db, doc.source_name, doc.id) !== null) action = 'skip-busy';
          // 6. <name>.json is removed only when staging proves it is the deleted book's; a foreign or unreadable staging
          // file is removed so a later Re-extract never extracts another book
          if (action === 'error-deleted' || action === 'error-foreign') {
            for (const p of action === 'error-deleted' ? [jsonPath, disabledPath, stagingPath] : [stagingPath]) {
              try {
                await fs.unlink(p);
              } catch (unlinkErr) {
                if ((unlinkErr as NodeJS.ErrnoException).code !== 'ENOENT') {
                  console.warn(`[Sourcebooks] Cleanup unlink failed for ${sanitizeLog(sourceName)}:`, // nosemgrep: unsafe-formatstring
                    unlinkErr instanceof Error ? unlinkErr.message : String(unlinkErr));
                }
              }
            }
          }
          // #273: companions belong to the deleted row only when the sidecar carries its PDF hash (two-row rule)
          if (sidecarForDeleted && doc.pdf_source_hash && sidecarForDeleted.pdf_sha256 === doc.pdf_source_hash) {
            for (const p of companions) { try { await fs.unlink(p); } catch { /* absent */ } }
          }
          if (action === 'run') runCandidateId = matched!.id;
          else if (action === 'error-deleted' || action === 'error-foreign' || action === 'error-missing') errorSiblingId = sibling.id;
          else if (action === 'skip-disabled') console.log(`[Sourcebooks] Survivor ${sanitizeLog(sourceName)} is disabled; not re-extracted`); // nosemgrep: console-log-express
          else console.warn(`[Sourcebooks] Survivor handling skipped for ${sanitizeLog(sourceName)}: a same-name import or extraction is in progress`);
        }
      } else {

        // Clean up ChromaDB vectors to prevent orphaned data polluting RAG search.
        // Collection name format: global_${sourceName}_chunks (see VectorizationService.ts:43).
        // Wrap in try/catch -- ChromaDB errors should not block the delete operation.
        try {
          // SEC (#265): a legacy row whose source_name is now reserved (e.g. 'gamedata', imported before the reservation)
          // shares an internal collection. Drop only this document's chunks, never the whole collection.
          if (RESERVED_IMPORT_NAMES.has(sourceName)) {
            await svc.vectorService.removeDocument({ scope: 'global', sourceName }, doc.id);
          } else {
            await svc.chromadb.deleteCollection(`global_${sourceName}_chunks`);
          }
        } catch (chromaErr) {
          console.warn(`[Sourcebooks] ChromaDB collection cleanup failed for ${sanitizeLog(sourceName)}:`, // nosemgrep: unsafe-formatstring
            chromaErr instanceof Error ? chromaErr.message : String(chromaErr));
        }

        // SEC (#289 L-1): synchronous re-check after the ChromaDB await and before the first unlink. A same-name row that
        // became busy meanwhile now owns the shared files (staging, expansion, md cache): leave them all in place.
        if (deleteBlocker(svc.db, doc.source_name, doc.id) !== null) {
          console.warn(`[Sourcebooks] Cleanup skipped for ${sanitizeLog(sourceName)}: a same-name import or extraction is in progress`);
        } else {
          filesRemoved = true;
          // Remove expansion files (both enabled and disabled variants)
          for (const p of [jsonPath, disabledPath]) {
            try { await fs.unlink(p); } catch { /* file may not exist */ }
          }
          try { await fs.unlink(stagingPath); } catch { /* file may not exist */ }
          // #359: catalog files startup Phase B moved aside (<name>.json.stray-<ms>); exact-name match, never loaded.
          try {
            const strayRe = /^(.+)\.json\.stray-\d+$/;
            for (const f of await fs.readdir(EXPANSIONS_DIR_RESOLVED)) {
              if (strayRe.exec(f)?.[1] === path.basename(sourceName)) {
                try { await fs.unlink(confinedPath(EXPANSIONS_DIR_RESOLVED, f)); } catch { /* gone or not confined */ }
              }
            }
          } catch { /* expansions dir unreadable */ }

          // #273: the three recovery companions of the name
          for (const p of companions) { try { await fs.unlink(p); } catch { /* absent */ } }
          // Clean up markdown cache file
          if (doc.md_cache_path) {
            const cp = path.resolve(CACHE_DIR_RESOLVED, doc.md_cache_path);  // nosemgrep: path-join-resolve-traversal -- relative DB path anchored to CACHE_DIR_RESOLVED; startsWith confinement check immediately below
            if (cp.startsWith(CACHE_DIR_RESOLVED + path.sep)) {
              try { await fs.unlink(cp); } catch { /* file may not exist */ }
            }
          }
        }
      }

      // Synchronous from the row DELETE to the reload (#250): no request can see a status written here before the reload
      // #359 (A4): one transaction with the row DELETE: when the files went and no row keeps the name, the name's
      // corrections go too. Disposable placeholders (failed duplicate uploads, editionSwap D.8) do not keep it: the next
      // fresh import deletes them and would otherwise inherit the deleted book's corrections (#359 security review).
      // Disable never reaches here; a sibling-remaining DELETE keeps them.
      const database = svc.db.getDatabase();
      let droppedSwap = false;
      database.transaction(() => {
        database.prepare('DELETE FROM documents WHERE id = ?').run(doc.id);
        // #430 (A3): its pending renames must never turn the .tmp set into finals of a deleted edition
        if (committedSwap) droppedSwap = dropCommittedJournalFor(database, doc.source_name, doc.id) !== undefined;
        if (!filesRemoved) return;
        const disposable = new Set(disposablePlaceholderIds(database, doc.source_name));
        const rows = database.prepare("SELECT id FROM documents WHERE scope = 'global' AND source_name = ?").all(doc.source_name) as Array<{ id: string }>;
        if (!rows.some(r => !disposable.has(r.id))) svc.correctionStore.deleteBySlug(doc.source_name);
        // #335 (C4): OCR rows of a sha no row or import keeps go in the DELETE transaction
        sweepOrphanOcr(database, pdfStoreFor(svc.db));
      })();
      // #430 (A4): the dropped row's .tmp set goes unless a same-name import is live (it may be writing its own set; an
      // extraction writes no .tmp companions). Synchronous re-check right before the unlink (#289: no await between).
      if (droppedSwap && SOURCE_NAME_REGEX.test(sourceName) && deleteBlocker(svc.db, doc.source_name, doc.id) !== 'import') {
        unlinkTmpCompanions(DIRS, sourceName);
      }
      // #332 (S5): answers whose content hash only this book's regions had go with it
      sweepOrphanAnswers(svc.db.getDatabase());
      try {
        sweepOrphanOcr(svc.db.getDatabase(), pdfStoreFor(svc.db));
      } catch {
        console.warn('[ocr] orphan sweep failed');
      }
      // #273 (appendix §G.1): the kept PDF goes when no row references its hash and no import retains it
      if (doc.pdf_source_hash) pdfStoreFor(svc.db).releaseIfUnreferenced(doc.pdf_source_hash);
      let survivorId: string | null = null;
      if (errorSiblingId) {
        svc.db.getDatabase().prepare(
          "UPDATE documents SET game_data_status = 'error' WHERE id = ? AND scope = 'global' AND game_data_status != 'extracting'"
        ).run(errorSiblingId);
      } else if (runCandidateId) {
        const cas = svc.db.getDatabase().prepare(
          "UPDATE documents SET game_data_status = 'extracting' WHERE id = ? AND scope = 'global' AND game_data_status != 'extracting'"
        ).run(runCandidateId);
        if (cas.changes === 1) survivorId = runCandidateId;
        else console.warn(`[Sourcebooks] Survivor re-extract for ${sanitizeLog(sourceName)} skipped: already extracting`);
      }
      try {
        void reloadAndSyncWithRetry(svc);
        res.status(204).send();
      } finally {
        // Started after the DELETE's own reload; if that reload throws, the run still starts so the survivor never stays
        // 'extracting' (startExtraction ends it in 'error' at worst)
        if (survivorId) void startExtraction(svc, survivorId, doc.source_name, stagingPath);
      }
    } finally {
      endDelete(doc.id, doc.source_name);
    }
  } catch (err) { next(err); }
});

// PATCH /api/sourcebooks/:id/enabled
router.patch('/:id/enabled',
  importAuthMiddleware,
  async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { id } = req.params;
    if (!isValidUUID(id)) throw new ValidationError('Invalid sourcebook ID format');
    const svc = (req as ServiceRequest).services;
    const { enabled } = req.body as { enabled: boolean };
    if (typeof enabled !== 'boolean') throw new ValidationError('enabled must be boolean');
    const doc = svc.db.getDatabase()
      .prepare("SELECT id, source_name, enabled, game_data_status, file_hash FROM documents WHERE id = ? AND scope = 'global'")
      .get(id) as { id: string; source_name: string; enabled: number; game_data_status: string; file_hash: string | null } | undefined;
    if (!doc) throw new NotFoundError('Sourcebook');
    const sourceName = path.basename(doc.source_name ?? '');
    if (!sourceName) throw new ValidationError('Sourcebook missing source_name');
    // #259: renaming the expansion file mid-extraction would race the extractor's checkpoint writes
    rejectIfExtracting(svc.db, doc.source_name);
    // #273 (plan §5.1, N12): enabling may start an extraction, so an ingesting name refuses
    if (isIngestingName(doc.source_name)) throw new ConflictError(SOURCEBOOK_IMPORT_IN_PROGRESS_ERROR);
    rejectIfDeleting(doc.id); // a rename in the gap between DELETE's two unlinks would resurrect the file
    rejectIfDeletingName(doc.source_name); // #289: the expansion file is shared by name, a sibling DELETE removes it too
    // #273 (security run-1): the guards above are checked once, before awaits; the ingest claim taken here in the same
    // synchronous block makes every DELETE / re-index / import of this name answer 409 until the request ends, or
    // until the extraction it starts ends (that path hands the claim to the extraction's finally).
    beginIngest(doc.id, doc.source_name);
    let claimHandedOff = false;
    try {
    const activePath = path.join(EXPANSIONS_DIR_RESOLVED, path.basename(sourceName) + '.json'); // nosemgrep: path-join-resolve-traversal
    const disabledPath = path.join(EXPANSIONS_DIR_RESOLVED, path.basename(sourceName) + '.json.disabled'); // nosemgrep: path-join-resolve-traversal

    // SEC: belt-and-suspenders confinement check
    if (!path.resolve(activePath).startsWith(EXPANSIONS_DIR_RESOLVED + path.sep)) { // nosemgrep: path-join-resolve-traversal
      throw new ValidationError('Path escapes allowed directory');
    }
    if (!path.resolve(disabledPath).startsWith(EXPANSIONS_DIR_RESOLVED + path.sep)) { // nosemgrep: path-join-resolve-traversal
      throw new ValidationError('Path escapes allowed directory');
    }

    // #273 (N12, §K): a 'pending' row whose staging text is its own (hash === file_hash) was never extracted (an
    // edition swap or import while disabled), so any <name>.json.disabled is a previous edition's data: it is
    // deleted, never renamed to active, and the row is extracted once.
    let ownPendingStaging = false;
    const stagingPath = path.join(STAGING_DIR_RESOLVED, path.basename(sourceName) + '.md'); // nosemgrep: path-join-resolve-traversal
    if (enabled && doc.game_data_status === 'pending' && doc.file_hash) {
      try {
        const buf = await fs.readFile(stagingPath);
        ownPendingStaging = markdownFileHash(new TextDecoder('utf-8', { fatal: true }).decode(buf)) === doc.file_hash;
      } catch { ownPendingStaging = false; }
    }

    // TOCTOU-safe rename: attempt directly, catch ENOENT and ignore.
    // This eliminates the existsSync-then-rename race window.
    if (enabled && ownPendingStaging) {
      try { await fs.unlink(disabledPath); }
      catch (e: unknown) { if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e; }
    } else if (enabled) {
      try { await fs.rename(disabledPath, activePath); }
      catch (e: unknown) { if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e; }
    } else {
      try { await fs.rename(activePath, disabledPath); }
      catch (e: unknown) { if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e; }
    }

    svc.db.getDatabase()
      .prepare('UPDATE documents SET enabled = ? WHERE id = ?').run(enabled ? 1 : 0, doc.id);
    let extractId: string | null = null;
    if (ownPendingStaging) {
      const cas = svc.db.getDatabase().prepare(
        "UPDATE documents SET game_data_status = 'staged' WHERE id = ? AND game_data_status = 'pending'"
      ).run(doc.id);
      if (cas.changes === 1) extractId = doc.id;
    }
    // #359 (decision 7): a disable whose resync fails is retried so the book's catalog chunks leave the index
    void (enabled ? reloadAndSync(svc) : reloadAndSyncWithRetry(svc));
    if (extractId) {
      claimHandedOff = true;
      void extractStaged(svc, extractId, doc.source_name, stagingPath).catch(() => {
        try {
          svc.db.getDatabase().prepare("UPDATE documents SET game_data_status = 'error' WHERE id = ? AND game_data_status IN ('staged', 'extracting')").run(extractId);
        } catch { /* logged below */ }
        console.error(`[Sourcebooks] Extraction after enable failed for ${sanitizeLog(sourceName)}`); // nosemgrep: console-log-express
      }).finally(() => { endIngest(doc.id); void scheduleRegionAssist(doc.id); });
    }
    res.json({ id: doc.id, enabled });
    } finally {
      if (!claimHandedOff) {
        endIngest(doc.id);
        void scheduleRegionAssist(doc.id);
      }
    }
  } catch (err) { next(err); }
});

export default router;
