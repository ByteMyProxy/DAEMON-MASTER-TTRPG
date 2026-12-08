// #50 (plan .omc/02_plans/resolved/issue-50.md Phase 2): the map render child. One request renders one batch of at
// most `MAP_RENDER_BATCH` regions of one kept PDF to `<outDir>/<id>.png`; the reply carries statuses and pixel sizes
// only, never image bytes. The child re-checks every path and id (the parent confines them too): `pdfPath` and
// `outDir` are absolute and normalised (the child env has no `DATA_DIR`), `outDir` ends in `/maps/<64hex>`, every id
// is 64 hex. An invalid request or a PDF that cannot open answers `{ status: 'rejected' }`. The child never creates
// a directory.
//
// The parent side (`runRenderChild`) imports this module; mupdf and `render.ts` are loaded lazily inside the
// handler so the backend process never loads mupdf. Status enum `['ok', 'rejected']`, never `'partial'`: the
// runner's own failure is `{ status: 'partial', reason }` and must never pass as a result.
import fs from 'fs';
import path from 'path';
import { pathToFileURL } from 'url';
import { MAP_RENDER_BATCH, MAP_RENDER_RSS_CAP_BYTES, MAP_RENDER_TIMEOUT_MS } from '../recovery/caps.js';
import { SHA256_RE, type Bbox } from '../recovery/types.js';
import {
  childMain,
  resolveChildEntry,
  runIsolated,
  type IsolatedResult,
  type RunIsolatedOptions,
} from '../../utils/isolatedChild.js';
import type { RenderRegionInput, RenderRegionResult } from './render.js';

/** The statuses the parent accepts from the render child. */
export const MAP_RENDER_STATUSES: readonly string[] = ['ok', 'rejected'];

export interface RenderRequest {
  /** Absolute path of the kept PDF (`<PDF_DIR>/<sha>.pdf`). */
  pdfPath: string;
  /** Absolute `<mapsDir>/<sha>`; must exist. */
  outDir: string;
  regions: RenderRegionInput[];
}

export type RenderResponse = { status: 'ok'; results: RenderRegionResult[] } | { status: 'rejected' };

const REJECTED: RenderResponse = { status: 'rejected' };

export interface RenderLimits {
  maxPngBytes?: number;
}

function absoluteNormalised(p: unknown): p is string {
  return typeof p === 'string' && p.length > 0 && !p.includes('\0') && path.isAbsolute(p) && path.resolve(p) === p; // nosemgrep: path-join-resolve-traversal -- validation only: rejects any non-absolute or non-normalised path
}

function outDirOk(p: unknown): p is string {
  return absoluteNormalised(p) && SHA256_RE.test(path.basename(p)) && path.basename(path.dirname(p)) === 'maps';
}

function bboxOk(b: unknown): b is Bbox {
  return Array.isArray(b) && b.length === 4 && b.every((n) => typeof n === 'number' && Number.isFinite(n));
}

function regionsOk(regions: unknown): regions is RenderRegionInput[] {
  if (!Array.isArray(regions) || regions.length === 0 || regions.length > MAP_RENDER_BATCH) return false;
  return regions.every((r) => {
    if (!r || typeof r !== 'object') return false;
    const { id, page, bbox } = r as { id?: unknown; page?: unknown; bbox?: unknown };
    return typeof id === 'string' && SHA256_RE.test(id) && Number.isInteger(page) && (page as number) >= 1 && bboxOk(bbox);
  });
}

/** The child's request handler (exported for in-process tests). Never throws. */
export async function handleRenderRequest(request: unknown, limits: RenderLimits = {}): Promise<RenderResponse> {
  let fd: number | null = null;
  const closeFd = (): void => {
    if (fd === null) return;
    try {
      fs.closeSync(fd);
    } catch {
      /* already closed */
    }
    fd = null;
  };
  try {
    if (!request || typeof request !== 'object') return REJECTED;
    const req = request as Partial<RenderRequest>;
    if (!absoluteNormalised(req.pdfPath) || !req.pdfPath.endsWith('.pdf') || !outDirOk(req.outDir) || !regionsOk(req.regions)) {
      return REJECTED;
    }
    const mupdf = await import('mupdf');
    const { renderRegions } = await import('./render.js');
    let doc: InstanceType<typeof mupdf.Document>;
    try {
      const openFd = fs.openSync(req.pdfPath, 'r');
      fd = openFd;
      const st = fs.fstatSync(openFd);
      if (!st.isFile()) return REJECTED;
      const size = st.size;
      // Lazy open: mupdf reads the byte ranges it needs through the fd; the whole PDF is never held in memory.
      const stream = new mupdf.Stream({
        fileSize: () => size,
        read: (memory, offset, length, position) => fs.readSync(openFd, memory, offset, length, position),
        close: closeFd,
      });
      doc = mupdf.Document.openDocument(stream, 'application/pdf');
    } catch {
      return REJECTED;
    }
    try {
      return { status: 'ok', results: renderRegions(doc, req.regions, { outDir: req.outDir, maxPngBytes: limits.maxPngBytes }) };
    } finally {
      doc.destroy();
    }
  } catch {
    return REJECTED;
  } finally {
    closeFd();
  }
}

/**
 * Parent side: renders one batch in a fresh child (512 MiB heap, `MAP_RENDER_TIMEOUT_MS`, `MAP_RENDER_RSS_CAP_BYTES`,
 * statuses `['ok', 'rejected']`). The caller holds the `childSemaphore` permit around it.
 */
export function runRenderChild(
  request: RenderRequest,
  opts: Partial<Pick<RunIsolatedOptions, 'log'>> = {},
): Promise<IsolatedResult<RenderResponse>> {
  // WASM child (mupdf): never wrapped in `prlimit --as` (#437, see `COMPOSE_AS_CAP_BYTES` in recovery/caps.ts)
  const entry = resolveChildEntry(import.meta.url, 'render.child', ['--max-old-space-size=512']);
  return runIsolated<RenderResponse>(entry, request, {
    ...opts,
    stem: 'render.child',
    allowedStatuses: MAP_RENDER_STATUSES,
    timeoutMs: MAP_RENDER_TIMEOUT_MS,
    rssCapBytes: MAP_RENDER_RSS_CAP_BYTES,
  });
}

// Entry point: only when this file is the process's main module.
if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  childMain<unknown, RenderResponse>((request) => handleRenderRequest(request));
}
