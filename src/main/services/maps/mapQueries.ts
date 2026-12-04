// #50 (plan .omc/02_plans/resolved/issue-50.md Phase 3): the maps linked to retrieval results, shared by the maps
// route (`?q=`) and the GM context. A result matches a map through `chunk_regions` when the map's region is in the
// result's own chunk (a raw hit), in its `metadata.child_chunk_id` (a parent-section result), or in any child chunk of
// the parent section the result is (accepted: a sibling child's map attaches to the section, whose text holds it).
// Only maps of enabled, ready books (assumption A8).
import type Database from 'better-sqlite3';
import type { ChunkResult } from '../../../shared/types/rag.js';
import type { MapMarker, MapSummary } from '../../../shared/types/maps.js';
import { parseMapMarkers } from '../../../shared/utils/mapMarkers.js';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const REGION_ID_RE = /^[0-9a-f]{64}$/;
/** Bounds the rows one call reads (results are capped at 20 by search, so at most 40 ids). */
const MAX_ROWS = 1000;

interface Row extends MapSummary {
  chunk_id: string;
  parent_chunk_id: string | null;
}

/** The summary columns of `document_maps` m joined to `documents` d; shared with the maps route. */
export const MAP_SUMMARY_COLUMNS = `m.document_id, m.region_id, m.title, m.page, d.source_name AS book, m.image_status,
  m.width, m.height`;

/**
 * Maps per result, keyed by the result's `chunk_id`, at most `perChunk` each (direct links first, then by page).
 * Non-UUID ids are ignored (they come from Chroma metadata). Results with no map are absent from the returned Map.
 */
export function mapsForChunks(
  db: { getDatabase(): Database.Database },
  results: readonly ChunkResult[],
  perChunk: number,
): Map<string, MapSummary[]> {
  const out = new Map<string, MapSummary[]>();
  const cap = Math.max(1, Math.floor(perChunk) || 1);
  const chunkIds = new Set<string>();
  const parentIds = new Set<string>();
  for (const r of results) {
    if (typeof r.chunk_id === 'string' && UUID_RE.test(r.chunk_id)) {
      chunkIds.add(r.chunk_id);
      parentIds.add(r.chunk_id);
    }
    const child = r.metadata?.child_chunk_id;
    if (typeof child === 'string' && UUID_RE.test(child)) chunkIds.add(child);
  }
  if (chunkIds.size === 0) return out;

  const chunks = [...chunkIds];
  const parents = [...parentIds];
  const rows = db.getDatabase().prepare(`
    SELECT cr.chunk_id, tc.parent_chunk_id, ${MAP_SUMMARY_COLUMNS}
    FROM chunk_regions cr
    JOIN text_chunks tc ON tc.id = cr.chunk_id
    JOIN document_maps m ON m.document_id = cr.document_id AND m.region_id = cr.region_id
    JOIN documents d ON d.id = m.document_id
    WHERE d.status = 'ready' AND d.enabled = 1
      AND (cr.chunk_id IN (${chunks.map(() => '?').join(', ')})
        OR tc.parent_chunk_id IN (${parents.map(() => '?').join(', ')}))
    ORDER BY m.page, m.region_id
    LIMIT ?
  `).all(...chunks, ...parents, MAX_ROWS) as Row[];
  if (rows.length === 0) return out;

  for (const r of results) {
    if (typeof r.chunk_id !== 'string' || !UUID_RE.test(r.chunk_id)) continue;
    const child = r.metadata?.child_chunk_id;
    const direct: MapSummary[] = [];
    const sibling: MapSummary[] = [];
    const seen = new Set<string>();
    for (const row of rows) {
      const isDirect = row.chunk_id === r.chunk_id || (typeof child === 'string' && row.chunk_id === child);
      const isSibling = !isDirect && row.parent_chunk_id === r.chunk_id;
      if (!isDirect && !isSibling) continue;
      const key = `${row.document_id}/${row.region_id}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const summary: MapSummary = {
        document_id: row.document_id, region_id: row.region_id, title: row.title, page: row.page, book: row.book,
        image_status: row.image_status, width: row.width, height: row.height,
      };
      (isDirect ? direct : sibling).push(summary);
    }
    const maps = [...direct, ...sibling].slice(0, cap);
    if (maps.length > 0) out.set(r.chunk_id, maps);
  }
  return out;
}

/** #339: at most this many maps per `legendMarkersFor` call. */
const MAX_LEGEND_KEYS = 20;

/**
 * #339 (A11): the stored markers that carry a legend name, per `<document_id>/<region_id>`, for maps of enabled, ready
 * books. One query for at most 20 keys (later keys are ignored); markers pass `parseMapMarkers`.
 */
export function legendMarkersFor(
  db: { getDatabase(): Database.Database },
  keys: ReadonlyArray<{ document_id: string; region_id: string }>,
): Map<string, MapMarker[]> {
  const out = new Map<string, MapMarker[]>();
  const valid = keys.filter((k) => UUID_RE.test(k.document_id) && REGION_ID_RE.test(k.region_id)).slice(0, MAX_LEGEND_KEYS);
  if (valid.length === 0) return out;
  const rows = db.getDatabase().prepare(`
    SELECT m.document_id, m.region_id, m.markers_json
    FROM document_maps m JOIN documents d ON d.id = m.document_id
    WHERE d.status = 'ready' AND d.enabled = 1
      AND (${valid.map(() => '(m.document_id = ? AND m.region_id = ?)').join(' OR ')})
  `).all(...valid.flatMap((k) => [k.document_id, k.region_id])) as Array<{ document_id: string; region_id: string; markers_json: string }>;
  for (const r of rows) {
    const named = parseMapMarkers(r.markers_json).filter((m) => m.name !== undefined);
    if (named.length > 0) out.set(`${r.document_id}/${r.region_id}`, named);
  }
  return out;
}
