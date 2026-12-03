// #50 (plan .omc/02_plans/resolved/issue-50.md Phase 2, assumption A4): renders map regions of an open PDF to PNG
// crops at 150 DPI, longest side <= 2048 px. Runs only inside the render child (`render.child.ts`), which loads this
// module lazily so the backend process never loads mupdf. Region bboxes are integer tenths of a point relative to
// the `page.getBounds()` origin (as the text layer, pdf/textlayer/extract.ts), so the absolute crop is
// `bbox / 10 + [b[0], b[1]]`. One region failing never fails the others.
import fs from 'fs';
import * as mupdf from 'mupdf';
import { MAP_PNG_MAX_BYTES } from '../recovery/caps.js';
import type { Bbox } from '../recovery/types.js';
import { confinedPath } from '../sourcebooks/dirs.js';
import { MAP_MAX_SIDE_PX } from './version.js';

/** 150 DPI in device pixels per point. */
const DPI_SCALE = 150 / 72;

export interface RenderRegionInput {
  id: string;
  /** Absolute 1-based PDF page. */
  page: number;
  bbox: Bbox;
}

export type RenderRegionResult =
  | { id: string; status: 'ready'; width: number; height: number }
  | { id: string; status: 'failed' | 'too_large' };

export interface RenderOptions {
  /** Directory the `<id>.png` files go to (must exist; never created here). */
  outDir: string;
  /** PNG byte cap (default `MAP_PNG_MAX_BYTES`); over it the region is `too_large` and no file is written. */
  maxPngBytes?: number;
}

function unlinkQuiet(p: string): void {
  try {
    fs.unlinkSync(p);
  } catch {
    /* absent */
  }
}

/**
 * The device-pixel rectangle of a crop (#335: shared with the OCR child). `bounds` is `page.getBounds()`, `bbox` the
 * region in integer tenths of a point relative to its origin; the scale is `min(dpiScale, maxSide / longest side in
 * points)`. Null when a value is not finite or the crop has no pixel.
 */
export function cropRect(
  bounds: readonly number[],
  bbox: Bbox,
  dpiScale: number,
  maxSidePx: number,
): { s: number; x0: number; y0: number; x1: number; y1: number } | null {
  const [l, t, r, bt] = bbox;
  const X0 = l / 10 + bounds[0];
  const Y0 = t / 10 + bounds[1];
  const wPt = (r - l) / 10;
  const hPt = (bt - t) / 10;
  const s = Math.min(dpiScale, maxSidePx / Math.max(wPt, hPt));
  if (![X0, Y0, wPt, hPt, s].every(Number.isFinite)) return null;
  const x0 = Math.round(s * X0);
  const y0 = Math.round(s * Y0);
  const x1 = x0 + Math.round(s * wPt);
  const y1 = y0 + Math.round(s * hPt);
  if (x1 - x0 <= 0 || y1 - y0 <= 0) return null;
  return { s, x0, y0, x1, y1 };
}

function renderOne(doc: mupdf.Document, region: RenderRegionInput, outDir: string, maxPngBytes: number): RenderRegionResult {
  let page: mupdf.Page | null = null;
  let pix: mupdf.Pixmap | null = null;
  let dev: mupdf.DrawDevice | null = null;
  const finalPath = confinedPath(outDir, `${region.id}.png`);
  const tmpPath = `${finalPath}.tmp`;
  try {
    page = doc.loadPage(region.page - 1);
    const rect = cropRect(page.getBounds(), region.bbox, DPI_SCALE, MAP_MAX_SIDE_PX);
    // A region under ~0.25 pt has no pixel: failed, without a throw and without a file.
    if (!rect) return { id: region.id, status: 'failed' };
    const { s, x0, y0, x1, y1 } = rect;
    pix = new mupdf.Pixmap(mupdf.ColorSpace.DeviceRGB, [x0, y0, x1, y1], false);
    pix.clear(255);
    dev = new mupdf.DrawDevice(mupdf.Matrix.identity, pix);
    // The scale goes in `run` only; a scaled device matrix as well would apply it twice.
    page.run(dev, mupdf.Matrix.scale(s, s));
    dev.close();
    const png = pix.asPNG();
    if (png.byteLength > maxPngBytes) return { id: region.id, status: 'too_large' };
    fs.writeFileSync(tmpPath, png);
    fs.renameSync(tmpPath, finalPath);
    return { id: region.id, status: 'ready', width: x1 - x0, height: y1 - y0 };
  } catch {
    unlinkQuiet(tmpPath);
    return { id: region.id, status: 'failed' };
  } finally {
    dev?.destroy();
    pix?.destroy();
    page?.destroy();
  }
}

/** Renders each region to `<outDir>/<id>.png` (via `<id>.png.tmp` + rename). Never throws. */
export function renderRegions(doc: mupdf.Document, regions: readonly RenderRegionInput[], opts: RenderOptions): RenderRegionResult[] {
  const max = opts.maxPngBytes ?? MAP_PNG_MAX_BYTES;
  return regions.map((r) => renderOne(doc, r, opts.outDir, max));
}
