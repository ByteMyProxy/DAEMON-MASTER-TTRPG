import { Router, Request, Response, NextFunction } from 'express';
import { createHash } from 'crypto';
import { importAuthMiddleware } from '../middleware/importAuth.js';
import { publicErrorMessage } from '../utils/publicError.js';
import multer from 'multer';
import rateLimit from 'express-rate-limit';
import path from 'path';
import { v4 as uuidv4 } from 'uuid';
import fs from 'fs/promises';
import { createReadStream } from 'fs';
import { ValidationError, NotFoundError, ConflictError, PayloadTooLargeError } from '../../shared/errors.js';
import type { ServiceRequest } from '../server.js';
import { createPdfConverter } from '../services/pdf/index.js';
import Ajv from 'ajv';
import { getDataDir } from '../utils/dataDir.js';
import { markdownFileHash } from '../services/markdown/MarkdownExtractor.js';

// Inline UUID regex to avoid circular import with server.ts
const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
function isValidUUID(value: string): boolean { return UUID_REGEX.test(value); }
import { SOURCE_NAME_REGEX, RESERVED_IMPORT_NAMES } from '../services/rag/VectorizationService.js';
import type { RAGDocument, GameDataStatus, SourcebookStageTimings, ExtractionMetadata } from '../../shared/types/rag.js';
import { isGameDataFinished } from '../../shared/types/rag.js';
import { redactCategoryErrors } from '../utils/expansionMetadata.js';
import { CATALOG_CATEGORIES, CATEGORY_ERROR, type CatalogCategory } from '../../shared/types/gamedata.js';
import { MAX_EXPANSION_FILE_BYTES } from '../../shared/data/expansionLimits.js';
import {
  rejectIfExtracting, rejectIfDeleting, beginDelete, endDelete, rejectIfDeletingName, rejectIfNameBusyForDelete,
  deleteBlocker, beginIngest, endIngest, isIngesting, isIngestingName, SOURCEBOOK_DELETING_ERROR,
  SOURCEBOOK_IMPORT_IN_PROGRESS_ERROR,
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
  },
  required: ['count', 'status'],
};
const validateExtractionMetadata = ajv.compile({
  type: 'object',
  properties: {
    weapons:   EXTRACTION_CATEGORY_SCHEMA,
    cyberware: EXTRACTION_CATEGORY_SCHEMA,
    gear:      EXTRACTION_CATEGORY_SCHEMA,
    armor:     EXTRACTION_CATEGORY_SCHEMA,
    fashion:   EXTRACTION_CATEGORY_SCHEMA,
    programs:  EXTRACTION_CATEGORY_SCHEMA,   // optional: absent in pre-v111 expansion files
    vehicles:  EXTRACTION_CATEGORY_SCHEMA,   // optional: absent in pre-v111 expansion files
    // #259: optional, absent in files extracted before the 4 new categories
    skills:               EXTRACTION_CATEGORY_SCHEMA,
    'critical-injuries':  EXTRACTION_CATEGORY_SCHEMA,
    ammunition:           EXTRACTION_CATEGORY_SCHEMA,
    'weapon-attachments': EXTRACTION_CATEGORY_SCHEMA,
    extracted_at:            { type: 'string' },
    expected_categories:     { type: 'array', items: { type: 'string' } },
    normalization_version:   { type: 'number' },
    normalization_warnings:  { type: 'array' },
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
});

/** Fixed text stored in documents.error_message when the game-data step fails (#258): no paths, no JSON snippets. */
const GAME_DATA_ERROR_MESSAGE = 'Game data extraction failed. See server logs for details.';
/** Fixed text stored in documents.error_message for a duplicate upload's orphan placeholder row. */
const DUPLICATE_IMPORT_MESSAGE = 'This sourcebook has already been imported.';
/** Fixed text stored in documents.error_message when background import processing fails: no paths, no raw error text. */
const IMPORT_ERROR_MESSAGE = 'Sourcebook processing failed. See server logs for details.';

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

      // ---- Early return: sourcebook already fully imported with same PDF ----
      // Hash the PDF and check BEFORE sending the 202 response.
      // If a document record exists with matching (source_name, pdf_source_hash),
      // the sourcebook is already imported. Return 200 synchronously.
      // This avoids both: (a) the ConflictError processUpload() would throw on
      // duplicate (source_name, file_hash), and (b) ERR_HTTP_HEADERS_SENT from
      // trying to send a second response after the 202.
      const fileExt = path.extname(req.file.originalname).toLowerCase();
      if (fileExt === '.pdf') {
        const pdfHash = await hashFile(req.file.path);
        const alreadyImported = svc.db.getDatabase().prepare(
          "SELECT id FROM documents WHERE source_name = ? AND scope = 'global' AND pdf_source_hash = ? LIMIT 1"
        ).get(source_name, pdfHash) as { id: string } | undefined;
        if (alreadyImported) {
          console.log(`[Sourcebooks] Already imported ${sanitizeLog(source_name)} with same PDF hash — skipping`); // nosemgrep: console-log-express
          await fs.unlink(req.file.path).catch(() => {});
          tempFilePath = undefined;
          res.status(200).json({
            message: 'Sourcebook already imported with identical PDF',
            id: alreadyImported.id,
            cached: true,
          });
          return;
        }
      }

      const sourcebookId = uuidv4();

      // Respond immediately with 202
      res.status(202).json({
        id: sourcebookId,
        source_name,
        rag: { status: 'processing' },
        game_data: { status: 'processing' }
      });

      // Fire-and-forget background processing
      // SEC: Outer catch updates document status to 'error' so status polling
      // reflects failure (prevents documents stuck in intermediate states)
      // SEC (#289 N-2): the row's own run (extraction included) is claimed until it settles, so a DELETE of this row 409s.
      beginIngest(sourcebookId, source_name);
      processSourcebook({
        svc,
        sourcebookId,
        sourceName: source_name,
        filePath: req.file.path,
        filename: req.file.originalname,
        fileSize: req.file.size,
        fileExt
      }).catch(err => {
        // #289: the row INSERT lost to a DELETE claim on this name. No row, staging, cache or vector write exists for
        // this id; the user re-imports after the DELETE.
        if (err instanceof ConflictError && err.message === SOURCEBOOK_DELETING_ERROR) {
          console.log(`[Sourcebooks] Import for ${sanitizeLog(source_name)} abandoned: the name is being deleted`); // nosemgrep: console-log-express
          return;
        }
        // SECURITY MEDIUM: Concurrent duplicate upload is benign. The error may be
        // either ConflictError (from processUpload) or SqliteError with code
        // SQLITE_CONSTRAINT_UNIQUE (from idx_documents_global_dedup when two
        // concurrent processSourcebook() calls both pass the SELECT at
        // MarkdownExtractor.ts:199-201 before either INSERT completes at
        // MarkdownExtractor.ts:234-244). Handle both gracefully.
        if (err instanceof ConflictError ||
            (err instanceof Error && 'code' in err && err.code === 'SQLITE_CONSTRAINT_UNIQUE')) {
          console.log(`[Sourcebooks] Duplicate upload detected for ${sanitizeLog(source_name)} — ignoring`); // nosemgrep: console-log-express
          // The placeholder row (file_hash IS NULL) was never adopted by an extractor; mark it failed
          // so the client does not show it as converting forever. Rows with a hash are untouched.
          try {
            svc.db.getDatabase().prepare(
              "UPDATE documents SET status = 'error', error_message = ? WHERE id = ? AND scope = 'global' AND file_hash IS NULL"
            ).run(DUPLICATE_IMPORT_MESSAGE, sourcebookId);
          } catch (dbErr) {
            console.error(`[Sourcebooks] Failed to mark duplicate placeholder for ${sanitizeLog(source_name)}:`, dbErr); // nosemgrep: console-log-express, unsafe-formatstring
          }
          return;
        }
        console.error(`[Sourcebooks] Background processing error for ${sanitizeLog(source_name)}:`, err); // nosemgrep: console-log-express, unsafe-formatstring
        // Update any document in intermediate state to 'error' for this source_name
        try {
          // SEC: error_message is returned by unauthenticated GET /api/sourcebooks and /:id/status; Node fs errors
          // can carry absolute paths. Persist fixed text only; the full error is logged above.
          svc.db.getDatabase().prepare(
            "UPDATE documents SET status = 'error', error_message = ? WHERE id = ? AND scope = 'global' AND status NOT IN ('ready', 'error')"
          ).run(publicErrorMessage(err, IMPORT_ERROR_MESSAGE), sourcebookId);
        } catch (dbErr) {
          console.error(`[Sourcebooks] Failed to update error status for ${sanitizeLog(source_name)}:`, dbErr); // nosemgrep: console-log-express, unsafe-formatstring
        }
      }).finally(() => endIngest(sourcebookId));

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

/** Stream-hash a file with SHA-256. Returns hex digest. */
async function hashFile(filePath: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const hash = createHash('sha256');
    const stream = createReadStream(filePath);
    stream.on('error', reject);
    stream.on('data', (chunk: string | Buffer) => hash.update(chunk));
    stream.on('end', () => resolve(hash.digest('hex')));
  });
}

