// #50 (plan .omc/02_plans/resolved/issue-50.md Phase 2): the map pass. Per document, after an import commit, a
// rebuild or an edition swap, and once at startup after Phase R (Phase M): derive each `class = 'map'` region's
// metadata in the parent, upsert `document_maps`, render the pending crops in isolated mupdf children (one child per
// batch of <= `MAP_RENDER_BATCH`, each under its own `childSemaphore` permit), then delete stale files.
//
// Retry bounds (Security finding S1/S2): a per-pass child budget `ceil(N / MAP_RENDER_BATCH) + MAP_PASS_EXTRA_CHILDREN`;
// a crashing batch (crash / rss / protocol) is bisected, a timing-out batch split into single-region children, a
// single region timing out also charges the other pending regions of its page (per-page skip), a `rejected` reply
// ends the pass. A row's `attempts` rises at most once per pass and only for a row in a failing single-region child,
// a `rejected` batch, a per-region `failed` (or missing) result or a per-page-skipped page; `MAP_RENDER_MAX_ATTEMPTS`
// makes it `failed` (terminal at that `MAP_RENDER_VERSION`). Salvage of `<id>.png` after a failed child is valid only
// because the pre-spawn unlink removes every batch file first and passes are serialised process-wide.
//
// Region ids derive only from the PDF sha, page, bbox and ordinal, so documents sharing a `pdf_source_hash` share
// `<mapsDir>/<sha>/<id>.png`: a sibling's `ready` (PNG present) or terminal status is copied instead of rendering,
// an id `ready` in a sibling row is never unlinked, and stale files are judged over the union of all same-sha rows.
import fs from 'fs';
import path from 'path';
import type Database from 'better-sqlite3';
import { childSemaphore } from '../../utils/isolatedChild.js';
import {
  MAP_PASS_EXTRA_CHILDREN,
  MAP_PNG_MAX_BYTES,
  MAP_RENDER_BATCH,
  MAP_RENDER_MAX_ATTEMPTS,
  MAP_RENDER_TIMEOUT_MS,
  MAX_MAPS_PER_BOOK,
  TEXTLAYER_QUEUE_WAIT_PER_JOB_MS,
} from '../recovery/caps.js';
import { SHA256_RE, type Bbox } from '../recovery/types.js';
import type { PdfStore } from '../sourcebooks/pdfStore.js';
import { createLegendBudget } from './mapLegend.js';
import { deriveMapMeta } from './mapMeta.js';
import { mapDir, mapPngPath, removeMapsFor, sweepOrphans } from './mapStore.js';
import { runRenderChild, type RenderRequest } from './render.child.js';
import { MAP_MAX_SIDE_PX, MAP_RENDER_VERSION } from './version.js';
import { sweepOrphanOcr } from '../recovery/ocr/ocrStore.js';

export interface MapPassDeps {
  db: { getDatabase(): Database.Database };
  /** `<DATA_DIR>/maps` (absolute). */
  mapsDir: string;
  /** #437: `refcount` keeps `<sha>/` while a holder (import, rebuild, swap) retains the PDF; absent -> kept (fail-closed). */
  pdfStore: Pick<PdfStore, 'pdfPath'> & Partial<Pick<PdfStore, 'refcount'>>;
  /** #437: awaited before each region of step 2 so a long pass never holds the event loop (default `setImmediate`). */
  yieldFn?: () => Promise<void>;
}

/** #437: returned instead of spawning when the pass is no longer live (module-private sentinel). */
const NOT_LIVE = Symbol('not live');

type ImageStatus = 'pending' | 'ready' | 'failed' | 'too_large';

interface RegionItem {
  regionId: string;
  page: number;
  ordinal: number;
  bbox: Bbox;
  attempts: number;
}

interface MapRow {
  region_id: string;
  image_status: ImageStatus;
  attempts: number;
  width: number | null;
  height: number | null;
  render_version: number;
}

interface RowState {
  status: ImageStatus;
  attempts: number;
  width: number | null;
  height: number | null;
}

