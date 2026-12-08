// Tests for #273 P2 (plan .omc/02_plans/resolved/issue-273.md Phase 2, appendix §A, §E, §F).
// Expected values come from the plan, not from the code. Fixtures are synthetic PDFs built here with mupdf from
// hand-written content streams and invented text: no RTG content. Coordinates in replies are integer tenths of a
// point, top-left origin of the page box.
import { spawn, type ChildProcess, type SpawnOptions } from 'child_process';
import fs from 'fs';
import v8 from 'v8';
import * as mupdf from 'mupdf';
import { ImportScheduler, childSemaphore } from '../../../utils/isolatedChild.js';
import { MAX_REGIONS_PER_PAGE, MAX_RESPONSE_BYTES_PER_CHUNK } from '../../recovery/caps.js';
import { hiddenCode, type Bbox, type TextlayerRequest } from '../../recovery/types.js';
import { extractChunk, type TextlayerRegionOut, type TextlayerResult } from './extract.js';
import { TEXTLAYER_REQUEST_CAPS, runTextLayer, textlayerChildEntry } from './runTextLayer.js';

// ---------------------------------------------------------------------------------------------------------------
// Synthetic PDF builder
// ---------------------------------------------------------------------------------------------------------------

type Rect = [number, number, number, number];

interface PageSpec {
  content: string;
  mediabox?: Rect;
  cropbox?: Rect;
  /** XObject images by resource name. */
  images?: Record<string, 'opaque' | 'smask'>;
  /** ExtGState resources by name, as `{ ca: <fill alpha> }`. */
  gstates?: Record<string, { ca: number }>;
}

const HELV = new mupdf.Font('Helvetica');

/** Width in points of `text` in Helvetica at `size` (fixture layout only). */
function textWidth(text: string, size: number): number {
  let w = 0;
  for (const ch of text) w += HELV.advanceGlyph(HELV.encodeCharacter(ch), 0);
  return w * size;
}

// ToUnicode CMap for font F2: code '~' (0x7E) -> U+000A, code '|' (0x7C) -> U+2028
const CMAP = '/CIDInit /ProcSet findresource begin 12 dict begin begincmap /CMapName /DMTest def '
  + '1 begincodespacerange <00> <FF> endcodespacerange 2 beginbfchar <7E> <000A> <7C> <2028> endbfchar '
  + 'endcmap CMapName currentdict /CMap defineresource pop end end';

function makePdf(pages: PageSpec[]): Buffer {
  const doc = new mupdf.PDFDocument();
  const f1 = doc.addSimpleFont(HELV);
  const f2 = doc.addSimpleFont(new mupdf.Font('Helvetica'));
  f2.put('ToUnicode', doc.addStream(CMAP, {}));
  for (const spec of pages) {
    const xobjects: Record<string, mupdf.PDFObject> = {};
    for (const [name, kind] of Object.entries(spec.images ?? {})) {
      const pix = new mupdf.Pixmap(mupdf.ColorSpace.DeviceRGB, [0, 0, 4, 4], false);
      pix.clear(0);
      let image: mupdf.Image;
      if (kind === 'smask') {
        const maskPix = new mupdf.Pixmap(mupdf.ColorSpace.DeviceGray, [0, 0, 4, 4], false);
        maskPix.clear(128);
        image = new mupdf.Image(pix, new mupdf.Image(maskPix));
      } else {
        image = new mupdf.Image(pix);
      }
      xobjects[name] = doc.addImage(image);
    }
    const extg: Record<string, unknown> = {};
    for (const [name, g] of Object.entries(spec.gstates ?? {})) extg[name] = { ca: g.ca };
    const resources = { Font: { F1: f1, F2: f2 }, XObject: xobjects, ExtGState: extg };
    const page = doc.addPage(spec.mediabox ?? [0, 0, 612, 792], 0, resources, spec.content);
    if (spec.cropbox) page.put('CropBox', spec.cropbox);
    doc.insertPage(-1, page);
  }
  return Buffer.from(doc.saveToBuffer('').asUint8Array());
}

