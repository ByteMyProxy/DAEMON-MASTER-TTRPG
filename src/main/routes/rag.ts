import { Router, Request, Response, NextFunction } from 'express';
import multer from 'multer';

/** multer 2.x accepts `defParamCharset` (passed to busboy); @types/multer does not declare it yet. */
type MulterOptionsWithCharset = multer.Options & { defParamCharset?: string };
import rateLimit from 'express-rate-limit';
import path from 'path';
import { v4 as uuidv4 } from 'uuid';
import fs from 'fs/promises';
import { ValidationError, NotFoundError, PayloadTooLargeError, ConflictError } from '../../shared/errors.js';
import { getImportAuthFailure } from '../middleware/importAuth.js';
import { statSync } from 'fs';
import {
  INDEXING_SLOT_ROUTE_WAIT_MS, MAX_CAMPAIGN_CHUNK_BYTES, MAX_CAMPAIGN_MD_BYTES, MAX_INDEX_CHUNK_BYTES, MAX_INDEX_MD_BYTES,
  RAG_UPLOAD_BODY_TIMEOUT_MS,
} from '../services/recovery/caps.js';
import { campaignIndexSlot, indexingSlot, ragUploadGate } from '../utils/isolatedChild.js';
import type { ServiceRequest } from '../server.js';
import { isValidUUID } from '../server.js';
import { VALID_ENTITY_TYPES } from '../../shared/types/rag.js';
import type { EntityType, RAGDocument, DocumentScope } from '../../shared/types/rag.js';
import type { CollectionTarget } from '../services/rag/VectorizationService.js';
import { SOURCE_NAME_REGEX as SOURCE_NAME_ROUTE_REGEX, RESERVED_IMPORT_NAMES } from '../services/rag/VectorizationService.js';
import { sweepOrphanAnswers } from '../services/recovery/llmAssist/cache.js';
import { sweepOrphanOcr } from '../services/recovery/ocr/ocrStore.js';
import { projectFilename } from '../utils/projectFilename.js';
import {
  rejectIfDeleting, rejectIfDeletingName, beginIngest, endIngest, isIngestingName, rejectIfPdfEdition,
  SOURCEBOOK_IMPORT_IN_PROGRESS_ERROR, SOURCEBOOK_REINDEX_DISABLED_ERROR,
  beginDelete, endDelete, isDeleting, isIngesting, campaignIngestName, DOCUMENT_DELETING_ERROR, DOCUMENT_INGEST_IN_PROGRESS_ERROR,
} from '../utils/extractionGuard.js';

const uploadDir = process.env.UPLOAD_TEMP_DIR || './temp-uploads';

const storage = multer.diskStorage({
  destination: (_req, _file, cb) => {
    fs.mkdir(uploadDir, { recursive: true })
      .then(() => cb(null, uploadDir))
      .catch((err) => cb(err, uploadDir));
  },
  filename: (_req, file, cb) => {
    const uuid = uuidv4();
    const ext = path.extname(file.originalname).toLowerCase();
    const safeExt = ['.md', '.markdown'].includes(ext) ? ext : '.md';
    cb(null, `${uuid}${safeExt}`);
  }
});

/** #273 (O15, O21): one multer instance for both scopes at `MAX_INDEX_MD_BYTES` (32 MiB); `scope` is a multipart field
 *  parsed after the file, so the scope-specific `statSync` check below is the campaign limit (`MAX_CAMPAIGN_MD_BYTES`). */
export const RAG_UPLOAD_FILE_LIMIT = MAX_INDEX_MD_BYTES;
const upload = multer({
  storage,
  // Browsers send the multipart filename as raw UTF-8; multer's default (latin1) stored mojibake, which #255 now
  // shows as the book name and compares in the upload gate (epic #249 final review).
  defParamCharset: 'utf8',
  limits: {
    fileSize: RAG_UPLOAD_FILE_LIMIT,
    files: 1
  },
  fileFilter: (_req, file, cb) => {
    const ext = path.extname(file.originalname).toLowerCase();

    // Markdown: extension only (MIME inconsistent across platforms)
    if (ext === '.md' || ext === '.markdown') {
      cb(null, true);
    }
    else {
      cb(new ValidationError('Only Markdown files are accepted'));
    }
  }
} as MulterOptionsWithCharset);

