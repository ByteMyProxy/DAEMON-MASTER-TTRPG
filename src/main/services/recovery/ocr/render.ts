// #335 (plan .omc/02_plans/resolved/issue-335.md Phase 3, A6): renders one region of an open PDF to an 8-bit gray
// crop in memory (300 DPI, longest side <= 2400 px), with the geometry of the map renderer (`cropRect`). Runs only
// inside the OCR child (`ocr.child.ts` loads it lazily, so the backend never loads mupdf). Writes no file.
import * as mupdf from 'mupdf';
import { OCR_MAX_SIDE_PX, OCR_RENDER_DPI } from '../caps.js';
import type { Bbox } from '../types.js';
import { cropRect } from '../../maps/render.js';

export interface GrayCrop {
  /** `width * height` bytes, row-major, 255 = white. */
  gray: Uint8Array;
  width: number;
  height: number;
  /** The same crop as a gray PNG (engine input). */
  png: Buffer;
}

/** The crop of `bbox` on 1-based `page`, or null when it cannot be rendered (never throws). */
export function renderGrayCrop(doc: mupdf.Document, page: number, bbox: Bbox): GrayCrop | null {
  let pg: mupdf.Page | null = null;
  let pix: mupdf.Pixmap | null = null;
  let dev: mupdf.DrawDevice | null = null;
  try {
    pg = doc.loadPage(page - 1);
    const rect = cropRect(pg.getBounds(), bbox, OCR_RENDER_DPI / 72, OCR_MAX_SIDE_PX);
    if (!rect) return null;
    const { s, x0, y0, x1, y1 } = rect;
    pix = new mupdf.Pixmap(mupdf.ColorSpace.DeviceGray, [x0, y0, x1, y1], false);
    pix.clear(255);
    dev = new mupdf.DrawDevice(mupdf.Matrix.identity, pix);
    // The scale goes in `run` only; a scaled device matrix as well would apply it twice.
    pg.run(dev, mupdf.Matrix.scale(s, s));
    dev.close();
    const width = pix.getWidth();
    const height = pix.getHeight();
    const stride = pix.getStride();
    const samples = pix.getPixels();
    const gray = new Uint8Array(width * height);
    for (let y = 0; y < height; y++) gray.set(samples.subarray(y * stride, y * stride + width), y * width);
    const png = Buffer.from(pix.asPNG());
    return { gray, width, height, png };
  } catch {
    return null;
  } finally {
    dev?.destroy();
    pix?.destroy();
    pg?.destroy();
  }
}