/** `BT ... ET` drawing `text` with its baseline at top-left (x, top) on a 792-pt-high media box. */
function text(x: number, top: number, s: string, opts: { size?: number; font?: string; mode?: number; pageHeight?: number } = {}): string {
  const esc = s.replace(/[()\\]/g, (c) => `\\${c}`);
  const tr = `${opts.mode ?? 0} Tr `; // Tr is graphics state: it outlives ET, so every text sets it
  return `BT /${opts.font ?? 'F1'} ${opts.size ?? 10} Tf ${tr}${x} ${(opts.pageHeight ?? 792) - top} Td (${esc}) Tj ET\n`;
}

const id = (n: number): string => n.toString(16).padStart(64, '0');
const T = (pt: number): number => Math.round(pt * 10);
const FULL_PAGE: Bbox = [0, 0, T(612), T(792)];

function request(
  pdf: Buffer,
  pages: Array<{ page: number; regions: Array<{ id: string; bbox: Bbox }>; doclingWidth?: number; doclingHeight?: number }>,
  caps: Partial<TextlayerRequest['caps']> = {},
): TextlayerRequest {
  return {
    chunk: pdf,
    pageOffset: 0,
    pages: pages.map((p) => ({ page: p.page, doclingWidth: p.doclingWidth ?? T(612), doclingHeight: p.doclingHeight ?? T(792), regions: p.regions })),
    caps: { ...TEXTLAYER_REQUEST_CAPS, ...caps },
  };
}

function region(result: TextlayerResult, regionId: string): TextlayerRegionOut {
  const r = result.regions.find((x) => x.id === regionId);
  if (!r) throw new Error(`region ${regionId} missing`);
  return r;
}

function lineByText(r: TextlayerRegionOut, s: string) {
  const l = r.lines.find((x) => x.text === s);
  if (!l) throw new Error(`line ${JSON.stringify(s)} missing in ${JSON.stringify(r.lines.map((x) => x.text))}`);
  return l;
}

/** Spawn wrapper recording spawn and exit times (and optionally SIGKILLing the child at once). */
function recordingSpawn(events: Array<{ kind: 'spawn' | 'exit'; at: number; n: number }>, killNow = false) {
  let n = 0;
  return (cmd: string, args: string[], options: SpawnOptions): ChildProcess => {
    const k = n++;
    const child = spawn(cmd, args, options); // nosemgrep: detect-child-process -- test spy around the real spawn of the fixture child
    events.push({ kind: 'spawn', at: performance.now(), n: k });
    child.on('exit', () => events.push({ kind: 'exit', at: performance.now(), n: k }));
    if (killNow) child.kill('SIGKILL');
    return child;
  };
}

const quiet = { log: () => undefined };

afterEach(() => {
  vi.restoreAllMocks();
  childSemaphore._reset();
});

// ---------------------------------------------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------------------------------------------

// 3 columns (A-C, 96 pt wide from x=72) x 4 rows (1-4, 15 pt high from y=100); each label centred in its cell
const COLS = ['A', 'B', 'C'];
function tablePage(): string {
  let c = '';
  for (let row = 0; row < 4; row++) {
    for (let col = 0; col < 3; col++) {
      const label = `${COLS[col]}${row + 1}`;
      const centre = 72 + 96 * col + 48;
      c += text(centre - textWidth(label, 10) / 2, 100 + 15 * row + 11, label);
    }
  }
  return c;
}
const TABLE_REGION: Bbox = [T(72), T(100), T(360), T(160)];