const vectorizeRateLimit = rateLimit({
  windowMs: 60000,
  max: parseInt(process.env.RATE_LIMIT_VECTORIZE_MAX || '5', 10),
  message: { error: 'Vectorization rate limit exceeded. Try again later.' }
});

const uploadRateLimit = rateLimit({
  windowMs: 60000,
  max: parseInt(process.env.RATE_LIMIT_UPLOAD_MAX || '5', 10),
  message: { error: 'Upload rate limit exceeded. Try again later.' }
});

const searchRateLimit = rateLimit({
  windowMs: 60000,
  max: 60,
  message: { error: 'Search rate limit exceeded. Try again later.' }
});

const extractRateLimit = rateLimit({
  windowMs: 60000,
  max: 5,
  message: { error: 'Entity extraction rate limit exceeded. Try again later.' }
});

const router = Router();

export const INDEXING_BUSY_MESSAGE = 'Indexing is busy, try again later';
export const TOO_MANY_UPLOADS_MESSAGE = 'Too many uploads in progress, try again later';
export const MD_TOO_LARGE_MESSAGE = 'Markdown file too large to index';

type GatedRequest = Request & { ragUploadRelease?: () => void; ragUploadTimer?: NodeJS.Timeout | null };

/**
 * #273 (O23, O26, plan §5.10): the in-flight upload gate, mounted after `uploadRateLimit` and before `upload.single`.
 * With `ADMIN_TOKEN` set, a request whose Authorization header passes the import-token check takes the reserved admin
 * slot (else a free public one); every other request uses the public pool. A full pool answers 503 at once (multer
 * never runs). The slot is released exactly once on `finish`/`close`; the release also clears the body timer, which
 * destroys the request only while it is neither released nor answered.
 */
export function ragUploadGate_(req: Request, res: Response, next: NextFunction): void {
  const admin = process.env.ADMIN_TOKEN ? getImportAuthFailure(req) === null : false;
  const release = ragUploadGate.tryEnter({ admin });
  if (!release) {
    res.set('Retry-After', '60');
    res.status(503).json({ error: TOO_MANY_UPLOADS_MESSAGE });
    return;
  }
  const gated = req as GatedRequest;
  let released = false;
  const releaseOnce = (): void => {
    if (released) return;
    released = true;
    if (gated.ragUploadTimer) { clearTimeout(gated.ragUploadTimer); gated.ragUploadTimer = null; }
    release();
  };
  gated.ragUploadRelease = releaseOnce;
  gated.ragUploadTimer = setTimeout(() => {
    gated.ragUploadTimer = null;
    if (!released && !res.headersSent) req.destroy();
  }, RAG_UPLOAD_BODY_TIMEOUT_MS);
  res.once('finish', releaseOnce);
  res.once('close', releaseOnce);
  next();
}

function clearBodyTimer(req: Request): void {
  const gated = req as GatedRequest;
  if (gated.ragUploadTimer) { clearTimeout(gated.ragUploadTimer); gated.ragUploadTimer = null; }
}

function busy(res: Response): void {
  res.set('Retry-After', '60');
  res.status(503).json({ error: INDEXING_BUSY_MESSAGE });
}

