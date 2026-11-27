// #273 P1 tests (plan .omc/02_plans/resolved/issue-273.md Phase 1, appendix §B.2, §C, §E.5; O25; C11-1, C11-2).
// Expected values come from the plan, not from the code. Fixtures are synthetic: no RTG text.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import path from 'path';
import v8 from 'v8';
import vm from 'vm';
import { execFile } from 'child_process';
import {
  DoclingHttpConverter,
  DoclingMdOverCapError,
  normalizeDoclingHeadings,
} from './DoclingHttpConverter.js';
import { regionId } from '../recovery/codec.js';
import { DOCLING_MAX_RESPONSE_BYTES, DOCLING_RESPONSE_HEAP_PER_BYTE } from '../recovery/caps.js';
import type { PageSize, PictureRegion } from '../recovery/types.js';
// Recorded from docling-serve v1.13.0 (the production sidecar image) on 2026-11-10: a generated 4-page PDF (page 1:
// heading, paragraph, one noise image; page 2 blank; page 3: paragraph and two noise images; page 4: a text line
// starting '# ' and a literal '__DM_PAGE_BREAK__'), posted with the convertChunk form fields, image_export_mode=
// placeholder and md_page_break_placeholder '__DM_PAGE_BREAK_0123456789abcdef__'. Synthetic text only.
import recorded from './__fixtures__/docling-placeholder-synthetic.json';

const TEST_UPLOAD_DIR = path.resolve(process.env.UPLOAD_TEMP_DIR || './temp-uploads');
const TEST_FILE = path.join(TEST_UPLOAD_DIR, 'test.pdf');
const NONCE = '0123456789abcdef';
const SENTINEL = `__DM_PAGE_BREAK_${NONCE}__`;
const SHA_A = 'a'.repeat(64);
const SHA_B = 'b'.repeat(64);

vi.mock('fs/promises', () => ({
  default: {
    readFile: vi.fn().mockResolvedValue(Buffer.from('%PDF-fake')),
    unlink: vi.fn().mockResolvedValue(undefined),
    stat: vi.fn().mockResolvedValue({ size: 9 }),
    // #333 (S9): multi-chunk scratch lives in a private mkdtemp dir under UPLOAD_TEMP_DIR, removed with rm
    mkdir: vi.fn().mockResolvedValue(undefined),
    mkdtemp: vi.fn(async (prefix: string) => `${prefix}test`),
    rm: vi.fn().mockResolvedValue(undefined),
  },
}));

// qpdf never runs: --show-npages answers '1' unless a test overrides it (mockPages).
vi.mock('child_process', () => ({
  execFile: vi.fn((_cmd: string, args: string[], cb: (err: null, stdout: string, stderr: string) => void) => {
    cb(null, args.includes('--show-npages') ? '1\n' : '', '');
  }),
}));

function mockPages(totalPages: number) {
  vi.mocked(execFile).mockImplementationOnce(((_cmd: unknown, _args: unknown, cb: (e: null, o: string, s: string) => void) =>
    cb(null, `${totalPages}\n`, '')) as never);
}

function responseFromText(text: string) {
  const bytes = new TextEncoder().encode(text);
  return {
    ok: true,
    status: 200,
    headers: { get: () => null },
    arrayBuffer: async () => bytes.buffer as ArrayBuffer,
    text: async () => text,
  };
}

function response(body: unknown) {
  return responseFromText(JSON.stringify(body));
}

// ---- synthetic Docling documents ----
interface Item { page: number; picture?: { l: number; t: number; r: number; b: number; origin?: string } }

/**
 * A Docling-shaped chunk response: body children in the given order (texts and pictures), Docling page sizes for
 * pages 1..pageCount, and the md the caller passes (sentinels and `<!-- image -->` lines as Docling emits them).
 */
function doclingDoc(items: Item[], md: string, pageCount: number, size = { width: 612, height: 792 }) {
  const texts: unknown[] = [];
  const pictures: unknown[] = [];
  const children: unknown[] = [];
  for (const it of items) {
    if (it.picture) {
      const { origin = 'BOTTOMLEFT', ...bbox } = it.picture;
      children.push({ $ref: `#/pictures/${pictures.length}` });
      pictures.push({
        self_ref: `#/pictures/${pictures.length}`, children: [], captions: [], content_layer: 'body', label: 'picture',
        prov: [{ page_no: it.page, bbox: { ...bbox, coord_origin: origin }, charspan: [0, 0] }],
      });
    } else {
      children.push({ $ref: `#/texts/${texts.length}` });
      texts.push({
        self_ref: `#/texts/${texts.length}`, children: [], content_layer: 'body', label: 'text', text: 'synthetic',
        prov: [{ page_no: it.page, bbox: { l: 72, t: 700, r: 300, b: 680, coord_origin: 'BOTTOMLEFT' }, charspan: [0, 9] }],
      });
    }
  }
  const pages: Record<string, unknown> = {};
  for (let p = 1; p <= pageCount; p++) pages[String(p)] = { size, page_no: p };
  return {
    document: {
      md_content: md,
      json_content: { body: { self_ref: '#/body', children, content_layer: 'body' }, groups: [], texts, pictures, tables: [], pages },
    },
    status: 'success',
  };
}