/** Fixed `pdf_source_hash` / status read of the document; null when the row is gone. */
function docRow(database: Database.Database, id: string): { status: string; pdf_source_hash: string | null } | null {
  const row = database.prepare('SELECT status, pdf_source_hash FROM documents WHERE id = ?').get(id) as
    { status: string; pdf_source_hash: string | null } | undefined;
  return row ?? null;
}

function parseBbox(json: string): Bbox | null {
  try {
    const b = JSON.parse(json) as unknown;
    if (Array.isArray(b) && b.length === 4 && b.every((n) => typeof n === 'number' && Number.isFinite(n))) return b as Bbox;
  } catch {
    /* malformed */
  }
  return null;
}

/** Width and height from a PNG's signature + IHDR when the file is a regular file of at most `MAP_PNG_MAX_BYTES`. */
export function pngDims(file: string): { width: number; height: number } | null {
  let fd: number | null = null;
  try {
    const st = fs.lstatSync(file);
    if (!st.isFile() || st.size < 33 || st.size > MAP_PNG_MAX_BYTES) return null;
    fd = fs.openSync(file, 'r');
    const head = Buffer.alloc(24);
    if (fs.readSync(fd, head, 0, 24, 0) !== 24) return null;
    const signature = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    if (!head.subarray(0, 8).equals(signature)) return null;
    if (head.readUInt32BE(8) !== 13 || head.toString('latin1', 12, 16) !== 'IHDR') return null;
    const width = head.readUInt32BE(16);
    const height = head.readUInt32BE(20);
    if (width < 1 || width > MAP_MAX_SIDE_PX || height < 1 || height > MAP_MAX_SIDE_PX) return null;
    return { width, height };
  } catch {
    return null;
  } finally {
    if (fd !== null) {
      try {
        fs.closeSync(fd);
      } catch {
        /* already closed */
      }
    }
  }
}

function unlinkQuiet(p: string): void {
  try {
    fs.unlinkSync(p);
  } catch {
    /* absent */
  }
}

function validDim(n: unknown): n is number {
  return Number.isInteger(n) && (n as number) >= 1 && (n as number) <= MAP_MAX_SIDE_PX;
}