// POST /api/rag/upload
// #273 pinned order (plan §5.1): uploadRateLimit -> gate -> multer -> timer cleared -> scope -> auth (global) ->
// validation -> file -> statSync cap -> slot -> guards + claim -> processUpload.
router.post('/upload',
  uploadRateLimit,
  ragUploadGate_,
  upload.single('document'),
  async (req: Request, res: Response, next: NextFunction) => {
    clearBodyTimer(req);
    try {
      const svc = (req as ServiceRequest).services;
      const rawScope = req.body.scope ?? 'campaign';

      if (rawScope !== 'campaign' && rawScope !== 'global') {
        throw new ValidationError('scope must be "campaign" or "global"');
      }
      const scope = rawScope as DocumentScope;

      let campaignId: string | null = null;
      let sourceName: string | null = null;

      if (scope === 'global') {
        // SEC (#265): global documents feed every campaign's RAG context, so they need the same gate as sourcebook
        // import. Checked here (not as route middleware) because `scope` is a multipart field, parsed by
        // upload.single() after the file is already on disk.
        // Known trade-off (#265 review L4): a pre-multer guard would not help, because unauthenticated campaign-scope uploads
        // are allowed by design and buffer the same up-to-limit file before any check; both are bounded by uploadRateLimit and
        // the temp file is unlinked on 401.
        const authFailure = getImportAuthFailure(req);
        if (authFailure) {
          if (req.file?.path) await fs.unlink(req.file.path).catch(() => {});
          res.status(401).json(authFailure);
          return;
        }
        const sn = req.body.source_name;
        if (!sn || typeof sn !== 'string') {
          throw new ValidationError('source_name required for global documents');
        }
        if (!SOURCE_NAME_ROUTE_REGEX.test(sn)) {
          throw new ValidationError('source_name must be lowercase alphanumeric with hyphens, max 45 chars');
        }
        if (RESERVED_IMPORT_NAMES.has(sn)) {
          throw new ValidationError('source_name cannot be a reserved word');
        }
        sourceName = sn;
      } else {
        const cid = req.body.campaign_id;
        if (!cid || typeof cid !== 'string') {
          throw new ValidationError('campaign_id required');
        }
        if (!isValidUUID(cid)) {
          throw new ValidationError('Invalid campaign_id format');
        }
        campaignId = cid;
      }

      if (!req.file) {
        throw new ValidationError('File required (Markdown)');
      }

      // #273 (O15, O17): the scope cap by statSync before any read; over -> 413, temp file unlinked, never read.
      const cap = scope === 'global' ? MAX_INDEX_MD_BYTES : MAX_CAMPAIGN_MD_BYTES;
      if (statSync(req.file.path).size > cap) throw new PayloadTooLargeError(MD_TOO_LARGE_MESSAGE);

      const filePath = req.file.path;
      const originalname = req.file.originalname;
      const fileSize = req.file.size;
      const documentId = uuidv4();
      const doProcess = async (): Promise<Awaited<ReturnType<typeof svc.markdownExtractor.processUpload>>> => {
        // SEC (#289, #273 §5.1): the guards and the claim run inside the slot, with no await before processUpload.
        let claimed = false;
        if (sourceName) {
          if (isIngestingName(sourceName)) throw new ConflictError(SOURCEBOOK_IMPORT_IN_PROGRESS_ERROR);
          rejectIfDeletingName(sourceName);
          // #438 item 6: never ingest markdown next to a PDF edition of the name (as /api/sourcebooks/import).
          rejectIfPdfEdition(svc.db, sourceName);
          beginIngest(documentId, sourceName);
        } else {
          // #395: a campaign upload claims its row id, so a campaign DELETE of the row refuses until it settles
          beginIngest(documentId, campaignIngestName(documentId));
        }
        claimed = true;
        try {
          return await svc.markdownExtractor.processUpload(scope, campaignId, sourceName, filePath, originalname, fileSize, documentId, { blockNonce: null });
        } finally {
          if (claimed) endIngest(documentId);
        }
      };
      let result: Awaited<ReturnType<typeof svc.markdownExtractor.processUpload>>;
      if (scope === 'global') {
        const run = await indexingSlot.run(doProcess, { waitMs: INDEXING_SLOT_ROUTE_WAIT_MS });
        if (run.status === 'timeout') {
          await fs.unlink(filePath).catch(() => {});
          busy(res);
          return;
        }
        result = run.value;
      } else {
        const run = campaignIndexSlot.tryRun(doProcess);
        if (!(run instanceof Promise)) {
          await fs.unlink(filePath).catch(() => {});
          busy(res);
          return;
        }
        result = (await run).value;
      }

      res.status(201).json({
        document: result.document,
        chunk_count: result.chunks.length
      });
    } catch (error) {
      // Clean up temp file on any error to prevent disk exhaustion; awaited so the file is gone before the answer (#373)
      if (req.file?.path) await fs.unlink(req.file.path).catch(() => {});
      next(error);
    }
  }
);

