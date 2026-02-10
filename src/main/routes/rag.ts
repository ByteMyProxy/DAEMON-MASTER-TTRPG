import { Router, Request, Response, NextFunction } from 'express';
import multer from 'multer';
import rateLimit from 'express-rate-limit';
import path from 'path';
import { v4 as uuidv4 } from 'uuid';
import fs from 'fs/promises';
import { ValidationError, NotFoundError } from '../../shared/errors.js';
import type { ServiceRequest } from '../server.js';
import { isValidUUID } from '../server.js';

const uploadDir = process.env.UPLOAD_TEMP_DIR || './temp-uploads';

const storage = multer.diskStorage({
  destination: (_req, _file, cb) => {
    fs.mkdir(uploadDir, { recursive: true })
      .then(() => cb(null, uploadDir))
      .catch((err) => cb(err, uploadDir));
  },
  filename: (_req, _file, cb) => {
    const uuid = uuidv4();
    cb(null, `${uuid}.pdf`);
  }
});

const upload = multer({
  storage,
  limits: {
    fileSize: 50 * 1024 * 1024,
    files: 1
  },
  fileFilter: (_req, file, cb) => {
    if (file.mimetype === 'application/pdf') {
      cb(null, true);
    } else {
      cb(new ValidationError('Only PDF files are accepted'));
    }
  }
});

const vectorizeRateLimit = rateLimit({
  windowMs: 60000,
  max: 5,
  message: { error: 'Vectorization rate limit exceeded. Try again later.' }
});

const uploadRateLimit = rateLimit({
  windowMs: 60000,
  max: 5,
  message: { error: 'Upload rate limit exceeded. Try again later.' }
});

const searchRateLimit = rateLimit({
  windowMs: 60000,
  max: 60,
  message: { error: 'Search rate limit exceeded. Try again later.' }
});

const router = Router();

// POST /api/rag/upload
router.post('/upload',
  uploadRateLimit,
  upload.single('pdf'),
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const svc = (req as ServiceRequest).services;
      const campaignId = req.body.campaign_id;

      if (!campaignId || typeof campaignId !== 'string') {
        throw new ValidationError('campaign_id required');
      }
      if (!isValidUUID(campaignId)) {
        throw new ValidationError('Invalid campaign_id format');
      }
      if (!req.file) {
        throw new ValidationError('PDF file required');
      }

      const result = await svc.pdfExtractor.processUpload(
        campaignId,
        req.file.path,
        req.file.originalname,
        req.file.size
      );

      res.status(201).json({
        document: result.document,
        chunk_count: result.chunks.length
      });
    } catch (error) {
      // Clean up temp file on any error to prevent disk exhaustion
      if (req.file?.path) {
        fs.unlink(req.file.path).catch(() => {});
      }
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

      const chunks = await svc.pdfExtractor.getChunks(documentId);

      await svc.vectorService.vectorizeDocument(
        document.campaign_id,
        documentId,
        chunks,
        document.filename
      );

      res.json({
        vectorized_chunks: chunks.length,
        status: 'ready'
      });
    } catch (error) {
      next(error);
    }
  }
);

// GET /api/rag/documents?campaign_id=xxx
router.get('/documents', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const svc = (req as ServiceRequest).services;
    const campaignId = req.query.campaign_id as string;

    if (!campaignId) {
      throw new ValidationError('campaign_id required');
    }
    if (!isValidUUID(campaignId)) {
      throw new ValidationError('Invalid campaign_id format');
    }

    const documents = await svc.pdfExtractor.listDocuments(campaignId);
    res.json({ documents });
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

    res.json({ document });
  } catch (error) {
    next(error);
  }
});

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

    await svc.vectorService.removeDocument(document.campaign_id, documentId);
    await svc.pdfExtractor.deleteDocument(documentId);

    res.status(204).send();
  } catch (error) {
    next(error);
  }
});

// POST /api/rag/search
router.post('/search',
  searchRateLimit,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const svc = (req as ServiceRequest).services;
      const { query, campaign_id, max_results } = req.body;

      if (!query || typeof query !== 'string') {
        throw new ValidationError('query required');
      }
      if (query.length > 1000) {
        throw new ValidationError('query must be <= 1000 characters');
      }
      if (!campaign_id || typeof campaign_id !== 'string') {
        throw new ValidationError('campaign_id required');
      }
      if (!isValidUUID(campaign_id)) {
        throw new ValidationError('Invalid campaign_id format');
      }

      const safeMaxResults = typeof max_results === 'number' && Number.isFinite(max_results)
        ? max_results
        : 5;

      const results = await svc.vectorService.search(
        campaign_id,
        query,
        safeMaxResults
      );

      res.json({ chunks: results });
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

export default router;
