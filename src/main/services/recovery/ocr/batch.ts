// #335 (plan .omc/02_plans/resolved/issue-335.md Phase 2): crop sizes and batch cutting. A batch is cut by region
// count or by summed crop pixels, whichever is reached first; a single region always fits (2400 x 2400 <
// `OCR_BATCH_MAX_PIXELS`). Pure.
import { OCR_BATCH, OCR_BATCH_MAX_PIXELS, OCR_MAX_SIDE_PX, OCR_RENDER_DPI } from '../caps.js';
import type { Bbox } from '../types.js';

/** Device pixels per point of an OCR crop of `wPt` x `hPt` points: 300 DPI, longest side at most 2400 px. */
export function cropScale(wPt: number, hPt: number): number {
  return Math.min(OCR_RENDER_DPI / 72, OCR_MAX_SIDE_PX / Math.max(wPt, hPt));
}

/** Pixel count of the crop of `bbox` (integer tenths of a point), the same geometry as the child's render. */
export function cropPixels(bbox: Bbox | readonly number[]): number {
  const wPt = (bbox[2] - bbox[0]) / 10;
  const hPt = (bbox[3] - bbox[1]) / 10;
  if (!(wPt > 0) || !(hPt > 0)) return 0;
  const s = cropScale(wPt, hPt);
  return Math.round(s * wPt) * Math.round(s * hPt);
}

/** Cuts `items` in order: a new batch starts when the next item would pass `maxCount` items or `maxPixels` pixels. */
export function cutOcrBatches<T extends { pixels: number }>(
  items: readonly T[],
  maxCount: number = OCR_BATCH,
  maxPixels: number = OCR_BATCH_MAX_PIXELS,
): T[][] {
  const out: T[][] = [];
  let cur: T[] = [];
  let px = 0;
  for (const item of items) {
    if (cur.length > 0 && (cur.length + 1 > maxCount || px + item.pixels > maxPixels)) {
      out.push(cur);
      cur = [];
      px = 0;
    }
    cur.push(item);
    px += item.pixels;
  }
  if (cur.length > 0) out.push(cur);
  return out;
}
