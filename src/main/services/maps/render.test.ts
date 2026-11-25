// #50 Phase 2: expected values from .omc/02_plans/resolved/issue-50.md (Phase 2 Success Criteria; A4: 150 DPI,
// longest side <= 2048 px). Fixtures are synthetic PDFs built here with mupdf (pattern of
// pdf/textlayer/extract.test.ts): filled rectangles only, no RTG content.
import fs from 'fs';
import os from 'os';
import path from 'path';
import * as mupdf from 'mupdf';
import { renderRegions, type RenderRegionInput } from './render.js';
import { handleRenderRequest, runRenderChild, MAP_RENDER_STATUSES } from './render.child.js';

type Rect = [number, number, number, number];

interface PageSpec {
  content: string;
  mediabox?: Rect;
}

/** Builds a PDF; `pagesCropBox` is put on the Pages tree root so every page inherits it. */
function makePdf(pages: PageSpec[], pagesCropBox?: Rect): Buffer {
  const doc = new mupdf.PDFDocument();
  for (const spec of pages) {
    const page = doc.addPage(spec.mediabox ?? [0, 0, 612, 792], 0, {}, spec.content);
    doc.insertPage(-1, page);
  }
  if (pagesCropBox) doc.getTrailer().get('Root').get('Pages').put('CropBox', pagesCropBox);
  return Buffer.from(doc.saveToBuffer('').asUint8Array());
}

/** A filled rectangle at top-left (x, top), w x h points, on a page `pageHeight` high, colour r g b. */
function rect(x: number, top: number, w: number, h: number, rgb: string, pageHeight = 792): string {
  return `${rgb} rg ${x} ${pageHeight - top - h} ${w} ${h} re f\n`;
}

function open(buf: Buffer): mupdf.Document {
  return mupdf.Document.openDocument(new Uint8Array(buf), 'application/pdf');
}

/** Width and height from the PNG IHDR (fixture-side reading, independent of the code under test). */
function ihdr(buf: Buffer): { width: number; height: number } {
  expect([...buf.subarray(0, 8)]).toEqual([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  expect(buf.toString('latin1', 12, 16)).toBe('IHDR');
  return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
}

/** Channels differing by more than 32/255 between two same-size PNGs (decoded with mupdf). */
function strongDiffs(a: Buffer, b: Buffer): number {
  const pa = new mupdf.Image(a).toPixmap().getPixels();
  const pb = new mupdf.Image(b).toPixmap().getPixels();
  expect(pa.length).toBe(pb.length);
  let n = 0;
  for (let i = 0; i < pa.length; i++) if (Math.abs(pa[i] - pb[i]) > 32) n++;
  return n;
}

const T = (pt: number): number => Math.round(pt * 10);
const ID1 = '1'.repeat(64);
const ID2 = '2'.repeat(64);
const SHA = 'c'.repeat(64);

let tmp: string;
let outDir: string;
beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'maprender-'));
  outDir = path.join(tmp, 'maps', SHA);
  fs.mkdirSync(outDir, { recursive: true });
});
afterEach(() => {
  fs.rmSync(tmp, { recursive: true, force: true });
});

