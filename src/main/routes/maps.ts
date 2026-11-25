// #50 (plan .omc/02_plans/resolved/issue-50.md Phase 3): the read-only maps API.
//   GET /api/maps?document_id=&q=&limit=          -> { maps: MapSummary[] }
//   GET /api/maps/:documentId/:regionId           -> MapDetail
//   GET /api/maps/:documentId/:regionId/image     -> the rendered PNG
// Only maps of enabled, ready books (assumption A8). Search (`q`) makes no LLM call (`ragSearch.mapRetrieve`) and has
// its own limiter; plain lists use the read limiter mounted in server.ts. Every error text is fixed.
import { Router, Request, Response, NextFunction } from 'express';
import rateLimit from 'express-rate-limit';
import type { ServiceRequest } from '../server.js';
import type { MapDetail, MapListResponse, MapMarker, MapSummary } from '../../shared/types/maps.js';
import { MAP_SUMMARY_COLUMNS, mapsForChunks } from '../services/maps/mapQueries.js';
import { mapPngPath } from '../services/maps/mapStore.js';
import path from 'path';
import { MAPS_DIR } from '../services/sourcebooks/importPipeline.js';
import { escapeLikePattern } from '../services/rag/RAGSearchService.js';
import { SHA256_RE } from '../services/recovery/types.js';
import { existsSync } from 'fs';

// Inline UUID regex to avoid circular import with server.ts (as routes/sourcebooks.ts)
const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
function isValidUUID(value: string): boolean { return UUID_REGEX.test(value); }
const REGION_ID_RE = /^[0-9a-f]{64}$/;
const LIMIT_RE = /^\d+$/;
const MAX_QUERY_CHARS = 200;
const DEFAULT_LIMIT = 50;
const MAX_LIMIT = 200;
/** Retrieval depth for `?q=` (the `mapRetrieve` clamp maximum). */
const SEARCH_K = 20;

const mapSearchRateLimit = rateLimit({
  windowMs: 60000,
  max: 60,
  message: { error: 'Map search rate limit exceeded. Try again later.' }
});

const router = Router();

function badRequest(res: Response): void {
  res.status(400).json({ error: 'Invalid map request' });
}

/** `?q=` requests (any shape, so array/object `q` are counted too) go through the search limiter; plain lists do not. */
function searchLimitIfQuery(req: Request, res: Response, next: NextFunction): void {
  if (req.query.q !== undefined) {
    mapSearchRateLimit(req, res, next);
    return;
  }
  next();
}

interface DetailRow extends MapSummary {
  labels_json: string;
  markers_json: string;
}

function parseStringArray(json: string): string[] {
  try {
    const v: unknown = JSON.parse(json);
    return Array.isArray(v) ? v.filter((s): s is string => typeof s === 'string') : [];
  } catch {
    return [];
  }
}

function parseMarkers(json: string): MapMarker[] {
  try {
    const v: unknown = JSON.parse(json);
    if (!Array.isArray(v)) return [];
    return v.filter((m): m is MapMarker =>
      !!m && typeof m === 'object' && typeof (m as MapMarker).label === 'string'
      && Number.isFinite((m as MapMarker).x) && Number.isFinite((m as MapMarker).y));
  } catch {
    return [];
  }
}

router.get('/', searchLimitIfQuery, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { q, document_id: documentId, limit: limitParam } = req.query;
    // Each present parameter must be a single string (`?q=a&q=b` and `?q[x]=1` parse to an array / object).
    if (q !== undefined && typeof q !== 'string') return badRequest(res);
    if (documentId !== undefined && typeof documentId !== 'string') return badRequest(res);
    if (limitParam !== undefined && typeof limitParam !== 'string') return badRequest(res);
    if (typeof q === 'string' && q.length > MAX_QUERY_CHARS) return badRequest(res);
    if (typeof documentId === 'string' && !isValidUUID(documentId)) return badRequest(res);
    let limit = DEFAULT_LIMIT;
    if (typeof limitParam === 'string') {
      if (!LIMIT_RE.test(limitParam)) return badRequest(res);
      limit = Number.parseInt(limitParam, 10);
      if (!(limit >= 1 && limit <= MAX_LIMIT)) return badRequest(res);
    }

    const { db, ragSearch } = (req as ServiceRequest).services;
    const sqlite = db.getDatabase();
    const docFilter = typeof documentId === 'string' ? 'AND m.document_id = ?' : '';
    const docParams = typeof documentId === 'string' ? [documentId] : [];
    const text = typeof q === 'string' ? q.trim() : '';

    if (!text) {
      const maps = sqlite.prepare(`
        SELECT ${MAP_SUMMARY_COLUMNS}
        FROM document_maps m JOIN documents d ON d.id = m.document_id
        WHERE d.status = 'ready' AND d.enabled = 1 ${docFilter}
        ORDER BY d.source_name, m.page, m.region_id
        LIMIT ?
      `).all(...docParams, limit) as MapSummary[];
      const body: MapListResponse = { maps };
      return res.json(body);
    }

    const found: MapSummary[] = [];
    const seen = new Set<string>();
    const add = (m: MapSummary): void => {
      const key = `${m.document_id}/${m.region_id}`;
      if (seen.has(key)) return;
      if (typeof documentId === 'string' && m.document_id !== documentId) return;
      seen.add(key);
      found.push(m);
    };
    // Retrieval first (ranked); on any retrieval error the LIKE match below is the whole answer.
    try {
      const results = await ragSearch.mapRetrieve(text, SEARCH_K);
      const byChunk = mapsForChunks(db, results, SEARCH_K);
      for (const r of results) for (const m of byChunk.get(r.chunk_id) ?? []) add(m);
    } catch {
      console.warn('[maps] map retrieval failed, using title/label match only');
    }
    const pattern = `%${escapeLikePattern(text)}%`;
    const liked = sqlite.prepare(`
      SELECT ${MAP_SUMMARY_COLUMNS}
      FROM document_maps m JOIN documents d ON d.id = m.document_id
      WHERE d.status = 'ready' AND d.enabled = 1 ${docFilter}
        AND (m.title LIKE ? ESCAPE '\\'
          OR EXISTS (SELECT 1 FROM json_each(m.labels_json) l WHERE l.type = 'text' AND l.value LIKE ? ESCAPE '\\'))
      ORDER BY d.source_name, m.page, m.region_id
      LIMIT ?
    `).all(...docParams, pattern, pattern, limit) as MapSummary[];
    for (const m of liked) add(m);
    const body: MapListResponse = { maps: found.slice(0, limit) };
    return res.json(body);
  } catch (err) {
    next(err);
  }
});