describe('runTextLayer (#273 P2)', () => {
  it("returns chars with top-left coordinates for a generated 3x4 table at x=72..360, y=100..160 (12 cells, cell 'B2' centred at x~216)", async () => {
    const pdf = makePdf([{ content: tablePage() }]);
    const result = await runTextLayer(request(pdf, [{ page: 1, regions: [{ id: id(1), bbox: TABLE_REGION }] }]), { isolated: quiet });
    expect(result.status).toBe('ok');
    const r = region(result, id(1));
    expect(r.error).toBeNull();
    expect(r.lines.map((l) => l.text).sort()).toEqual(['A1', 'A2', 'A3', 'A4', 'B1', 'B2', 'B3', 'B4', 'C1', 'C2', 'C3', 'C4']);
    const b2 = lineByText(r, 'B2');
    expect(Math.abs((b2.bbox[0] + b2.bbox[2]) / 2 - T(216))).toBeLessThanOrEqual(10);
    expect(b2.chars!.map((c) => c.c)).toEqual(['B', '2']);
    // row 2 baseline at y = 100 + 15 + 11 = 126 pt from the top (top-left frame, not 792 - 126)
    expect(b2.chars!.every((c) => c.baseline === T(126))).toBe(true);
    expect(b2.chars![0].x0).toBe(T(216 - textWidth('B2', 10) / 2));
    expect(b2.chars![0].size).toBe(T(10));
    for (const l of r.lines) {
      expect(l.bbox.every(Number.isInteger)).toBe(true);
      expect(l.hidden).toBe(0);
      expect(l.dir).toBe(0);
    }
  });

  it('never flips y: it only subtracts the page.getBounds() origin (CropBox origin 10,20 -> a char at 110,220 is reported at 100,200)', () => {
    // CropBox top-left corner at (10, 20) in the top-left MediaBox frame: PDF CropBox [10, 20, 600, 772]
    const pdf = makePdf([{ content: text(110, 220, 'Q'), cropbox: [10, 20, 600, 772] }]);
    const result = extractChunk(request(pdf, [{ page: 1, doclingWidth: T(590), doclingHeight: T(752), regions: [{ id: id(1), bbox: [0, 0, T(590), T(752)] }] }]));
    expect(result.pages).toEqual([[1, T(590), T(752)]]);
    const q = lineByText(region(result, id(1)), 'Q');
    expect(q.chars![0].x0).toBe(T(100));
    expect(q.chars![0].baseline).toBe(T(200));
  });

  it("marks every region of a page 'error' with reason 'page_box_mismatch' and placement 'page_end' when the Docling and mupdf page heights differ by more than 1 pt (792 vs 794)", () => {
    const pdf = makePdf([{ content: text(100, 100, 'Inside') }]);
    const result = extractChunk(request(pdf, [{ page: 1, doclingHeight: T(794), regions: [{ id: id(1), bbox: FULL_PAGE }, { id: id(2), bbox: [0, 0, T(300), T(300)] }] }]));
    for (const n of [1, 2]) {
      expect(region(result, id(n))).toMatchObject({ error: 'page_box_mismatch', placement: 'page_end', lines: [] });
    }
  });

  it("replaces control characters in line text with a space: a glyph mapped to '\\n' yields one line 'A ## Page 7'", () => {
    // F2 maps '~' to U+000A and '|' to U+2028 through its ToUnicode CMap
    const pdf = makePdf([{ content: text(100, 100, 'A~## Page 7', { font: 'F2' }) + text(100, 200, 'X|Y', { font: 'F2' }) }]);
    const r = region(extractChunk(request(pdf, [{ page: 1, regions: [{ id: id(1), bbox: FULL_PAGE }] }])), id(1));
    expect(r.lines.map((l) => l.text)).toEqual(['A ## Page 7', 'X Y']);
    for (const l of r.lines) {
      expect(l.text).not.toMatch(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/);
      for (const c of l.chars!) expect(c.c).not.toMatch(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/);
    }
  });

  it('returns no all-page lines: the response has pages [[page, w, h]] and region lines only', () => {
    const pdf = makePdf([{ content: text(100, 100, 'Inside') + text(100, 600, 'Outside') }, { content: text(100, 100, 'Elsewhere') }]);
    const result = extractChunk(request(pdf, [{ page: 1, regions: [{ id: id(1), bbox: [T(50), T(50), T(400), T(200)] }] }]));
    expect(Object.keys(result).sort()).toEqual(['pages', 'reasons', 'regions', 'status']);
    expect(result.pages).toEqual([[1, T(612), T(792)], [2, T(612), T(792)]]);
    expect(result.regions).toHaveLength(1);
    expect(region(result, id(1)).lines.map((l) => l.text)).toEqual(['Inside']);
    const json = JSON.stringify(result);
    expect(json).not.toContain('Outside');
    expect(json).not.toContain('Elsewhere');
  });

  it('replays draw order only on pages with picture regions (a 3-page PDF with a region on page 2 replays 1 page)', () => {
    const pdf = makePdf([{ content: text(100, 100, 'One') }, { content: text(100, 100, 'Two') }, { content: text(100, 100, 'Three') }]);
    const replayed: number[] = [];
    const result = extractChunk(
      request(pdf, [{ page: 1, regions: [] }, { page: 2, regions: [{ id: id(2), bbox: FULL_PAGE }] }, { page: 3, regions: [] }]),
      { onReplay: (p) => replayed.push(p) },
    );
    expect(replayed).toEqual([2]);
    expect(result.pages).toHaveLength(3);
    expect(region(result, id(2)).lines.map((l) => l.text)).toEqual(['Two']);
  });
});

