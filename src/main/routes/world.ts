// #25: the read-only world API. Search makes no model call (`mapRetrieve`). Every error text is fixed.
//   GET /api/world/entities?type=&document_id=&offset=   GET /api/world/entities/:id
//   GET /api/world/search?q=&type=&document_id=          GET /api/world/names
import { Router, type NextFunction, type Request, type Response } from 'express';
import rateLimit from 'express-rate-limit';
import type { ServiceRequest } from '../server.js';
import { NotFoundError, ValidationError } from '../../shared/errors.js';
import { isValidUUID } from '../../shared/utils/uuid.js';
import { isWorldType, type WorldListResponse, type WorldSearchResponse } from '../../shared/world/entries.js';
import {
  listWorldEntries, listWorldNames, readPassages, readWorldEntry, searchWorldEntries, type WorldFilter,
} from '../services/world/worldQueries.js';

const BAD = 'Invalid world request';
const MAX_QUERY = 200;

const searchLimit = rateLimit({
  windowMs: 60_000,
  max: 60,
  message: { error: 'World search rate limit exceeded. Try again later.' },
});

/** One string per parameter (`?a=1&a=2` is an array); empty counts as absent. */
function param(req: Request, name: string): string | undefined {
  const v = req.query[name];
  if (v === undefined || v === '') return undefined;
  if (typeof v !== 'string') throw new ValidationError(BAD);
  return v;
}

function readFilter(req: Request): WorldFilter {
  const type = param(req, 'type');
  const documentId = param(req, 'document_id');
  if (type !== undefined && !isWorldType(type)) throw new ValidationError(BAD);
  if (documentId !== undefined && !isValidUUID(documentId)) throw new ValidationError(BAD);
  return { type, documentId };
}

const router = Router();

router.get('/entities', (req: Request, res: Response, next: NextFunction) => {
  try {
    const { db, worldReader } = (req as ServiceRequest).services;
    const offset = param(req, 'offset') ?? '0';
    if (!/^\d{1,6}$/.test(offset)) throw new ValidationError(BAD);
    const body: WorldListResponse = {
      ...listWorldEntries(db, readFilter(req), Number(offset)),
      reading: worldReader?.status() ?? { state: 'off', parts_left: 0 },
    };
    res.json(body);
  } catch (error) {
    next(error);
  }
});

router.get('/entities/:id', async (req: Request, res: Response, next: NextFunction) => {
  try {
    if (!isValidUUID(req.params.id)) throw new ValidationError(BAD);
    const entry = await readWorldEntry((req as ServiceRequest).services.db, req.params.id);
    if (!entry) throw new NotFoundError('Entry');
    res.json(entry);
  } catch (error) {
    next(error);
  }
});

router.get('/names', (req: Request, res: Response, next: NextFunction) => {
  try {
    res.json({ entities: listWorldNames((req as ServiceRequest).services.db) });
  } catch (error) {
    next(error);
  }
});

router.get('/search', searchLimit, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { db, ragSearch } = (req as ServiceRequest).services;
    const q = param(req, 'q')?.trim() ?? '';
    if (q === '' || q.length > MAX_QUERY) throw new ValidationError(BAD);
    const filter = readFilter(req);
    const hits = await ragSearch.mapRetrieve(q, 20, filter.documentId);
    const body: WorldSearchResponse = {
      entries: searchWorldEntries(db, q, filter),
      passages: readPassages(db, hits, q, filter.documentId),
    };
    res.json(body);
  } catch (error) {
    next(error);
  }
});

export default router;