/** One map pass for `documentId` (see the module comment). Never called concurrently: use `scheduleMapPass`. */
export async function runMapPass(deps: MapPassDeps, documentId: string): Promise<void> {
  const database = deps.db.getDatabase();
  // Step 1.
  const doc = docRow(database, documentId);
  if (!doc || doc.status !== 'ready' || !doc.pdf_source_hash || !SHA256_RE.test(doc.pdf_source_hash)) return;
  const sha = doc.pdf_source_hash;
  const pdfPath = path.resolve(deps.pdfStore.pdfPath(sha)); // nosemgrep: path-join-resolve-traversal -- pdfStore confines `<PDF_DIR>/<sha>.pdf`; resolve only normalises
  if (!fs.existsSync(pdfPath)) return;
  const dir = mapDir(deps.mapsDir, sha);

  // Step 2 (#437): the small columns of every map region first, then per region a yield and a `.get()` of its
  // `lines_json` (no full row set held, no iterator open across an await); one legend clean budget for the pass.
  const yieldFn = deps.yieldFn ?? (() => new Promise<void>((resolve) => setImmediate(resolve)));
  const legendBudget = createLegendBudget();
  const regions: Array<RegionItem & { title: string; labelsJson: string; markersJson: string }> = [];
  const heads = database.prepare(
    `SELECT id, page, ordinal, bbox_json FROM document_picture_regions
      WHERE document_id = ? AND class = 'map' ORDER BY page, ordinal LIMIT ?`,
  ).all(documentId, MAX_MAPS_PER_BOOK) as Array<{ id: string; page: number; ordinal: number; bbox_json: string }>;
  const linesOf = database.prepare(
    "SELECT lines_json FROM document_picture_regions WHERE document_id = ? AND id = ? AND class = 'map'",
  );
  for (const r of heads) {
    if (!SHA256_RE.test(r.id)) continue;
    const bbox = parseBbox(r.bbox_json);
    if (!bbox) continue;
    await yieldFn();
    // a region a rebuild removed or reclassified during the yield is skipped
    const row = linesOf.get(documentId, r.id) as { lines_json: string | null } | undefined;
    if (!row) continue;
    const meta = deriveMapMeta(row.lines_json, r.page, bbox, legendBudget);
    regions.push({
      regionId: r.id, page: r.page, ordinal: r.ordinal, bbox, attempts: 0,
      title: meta.title, labelsJson: JSON.stringify(meta.labels), markersJson: JSON.stringify(meta.markers),
    });
  }
  const existing = new Map(
    (database.prepare(
      'SELECT region_id, image_status, attempts, width, height, render_version FROM document_maps WHERE document_id = ?',
    ).all(documentId) as MapRow[]).map((r) => [r.region_id, r]),
  );

  const siblingRows = database.prepare(
    `SELECT m.image_status AS image_status, m.width AS width, m.height AS height FROM document_maps m
       JOIN documents d ON d.id = m.document_id
      WHERE d.pdf_source_hash = ? AND m.document_id <> ? AND m.region_id = ? AND m.render_version = ?
        AND m.image_status IN ('ready', 'failed', 'too_large')`,
  );
  /** A same-sha sibling's `ready` (PNG present) row, else its terminal `failed` / `too_large`, else null. */
  const siblingCopy = (regionId: string, readyOnly: boolean): RowState | null => {
    const rows = siblingRows.all(sha, documentId, regionId, MAP_RENDER_VERSION) as Array<{ image_status: ImageStatus; width: number | null; height: number | null }>;
    const ready = rows.find((r) => r.image_status === 'ready' && validDim(r.width) && validDim(r.height));
    if (ready && fs.existsSync(mapPngPath(deps.mapsDir, sha, regionId))) {
      return { status: 'ready', attempts: 0, width: ready.width, height: ready.height };
    }
    if (readyOnly) return null;
    const failed = rows.find((r) => r.image_status === 'failed');
    if (failed) return { status: 'failed', attempts: MAP_RENDER_MAX_ATTEMPTS, width: null, height: null };
    if (rows.some((r) => r.image_status === 'too_large')) return { status: 'too_large', attempts: 0, width: null, height: null };
    return null;
  };

  // Step 3: one transaction; values computed in JS from the existing row.
  const upsert = database.prepare(
    `INSERT INTO document_maps (document_id, region_id, page, title, labels_json, markers_json, image_status, attempts, width, height, render_version)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(document_id, region_id) DO UPDATE SET page = excluded.page, title = excluded.title,
       labels_json = excluded.labels_json, markers_json = excluded.markers_json, image_status = excluded.image_status,
       attempts = excluded.attempts, width = excluded.width, height = excluded.height, render_version = excluded.render_version`,
  );
  const pending: RegionItem[] = [];
  // #437: step 2 yields, so the step-1 checks run again first inside the transaction; any failure ends the pass
  // before step 4's mkdir (a delete or an edition swap during a yield writes nothing).
  const stillLive = database.transaction((): boolean => {
    const now = docRow(database, documentId);
    if (!now || now.status !== 'ready' || now.pdf_source_hash !== sha || !fs.existsSync(pdfPath)) return false;
    const keep = new Set(regions.map((r) => r.regionId));
    const del = database.prepare('DELETE FROM document_maps WHERE document_id = ? AND region_id = ?');
    for (const id of existing.keys()) if (!keep.has(id)) del.run(documentId, id);
    for (const r of regions) {
      const old = existing.get(r.regionId);
      let state: RowState;
      if (!old || old.render_version !== MAP_RENDER_VERSION) {
        state = { status: 'pending', attempts: 0, width: null, height: null };
      } else if (old.image_status === 'ready') {
        state = fs.existsSync(mapPngPath(deps.mapsDir, sha, r.regionId))
          ? { status: 'ready', attempts: old.attempts, width: old.width, height: old.height }
          : { status: 'pending', attempts: 0, width: null, height: null };
      } else {
        // pending / failed / too_large keep status and attempts (failed / too_large are terminal at this version).
        state = { status: old.image_status, attempts: old.attempts, width: old.width, height: old.height };
      }
      if (state.status !== 'ready') state = siblingCopy(r.regionId, false) ?? state;
      upsert.run(
        documentId, r.regionId, r.page, r.title, r.labelsJson, r.markersJson,
        state.status, state.attempts, state.width, state.height, MAP_RENDER_VERSION,
      );
      if (state.status === 'pending') pending.push({ regionId: r.regionId, page: r.page, ordinal: r.ordinal, bbox: r.bbox, attempts: state.attempts });
    }
    return true;
  })();
  if (!stillLive) return;

  // Step 4: render the pending rows, uncharged rows first.
  pending.sort((a, b) => a.attempts - b.attempts || a.page - b.page || a.ordinal - b.ordinal);
  const n = pending.length;
  if (n > 0) {
    fs.mkdirSync(dir, { recursive: true });
    const budget = Math.ceil(n / MAP_RENDER_BATCH) + MAP_PASS_EXTRA_CHILDREN;
    const queue: RegionItem[][] = [];
    for (let i = 0; i < n; i += MAP_RENDER_BATCH) queue.push(pending.slice(i, i + MAP_RENDER_BATCH));
    const updates = new Map<string, RowState>();
    const charged = new Set<string>();
    const charge = (item: RegionItem): void => {
      if (charged.has(item.regionId)) return;
      charged.add(item.regionId);
      const attempts = item.attempts + 1;
      updates.set(item.regionId, { status: attempts >= MAP_RENDER_MAX_ATTEMPTS ? 'failed' : 'pending', attempts, width: null, height: null });
    };
    const update = database.prepare(
      'UPDATE document_maps SET image_status = ?, attempts = ?, width = ?, height = ? WHERE document_id = ? AND region_id = ?',
    );
    /** #437: the pdfStore still retains `sha` (an import, rebuild or swap holds it); no refcount -> retained. */
    const retained = (): boolean => (typeof deps.pdfStore.refcount === 'function' ? deps.pdfStore.refcount(sha) > 0 : true);
    /** #437: the document still exists with this sha and the kept PDF is on disk. */
    const passLive = (): boolean => {
      const now = docRow(database, documentId);
      return now !== null && now.pdf_source_hash === sha && fs.existsSync(pdfPath);
    };
    /**
     * Step 5: re-read the document; gone or another sha -> false (files removed when no row references the sha and
     * the pdfStore does not retain it), else write.
     */
    const commit = (): boolean => {
      const now = docRow(database, documentId);
      if (!now || now.pdf_source_hash !== sha) {
        const referenced = database.prepare('SELECT 1 FROM documents WHERE pdf_source_hash = ? LIMIT 1').get(sha);
        if (referenced === undefined && !retained()) removeMapsFor(deps.mapsDir, sha);
        return false;
      }
      if (updates.size > 0) {
        database.transaction(() => {
          for (const [id, s] of updates) update.run(s.status, s.attempts, s.width, s.height, documentId, id);
        })();
        updates.clear();
      }
      return true;
    };
    const readyInSibling = database.prepare(
      `SELECT m.width AS width, m.height AS height FROM document_maps m JOIN documents d ON d.id = m.document_id
        WHERE d.pdf_source_hash = ? AND m.document_id <> ? AND m.region_id = ? AND m.render_version = ? AND m.image_status = 'ready'`,
    );
    let spawns = 0;
    while (queue.length > 0) {
      if (spawns >= budget) break; // budget exhausted: rows never sent stay pending, uncharged
      let batch = queue.shift()!;
      // Pre-spawn: an id ready in a same-sha row (re-checked synchronously) is copied, never unlinked; every other
      // batch file is unlinked so salvage only ever sees files this spawn wrote.
      batch = batch.filter((item) => {
        const png = mapPngPath(deps.mapsDir, sha, item.regionId);
        const sib = readyInSibling.get(sha, documentId, item.regionId, MAP_RENDER_VERSION) as { width: number | null; height: number | null } | undefined;
        if (sib && validDim(sib.width) && validDim(sib.height) && fs.existsSync(png)) {
          updates.set(item.regionId, { status: 'ready', attempts: 0, width: sib.width, height: sib.height });
          return false;
        }
        unlinkQuiet(png);
        return true;
      });
      if (batch.length === 0) {
        if (!commit()) return;
        continue;
      }
      spawns++;
      const request: RenderRequest = {
        pdfPath,
        outDir: dir,
        regions: batch.map((i) => ({ id: i.regionId, page: i.page, bbox: i.bbox })),
      };
      // #437: liveness is checked inside the permit (no wait between the check and the spawn) and again after the
      // child returns, before any reply is charged: a gone row or PDF ends the pass with the batch uncharged.
      const run = await childSemaphore.run(async () => (passLive() ? runRenderChild(request) : NOT_LIVE), { waitMs: TEXTLAYER_QUEUE_WAIT_PER_JOB_MS });
      if (run.status === 'timeout') break; // queue timeout: the batch stays pending, uncharged
      if (run.value === NOT_LIVE || !passLive()) {
        commit();
        return;
      }
      const reply = run.value as unknown;
      const status = reply && typeof reply === 'object' ? (reply as { status?: unknown }).status : undefined;
      let endPass = false;
      if (status === 'ok' && Array.isArray((reply as { results?: unknown }).results)) {
        const sent = new Map(batch.map((i) => [i.regionId, i]));
        const seen = new Set<string>();
        for (const r of (reply as { results: unknown[] }).results) {
          if (!r || typeof r !== 'object') continue;
          const { id, status: rs, width, height } = r as { id?: unknown; status?: unknown; width?: unknown; height?: unknown };
          if (typeof id !== 'string' || !sent.has(id) || seen.has(id)) continue;
          seen.add(id);
          const item = sent.get(id)!;
          if (rs === 'ready' && validDim(width) && validDim(height)) updates.set(id, { status: 'ready', attempts: item.attempts, width, height });
          else if (rs === 'too_large') updates.set(id, { status: 'too_large', attempts: item.attempts, width: null, height: null });
          else charge(item);
        }
        for (const item of batch) if (!seen.has(item.regionId)) charge(item);
      } else if (status === 'rejected') {
        for (const item of batch) charge(item);
        endPass = true;
      } else {
        // timeout, rss, crash, protocol (the runner's `partial`) or a reply of the wrong shape: salvage first.
        const reason = status === 'partial' ? (reply as { reason?: unknown }).reason : 'protocol';
        const rest: RegionItem[] = [];
        for (const item of batch) {
          const dims = pngDims(mapPngPath(deps.mapsDir, sha, item.regionId));
          if (dims) updates.set(item.regionId, { status: 'ready', attempts: item.attempts, ...dims });
          else rest.push(item);
        }
        if (reason === 'timeout') {
          if (rest.length > 1) {
            queue.unshift(...rest.map((i) => [i]));
          } else if (rest.length === 1) {
            charge(rest[0]);
            // Per-page skip: every other pending region on that page is charged without a spawn.
            const page = rest[0].page;
            for (let q = 0; q < queue.length; q++) {
              for (const item of queue[q]) if (item.page === page) charge(item);
              queue[q] = queue[q].filter((item) => item.page !== page);
            }
            for (let q = queue.length - 1; q >= 0; q--) if (queue[q].length === 0) queue.splice(q, 1);
          }
        } else if (rest.length > 1) {
          const half = Math.ceil(rest.length / 2);
          queue.unshift(rest.slice(0, half), rest.slice(half));
        } else if (rest.length === 1) {
          charge(rest[0]);
        }
      }
      if (!commit()) return;
      if (endPass) break;
    }
    if (!commit()) return;
  }

  // Step 6: stale files, over the union of all same-sha documents' rows; `.png.tmp` only when older than the child
  // timeout (a sibling's pass may still be writing one).
  let names: string[];
  try {
    names = fs.readdirSync(dir);
  } catch {
    return;
  }
  const live = new Set(
    (database.prepare(
      `SELECT DISTINCT m.region_id AS region_id FROM document_maps m JOIN documents d ON d.id = m.document_id WHERE d.pdf_source_hash = ?`,
    ).all(sha) as Array<{ region_id: string }>).map((r) => r.region_id),
  );
  const now = Date.now();
  for (const name of names) {
    const png = /^([0-9a-f]{64})\.png$/.exec(name);
    const tmp = /^([0-9a-f]{64})\.png\.tmp$/.exec(name);
    if (!png && !tmp) continue;
    const file = path.join(dir, name); // nosemgrep: path-join-resolve-traversal -- name matched a fixed 64-hex pattern above
    try {
      const st = fs.lstatSync(file);
      if (!st.isFile()) continue;
      if (png && !live.has(png[1])) fs.unlinkSync(file);
      else if (tmp && now - st.mtimeMs > MAP_RENDER_TIMEOUT_MS) fs.unlinkSync(file);
    } catch {
      /* raced or absent */
    }
  }
}