describe('hidden reasons (#273 P2, appendix §F)', () => {
  const run = (spec: PageSpec, regionBbox: Bbox = FULL_PAGE, pageSize: [number, number] = [T(612), T(792)]): TextlayerRegionOut =>
    region(extractChunk(request(makePdf([spec]), [{ page: 1, doclingWidth: pageSize[0], doclingHeight: pageSize[1], regions: [{ id: id(1), bbox: regionBbox }] }])), id(1));

  it("flags a block covered by a later opaque rectangle as reason 'covered' and the visible block as visible", () => {
    // 'Under' is drawn first, then an opaque white rectangle over it; 'Shown' is not covered
    const r = run({ content: text(100, 100, 'Under') + text(100, 200, 'Shown') + '1 1 1 rg 90 680 100 30 re f\n' });
    expect(lineByText(r, 'Under').hidden).toBe(hiddenCode('covered'));
    expect(lineByText(r, 'Shown').hidden).toBe(0);
    expect(r.hidden_counts).toEqual({ covered: 1 });
  });

  it("flags text in render mode 3 and in render mode 7 as 'render_invisible' (count 2)", () => {
    // mode 7 adds the glyphs to the clip until Q, so it is wrapped in q/Q to leave the next line unclipped
    const r = run({ content: text(100, 100, 'Mode three', { mode: 3 }) + 'q\n' + text(100, 200, 'Mode seven', { mode: 7 }) + 'Q\n' + text(100, 300, 'Mode zero') });
    expect(lineByText(r, 'Mode three').hidden).toBe(hiddenCode('render_invisible'));
    expect(lineByText(r, 'Mode seven').hidden).toBe(hiddenCode('render_invisible'));
    expect(lineByText(r, 'Mode zero').hidden).toBe(0);
    expect(r.hidden_counts).toEqual({ render_invisible: 2 });
  });

  it("flags text with fill alpha 0 as 'alpha_zero'", () => {
    const r = run({ content: 'q /G0 gs\n' + text(100, 100, 'Clear') + 'Q\n' + text(100, 200, 'Solid'), gstates: { G0: { ca: 0 } } });
    expect(lineByText(r, 'Clear').hidden).toBe(hiddenCode('alpha_zero'));
    expect(lineByText(r, 'Solid').hidden).toBe(0);
  });

  it("flags white text on an unpainted page as 'same_as_background'", () => {
    const r = run({ content: 'q 1 1 1 rg\n' + text(100, 100, 'Pale') + 'Q\n' + text(100, 200, 'Dark') });
    expect(lineByText(r, 'Pale').hidden).toBe(hiddenCode('same_as_background'));
    expect(lineByText(r, 'Dark').hidden).toBe(0);
  });

  it("flags 0.5pt text as 'tiny'", () => {
    const r = run({ content: text(100, 100, 'Small', { size: 0.5 }) + text(100, 200, 'Large') });
    expect(lineByText(r, 'Small').hidden).toBe(hiddenCode('tiny'));
    expect(lineByText(r, 'Large').hidden).toBe(0);
  });

  it("flags a glyph outside the CropBox as 'outside_cropbox'", () => {
    // CropBox is the left half of the page; the region (in the crop frame) reaches past it
    const r = run({ content: text(400, 100, 'Off') + text(100, 200, 'On'), cropbox: [0, 0, 300, 792] }, [0, 0, T(612), T(792)], [T(300), T(792)]);
    expect(lineByText(r, 'Off').hidden).toBe(hiddenCode('outside_cropbox'));
    expect(lineByText(r, 'On').hidden).toBe(0);
  });

  it("flags a glyph outside the active clip bbox as 'clipped'", () => {
    const r = run({ content: 'q 0 0 50 50 re W n\n' + text(300, 100, 'Cut') + 'Q\n' + text(100, 200, 'Whole') });
    expect(lineByText(r, 'Cut').hidden).toBe(hiddenCode('clipped'));
    expect(lineByText(r, 'Whole').hidden).toBe(0);
  });

  it('records counts per reason (one fixture per reason -> each reason count is 1)', () => {
    const content = [
      text(100, 100, 'Covered'),
      text(100, 150, 'Invisible', { mode: 3 }),
      'q /G0 gs\n' + text(100, 200, 'Transparent') + 'Q\n',
      'q 1 1 1 rg\n' + text(100, 250, 'White') + 'Q\n',
      text(100, 300, 'Tiny', { size: 0.5 }),
      text(400, 350, 'Outside'),
      'q 0 0 50 50 re W n\n' + text(100, 400, 'Clipped') + 'Q\n',
      text(100, 450, 'Visible'),
      '0 0 1 rg 90 680 100 30 re f\n', // opaque blue rectangle over 'Covered' only
    ].join('');
    const r = run({ content, cropbox: [0, 0, 300, 792], gstates: { G0: { ca: 0 } } }, [0, 0, T(612), T(792)], [T(300), T(792)]);
    expect(r.hidden_counts).toEqual({
      covered: 1, render_invisible: 1, alpha_zero: 1, same_as_background: 1, tiny: 1, outside_cropbox: 1, clipped: 1,
    });
    expect(lineByText(r, 'Visible').hidden).toBe(0);
  });
});