describe('renderRegions (#50)', () => {
  it('renders a 300x200 pt region at 150 DPI to a 625x417 PNG (tmp + rename, no .tmp left)', () => {
    // 300*150/72 = 625, 200*150/72 = 416.67 -> 417
    const doc = open(makePdf([{ content: rect(100, 100, 300, 200, '1 0 0') }]));
    const region: RenderRegionInput = { id: ID1, page: 1, bbox: [T(100), T(100), T(400), T(300)] };
    expect(renderRegions(doc, [region], { outDir })).toEqual([{ id: ID1, status: 'ready', width: 625, height: 417 }]);
    const out = fs.readFileSync(path.join(outDir, `${ID1}.png`));
    expect(ihdr(out)).toEqual({ width: 625, height: 417 });
    expect(fs.readdirSync(outDir)).toEqual([`${ID1}.png`]);
    // The crop is exactly the red rectangle: red near every corner (geometry and scale applied once).
    const pix = new mupdf.Image(out).toPixmap();
    const px = pix.getPixels();
    const at = (x: number, y: number): number[] => [...px.subarray((y * 625 + x) * 3, (y * 625 + x) * 3 + 3)];
    for (const [x, y] of [[3, 3], [621, 3], [3, 413], [621, 413], [312, 208]]) expect(at(x, y)).toEqual([255, 0, 0]);
    doc.destroy();
  });

  it('caps the longest side at 2048 px', () => {
    // a 1200x600 pt region -> 2048 x 1024
    const doc = open(makePdf([{ content: rect(0, 0, 1200, 600, '0 0 1', 700), mediabox: [0, 0, 1300, 700] }]));
    const res = renderRegions(doc, [{ id: ID1, page: 1, bbox: [0, 0, T(1200), T(600)] }], { outDir });
    expect(res).toEqual([{ id: ID1, status: 'ready', width: 2048, height: 1024 }]);
    expect(ihdr(fs.readFileSync(path.join(outDir, `${ID1}.png`)))).toEqual({ width: 2048, height: 1024 });
    doc.destroy();
  });

  it('a /CropBox inherited from the Pages node with a non-zero origin crops the same content as an origin-0 page', () => {
    // Page A: no CropBox. Page B: the same drawing shifted by (30, 40) pt and a CropBox inherited from /Pages whose
    // top-left corner is (30, 40) in the top-left MediaBox frame (PDF [30, 0, 612, 752]). Region bboxes are relative
    // to the page.getBounds() origin, so the same bbox must give the same pixels.
    const drawing = (dx: number, dy: number): string =>
      rect(100 + dx, 100 + dy, 100, 50, '1 0 0') + rect(150 + dx, 130 + dy, 60, 80, '0 0.5 0');
    const a = open(makePdf([{ content: drawing(0, 0) }]));
    const b = open(makePdf([{ content: drawing(30, 40) }], [30, 0, 612, 752]));
    const pageB = b.loadPage(0);
    // The inherited CropBox applies (582 x 752 pt); mupdf reports its bounds from the crop origin.
    const bb = pageB.getBounds();
    expect([bb[2] - bb[0], bb[3] - bb[1]]).toEqual([582, 752]);
    pageB.destroy();
    const bbox: RenderRegionInput['bbox'] = [T(80), T(80), T(250), T(240)];
    const dirA = path.join(tmp, 'a');
    const dirB = path.join(tmp, 'b');
    fs.mkdirSync(dirA);
    fs.mkdirSync(dirB);
    expect(renderRegions(a, [{ id: ID1, page: 1, bbox }], { outDir: dirA })[0].status).toBe('ready');
    expect(renderRegions(b, [{ id: ID1, page: 1, bbox }], { outDir: dirB })[0].status).toBe('ready');
    const pngA = fs.readFileSync(path.join(dirA, `${ID1}.png`));
    const pngB = fs.readFileSync(path.join(dirB, `${ID1}.png`));
    expect(ihdr(pngB)).toEqual(ihdr(pngA));
    // Same content: no channel differs by more than 32/255 (mupdf's edge anti-aliasing varies in the last float
    // bits with the page transform, so bytes are not compared).
    expect(strongDiffs(pngA, pngB)).toBe(0);
    // Sanity: had the origin been ignored, the crop would differ (page C has B's drawing and no CropBox).
    const c = open(makePdf([{ content: drawing(30, 40) }]));
    const dirC = path.join(tmp, 'c');
    fs.mkdirSync(dirC);
    renderRegions(c, [{ id: ID1, page: 1, bbox }], { outDir: dirC });
    expect(strongDiffs(pngA, fs.readFileSync(path.join(dirC, `${ID1}.png`)))).toBeGreaterThan(1000);
    a.destroy();
    b.destroy();
    c.destroy();
  });

  it('reports too_large instead of a PNG over the byte cap (no file)', () => {
    const doc = open(makePdf([{ content: rect(100, 100, 300, 200, '1 0 0') }]));
    const res = renderRegions(doc, [{ id: ID1, page: 1, bbox: [T(100), T(100), T(400), T(300)] }], { outDir, maxPngBytes: 100 });
    expect(res).toEqual([{ id: ID1, status: 'too_large' }]);
    expect(fs.readdirSync(outDir)).toEqual([]);
    doc.destroy();
  });

  it('a region < 0.25 pt wide (zero-pixel device rect) -> failed, no throw, no file', () => {
    const doc = open(makePdf([{ content: rect(100, 100, 300, 200, '1 0 0') }]));
    const res = renderRegions(doc, [{ id: ID1, page: 1, bbox: [T(100), T(100), T(100) + 1, T(300)] }], { outDir });
    expect(res).toEqual([{ id: ID1, status: 'failed' }]);
    expect(fs.readdirSync(outDir)).toEqual([]);
    doc.destroy();
  });

  it('a region that throws (page out of range) fails alone; the other region renders', () => {
    const doc = open(makePdf([{ content: rect(100, 100, 300, 200, '1 0 0') }]));
    const res = renderRegions(doc, [
      { id: ID1, page: 9, bbox: [T(100), T(100), T(400), T(300)] },
      { id: ID2, page: 1, bbox: [T(100), T(100), T(400), T(300)] },
    ], { outDir });
    expect(res).toEqual([{ id: ID1, status: 'failed' }, { id: ID2, status: 'ready', width: 625, height: 417 }]);
    expect(fs.readdirSync(outDir)).toEqual([`${ID2}.png`]);
    doc.destroy();
  });
});