// POST /api/rag/documents/:id/vectorize
router.post('/documents/:id/vectorize',
  vectorizeRateLimit,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const svc = (req as ServiceRequest).services;
      const documentId = req.params.id;

      if (!isValidUUID(documentId)) {
        throw new ValidationError('Invalid document ID format');
      }

      const document = await svc.pdfExtractor.getDocument(documentId);
      if (!document) {
        throw new NotFoundError('Document');
      }

      let collectionTarget: CollectionTarget;
      if (document.scope === 'global') {
        // SEC (#265): same gate as global upload
        const authFailure = getImportAuthFailure(req);
        if (authFailure) {
          res.status(401).json(authFailure);
          return;
        }
        if (!document.source_name) {
          throw new ValidationError('Document missing source_name for global scope');
        }
        collectionTarget = { scope: 'global', sourceName: document.source_name };
      } else {
        if (!document.campaign_id) {
          throw new ValidationError('Document missing campaign_id for campaign scope');
        }
        collectionTarget = { scope: 'campaign', campaignId: document.campaign_id };
      }

      // #273 (O15, O17, O18, architect fixes 2 and 6): acquire before getChunks; re-read the row after the acquire
      // (404 if gone); check the stored chunk bytes against ceil(scope cap x 1024/874), never file_size_bytes.
      const isGlobal = document.scope === 'global';
      const chunkCap = isGlobal ? MAX_INDEX_CHUNK_BYTES : MAX_CAMPAIGN_CHUNK_BYTES;
      const doVectorize = async (): Promise<number> => {
        const current = await svc.pdfExtractor.getDocument(documentId);
        if (!current) throw new NotFoundError('Document');
        const bytes = (svc.db.getDatabase().prepare(
          'SELECT COALESCE(SUM(length(CAST(content AS BLOB))), 0) AS bytes FROM text_chunks WHERE document_id = ?'
        ).get(documentId) as { bytes?: number } | undefined)?.bytes ?? 0;
        if (bytes > chunkCap) throw new PayloadTooLargeError(MD_TOO_LARGE_MESSAGE);
        const chunks = await svc.pdfExtractor.getChunks(documentId);
        // SEC (#289 N-1/N-2): no await from here to vectorizeDocument's synchronous status claim
        // #395: the row is re-read for both scopes, so a DELETE that finished during getDocument/getChunks answers 404
        // here instead of having its vectors re-added
        const live = svc.db.getDatabase().prepare('SELECT enabled FROM documents WHERE id = ?').get(documentId) as { enabled: number } | undefined;
        if (!live) throw new NotFoundError('Document');
        let claimed = false;
        if (isGlobal) {
          // #438 item 7: a disabled book stays offline here too (this path runs the same LLM chunk classification as
          // re-index); `enabled` is read now, synchronously with the claim below.
          if (live.enabled === 0) throw new ConflictError(SOURCEBOOK_REINDEX_DISABLED_ERROR);
          if (isIngestingName(current.source_name!)) throw new ConflictError(SOURCEBOOK_IMPORT_IN_PROGRESS_ERROR);
          rejectIfDeleting(current.id);
          rejectIfDeletingName(current.source_name!);
          beginIngest(current.id, current.source_name!);
        } else {
          // #395: a campaign DELETE in flight holds the row id; otherwise claim it so that DELETE refuses until this settles
          if (isDeleting(current.id)) throw new ConflictError(DOCUMENT_DELETING_ERROR);
          beginIngest(current.id, campaignIngestName(current.id));
        }
        claimed = true;
        try {
          await svc.vectorService.vectorizeDocument(
            collectionTarget,
            documentId,
            chunks,
            current.filename,
            // a manual vectorize of a searchable ('ready') row keeps it 'ready' when ChromaDB is down (503)
            { restoreStatusIfUnavailable: true }
          );
        } finally {
          if (claimed) endIngest(current.id);
        }
        return chunks.length;
      };
      let vectorized: number;
      if (isGlobal) {
        const run = await indexingSlot.run(doVectorize, { waitMs: INDEXING_SLOT_ROUTE_WAIT_MS });
        if (run.status === 'timeout') { busy(res); return; }
        vectorized = run.value;
      } else {
        const run = campaignIndexSlot.tryRun(doVectorize);
        if (!(run instanceof Promise)) { busy(res); return; }
        vectorized = (await run).value;
      }

      res.json({
        vectorized_chunks: vectorized,
        status: 'ready'
      });
    } catch (error) {
      next(error);
    }
  }
);