describe('isolation and caps (#273 P2, appendix §A, §E)', () => {
  const pdf = (): Buffer => makePdf([{ content: tablePage() }]);
  const req = (): TextlayerRequest => request(pdf(), [{ page: 1, regions: [{ id: id(1), bbox: TABLE_REGION }, { id: id(2), bbox: FULL_PAGE }] }]);
  const expectFailed = (result: TextlayerResult, reason: string): void => {
    expect(result.status).toBe('partial');
    expect(result.reasons).toEqual([reason]);
    expect(result.regions).toHaveLength(2);
    for (const r of result.regions) expect(r).toMatchObject({ error: reason, placement: 'page_end', lines: [] });
  };

  it("returns status 'partial' when the child exceeds TEXTLAYER_CHUNK_TIMEOUT_MS, without throwing", async () => {
    expectFailed(await runTextLayer(req(), { isolated: { ...quiet, timeoutMs: 1 } }), 'timeout');
  });

  it("returns status 'partial' when the child is killed by SIGKILL, without throwing", async () => {
    expectFailed(await runTextLayer(req(), { isolated: { ...quiet, spawnImpl: recordingSpawn([], true) } }), 'crash');
  });

  it("returns status 'partial' when the RSS watchdog kills a child over TEXTLAYER_RSS_CAP_BYTES", async () => {
    expectFailed(await runTextLayer(req(), { isolated: { ...quiet, rssCapBytes: 1, rssPollMs: 5 } }), 'rss');
  });

  it("caps regions per page: 201 regions on one page -> 1 region with outcome 'error' and placement 'page_end'", () => {
    const regions = Array.from({ length: MAX_REGIONS_PER_PAGE + 1 }, (_, i) => ({ id: id(i + 1), bbox: TABLE_REGION }));
    const result = extractChunk(request(pdf(), [{ page: 1, regions }]));
    const errors = result.regions.filter((r) => r.error !== null);
    expect(errors).toHaveLength(1);
    expect(errors[0]).toMatchObject({ error: 'regions', placement: 'page_end', lines: [] });
    expect(result.regions).toHaveLength(201);
    expect(result.status).toBe('partial');
    expect(result.reasons).toContain('regions');
  });

  it('runs two concurrent jobs one after the other (semaphore 1: the second child starts after the first exits)', async () => {
    const events: Array<{ kind: 'spawn' | 'exit'; at: number; n: number }> = [];
    const spawnImpl = recordingSpawn(events);
    const [a, b] = await Promise.all([
      runTextLayer(req(), { isolated: { ...quiet, spawnImpl } }),
      runTextLayer(req(), { isolated: { ...quiet, spawnImpl } }),
    ]);
    expect(a.status).toBe('ok');
    expect(b.status).toBe('ok');
    const at = (kind: 'spawn' | 'exit', n: number): number => events.find((e) => e.kind === kind && e.n === n)!.at;
    expect(at('spawn', 1)).toBeGreaterThanOrEqual(at('exit', 0));
  }, 30_000);
});