describe('handleRenderRequest / runRenderChild (#50)', () => {
  function writePdf(): string {
    const pdfPath = path.join(tmp, `${SHA}.pdf`);
    fs.writeFileSync(pdfPath, makePdf([{ content: rect(100, 100, 300, 200, '1 0 0') }]));
    return pdfPath;
  }
  const region = { id: ID1, page: 1, bbox: [T(100), T(100), T(400), T(300)] };

  it("the status enum is ['ok', 'rejected'] (never 'partial')", () => {
    expect(MAP_RENDER_STATUSES).toEqual(['ok', 'rejected']);
  });

  it('renders through the lazily opened PDF stream (in-process)', async () => {
    const res = await handleRenderRequest({ pdfPath: writePdf(), outDir, regions: [region] });
    expect(res).toEqual({ status: 'ok', results: [{ id: ID1, status: 'ready', width: 625, height: 417 }] });
    expect(fs.existsSync(path.join(outDir, `${ID1}.png`))).toBe(true);
  });

  it("an outDir outside .../maps/<64hex>, a non-hex id, a relative path or an unopenable PDF -> { status: 'rejected' }, no file", async () => {
    const pdfPath = writePdf();
    const outside = path.join(tmp, 'elsewhere', SHA);
    fs.mkdirSync(outside, { recursive: true });
    const notHex = path.join(tmp, 'maps', 'x'.repeat(64));
    fs.mkdirSync(notHex, { recursive: true });
    const cases: unknown[] = [
      { pdfPath, outDir: outside, regions: [region] },
      { pdfPath, outDir: notHex, regions: [region] },
      { pdfPath, outDir: `${outDir}/../${SHA}`, regions: [region] },
      { pdfPath, outDir, regions: [{ ...region, id: 'z'.repeat(64) }] },
      { pdfPath, outDir, regions: [{ ...region, id: '../x' }] },
      { pdfPath: path.relative(process.cwd(), pdfPath), outDir, regions: [region] },
      { pdfPath: path.join(tmp, `${'d'.repeat(64)}.pdf`), outDir, regions: [region] },
      { pdfPath, outDir, regions: [] },
      null,
      'x',
    ];
    const garbage = path.join(tmp, `${'e'.repeat(64)}.pdf`);
    fs.writeFileSync(garbage, 'not a pdf at all');
    cases.push({ pdfPath: garbage, outDir, regions: [region] });
    for (const c of cases) expect(await handleRenderRequest(c)).toEqual({ status: 'rejected' });
    expect(fs.readdirSync(outDir)).toEqual([]);
    expect(fs.readdirSync(outside)).toEqual([]);
    expect(fs.readdirSync(notHex)).toEqual([]);
  });

  it('real child smoke: runRenderChild (tsx under vitest) -> ok, file exists', async () => {
    const res = await runRenderChild({ pdfPath: writePdf(), outDir, regions: [region] }, { log: () => undefined });
    expect(res).toEqual({ status: 'ok', results: [{ id: ID1, status: 'ready', width: 625, height: 417 }] });
    expect(ihdr(fs.readFileSync(path.join(outDir, `${ID1}.png`)))).toEqual({ width: 625, height: 417 });
  }, 30_000);
});