/** One text item per page 1..n, md 'text <p>' per page joined by the sentinel paragraphs. */
function pagePerItemChunk(n: number, label: (p: number) => string = (p) => `text of page ${p}`) {
  const items = Array.from({ length: n }, (_, i) => ({ page: i + 1 }));
  const md = items.map((it) => label(it.page)).join(`\n\n${SENTINEL}\n\n`);
  return doclingDoc(items, md, n);
}

function markers(md: string): number[] {
  return [...md.matchAll(/^## Page (\d+)$/gm)].map((m) => Number(m[1]));
}

function tokens(md: string): string[] {
  return [...md.matchAll(/^<!-- dm:pic ([0-9a-f]{64}) -->$/gm)].map((m) => m[1]);
}

/** The md of one `## Page n` section (up to the next marker). */
function section(md: string, page: number): string {
  const start = md.indexOf(`## Page ${page}\n`);
  if (start < 0) return '';
  const next = md.indexOf('\n## Page ', start + 1);
  return md.slice(start, next < 0 ? undefined : next);
}

describe('DoclingHttpConverter (#273 P1)', () => {
  beforeEach(() => {
    process.env.DOCLING_URL = 'http://localhost:5001';
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.clearAllMocks();
  });

  it("emits absolute ## Page markers across chunks: chunk 2 of a 60-page PDF starts with '## Page 51' (expected markers 1..60, no duplicates)", async () => {
    mockPages(60);
    vi.stubGlobal('fetch', vi.fn()
      .mockResolvedValueOnce(response(pagePerItemChunk(50)))
      .mockResolvedValueOnce(response(pagePerItemChunk(10))));
    const result = await new DoclingHttpConverter().convert(TEST_FILE, { nonce: NONCE });
    expect(markers(result.markdown)).toEqual(Array.from({ length: 60 }, (_, i) => i + 1));
    // Chunk 2's own page 1 text sits under the absolute marker 51.
    expect(section(result.markdown, 51)).toBe('## Page 51\n\ntext of page 1\n');
    expect(result.chunkMeta?.map((c) => [c.pageOffset, c.markers])).toEqual([[0, 'body'], [50, 'body']]);
  });

  it("labels the page after each body page transition: body items on pages 3,3,4 -> sentinel becomes '## Page 4' (not chunk-relative 2)", async () => {
    const md = `first on 3\n\nsecond on 3\n\n${SENTINEL}\n\nthird on 4`;
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(response(doclingDoc([{ page: 3 }, { page: 3 }, { page: 4 }], md, 4))));
    const result = await new DoclingHttpConverter().convert(TEST_FILE, { nonce: NONCE });
    expect(markers(result.markdown)).toEqual([3, 4]);
    expect(section(result.markdown, 4)).toContain('third on 4');
    expect(section(result.markdown, 3)).toContain('second on 3');
  });

  it('a blank page (no body items) gets no marker: items on pages 1,1,3 -> markers 1 and 3, the page-3 text under 3', async () => {
    const md = `a\n\nb\n\n${SENTINEL}\n\nc on 3`;
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(response(doclingDoc([{ page: 1 }, { page: 1 }, { page: 3 }], md, 3))));
    const result = await new DoclingHttpConverter().convert(TEST_FILE, { nonce: NONCE });
    expect(markers(result.markdown)).toEqual([1, 3]);
    expect(section(result.markdown, 3)).toContain('c on 3');
  });

  it('falls back to the formula markers pageOffset+k+1 when the sentinel count differs from the body transitions', async () => {
    // Body: pages 1 and 2 (one transition); md has two sentinels.
    const md = `a\n\n${SENTINEL}\n\nb\n\n${SENTINEL}\n\nc`;
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(response(doclingDoc([{ page: 1 }, { page: 2 }], md, 3))));
    const result = await new DoclingHttpConverter().convert(TEST_FILE, { nonce: NONCE });
    expect(markers(result.markdown)).toEqual([1, 2, 3]);
    expect(result.chunkMeta?.[0].markers).toBe('formula');
  });

  it('keeps an image-dominant page and its next page: a fixture where page 5 is 80% picture keeps page 5 and page 6 text intact', async () => {
    // Page 100x100 points; the picture covers 80x100 = 80% of page 5.
    const items: Item[] = [1, 2, 3, 4].map((page) => ({ page }));
    items.push({ page: 5 }, { page: 5, picture: { l: 0, t: 100, r: 80, b: 0 } }, { page: 6 });
    const md = ['p1', 'p2', 'p3', 'p4'].join(`\n\n${SENTINEL}\n\n`)
      + `\n\n${SENTINEL}\n\npage five caption text\n\n<!-- image -->\n\n${SENTINEL}\n\npage six body text`;
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(response(doclingDoc(items, md, 6, { width: 100, height: 100 }))));
    const result = await new DoclingHttpConverter().convert(TEST_FILE, { nonce: NONCE, pdfSha256: SHA_A });
    expect(result.imagePageAnalysis.find((p) => p.pageNo === 5)?.isImageDominant).toBe(true);
    expect(section(result.markdown, 5)).toContain('page five caption text');
    expect(section(result.markdown, 6)).toContain('page six body text');
    expect(markers(result.markdown)).toEqual([1, 2, 3, 4, 5, 6]);
  });

  it('replaces the k-th <!-- image --> with <!-- dm:pic <regionId> --> in body order (3 pictures -> 3 tokens, ids match regions[0..2])', async () => {
    const items: Item[] = [
      { page: 1 },
      { page: 1, picture: { l: 10, t: 700, r: 110, b: 600 } },
      { page: 1, picture: { l: 200, t: 500, r: 300, b: 400 } },
      { page: 2 },
      { page: 2, picture: { l: 50, t: 300, r: 150, b: 200 } },
    ];
    const md = `intro\n\n<!-- image -->\n\n<!-- image -->\n\n${SENTINEL}\n\npage two\n\n<!-- image -->`;
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(response(doclingDoc(items, md, 2))));
    const result = await new DoclingHttpConverter().convert(TEST_FILE, { nonce: NONCE, pdfSha256: SHA_A });
    const regions = result.regions as PictureRegion[];
    expect(regions).toHaveLength(3);
    expect(tokens(result.markdown)).toEqual(regions.map((r) => r.id));
    expect(regions.map((r) => r.placement)).toEqual(['token', 'token', 'token']);
    // Ids per appendix §B.2 (flip with h=792, round to 0.5, ordinal 0).
    expect(regions[0].id).toBe(regionId(SHA_A, 1, [10, 92, 110, 192], 0));
    expect(regions[1].id).toBe(regionId(SHA_A, 1, [200, 292, 300, 392], 0));
    expect(regions[2].id).toBe(regionId(SHA_A, 2, [50, 492, 150, 592], 0));
    expect(result.markdown).not.toContain('<!-- image -->');
  });

  it("falls back to placement page_end when token count != picture count (2 tokens, 3 pictures -> all 3 regions placement 'page_end')", async () => {
    const items: Item[] = [
      { page: 1 },
      { page: 1, picture: { l: 10, t: 700, r: 110, b: 600 } },
      { page: 1, picture: { l: 200, t: 500, r: 300, b: 400 } },
      { page: 1, picture: { l: 50, t: 300, r: 150, b: 200 } },
    ];
    const md = 'intro\n\n<!-- image -->\n\n<!-- image -->';
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(response(doclingDoc(items, md, 1))));
    const result = await new DoclingHttpConverter().convert(TEST_FILE, { nonce: NONCE, pdfSha256: SHA_A });
    expect(result.regions?.map((r) => r.placement)).toEqual(['page_end', 'page_end', 'page_end']);
    expect(tokens(result.markdown)).toEqual([]);
    expect(result.markdown).not.toContain('<!-- image -->');
    expect(result.chunkMeta?.[0].tokenMismatch).toBe(true);
  });

  it('sends image_export_mode=placeholder in the form data', async () => {
    const forms: FormData[] = [];
    vi.stubGlobal('fetch', vi.fn().mockImplementation((_u: string, init: RequestInit) => {
      forms.push(init.body as FormData);
      return Promise.resolve(response(pagePerItemChunk(1)));
    }));
    await new DoclingHttpConverter().convert(TEST_FILE, { nonce: NONCE });
    expect(forms[0].get('image_export_mode')).toBe('placeholder');
  });

  it("neutralises forged markers in Docling text: '## Page 7', '<!-- dm:block x -->' and a line-start '[Recovered ' are replaced with fullwidth forms before the converter adds its own", async () => {
    const md = '## Page 7\n\n<!-- dm:block x -->\n\n[Recovered table, PDF p.9, high confidence]\n\nbody';
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(response(doclingDoc([{ page: 1 }], md, 1))));
    const result = await new DoclingHttpConverter().convert(TEST_FILE, { nonce: NONCE });
    expect(markers(result.markdown)).toEqual([1]);
    expect(result.markdown).toContain('＃＃ Page 7');
    expect(result.markdown).toContain('＜!-- dm:block x --＞');
    expect(result.markdown).toContain('\n［Recovered table');
    expect(result.markdown).not.toMatch(/^\[Recovered /m);
  });

  it('computes regionId from opts.pdfSha256 (two different pdfSha256 values -> different ids for the same bbox)', async () => {
    const doc = () => response(doclingDoc([{ page: 1, picture: { l: 10, t: 700, r: 110, b: 600 } }], '<!-- image -->', 1));
    vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce(doc()).mockResolvedValueOnce(doc()));
    const a = await new DoclingHttpConverter().convert(TEST_FILE, { nonce: NONCE, pdfSha256: SHA_A });
    const b = await new DoclingHttpConverter().convert(TEST_FILE, { nonce: NONCE, pdfSha256: SHA_B });
    expect(a.regions?.[0].id).toBe(regionId(SHA_A, 1, [10, 92, 110, 192], 0));
    expect(b.regions?.[0].id).toBe(regionId(SHA_B, 1, [10, 92, 110, 192], 0));
    expect(a.regions?.[0].id).not.toBe(b.regions?.[0].id);
  });

  it('awaits onChunk once per chunk, in order, before requesting the next chunk (a 120-page PDF -> pageOffsets 0, 50, 100)', async () => {
    mockPages(120);
    const events: string[] = [];
    vi.stubGlobal('fetch', vi.fn().mockImplementation(() => {
      events.push('fetch');
      return Promise.resolve(response(doclingDoc([{ page: 1, picture: { l: 10, t: 700, r: 110, b: 600 } }], 'x\n\n<!-- image -->', 1)));
    }));
    const onChunk = vi.fn(async (buf: Buffer, offset: number, regions: PictureRegion[], sizes: PageSize[]) => {
      events.push(`start ${offset}`);
      await new Promise((r) => setTimeout(r, 5));
      events.push(`end ${offset} ${Buffer.isBuffer(buf)} ${regions.map((r) => r.page).join(',')} ${sizes.map((s) => s.page).join(',')}`);
    });
    await new DoclingHttpConverter().convert(TEST_FILE, { nonce: NONCE, pdfSha256: SHA_A, onChunk });
    expect(events).toEqual([
      'fetch', 'start 0', 'end 0 true 1 1',
      'fetch', 'start 50', 'end 50 true 51 51',
      'fetch', 'start 100', 'end 100 true 101 101',
    ]);
  });

  it('flips Docling BOTTOMLEFT bboxes to top-left with the Docling page height before rounding and hashing (page h=792, top=700, bottom=600 -> t=92, b=192)', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(response(
      doclingDoc([{ page: 1, picture: { l: 10.2, t: 700, r: 110.3, b: 600 } }], '<!-- image -->', 1))));
    const result = await new DoclingHttpConverter().convert(TEST_FILE, { nonce: NONCE, pdfSha256: SHA_A });
    const region = result.regions?.[0] as PictureRegion;
    // Stored in integer tenths of a point (types.ts); the id hashes the 0.5 pt points.
    expect(region.bbox).toEqual([100, 920, 1105, 1920]);
    expect(region.pageSize).toEqual([6120, 7920]);
    expect(region.id).toBe(regionId(SHA_A, 1, [10, 92, 110.5, 192], 0));
  });

  it('two stacked pictures with the same bbox on one page -> 2 regions with ordinals 0 and 1, distinct regionIds, 2 dm:pic tokens', async () => {
    const pic = { l: 10, t: 700, r: 110, b: 600 };
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(response(
      doclingDoc([{ page: 1, picture: pic }, { page: 1, picture: pic }], '<!-- image -->\n\n<!-- image -->', 1))));
    const result = await new DoclingHttpConverter().convert(TEST_FILE, { nonce: NONCE, pdfSha256: SHA_A });
    const regions = result.regions as PictureRegion[];
    expect(regions.map((r) => r.ordinal)).toEqual([0, 1]);
    expect(regions[0].id).not.toBe(regions[1].id);
    expect(regions[1].id).toBe(regionId(SHA_A, 1, [10, 92, 110, 192], 1));
    expect(tokens(result.markdown)).toEqual([regions[0].id, regions[1].id]);
  });

  it("sends md_page_break_placeholder '__DM_PAGE_BREAK_<nonce>__' (per-conversion nonce, 16 hex)", async () => {
    const forms: FormData[] = [];
    vi.stubGlobal('fetch', vi.fn().mockImplementation((_u: string, init: RequestInit) => {
      forms.push(init.body as FormData);
      return Promise.resolve(response(pagePerItemChunk(1)));
    }));
    const converter = new DoclingHttpConverter();
    await converter.convert(TEST_FILE, { nonce: NONCE });
    await converter.convert(TEST_FILE);
    await converter.convert(TEST_FILE);
    expect(forms[0].get('md_page_break_placeholder')).toBe(SENTINEL);
    const fresh = [forms[1].get('md_page_break_placeholder'), forms[2].get('md_page_break_placeholder')];
    for (const s of fresh) expect(s).toMatch(/^__DM_PAGE_BREAK_[0-9a-f]{16}__$/);
    expect(fresh[0]).not.toBe(fresh[1]);
  });

  it("a literal '__DM_PAGE_BREAK__' inside Docling text adds no page marker (marker count unchanged) and is neutralised", async () => {
    const md = `a\n\n__DM_PAGE_BREAK__\n\nb __DM_PAGE_BREAK_${NONCE}__ c\n\n${SENTINEL}\n\nd`;
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(response(doclingDoc([{ page: 1 }, { page: 2 }], md, 2))));
    const result = await new DoclingHttpConverter().convert(TEST_FILE, { nonce: NONCE });
    expect(markers(result.markdown)).toEqual([1, 2]);
    expect(result.markdown).not.toContain('__DM_PAGE_BREAK');
    expect(result.markdown).toContain('＿＿DM_PAGE_BREAK__');
    expect(result.chunkMeta?.[0].markers).toBe('body');
  });

  it('returns pageSizes with the Docling page heights for each chunk page', async () => {
    mockPages(52);
    const chunk2 = pagePerItemChunk(2);
    (chunk2.document.json_content.pages as Record<string, unknown>)['2'] = { size: { width: 500, height: 700 }, page_no: 2 };
    vi.stubGlobal('fetch', vi.fn()
      .mockResolvedValueOnce(response(pagePerItemChunk(50)))
      .mockResolvedValueOnce(response(chunk2)));
    const result = await new DoclingHttpConverter().convert(TEST_FILE, { nonce: NONCE });
    const sizes = result.pageSizes as PageSize[];
    expect(sizes.map((s) => s.page)).toEqual(Array.from({ length: 52 }, (_, i) => i + 1));
    // Integer tenths of a point (types.ts PageSize).
    expect(sizes[50]).toEqual({ page: 51, width: 6120, height: 7920 });
    expect(sizes[51]).toEqual({ page: 52, width: 5000, height: 7000 });
  });

  it('recorded docling-serve response: the custom placeholder comes back verbatim as whole lines, one <!-- image --> per body picture', async () => {
    const md = recorded.document.md_content;
    const lines = md.split('\n');
    // Sentinels = body page transitions (1 -> 3 -> 4; blank page 2 has no items, so no sentinel of its own).
    expect(lines.filter((l) => l === SENTINEL)).toHaveLength(2);
    expect(md.split(SENTINEL)).toHaveLength(3); // never inside a line
    expect(lines.filter((l) => l === '<!-- image -->')).toHaveLength(recorded.document.json_content.pictures.length);
    // Docling escapes underscores of a literal '__DM_PAGE_BREAK__' in text, and keeps a text item starting '# ' as is.
    expect(md).toContain('\\_\\_DM\\_PAGE\\_BREAK\\_\\_');
    expect(lines).toContain('# Not a heading line Literal \\_\\_DM\\_PAGE\\_BREAK\\_\\_ inside text. Delta closing text.');

    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(response(recorded)));
    const result = await new DoclingHttpConverter().convert(TEST_FILE, { nonce: NONCE, pdfSha256: SHA_A });
    expect(markers(result.markdown)).toEqual([1, 3, 4]);
    expect(result.chunkMeta?.[0]).toEqual({ pageOffset: 0, pageCount: 4, markers: 'body', tokenMismatch: false });
    expect(result.regions?.map((r) => r.page)).toEqual([1, 3, 3]);
    expect(tokens(result.markdown)).toEqual(result.regions?.map((r) => r.id));
    expect(section(result.markdown, 3)).toContain('Gamma page text');
    expect(section(result.markdown, 4)).toContain('Delta closing text.');
  });
});