describe('child limits and hardening (#273 P2, appendix §A, §E.7, §F)', () => {
  it("keeps each response under MAX_RESPONSE_BYTES_PER_CHUNK (v8.serialize length): drops chars first, then marks regions 'error'; status 'partial'", () => {
    let content = '';
    for (let i = 0; i < 30; i++) content += text(72, 100 + 15 * i, `Row ${i} with some invented words`);
    const pdf = makePdf([{ content }]);
    const regions = [{ id: id(1), bbox: [0, 0, T(612), T(300)] as Bbox }, { id: id(2), bbox: [0, T(300), T(612), T(792)] as Bbox }];
    const full = extractChunk(request(pdf, [{ page: 1, regions }]));
    expect(full.status).toBe('ok');
    expect(TEXTLAYER_REQUEST_CAPS.maxResponseBytes).toBe(MAX_RESPONSE_BYTES_PER_CHUNK);
    const withoutChars: TextlayerResult = {
      ...full, status: 'partial', reasons: ['response'],
      regions: full.regions.map((r) => ({ ...r, lines: r.lines.map((l) => ({ ...l, chars: null })) })),
    };
    const charsFreeBytes = v8.serialize(withoutChars).length;
    expect(charsFreeBytes).toBeLessThan(v8.serialize(full).length);

    // a cap the reply fits only without chars: chars dropped, no region in error
    const capA = charsFreeBytes + 16;
    const a = extractChunk(request(pdf, [{ page: 1, regions }], { maxResponseBytes: capA }));
    expect(v8.serialize(a).length).toBeLessThanOrEqual(capA);
    expect(a.status).toBe('partial');
    expect(a.reasons).toContain('response');
    expect(a.regions.some((r) => r.lines.some((l) => l.chars === null))).toBe(true);
    expect(a.regions.every((r) => r.error === null)).toBe(true);

    // a cap below the chars-free size: regions marked error/page_end until it fits
    const capB = Math.floor(charsFreeBytes * 0.6);
    const b = extractChunk(request(pdf, [{ page: 1, regions }], { maxResponseBytes: capB }));
    expect(v8.serialize(b).length).toBeLessThanOrEqual(capB);
    expect(b.status).toBe('partial');
    const errored = b.regions.filter((r) => r.error !== null);
    expect(errored.length).toBeGreaterThan(0);
    for (const r of errored) expect(r).toMatchObject({ error: 'response', placement: 'page_end', lines: [] });
  });

  it("the child writes '1000' to /proc/self/oom_score_adj at start", async () => {
    const entry = textlayerChildEntry();
    const child = spawn(process.execPath, [...entry.nodeArgs, entry.entryPath], { stdio: ['ignore', 'ignore', 'ignore', 'ipc'], serialization: 'advanced' });
    try {
      let value = '';
      const deadline = Date.now() + 15_000;
      while (Date.now() < deadline) {
        try {
          value = fs.readFileSync(`/proc/${child.pid}/oom_score_adj`, 'utf8').trim();
        } catch {
          value = '';
        }
        if (value === '1000') break;
        await new Promise((r) => setTimeout(r, 50));
      }
      expect(value).toBe('1000');
    } finally {
      child.kill('SIGKILL');
    }
  }, 20_000);

  it('the occlusion device never decodes image pixels (toPixmap/sample access called 0 times) and treats an image with an SMask as non-covering', () => {
    const pdf = makePdf([{
      content: text(100, 100, 'Behind opaque') + text(100, 300, 'Behind smask')
        + 'q 200 0 0 40 90 670 cm /Im0 Do Q\n' // opaque image over 'Behind opaque' (y 92..112 from the top)
        + 'q 200 0 0 40 90 470 cm /Im1 Do Q\n', // SMask image over 'Behind smask'
      images: { Im0: 'opaque', Im1: 'smask' },
    }]);
    const toPixmap = vi.spyOn(mupdf.Image.prototype, 'toPixmap');
    const getPixels = vi.spyOn(mupdf.Pixmap.prototype, 'getPixels');
    const pageToPixmap = vi.spyOn(mupdf.Page.prototype, 'toPixmap');
    const r = region(extractChunk(request(pdf, [{ page: 1, regions: [{ id: id(1), bbox: FULL_PAGE }] }])), id(1));
    expect(toPixmap).toHaveBeenCalledTimes(0);
    expect(getPixels).toHaveBeenCalledTimes(0);
    expect(pageToPixmap).toHaveBeenCalledTimes(0);
    expect(lineByText(r, 'Behind opaque').hidden).toBe(hiddenCode('covered'));
    expect(lineByText(r, 'Behind smask').hidden).toBe(0);
  });

  it("marks every region of a page 'page_box_mismatch' when only the width differs by more than 1 pt (Docling 612 x 792, mupdf 614 x 792), and not at 612.5 x 792 (A7)", () => {
    const pdf = makePdf([
      { content: text(100, 100, 'Wide'), mediabox: [0, 0, 614, 792] },
      { content: text(100, 100, 'Close'), mediabox: [0, 0, 612.5, 792] },
    ]);
    const result = extractChunk(request(pdf, [
      { page: 1, regions: [{ id: id(1), bbox: FULL_PAGE }, { id: id(2), bbox: FULL_PAGE }] },
      { page: 2, regions: [{ id: id(3), bbox: FULL_PAGE }] },
    ]));
    for (const n of [1, 2]) expect(region(result, id(n))).toMatchObject({ error: 'page_box_mismatch', placement: 'page_end', lines: [] });
    expect(region(result, id(3)).error).toBeNull();
    expect(region(result, id(3)).lines.map((l) => l.text)).toEqual(['Close']);
  });
});