/**
 * #255 (INFO-rag): the HTTP shape of a documents row: never `file_hash`, `filename` only through `projectFilename`.
 * Applied at the response, so internal `getDocument`/`listDocuments` callers keep the full row.
 */
function publicDocument(doc: Omit<RAGDocument, 'file_hash'> & { file_hash?: unknown }): Omit<RAGDocument, 'file_hash' | 'filename'> & { filename: string | null } {
  const { file_hash: _fileHash, ...rest } = doc;
  return { ...rest, filename: projectFilename(rest.filename) };
}

// GET /api/rag/documents?campaign_id=xxx  OR  ?scope=global
router.get('/documents', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const svc = (req as ServiceRequest).services;
    const scopeParam = req.query.scope as string | undefined;

    if (scopeParam === 'global') {
      const documents = svc.db.getDatabase().prepare(
        "SELECT id, scope, campaign_id, source_name, filename, page_count, file_size_bytes, uploaded_at, status, game_data_status, error_message, enabled, source_type, processing_started_at, stage_timings_json, extraction_categories_done, extraction_categories_total FROM documents WHERE scope = 'global' ORDER BY uploaded_at DESC LIMIT 200"
      ).all() as Omit<RAGDocument, 'file_hash'>[];
      res.json({ documents: documents.map(publicDocument) });
      return;
    }

    const campaignId = req.query.campaign_id as string;
    if (!campaignId) {
      throw new ValidationError('campaign_id required');
    }
    if (!isValidUUID(campaignId)) {
      throw new ValidationError('Invalid campaign_id format');
    }

    const documents = await svc.pdfExtractor.listDocuments(campaignId);
    res.json({ documents: documents.map(publicDocument) });
  } catch (error) {
    next(error);
  }
});

// GET /api/rag/documents/:id
router.get('/documents/:id', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const svc = (req as ServiceRequest).services;
    const documentId = req.params.id;

    if (!isValidUUID(documentId)) {
      throw new ValidationError('Invalid document ID format');
    }

    const document = await svc.pdfExtractor.getDocument(documentId);
    if (!document) {
      throw new NotFoundError('Document');
    }

    res.json({ document: publicDocument(document) });
  } catch (error) {
    next(error);
  }
});

/** #366: fixed 409 text for a global (sourcebook) row on DELETE /api/rag/documents/:id. */
export const RAG_GLOBAL_DELETE_ERROR = 'Sourcebooks are deleted from the Sourcebooks library.';