router.get('/:documentId/:regionId', (req: Request, res: Response, next: NextFunction) => {
  try {
    const { documentId, regionId } = req.params;
    if (!isValidUUID(documentId) || !REGION_ID_RE.test(regionId)) return badRequest(res);
    const { db } = (req as ServiceRequest).services;
    const row = db.getDatabase().prepare(`
      SELECT ${MAP_SUMMARY_COLUMNS}, m.labels_json, m.markers_json
      FROM document_maps m JOIN documents d ON d.id = m.document_id
      WHERE m.document_id = ? AND m.region_id = ? AND d.status = 'ready' AND d.enabled = 1
    `).get(documentId, regionId) as DetailRow | undefined;
    if (!row) {
      res.status(404).json({ error: 'Map not found' });
      return;
    }
    const { labels_json: labelsJson, markers_json: markersJson, ...summary } = row;
    const body: MapDetail = { ...summary, labels: parseStringArray(labelsJson), markers: parseMarkers(markersJson) };
    res.json(body);
  } catch (err) {
    next(err);
  }
});

router.get('/:documentId/:regionId/image', (req: Request, res: Response, next: NextFunction) => {
  const notFound = (): void => { res.status(404).json({ error: 'Map image not found' }); };
  try {
    const { documentId, regionId } = req.params;
    if (!isValidUUID(documentId) || !REGION_ID_RE.test(regionId)) return badRequest(res);
    const { db } = (req as ServiceRequest).services;
    const row = db.getDatabase().prepare(`
      SELECT m.region_id, d.pdf_source_hash AS sha
      FROM document_maps m JOIN documents d ON d.id = m.document_id
      WHERE m.document_id = ? AND m.region_id = ? AND m.image_status = 'ready' AND d.status = 'ready' AND d.enabled = 1
    `).get(documentId, regionId) as { region_id: string; sha: string | null } | undefined;
    // The path is built only from DB values, both validated as 64 lowercase hex and confined under MAPS_DIR.
    if (!row || typeof row.sha !== 'string' || !SHA256_RE.test(row.sha) || !REGION_ID_RE.test(row.region_id)) {
      return notFound();
    }
    // mapPngPath is the one place that builds map file paths: it re-validates both ids as 64 lowercase hex and
    // confines the result under MAPS_DIR (confinedPath), throwing otherwise. No request value reaches it.
    let pngPath: string;
    try {
      pngPath = mapPngPath(MAPS_DIR, row.sha, row.region_id);
    } catch {
      return notFound();
    }
    // nosemgrep: javascript.express.express-fs-filename.express-fs-filename -- path from mapPngPath (validated, confined), DB values only
    if (!existsSync(pngPath)) return notFound();
    // nosemgrep: javascript.express.security.audit.express-res-sendfile.express-res-sendfile -- same validated, confined path; root pins the directory
    res.sendFile(path.basename(pngPath), {
      root: path.dirname(pngPath),
      dotfiles: 'deny',
      headers: {
        'Content-Type': 'image/png',
        'X-Content-Type-Options': 'nosniff',
        'Cache-Control': 'private, max-age=3600',
      },
    }, (err) => {
      if (err && !res.headersSent) notFound();
    });
  } catch (err) {
    next(err);
  }
});

export default router;