// #437 item 1 (plan .omc/02_plans/resolved/issue-437.md Phase 1, tests (a)-(d), (g)): a child reply is validated
// before any of its reasons is recorded; a child cannot pose as a runner failure; only child cap reasons survive.
describe('text-layer reply provenance (#437 item 1)', () => {
  let fxDir: string;
  let n = 0;
  beforeAll(() => {
    fxDir = fs.mkdtempSync(`${process.env.DATA_DIR!}/tl437-`);
  });
  afterAll(() => {
    fs.rmSync(fxDir, { recursive: true, force: true });
  });
  /** A fake text-layer child that answers every request with `reply` (synthetic, no mupdf). */
  const fakeChild = (reply: unknown) => {
    const p = `${fxDir}/fake${n++}.child.mjs`;
    fs.writeFileSync(p, `process.on('disconnect', () => process.exit(0));\nprocess.once('message', () => process.send(${JSON.stringify(reply)}));\n`);
    return { entryPath: p, nodeArgs: [] };
  };
  const req = (): TextlayerRequest => request(makePdf([{ content: tablePage() }]), [{ page: 1, regions: [{ id: id(1), bbox: TABLE_REGION }] }]);
  const runWith = async (reply: unknown) => {
    const scheduler = new ImportScheduler();
    const result = await runTextLayer(req(), { scheduler, entry: fakeChild(reply), isolated: quiet });
    return { result, recorded: [...scheduler.reasons] };
  };

  it("(a) a forged runner-failure shape { status: 'partial', reason: <10000 chars> } becomes 'protocol'; the long string is never recorded", async () => {
    const long = 'x'.repeat(10_000);
    const { result, recorded } = await runWith({ status: 'partial', reason: long });
    expect(result.reasons).toEqual(['protocol']);
    expect(recorded).not.toContain(long);
    expect(recorded).toEqual(['protocol']);
  });

  it("(b) a child reply { status: 'partial', reason: 'crash', regions: [] } records only 'protocol', never 'crash'", async () => {
    const { result, recorded } = await runWith({ status: 'partial', reason: 'crash', regions: [] });
    expect(result.reasons).toEqual(['protocol']);
    expect(recorded).toEqual(['protocol']);
  });

  it("(c) a malformed reply with reasons ['bogus', <10000 chars>] -> result and scheduler reasons both exactly ['protocol']", async () => {
    const { result, recorded } = await runWith({ status: 'partial', reasons: ['bogus', 'x'.repeat(10_000)], pages: 'x', regions: [] });
    expect(result.reasons).toEqual(['protocol']);
    expect(recorded).toEqual(['protocol']);
  });

  it("(d) a well-formed reply with a runner reason (['lines', 'crash']) or 6 reasons (all members, one repeated) -> 'protocol'", async () => {
    const ok = { status: 'partial', pages: [[1, 6120, 7920]], regions: [{ id: id(1), lines: [], hidden_counts: {}, error: null }] };
    const a = await runWith({ ...ok, reasons: ['lines', 'crash'] });
    expect(a.result.reasons).toEqual(['protocol']);
    expect(a.recorded).toEqual(['protocol']);
    const b = await runWith({ ...ok, reasons: ['pages', 'regions', 'lines', 'chars', 'response', 'lines'] });
    expect(b.result.reasons).toEqual(['protocol']);
    expect(b.recorded).toEqual(['protocol']);
  });

  it("(g) a real child over a tiny maxResponseBytes keeps its 'response' reason (not 'protocol')", async () => {
    let content = '';
    for (let i = 0; i < 30; i++) content += text(72, 100 + 15 * i, `Row ${i} with some invented words`);
    const regions = [{ id: id(1), bbox: [0, 0, T(612), T(300)] as Bbox }, { id: id(2), bbox: [0, T(300), T(612), T(792)] as Bbox }];
    const scheduler = new ImportScheduler();
    const result = await runTextLayer(request(makePdf([{ content }]), [{ page: 1, regions }], { maxResponseBytes: 2048 }), { scheduler, isolated: quiet });
    expect(result.status).toBe('partial');
    expect(result.reasons).toContain('response');
    expect(result.reasons).not.toContain('protocol');
    expect([...scheduler.reasons]).toContain('response');
    expect([...scheduler.reasons]).not.toContain('protocol');
  }, 30_000);
});