// DELETE /api/rag/documents/:id
router.delete('/documents/:id', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const svc = (req as ServiceRequest).services;
    const documentId = req.params.id;

    if (!isValidUUID(documentId)) {
      throw new ValidationError('Invalid document ID format');
    }

    const document = await svc.pdfExtractor.getDocument(documentId);
    if (!document) {
      throw new NotFoundError('Document');
    }

    if (document.scope === 'global') {
      // SEC (#265): same gate as global upload
      const authFailure = getImportAuthFailure(req);
      if (authFailure) {
        res.status(401).json(authFailure);
        return;
      }
      // #366: a global row is a sourcebook; only DELETE /api/sourcebooks/:id removes it together with its expansion
      // files, corrections, kept PDF and catalog. Refused here, before any claim or write.
      throw new ConflictError(RAG_GLOBAL_DELETE_ERROR);
    }
    if (!document.campaign_id) {
      throw new ValidationError('Document missing campaign_id for campaign scope');
    }
    const deleteTarget: CollectionTarget = { scope: 'campaign', campaignId: document.campaign_id };

    // #395: synchronous after the last await: refuse while the row's own upload/vectorize runs, else claim the delete
    // (a campaign vectorize refuses while it is held)
    if (isIngesting(documentId)) throw new ConflictError(DOCUMENT_INGEST_IN_PROGRESS_ERROR);
    if (isDeleting(documentId)) throw new ConflictError(DOCUMENT_DELETING_ERROR);
    beginDelete(documentId, campaignIngestName(documentId));
    try {
      await svc.vectorService.removeDocument(deleteTarget, documentId);

      // Type-aware deletion: PDFs have disk files, markdown documents don't
      if (document.source_type === 'pdf') {
        await svc.pdfExtractor.deleteDocument(documentId);
      } else {
        // Markdown documents: delete DB record only (no disk file to clean up)
        svc.db.getDatabase().prepare(
          'DELETE FROM documents WHERE id = ?'
        ).run(documentId);
      }
      // #332 (S5): both branches removed the row (and its regions, ON DELETE CASCADE); orphaned answers go with it
      sweepOrphanAnswers(svc.db.getDatabase());
      // #335 (C4): campaign rows carry no kept PDF; no claim source here, so every sha counts as claimed (orphan results only)
      try {
        sweepOrphanOcr(svc.db.getDatabase(), {});
      } catch {
        console.warn('[ocr] orphan sweep failed');
      }
    } finally {
      endDelete(documentId, campaignIngestName(documentId));
    }

    res.status(204).send();
  } catch (error) {
    next(error);
  }
});

// POST /api/rag/search
// campaign_id is optional here: omit to search global docs only.
// Note: /entities/search still requires campaign_id (different behavior by design).
router.post('/search',
  searchRateLimit,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const svc = (req as ServiceRequest).services;
      const { query, campaign_id, max_results, mmr_lambda } = req.body;

      if (!query || typeof query !== 'string') {
        throw new ValidationError('query required');
      }
      if (query.length > 1000) {
        throw new ValidationError('query must be <= 1000 characters');
      }
      if (campaign_id !== undefined && campaign_id !== null) {
        if (typeof campaign_id !== 'string' || !isValidUUID(campaign_id)) {
          throw new ValidationError('Invalid campaign_id format');
        }
      }

      const safeMaxResults = typeof max_results === 'number' && Number.isFinite(max_results)
        ? Math.min(Math.max(1, max_results), 20)
        : undefined;
      const safeMmrLambda = typeof mmr_lambda === 'number' && Number.isFinite(mmr_lambda)
        ? Math.min(Math.max(0, mmr_lambda), 1)
        : undefined;

      const results = await svc.ragSearch.search({
        query,
        campaign_id: campaign_id ?? undefined,
        max_results: safeMaxResults,
        mmr_lambda: safeMmrLambda,
      });

      res.json({ chunks: results.chunks });
    } catch (error) {
      next(error);
    }
  }
);