describe('iteration-8 Docling running total (#273 P1, Open Item 13)', () => {
  beforeEach(() => {
    process.env.DOCLING_URL = 'http://localhost:5001';
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.clearAllMocks();
  });

  /** A chunk whose converted md is exactly `bytes` long: '## Page <offset+1>' + blank line + padding (no body). */
  function chunkOfBytes(pageOffset: number, bytes: number) {
    const opener = `## Page ${pageOffset + 1}\n\n`;
    return response({ document: { md_content: 'x'.repeat(bytes - opener.length) }, status: 'success' });
  }

  it('the running total of chunk md bytes over MAX_INDEX_MD_BYTES (test cap 1 KiB; three 400-byte chunks) stops after chunk 3: fetch called 3 times for a 5-chunk book and a typed over-cap error is thrown with a fixed message', async () => {
    mockPages(250);
    const fetchMock = vi.fn();
    for (let i = 0; i < 5; i++) fetchMock.mockResolvedValueOnce(chunkOfBytes(i * 50, 400));
    vi.stubGlobal('fetch', fetchMock);
    const err = await new DoclingHttpConverter({ maxMdBytes: 1024 }).convert(TEST_FILE, { nonce: NONCE }).catch((e) => e);
    expect(err).toBeInstanceOf(DoclingMdOverCapError);
    expect(err.message).toBe('DoclingHttpConverter: converted markdown exceeds MAX_INDEX_MD_BYTES');
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it('a book whose total stays at the cap (exactly 1024 bytes, test cap 1 KiB) converts all chunks', async () => {
    mockPages(100);
    // 511 + the 2-byte join + 511 = 1024: the running total is the joined markdown's size.
    const fetchMock = vi.fn().mockResolvedValueOnce(chunkOfBytes(0, 511)).mockResolvedValueOnce(chunkOfBytes(50, 511));
    vi.stubGlobal('fetch', fetchMock);
    const result = await new DoclingHttpConverter({ maxMdBytes: 1024 }).convert(TEST_FILE, { nonce: NONCE });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(Buffer.byteLength(result.markdown)).toBe(1024);
  });
});

// ---- heap measurement (in-process; the vitest pool is `forks`) ----
v8.setFlagsFromString('--expose-gc');
const gc = vm.runInNewContext('gc') as () => void;

/** heapUsed delta of `fn` from a collected baseline, read before any collection of what `fn` left (garbage counts). */
function heapDelta<T>(fn: () => T): { delta: number; value: T } {
  gc();
  gc();
  const before = process.memoryUsage().heapUsed;
  const value = fn();
  const delta = process.memoryUsage().heapUsed - before;
  return { delta, value };
}

/** The pre-#273 implementation (split/map/join), kept here as the behavioural reference. */
function referenceNormalize(markdown: string): string {
  return markdown
    .split('\n')
    .map((line) => {
      const m = line.match(/^(#{1,3}) (.+)$/);
      if (!m) return line;
      const [, hashes, text] = m;
      const words = text.split(' ').map((word) => {
        if (word.length <= 1) return word;
        if (!/[a-z]/.test(word)) return word;
        let changes = 0;
        for (let i = 0; i < word.length - 1; i++) {
          const a = word[i], b = word[i + 1];
          if (/[a-zA-Z]/.test(a) && /[a-zA-Z]/.test(b)) {
            if ((a >= 'a') !== (b >= 'a')) changes++;
          }
        }
        return changes >= 3 ? word[0].toUpperCase() + word.slice(1).toLowerCase() : word;
      });
      return `${hashes} ${words.join(' ')}`;
    })
    .join('\n');
}

describe('iteration-11 one-pass heading normalize and response cap (#273 P1, O25, architect iteration-10 9b finding)', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    vi.clearAllMocks();
  });

  it("the one-pass normalizeDoclingHeadings returns the same string as the current split/map/join for synthetic fixtures: '## FoObAr baz', '### aBcDeF', a '#### QwErTy' line, a lone '#' line, a heading at the string end without a trailing newline and body text with 'xYxYxY'", () => {
    const fixtures = [
      '## FoObAr baz',
      '### aBcDeF',
      '#### QwErTy',
      '#',
      'intro\n#\n## FoObAr baz\n#### QwErTy\nbody xYxYxY text\n\n### aBcDeF',
      '## FoObAr baz\n### aBcDeF\n',
      '\n\n# aBcDeF gHiJkL\n#  FoObAr\n#\tFoObAr\n##FoObAr\n# ',
    ];
    for (const f of fixtures) expect(normalizeDoclingHeadings(f)).toBe(referenceNormalize(f));
    expect(normalizeDoclingHeadings('intro\n### aBcDeF')).toBe('intro\n### Abcdef');
    expect(normalizeDoclingHeadings('body xYxYxY')).toBe('body xYxYxY');
  });

  it("a heading line ending in '\\r' ('## FoObAr\\r') is left unchanged, as by the current split/map/join, and the output equals it byte for byte", () => {
    for (const f of ['## FoObAr\r', '## FoObAr\r\n## FoObAr\n', 'a\r\n### aBcDeF\r\nb']) {
      expect(normalizeDoclingHeadings(f)).toBe(referenceNormalize(f));
    }
    expect(normalizeDoclingHeadings('## FoObAr\r')).toBe('## FoObAr\r');
  });

  it("lines containing U+2028 or U+2029 after '## ' are left unchanged, as today", () => {
    for (const f of ['## FoObAr baz', '## FoObAr ', '#  aBcDeF\n## FoObAr']) {
      expect(normalizeDoclingHeadings(f)).toBe(referenceNormalize(f));
    }
    expect(normalizeDoclingHeadings('## FoObAr baz')).toBe('## FoObAr baz');
  });

  it("an input of 11,000,000 short lines ('a\\n' repeated) gives the same output as the current implementation and its heap delta stays within 4 x the input byte length (no per-line array)", () => {
    const input = 'a\n'.repeat(11_000_000);
    const { delta, value } = heapDelta(() => normalizeDoclingHeadings(input));
    expect(delta).toBeLessThanOrEqual(4 * Buffer.byteLength(input));
    expect(value === referenceNormalize(input)).toBe(true);
  });

  it('convert() clears markdowns (length 0) right after the join, before normalize runs', async () => {
    process.env.DOCLING_URL = 'http://localhost:5001';
    mockPages(100);
    vi.stubGlobal('fetch', vi.fn()
      .mockResolvedValueOnce(response(pagePerItemChunk(1, () => '## FoObAr one')))
      .mockResolvedValueOnce(response(pagePerItemChunk(1, () => '## FoObAr two'))));
    let joined: string[] | null = null;
    let lengthAtNormalize: number | null = null;
    const realJoin = Array.prototype.join;
    vi.spyOn(Array.prototype, 'join').mockImplementation(function (this: unknown[], sep?: string) {
      if (sep === '\n\n' && joined === null && this.length === 2) joined = this as string[];
      return realJoin.call(this, sep);
    });
    const realExec = RegExp.prototype.exec;
    vi.spyOn(RegExp.prototype, 'exec').mockImplementation(function (this: RegExp, s: string) {
      if (lengthAtNormalize === null && joined !== null && this.source.includes('#{1,3}')) lengthAtNormalize = joined.length;
      return realExec.call(this, s);
    });
    const result = await new DoclingHttpConverter().convert(TEST_FILE, { nonce: NONCE });
    vi.restoreAllMocks();
    expect(joined).not.toBeNull();
    expect(lengthAtNormalize).toBe(0);
    expect(joined!.length).toBe(0);
    expect(result.markdown).toContain('## Foobar one');
    expect(result.markdown).toContain('## Foobar two');
  });

  it("a chunk response of DOCLING_MAX_RESPONSE_BYTES + 1 bytes is refused with the fixed 'sidecar response too large' error; one of exactly DOCLING_MAX_RESPONSE_BYTES is accepted", async () => {
    process.env.DOCLING_URL = 'http://localhost:5001';
    const ofBytes = (n: number) => {
      const shell = JSON.stringify({ document: { md_content: 'body ' }, status: 'success' });
      const text = shell.replace('body ', 'body ' + 'x'.repeat(n - shell.length));
      expect(Buffer.byteLength(text)).toBe(n);
      return responseFromText(text);
    };
    vi.stubGlobal('fetch', vi.fn()
      .mockResolvedValueOnce(ofBytes(DOCLING_MAX_RESPONSE_BYTES + 1))
      .mockResolvedValueOnce(ofBytes(DOCLING_MAX_RESPONSE_BYTES)));
    const converter = new DoclingHttpConverter();
    await expect(converter.convert(TEST_FILE, { nonce: NONCE })).rejects.toThrow(
      /^DoclingHttpConverter: sidecar response too large$/,
    );
    const ok = await converter.convert(TEST_FILE, { nonce: NONCE });
    expect(ok.markdown.startsWith('## Page 1\n\nbody xxx')).toBe(true);
  });
});

describe('iteration-11 Critic conditions C11-1 / C11-2 (#273 P0/P1)', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.clearAllMocks();
  });

  it("C11-1: normalizeDoclingHeadings on a heading-dense input ('# a\\n' repeated to 32 MiB) stays within 4x the input bytes of heap; if not, per-chunk normalize before markdowns.push gives byte-identical output to the whole-string pass", () => {
    const input = '# a\n'.repeat((32 * 1024 * 1024) / 4);
    const { delta, value } = heapDelta(() => normalizeDoclingHeadings(input));
    expect(delta).toBeLessThanOrEqual(4 * Buffer.byteLength(input));
    expect(value === input).toBe(true); // '# a' has a single-character word: unchanged by the rule
    // The whole-string pass holds the bound, so convert() normalizes after the join. Equivalence of the per-chunk
    // form (normalize each chunk, join with '\n\n') on a mixed fixture, for the record:
    const chunks = ['## Page 1\n\n## FoObAr x\nbody', '## Page 51\n\n### aBcDeF\r\n# QwErTy'];
    expect(chunks.map(normalizeDoclingHeadings).join('\n\n')).toBe(normalizeDoclingHeadings(chunks.join('\n\n')));
  });

  it('C11-2: DOCLING_RESPONSE_HEAP_PER_BYTE is the peak heap delta of decode + JSON.parse + marker replace + filterImageDominantPages + stripBase64Images (+ per-chunk normalize) over response bytes, on a fixture with md_content >= 50% of the bytes, page markers on image-dominant pages and one non-Latin-1 char; rounded up to 0.5', async () => {
    expect(DOCLING_RESPONSE_HEAP_PER_BYTE * 2).toBe(Math.round(DOCLING_RESPONSE_HEAP_PER_BYTE * 2));
    process.env.DOCLING_URL = 'http://localhost:5001';
    // 50 pages of 100x100; every 5th page carries a picture covering 80% (image-dominant). One text item per page.
    const items: Item[] = [];
    const parts: string[] = [];
    const target = Math.floor(DOCLING_MAX_RESPONSE_BYTES * 0.9);
    const perPage = Math.floor(target / 50);
    for (let p = 1; p <= 50; p++) {
      items.push({ page: p });
      let text = `## Heading ${p}\n\n` + 'lorem ipsum dolor '.repeat(Math.ceil(perPage / 18)).slice(0, perPage - 20);
      if (p % 5 === 0) {
        items.push({ page: p, picture: { l: 0, t: 100, r: 80, b: 0 } });
        text += '\n\n<!-- image -->';
      }
      parts.push(text);
    }
    parts[0] = parts[0].replace('lorem', 'lorem ＃'); // one non-Latin-1 character: the md is a two-byte string
    const doc = doclingDoc(items, parts.join(`\n\n${SENTINEL}\n\n`), 50, { width: 100, height: 100 });
    let text = JSON.stringify(doc);
    expect(Buffer.byteLength(doc.document.md_content)).toBeGreaterThanOrEqual(Buffer.byteLength(text) / 2);
    expect(Buffer.byteLength(text)).toBeLessThanOrEqual(DOCLING_MAX_RESPONSE_BYTES);
    const bytes = new TextEncoder().encode(text);
    text = '';
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({
      ok: true, status: 200, headers: { get: () => null }, arrayBuffer: async () => bytes.buffer as ArrayBuffer,
    }));
    const converter = new DoclingHttpConverter();
    gc();
    gc();
    const before = process.memoryUsage().heapUsed;
    const result = await converter.convert(TEST_FILE, { nonce: NONCE, pdfSha256: SHA_A });
    const delta = process.memoryUsage().heapUsed - before;
    expect(result.imagePageAnalysis.filter((p) => p.isImageDominant).map((p) => p.pageNo)).toEqual([5, 10, 15, 20, 25, 30, 35, 40, 45, 50]);
    expect(markers(result.markdown)).toEqual(Array.from({ length: 50 }, (_, i) => i + 1));
    expect(tokens(result.markdown)).toHaveLength(10);
    expect(delta / bytes.byteLength).toBeLessThanOrEqual(DOCLING_RESPONSE_HEAP_PER_BYTE);
  });
});