// ---------------------------------------------------------------------------------------------------------------
// Scheduling: one pass at a time process-wide (S3), a two-level FIFO, per-document coalescing
// ---------------------------------------------------------------------------------------------------------------

export type MapPassPriority = 'high' | 'low';

interface QueuedPass {
  deps: MapPassDeps;
  documentId: string;
  priority: MapPassPriority;
  promise: Promise<void>;
  resolve: () => void;
}

const highQueue: QueuedPass[] = [];
const lowQueue: QueuedPass[] = [];
/** The queued, not yet started pass per document (at most one; the running one is not in it). */
const pendingByDoc = new Map<string, QueuedPass>();
let draining = false;

async function drain(): Promise<void> {
  if (draining) return;
  draining = true;
  try {
    for (;;) {
      const next = highQueue.shift() ?? lowQueue.shift();
      if (!next) break;
      // The pending slot is cleared when the pass starts, so a trigger arriving mid-run schedules one more pass.
      if (pendingByDoc.get(next.documentId) === next) pendingByDoc.delete(next.documentId);
      try {
        await runMapPass(next.deps, next.documentId);
      } catch {
        console.warn('[maps] map pass failed');
      }
      next.resolve();
    }
  } finally {
    draining = false;
  }
}

/**
 * Queues a map pass for `documentId`: imports, rebuilds and swaps are `high` (default), Phase M is `low`; the high
 * queue always drains first and one pass runs at a time across all documents. At most one pass per document waits:
 * a duplicate trigger shares its promise, and a `high` trigger joining a waiting `low` pass moves it to the high
 * queue. Resolves when that pass has finished; never rejects.
 */