async function processSourcebook(params: {
  svc: ServiceRequest['services'];
  sourcebookId: string;
  sourceName: string;
  filePath: string;
  filename: string;
  fileSize: number;
  fileExt: string;
}): Promise<void> {
  const { svc, sourcebookId, sourceName, filePath, filename, fileSize, fileExt } = params;

  const pipelineStart = Date.now();
  let pdfMs = 0;
  let markdownContent = '';
  let workingFilePath = filePath;
  let processUploadCompleted = false;
  let stagingPath = '';
  const pipelineState: {
    cachePath?: string;
    pdfHash?: string;
    imagePageAnalysis?: import('../services/pdf/ConversionResult.js').ImagePageMetadata[];
  } = {};

  // Step 1: Convert PDF to markdown (or read markdown directly).
  if (fileExt === '.pdf') {
    const pdfStart = Date.now();

    // Hash PDF for cache invalidation (also used for DB metadata below)
    const pdfHash = await hashFile(filePath);

    // ---- Cache-hit check: filesystem only ----
    // After document deletion, the DB row is gone but the cache file may remain.
    // No DB query needed — just check if the cache file exists on disk.
    const cachePath = path.join(CACHE_DIR_RESOLVED, path.basename(sourceName) + '.md');  // nosemgrep: path-join-resolve-traversal -- confinement check immediately below
    if (!path.resolve(cachePath).startsWith(CACHE_DIR_RESOLVED + path.sep)) {  // nosemgrep: path-join-resolve-traversal -- resolve() IS the traversal check; false positive
      throw new ValidationError('Invalid sourcebook path');
    }

    const MAX_CACHE_READ_BYTES = 500 * 1024 * 1024; // 500MB — matches MAX_EXTRACTED_TEXT_MB and DoclingHttpConverter MAX_MARKDOWN_BYTES (SEC: A05 defence-in-depth)
    let cacheHit = false;
    try {
      // SEC: Read directly and catch ENOENT — eliminates TOCTOU window that a separate fs.access() would create
      const cached = await fs.readFile(cachePath, 'utf-8');
      if (cached.length > MAX_CACHE_READ_BYTES) {
        console.warn(`[Sourcebooks] Cache file for ${sanitizeLog(sourceName)} exceeds size limit — re-converting`); // nosemgrep: console-log-express
      } else if (cached.includes('## Page {page_no}')) {
        console.warn(`[Sourcebooks] Cache file for ${sanitizeLog(sourceName)} contains stale page markers — re-converting`); // nosemgrep: console-log-express
      } else {
        markdownContent = cached;
        cacheHit = true;
        console.log(`[Sourcebooks] Cache hit for ${sanitizeLog(sourceName)} — skipping Docling`); // nosemgrep: console-log-express
      }
    } catch (err: unknown) {
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
      // Cache file missing on disk — fall through to convert
    }

    if (!cacheHit) {
      // Insert placeholder record so the status endpoint returns a row (not 404) while Docling
      // converts. 'uploaded' = conversion pending (a valid DocumentStatus; an out-of-type value
      // here made the UI show "Vectorization failed", #107). The outer catch flips it to 'error'
      // if Docling fails. file_hash is NULL until MarkdownExtractor completes (Phase 4).
      try {
        insertImportPlaceholder(svc.db, sourcebookId, sourceName, filename.replace(/\.pdf$/i, '.md'), fileSize);
      } catch (err) {
        // Step 1 runs outside the pipeline try below: remove the uploaded PDF here.
        await fs.unlink(filePath).catch(() => {});
        throw err;
      }

      const converter = await createPdfConverter();
      const conversionResult = await converter.convert(filePath);
      markdownContent = conversionResult.markdown;
      pipelineState.imagePageAnalysis = conversionResult.imagePageAnalysis;

      // Persist markdown cache — atomic write via temp file
      await fs.mkdir(CACHE_DIR_RESOLVED, { recursive: true });
      const tmpPath = cachePath + '.tmp';
      await fs.writeFile(tmpPath, markdownContent, 'utf-8');
      await fs.rename(tmpPath, cachePath);
    }

    // Store cache path + pdf hash for DB update after document record is created
    pipelineState.cachePath = cachePath;
    pipelineState.pdfHash = pdfHash;

    pdfMs = Date.now() - pdfStart;

    // Write converted markdown to temp file for MarkdownExtractor
    const mdTempPath = filePath.replace(/\.pdf$/i, '.md');
    await fs.writeFile(mdTempPath, markdownContent, 'utf-8');
    await fs.unlink(filePath).catch(() => {});  // clean up original PDF temp

    workingFilePath = mdTempPath;
  } else {
    markdownContent = await fs.readFile(filePath, 'utf-8');
  }

  try {
    // Step 2: RAG pipeline — MarkdownExtractor → VectorizationService
    const chunkStart = Date.now();
    const stat = await fs.stat(workingFilePath);
    const result = await svc.markdownExtractor.processUpload(
      'global',
      null,
      sourceName,
      workingFilePath,
      filename.replace(/\.pdf$/i, '.md'),
      stat.size,
      sourcebookId
    );
    const chunkMs = Date.now() - chunkStart;
    // MarkdownExtractor.processUpload deletes workingFilePath on both success and error paths
    processUploadCompleted = true;

    // Persist pipeline start time now that the document record exists
    svc.db.getDatabase().prepare(
      'UPDATE documents SET processing_started_at = ? WHERE id = ?'
    ).run(new Date(pipelineStart).toISOString(), result.document.id);

    // Persist cache metadata to DB after document record is created.
    // SEC: Store relative path (relative to CACHE_DIR_RESOLVED) to avoid exposing internal filesystem paths in the DB.
    if (pipelineState.cachePath && pipelineState.pdfHash) {
      const relativeCachePath = path.relative(CACHE_DIR_RESOLVED, pipelineState.cachePath);
      svc.db.getDatabase().prepare(
        'UPDATE documents SET md_cache_path = ?, pdf_source_hash = ? WHERE id = ?'
      ).run(relativeCachePath, pipelineState.pdfHash, result.document.id);
    }

    // Persist image page metadata for #50 (map ingestion).
    // Only populated when DoclingHttpConverter was used (cache-miss path only).
    // On cache-hit, imagePageAnalysis stays undefined — metadata was persisted on original import.
    if (pipelineState.imagePageAnalysis?.length) {
      const insertImagePage = svc.db.getDatabase().prepare(`
        INSERT OR REPLACE INTO document_image_pages
          (id, document_id, page_no, picture_area_ratio, is_image_dominant,
           classifier_label, bbox_l, bbox_t, bbox_r, bbox_b, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `);
      const insertMany = svc.db.getDatabase().transaction(
        (pages: typeof pipelineState.imagePageAnalysis) => {
          for (const p of pages!) {
            // A5: Guard bbox values against non-finite before DB storage (defence-in-depth)
            const bboxL = p.bbox?.l != null && Number.isFinite(p.bbox.l) ? p.bbox.l : null;
            const bboxT = p.bbox?.t != null && Number.isFinite(p.bbox.t) ? p.bbox.t : null;
            const bboxR = p.bbox?.r != null && Number.isFinite(p.bbox.r) ? p.bbox.r : null;
            const bboxB = p.bbox?.b != null && Number.isFinite(p.bbox.b) ? p.bbox.b : null;
            insertImagePage.run(
              uuidv4(),
              result.document.id,
              p.pageNo,
              p.pictureAreaRatio,
              p.isImageDominant ? 1 : 0,
              null,  // classifier_label: reserved for future map classification (issue #50)
              bboxL,
              bboxT,
              bboxR,
              bboxB,
              new Date().toISOString()
            );
          }
        }
      );
      insertMany(pipelineState.imagePageAnalysis);
      console.log(
        `[Sourcebooks] Persisted ${pipelineState.imagePageAnalysis.length} image page records for ${sanitizeLog(sourceName)}`
      ); // nosemgrep: console-log-express
    }

    const vecStart = Date.now();
    await svc.vectorService.vectorizeDocument(
      { scope: 'global', sourceName },
      result.document.id,
      result.chunks,
      filename
    );
    const vecMs = Date.now() - vecStart;

    console.log(`[Sourcebooks] RAG pipeline complete for ${sanitizeLog(sourceName)}: ${result.chunks.length} chunks`);

    // Step 3: GameData pipeline — independent of RAG; partial success is valid.
    // RAG and GameData are tracked via separate status fields (status + game_data_status).
    // A GameData failure here does NOT rethrow — the document stays at status='ready'
    // with game_data_status='error', and the caller can see which pipeline failed.
    let gameDataMs = 0;
    const gameDataStart = Date.now();
    try {
      await fs.mkdir(STAGING_DIR, { recursive: true });
      // SEC: sourceName validated by SOURCE_NAME_REGEX ([a-z0-9-]{1,45}). path.basename() +
      // path confinement check add defense-in-depth against traversal (A03 mitigation).
      const safeBaseName = path.basename(sourceName) + '.md';
      stagingPath = path.join(STAGING_DIR_RESOLVED, safeBaseName); // nosemgrep: path-join-resolve-traversal, express-path-join-resolve-traversal
      if (!path.resolve(stagingPath).startsWith(STAGING_DIR_RESOLVED + path.sep)) { // nosemgrep: path-join-resolve-traversal, express-path-join-resolve-traversal
        throw new Error(`[Sourcebooks] Staging path escapes staging directory`);
      }
      // SEC: a same-name row is extracting from staging/<name>.md; never overwrite it under that extractor. Synchronous,
      // no await before the write starts. The 409 text lands in the catch below (fixed text, game_data_status 'error').
      rejectIfExtracting(svc.db, sourceName);
      await fs.writeFile(stagingPath, markdownContent, 'utf-8'); // nosemgrep: express-fs-filename, fs-express
      // NOTE: staging file is intentionally retained — POST /:id/re-extract reads this path for subsequent re-extractions.

      // CONTRACT (Issue #74): game_data_status lifecycle:
      //   pending → staged (set here, signals GameDataExtractor that extraction is needed)
      //   staged → <extracted/complete> (set by #74 after extraction completes)
      svc.db.getDatabase().prepare(
        "UPDATE documents SET game_data_status = 'staged' WHERE id = ?"
      ).run(result.document.id);

      console.log(`[Sourcebooks] GameData staging complete for ${sanitizeLog(sourceName)} at ${stagingPath}`);

      // Step 3b: RAG category detection — non-fatal enrichment for extractor
      let expectedCategories: Set<string> | undefined;
      try {
        expectedCategories = await svc.ragSearch.detectExpectedCategories(
          result.document.id,
          sourceName,
        );
        console.log(
          `[Sourcebooks] RAG category detection for ${sanitizeLog(sourceName)}: ` +
          `[${[...expectedCategories].join(', ')}]`
        );
      } catch (err) {
        console.warn(
          `[Sourcebooks] RAG category detection failed (non-fatal):`,
          err instanceof Error ? err.message.slice(0, 200) : String(err).slice(0, 200)
        );
      }

      // Step 4: Trigger automatic game data extraction. Re-check synchronously: extract() claims 'extracting' at entry
      // with no await before it, so two extractors never write one <name>.json.
      rejectIfExtracting(svc.db, sourceName);
      await svc.gameDataExtractor.extract(result.document.id, stagingPath, undefined, expectedCategories);
      svc.gameDataService.reloadGameData();
      svc.vectorService.syncGameData().catch(err =>
        console.warn('[Sourcebooks] Game data sync failed (non-fatal):', err instanceof Error ? err.message : String(err))
      );

    } catch (gameDataErr) {
      // SEC: error_message is returned by unauthenticated GET /api/sourcebooks, /:id/status and /api/rag/documents.
      // Never persist raw error text (file paths, JSON snippets); the full error is logged below.
      // GameData failure after RAG success — update game_data_status independently.
      // RAG data is still in ChromaDB; partial success is valid per issue #56 design.
      try {
        svc.db.getDatabase().prepare(
          "UPDATE documents SET game_data_status = 'error', error_message = ? WHERE id = ?"
        ).run(publicErrorMessage(gameDataErr, GAME_DATA_ERROR_MESSAGE), result.document.id);
      } catch (dbErr) {
        console.error(`[Sourcebooks] Failed to update game_data_status=error for ${sanitizeLog(sourceName)}:`, dbErr); // nosemgrep: console-log-express, unsafe-formatstring
      }
      // SEC: Warn operators that staging file may contain sensitive content (A05 data retention)
      if (stagingPath) {
        console.warn(`[Sourcebooks] Staging file retained after GameData error: ${stagingPath}. May contain sensitive content. Will be overwritten on next import of ${sanitizeLog(sourceName)}.`);
      }
      console.error(`[Sourcebooks] GameData pipeline failed for ${sanitizeLog(sourceName)} (RAG succeeded):`, gameDataErr); // nosemgrep: console-log-express, unsafe-formatstring
      // Do NOT rethrow — RAG pipeline succeeded; document is usable for search
    }
    gameDataMs = Date.now() - gameDataStart;

    // Persist per-stage timings — available immediately via the status endpoint
    const totalMs = Date.now() - pipelineStart;
    svc.db.getDatabase().prepare(
      'UPDATE documents SET stage_timings_json = ? WHERE id = ?'
    ).run(JSON.stringify({
      pdf_conversion_ms: pdfMs,
      chunking_ms: chunkMs,
      vectorization_ms: vecMs,
      game_data_ms: gameDataMs,
      total_ms: totalMs,
    }), result.document.id);
    console.log(`[Sourcebooks] Pipeline timings for ${sanitizeLog(sourceName)}: pdf=${pdfMs}ms chunk=${chunkMs}ms vec=${vecMs}ms gameData=${gameDataMs}ms total=${totalMs}ms`);

  } catch (err) {
    // RAG pipeline failure (GameData errors are caught above and do not propagate here).
    // Only clean up workingFilePath if processUpload hasn't consumed it yet.
    // MarkdownExtractor.processUpload deletes its input file on both success and error paths.
    if (!processUploadCompleted) {
      await fs.unlink(workingFilePath).catch(() => {});
    }
    throw err;
  }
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
    // Core items (no source field) and example templates (#258) always pass through.
    const enabledRows = svc.db.getDatabase().prepare(
      "SELECT source_name FROM documents WHERE scope = 'global' AND enabled = 1 AND source_name IS NOT NULL LIMIT 200"
    ).all() as { source_name: string }[];
    const enabledSources = new Set(enabledRows.map(r => r.source_name));
    const filtered = data.filter((item) => {
      const src = (item as Record<string, unknown>).source;
      return src === undefined || src === 'template' || enabledSources.has(src as string);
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
                extractionMetadata = redactCategoryErrors(parsed.extraction_metadata as ExtractionMetadata);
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

// GET /api/sourcebooks
router.get('/', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const svc = (req as ServiceRequest).services;
    // SEC: Enumerate specific columns to avoid exposing internal fields (file_hash, campaign_id, etc.)
    const documents = svc.db.getDatabase().prepare(
      "SELECT id, source_name, status, game_data_status, enabled, error_message, uploaded_at, extraction_categories_done, extraction_categories_total FROM documents WHERE scope = 'global' ORDER BY uploaded_at DESC LIMIT 200"
    ).all() as Pick<RAGDocument, 'id' | 'source_name' | 'status' | 'game_data_status' | 'enabled' | 'error_message' | 'uploaded_at' | 'extraction_categories_done' | 'extraction_categories_total'>[];
    res.json({ sourcebooks: documents });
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
          extractionMetadata = (meta && validateExtractionMetadata(meta))
            ? redactCategoryErrors(meta as ExtractionMetadata)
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
    await svc.gameDataExtractor.extract(id, stagingPath, targetCategories, expectedCategories, { maxItemsPerCategory });
    svc.gameDataService.reloadGameData();
    svc.vectorService.syncGameData().catch(err =>
      console.warn('[Sourcebooks] Game data sync failed (non-fatal):', err instanceof Error ? err.message : String(err))
    );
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
      svc.gameDataService.reloadGameData();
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
        "SELECT id, source_name, game_data_status FROM documents WHERE id = ? AND scope = 'global'"
      ).get(id) as Pick<RAGDocument, 'id' | 'source_name' | 'game_data_status'> | undefined;

      if (!doc) {
        throw new NotFoundError('Sourcebook');
      }

      rejectIfDeleting(doc.id);
      // SEC (#289): a DELETE of a same-name row is removing the shared files; and two extractors must never write
      // one <name>.json. All checks run before the CAS, with no await before it.
      rejectIfDeletingName(doc.source_name!);
      rejectIfExtracting(svc.db, doc.source_name!);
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

      // SEC (#289): re-vectorizing a row or name being deleted would re-create the dropped collection. No await between
      // these checks and the CAS below.
      rejectIfDeleting(doc.id);
      rejectIfDeletingName(doc.source_name);

      // Concurrency guard: only proceed if not already chunking or vectorizing
      const guard = svc.db.getDatabase().prepare(
        "UPDATE documents SET status = 'chunking' WHERE id = ? AND scope = 'global' AND status NOT IN ('chunking', 'vectorizing')"
      ).run(id);

      if (guard.changes === 0) {
        throw new ConflictError('Re-index already in progress');
      }

      res.status(202).json({ message: 'Re-index started', id });

      // SEC (#289 N-2): claim the row's own run until the IIFE settles, so a DELETE of this row 409s
      beginIngest(id, doc.source_name);
      // Fire-and-forget: manage status internally
      (async () => {
        try {
          const markdownText = await fs.readFile(cachePath, 'utf-8');

          // Remove stale ChromaDB vectors before inserting new chunk IDs
          const target = { scope: 'global' as const, sourceName: doc.source_name };
          await svc.vectorService.removeDocument(target, id);

          // Rechunk from cached markdown (updates text_chunks table + sets status='chunking')
          const chunks = await svc.markdownExtractor.reindexFromMarkdown(id, markdownText);

          // Re-embed into ChromaDB (sets status='vectorizing' → 'ready')
          await svc.vectorService.vectorizeDocument(target, id, chunks, doc.filename);

          console.log(`[Sourcebooks] Re-index complete for ${sanitizeLog(doc.source_name)}: ${chunks.length} chunks`);
        } catch (err) {
          const sanitizedMessage = publicErrorMessage(err, 'Re-index failed. See server logs for details.');
          svc.db.getDatabase().prepare(
            "UPDATE documents SET status = 'error', error_message = ? WHERE id = ?"
          ).run(sanitizedMessage, id);
          console.error(`[Sourcebooks] Re-index error for ${sanitizeLog(doc.source_name)}:`, err); // nosemgrep: console-log-express, unsafe-formatstring
        } finally {
          endIngest(id);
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
      .prepare("SELECT id, source_name, md_cache_path, file_hash FROM documents WHERE id = ? AND scope = 'global'")
      .get(id) as { id: string; source_name: string; md_cache_path: string | null; file_hash?: string | null } | undefined;
    if (!doc) throw new NotFoundError('Sourcebook');
    const sourceName = path.basename(doc.source_name ?? '');
    if (!sourceName) throw new ValidationError('Sourcebook missing source_name');
    // SEC (#259, #289): a running extraction would re-create <slug>.json after the unlink below (orphaned rows the UI
    // cannot remove), and a same-name import/re-index (or this row's own live ingest run) would write into the shared
    // files and collection. One query, then the claim by id and name.
    rejectIfNameBusyForDelete(svc.db, doc.source_name, doc.id);
    // No await between the guard and the claim, so a re-extract, import or sibling DELETE cannot interleave
    beginDelete(doc.id, doc.source_name);
    try {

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
      if (sibling != null) {
        try {
          await svc.vectorService.removeDocument({ scope: 'global', sourceName }, doc.id);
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
          // Remove expansion files (both enabled and disabled variants)
          for (const p of [jsonPath, disabledPath]) {
            try { await fs.unlink(p); } catch { /* file may not exist */ }
          }
          try { await fs.unlink(stagingPath); } catch { /* file may not exist */ }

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
      svc.db.getDatabase().prepare('DELETE FROM documents WHERE id = ?').run(doc.id);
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
        svc.gameDataService.reloadGameData();
        svc.vectorService.syncGameData().catch(err =>
          console.warn('[Sourcebooks] Game data sync failed (non-fatal):', err instanceof Error ? err.message : String(err))
        );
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
      .prepare("SELECT id, source_name, enabled FROM documents WHERE id = ? AND scope = 'global'")
      .get(id) as { id: string; source_name: string; enabled: number } | undefined;
    if (!doc) throw new NotFoundError('Sourcebook');
    const sourceName = path.basename(doc.source_name ?? '');
    if (!sourceName) throw new ValidationError('Sourcebook missing source_name');
    // #259: renaming the expansion file mid-extraction would race the extractor's checkpoint writes
    rejectIfExtracting(svc.db, doc.source_name);
    rejectIfDeleting(doc.id); // a rename in the gap between DELETE's two unlinks would resurrect the file
    rejectIfDeletingName(doc.source_name); // #289: the expansion file is shared by name, a sibling DELETE removes it too
    const activePath = path.join(EXPANSIONS_DIR_RESOLVED, path.basename(sourceName) + '.json'); // nosemgrep: path-join-resolve-traversal
    const disabledPath = path.join(EXPANSIONS_DIR_RESOLVED, path.basename(sourceName) + '.json.disabled'); // nosemgrep: path-join-resolve-traversal

    // SEC: belt-and-suspenders confinement check
    if (!path.resolve(activePath).startsWith(EXPANSIONS_DIR_RESOLVED + path.sep)) { // nosemgrep: path-join-resolve-traversal
      throw new ValidationError('Path escapes allowed directory');
    }
    if (!path.resolve(disabledPath).startsWith(EXPANSIONS_DIR_RESOLVED + path.sep)) { // nosemgrep: path-join-resolve-traversal
      throw new ValidationError('Path escapes allowed directory');
    }

    // TOCTOU-safe rename: attempt directly, catch ENOENT and ignore.
    // This eliminates the existsSync-then-rename race window.
    if (enabled) {
      try { await fs.rename(disabledPath, activePath); }
      catch (e: unknown) { if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e; }
    } else {
      try { await fs.rename(activePath, disabledPath); }
      catch (e: unknown) { if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e; }
    }

    svc.db.getDatabase()
      .prepare('UPDATE documents SET enabled = ? WHERE id = ?').run(enabled ? 1 : 0, doc.id);
    svc.gameDataService.reloadGameData();
    svc.vectorService.syncGameData().catch(err =>
      console.warn('[Sourcebooks] Game data sync failed (non-fatal):', err instanceof Error ? err.message : String(err))
    );
    res.json({ id: doc.id, enabled });
  } catch (err) { next(err); }
});

export default router;
