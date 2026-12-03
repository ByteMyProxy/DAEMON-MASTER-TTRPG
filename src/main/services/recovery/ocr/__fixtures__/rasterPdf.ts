// #335 (plan .omc/02_plans/resolved/issue-335.md Phase 6): synthetic [EXAMPLE] PDFs whose pictures have no text
// layer. Invented data only (no RTG text, no book pixels). Excluded from both tsconfigs.
//
// A raster table is drawn as vector text with ruling lines on a scratch page, rendered to an 8-bit gray Pixmap at
// 300 DPI and embedded as an image (so the output PDF has no text for it). The art image is a gradient with noise;
// the scattered-label image holds two-character labels on distinct baselines (a map-like crop).
import * as mupdf from 'mupdf';
import type { Bbox } from '../../types.js';

const HELV = new mupdf.Font('Helvetica');
const SCALE = 300 / 72;

export const EXAMPLE_TABLE_ROWS: readonly string[][] = Object.freeze([
  ['Item', 'Cost', 'Mass'],
  ['Alpha', '10', '2'],
  ['Beta', '20', '3'],
]);

function esc(s: string): string {
  return s.replace(/[()\\]/g, (c) => `\\${c}`);
}

/** Renders `content` drawn on a `w` x `h` pt scratch page (font F1 = Helvetica) to a gray Pixmap at 300 DPI. */
function rasterise(w: number, h: number, content: string): mupdf.Pixmap {
  const doc = new mupdf.PDFDocument();
  const f1 = doc.addSimpleFont(HELV);
  const page = doc.addPage([0, 0, w, h], 0, { Font: { F1: f1 } }, content);
  doc.insertPage(-1, page);
  const pg = doc.loadPage(0);
  const pix = pg.toPixmap(mupdf.Matrix.scale(SCALE, SCALE), mupdf.ColorSpace.DeviceGray, false);
  pg.destroy();
  doc.destroy();
  return pix;
}

/** A 300 x 120 pt ruled table of `rows` (three columns), as a gray Pixmap. */
export function tablePixmap(rows: readonly string[][] = EXAMPLE_TABLE_ROWS): mupdf.Pixmap {
  const w = 300;
  const h = 40 + rows.length * 24;
  const cols = [20, 130, 220];
  let content = '';
  rows.forEach((row, i) => {
    const baseline = h - (30 + i * 24);
    row.forEach((cell, c) => {
      content += `BT /F1 14 Tf ${cols[c]} ${baseline} Td (${esc(cell)}) Tj ET\n`;
    });
  });
  // header rule and bottom rule across the whole table
  const header = h - (30 + 7);
  const bottom = h - (30 + (rows.length - 1) * 24 + 8);
  content += `1.2 w 10 ${header} m ${w - 10} ${header} l S\n1.2 w 10 ${bottom} m ${w - 10} ${bottom} l S\n`;
  return rasterise(w, h, content);
}

/** Two-character labels on distinct baselines (no two share a baseline), 160 x 160 pt. */
export function scatteredPixmap(): mupdf.Pixmap {
  const labels = ['A1', 'B2', 'C3', 'D4', 'E5', 'F6'];
  let content = '';
  labels.forEach((l, i) => {
    content += `BT /F1 16 Tf ${10 + i * 22} ${140 - i * 24} Td (${l}) Tj ET\n`;
  });
  return rasterise(160, 160, content);
}

/** A 200 x 140 pt gradient with deterministic noise (mid tones everywhere). */
export function artPixmap(): mupdf.Pixmap {
  const w = Math.round(200 * SCALE);
  const h = Math.round(140 * SCALE);
  const pix = new mupdf.Pixmap(mupdf.ColorSpace.DeviceGray, [0, 0, w, h], false);
  const px = pix.getPixels();
  const stride = pix.getStride();
  let seed = 12345;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      seed = (seed * 1103515245 + 12345) & 0x7fffffff;
      const noise = (seed % 41) - 20;
      px[y * stride + x] = Math.max(0, Math.min(255, Math.round(60 + (140 * x) / w) + noise));
    }
  }
  return pix;
}

export interface PlacedImage {
  pix: mupdf.Pixmap;
  /** Top-left corner on the page in points (mupdf page coordinates, y down). */
  x: number;
  y: number;
}

export interface FixturePage {
  images: PlacedImage[];
}

export interface FixtureRegion {
  page: number;
  /** Tenths of a point, relative to the page origin (y down). */
  bbox: Bbox;
}

/** A PDF of 612 x 792 pt pages holding only the given images (no text layer); returns the bytes and each image's region. */
export function buildRasterPdf(pages: FixturePage[]): { pdf: Buffer; regions: FixtureRegion[][] } {
  const doc = new mupdf.PDFDocument();
  const regions: FixtureRegion[][] = [];
  pages.forEach((spec, pi) => {
    const xobjects: Record<string, mupdf.PDFObject> = {};
    let content = '';
    const pageRegions: FixtureRegion[] = [];
    spec.images.forEach((img, i) => {
      const name = `Im${i}`;
      xobjects[name] = doc.addImage(new mupdf.Image(img.pix));
      const wPt = img.pix.getWidth() / SCALE;
      const hPt = img.pix.getHeight() / SCALE;
      const yPdf = 792 - (img.y + hPt);
      content += `q ${wPt} 0 0 ${hPt} ${img.x} ${yPdf} cm /${name} Do Q\n`;
      pageRegions.push({
        page: pi + 1,
        bbox: [Math.round(img.x * 10), Math.round(img.y * 10), Math.round((img.x + wPt) * 10), Math.round((img.y + hPt) * 10)],
      });
    });
    const page = doc.addPage([0, 0, 612, 792], 0, { XObject: xobjects }, content);
    doc.insertPage(-1, page);
    regions.push(pageRegions);
  });
  const pdf = Buffer.from(doc.saveToBuffer('').asUint8Array());
  doc.destroy();
  return { pdf, regions };
}