// POST /api/rag/search/unified - Unified vector + entity search
router.post('/search/unified',
  searchRateLimit,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const svc = (req as ServiceRequest).services;
      const { query, campaign_id, max_results, entity_types, document_filter, mmr_lambda } = req.body;

      if (!query || typeof query !== 'string') {
        throw new ValidationError('Search query required');
      }
      if (query.length > 1000) {
        throw new ValidationError('query must be <= 1000 characters');
      }
      if (campaign_id !== undefined && campaign_id !== null) {
        if (typeof campaign_id !== 'string' || !isValidUUID(campaign_id)) {
          throw new ValidationError('Invalid campaign_id format');
        }
      }
      if (document_filter && !isValidUUID(document_filter)) {
        throw new ValidationError('Invalid document ID format');
      }
      if (entity_types) {
        if (!Array.isArray(entity_types)) {
          throw new ValidationError('entity_types must be an array');
        }
        for (const et of entity_types) {
          if (typeof et !== 'string' || !VALID_ENTITY_TYPES.has(et as EntityType)) {
            throw new ValidationError('entity_type must be one of: npc, location, corporation, gear');
          }
        }
      }

      const safeMaxResults = typeof max_results === 'number' && Number.isFinite(max_results)
        ? Math.min(Math.max(1, max_results), 20)
        : undefined;
      const safeMmrLambda = typeof mmr_lambda === 'number' && Number.isFinite(mmr_lambda)
        ? Math.min(Math.max(0, mmr_lambda), 1)
        : undefined;

      const results = await svc.ragSearch.search({
        query,
        campaign_id: campaign_id ?? undefined,
        max_results: safeMaxResults,
        entity_types,
        document_filter,
        mmr_lambda: safeMmrLambda,
      });

      res.json(results);
    } catch (error) {
      next(error);
    }
  }
);

// POST /api/rag/context - GM context builder
router.post('/context',
  searchRateLimit,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const svc = (req as ServiceRequest).services;
      const { query, campaign_id, max_results, document_filter } = req.body;

      if (!query || typeof query !== 'string') {
        throw new ValidationError('Search query required');
      }
      if (query.length > 1000) {
        throw new ValidationError('query must be <= 1000 characters');
      }
      if (campaign_id !== undefined && campaign_id !== null) {
        if (typeof campaign_id !== 'string' || !isValidUUID(campaign_id)) {
          throw new ValidationError('Invalid campaign_id format');
        }
      }
      if (document_filter && !isValidUUID(document_filter)) {
        throw new ValidationError('Invalid document ID format');
      }

      const safeMaxResults = typeof max_results === 'number' && Number.isFinite(max_results)
        ? Math.min(Math.max(1, max_results), 20)
        : undefined;

      const context = await svc.ragSearch.getGMContext({
        query,
        campaign_id: campaign_id ?? undefined,
        max_results: safeMaxResults,
        document_filter,
      });

      res.json({ context });
    } catch (error) {
      next(error);
    }
  }
);

// GET /api/rag/health
router.get('/health', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const svc = (req as ServiceRequest).services;
    const health = await svc.vectorService.healthCheck();
    res.json(health);
  } catch (error) {
    next(error);
  }
});

// POST /api/rag/documents/:id/extract-entities
router.post('/documents/:id/extract-entities',
  extractRateLimit,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const svc = (req as ServiceRequest).services;
      const documentId = req.params.id;

      if (!isValidUUID(documentId)) {
        throw new ValidationError('Invalid document ID format');
      }

      // SEC (#265 S-LOW-1): entities from global documents reach every campaign's GM context; same gate as vectorize.
      const document = await svc.pdfExtractor.getDocument(documentId);
      if (!document) {
        throw new NotFoundError('Document'); // same 404 the extractor would raise
      }
      if (document.scope === 'global') {
        const authFailure = getImportAuthFailure(req);
        if (authFailure) {
          res.status(401).json(authFailure);
          return;
        }
      }

      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 5 * 60 * 1000);

      try {
        const entities = await svc.entityExtractor.extractFromDocument(documentId, controller.signal);
        res.json({ entities, count: entities.length });
      } catch (error: unknown) {
        if (error instanceof Error && error.name === 'AbortError') {
          res.status(504).json({ error: 'Entity extraction timed out' });
          return;
        }
        throw error;
      } finally {
        clearTimeout(timeout);
      }
    } catch (error) {
      next(error);
    }
  }
);