export function scheduleMapPass(deps: MapPassDeps, documentId: string, opts: { priority?: MapPassPriority } = {}): Promise<void> {
  const priority = opts.priority ?? 'high';
  const waiting = pendingByDoc.get(documentId);
  if (waiting) {
    if (priority === 'high' && waiting.priority === 'low') {
      const i = lowQueue.indexOf(waiting);
      if (i >= 0) lowQueue.splice(i, 1);
      waiting.priority = 'high';
      highQueue.push(waiting);
    }
    return waiting.promise;
  }
  let resolve!: () => void;
  const promise = new Promise<void>((r) => {
    resolve = r;
  });
  const entry: QueuedPass = { deps, documentId, priority, promise, resolve };
  pendingByDoc.set(documentId, entry);
  (priority === 'high' ? highQueue : lowQueue).push(entry);
  void drain();
  return promise;
}

/**
 * Startup Phase M: a low-priority pass for every global `ready` document with a kept PDF, one after another (the same
 * queue as import and rebuild triggers, so boot never runs two passes for one document), then the orphan sweep.
 */
export async function runPhaseM(deps: MapPassDeps): Promise<void> {
  const ids = (deps.db.getDatabase().prepare(
    "SELECT id FROM documents WHERE scope = 'global' AND status = 'ready' AND pdf_source_hash IS NOT NULL ORDER BY uploaded_at, id",
  ).all() as Array<{ id: string }>).map((r) => r.id);
  for (const id of ids) await scheduleMapPass(deps, id, { priority: 'low' });
  sweepOrphans(deps.mapsDir, deps.db, deps.pdfStore);
  // #335 (C4): the startup OCR orphan sweep, next to the map sweep (absent refcount: every sha counts as claimed)
  try {
    sweepOrphanOcr(deps.db.getDatabase(), deps.pdfStore);
  } catch {
    console.warn('[ocr] orphan sweep failed');
  }
}