// GET /api/rag/entities?document_id=xxx
router.get('/entities', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const svc = (req as ServiceRequest).services;
    const documentId = req.query.document_id as string;

    if (!documentId) {
      throw new ValidationError('document_id required');
    }
    if (!isValidUUID(documentId)) {
      throw new ValidationError('Invalid document ID format');
    }

    const rows = svc.db.getDatabase().prepare(
      'SELECT * FROM entities WHERE document_id = ? ORDER BY name'
    ).all(documentId) as Array<Record<string, unknown>>;

    const entities = rows.map(row => ({
      ...row,
      properties: (() => {
        try { return JSON.parse(row.properties as string); }
        catch { return {}; }
      })()
    }));

    res.json({ entities });
  } catch (error) {
    next(error);
  }
});

// GET /api/rag/entities/search - Entity search by name/type across campaign documents
router.get('/entities/search',
  searchRateLimit,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const svc = (req as ServiceRequest).services;
      const campaignId = req.query.campaign_id as string;
      const q = req.query.q as string;
      const entityType = req.query.entity_type as string | undefined;

      if (!campaignId || typeof campaignId !== 'string') {
        throw new ValidationError('campaign_id required');
      }
      if (!isValidUUID(campaignId)) {
        throw new ValidationError('Invalid campaign_id format');
      }
      if (!q || typeof q !== 'string') {
        throw new ValidationError('Search query required');
      }
      if (q.length > 1000) {
        throw new ValidationError('query must be <= 1000 characters');
      }

      if (entityType) {
        if (!VALID_ENTITY_TYPES.has(entityType as EntityType)) {
          throw new ValidationError('entity_type must be one of: npc, location, corporation, gear');
        }
      }

      const results = await svc.ragSearch.search({
        query: q,
        campaign_id: campaignId,
        entity_types: entityType ? [entityType as EntityType] : undefined,
      });

      res.json({ entities: results.entities });
    } catch (error) {
      next(error);
    }
  }
);

// GET /api/rag/entities/:id
router.get('/entities/:id', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const svc = (req as ServiceRequest).services;
    const entityId = req.params.id;

    if (!isValidUUID(entityId)) {
      throw new ValidationError('Invalid entity ID format');
    }

    const row = svc.db.getDatabase().prepare(
      'SELECT * FROM entities WHERE id = ?'
    ).get(entityId) as Record<string, unknown> | undefined;

    if (!row) {
      throw new NotFoundError('Entity');
    }

    const entity = {
      ...row,
      properties: (() => {
        try { return JSON.parse(row.properties as string); }
        catch { return {}; }
      })()
    };

    res.json({ entity });
  } catch (error) {
    next(error);
  }
});

// DELETE /api/rag/entities/:id
router.delete('/entities/:id', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const svc = (req as ServiceRequest).services;
    const entityId = req.params.id;

    if (!isValidUUID(entityId)) {
      throw new ValidationError('Invalid entity ID format');
    }

    const row = svc.db.getDatabase().prepare(
      'SELECT e.id, d.scope FROM entities e LEFT JOIN documents d ON d.id = e.document_id WHERE e.id = ?'
    ).get(entityId) as { id: string; scope: string | null } | undefined;

    if (!row) {
      throw new NotFoundError('Entity');
    }

    // SEC (#265 S-LOW-1): fail closed. entities.document_id is NOT NULL with ON DELETE CASCADE, so scope is never
    // null in practice; anything that is not a campaign document needs the token.
    if (row.scope !== 'campaign') {
      const authFailure = getImportAuthFailure(req);
      if (authFailure) {
        res.status(401).json(authFailure);
        return;
      }
    }

    svc.db.getDatabase().prepare('DELETE FROM entities WHERE id = ?').run(entityId);

    res.status(204).send();
  } catch (error) {
    next(error);
  }
});

export default router;
