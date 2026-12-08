// #335 (plan .omc/02_plans/resolved/issue-335.md Phases 1-2): the pure OCR logic. Each expected value is computed
// by hand from the synthetic [EXAMPLE] input in the title or body, never from running the code. Pixel arrays are
// 8-bit gray, row-major, 255 = white, 0 = black. No RTG text.
//
// Pre-filter rules under test (plan Phase 2): dark = v < 128; mid = 48 <= v <= 207; hRules/vRules = rows/cols whose
// longest dark run >= ceil(w/2) / ceil(h/2); 4-connected components; textLike = 4 <= h_c <= 64 and 1 <= w_c <= 96;
// rowAlign = share of textLike components whose bottom row is within 2 px of >= 2 other textLike bottoms.
// Verdict order: tiny (w < 32 || h < 16) -> ink (< 0.01 or > 0.5) -> tones (mid > 0.25) -> few_glyphs (textLike < 6)
// -> map_like scattered (rowAlign < 0.5) -> candidate ruled (hRules + vRules >= 2) -> candidate text_rows.
//
// The stubs that land elsewhere moved to their files: ocrStore.test.ts (sweep, D3 cache), pdfStore.test.ts (release),
// ocr.child.test.ts (D1/D2 d child, offline smoke), ocrPass.test.ts (D1 b/c, D7, E2), overlay.test.ts (D7 budget),
// compose.overlay.test.ts (D6, template suppression), conversion.ocr.test.ts (D5, E3, A08).
import fs from 'fs';
import path from 'path';
import * as caps from '../caps.js';
import { assertCapInvariants, CAP_VALUES, MiB } from '../caps.js';
import { LABEL_LINE_RE, SEPARATOR_ROW_RE, labelLineOcr, ocrBody } from '../format.js';
import { cutOcrBatches, cropPixels } from './batch.js';
import { dispatchable, OcrRunBudget, splitZeroGrant } from './budget.js';
import {
  engDataDir, OCR_CONFIG_PATH_ERROR, OCR_OFFLINE_CHANNEL, OCR_OFFLINE_ERROR, offlineFetch, ocrWorkerPath, resolveOcrConfig,
} from './config.js';
import { cropHash } from './cropHash.js';
import { combineOverlays, ocrOverlayApplies } from './eligibility.js';
import { ocrEnabled, parseOcrCap } from './env.js';
import { prefilterFeatures, prefilterVerdict } from './prefilter.js';
import { decideOcrResult, nextUnprocessedRow, validateOcrReply } from './reply.js';
import { ocrSelfCheck } from './selfCheck.js';
import { applyEngineCap, applyRenderCap, selectOcrTargets, type OcrMappingState } from './targets.js';
import { OCR_CORE_VERSION, OCR_DATA_VERSION, OCR_ENGINE_KEY, OCR_ENGINE_VERSION, ocrEngineKey } from './version.js';

/** A `w` x `h` white image. */
function white(w: number, h: number): Uint8Array {
  return new Uint8Array(w * h).fill(255);
}

/** Paints a `bw` x `bh` black block with its top-left at (x0, y0). */
function block(img: Uint8Array, w: number, x0: number, y0: number, bw: number, bh: number): void {
  for (let y = y0; y < y0 + bh; y++) for (let x = x0; x < x0 + bw; x++) img[y * w + x] = 0;
}

/** 64x32 with twelve 3x6 glyph blocks at x 4,10,16,22,28,34 on rows y 4-9 and 20-25. */
function glyphRows(): Uint8Array {
  const img = white(64, 32);
  for (const y of [4, 20]) for (const x of [4, 10, 16, 22, 28, 34]) block(img, 64, x, y, 3, 6);
  return img;
}

describe('ocr pre-filter features (synthetic pixel arrays)', () => {
  it('10x4 white image with row 1 fully black: inkShare 0.25, midShare 0, hRules 1, vRules 0, components 1, textLike 0', () => {
    const img = white(10, 4);
    block(img, 10, 0, 1, 10, 1);
    const f = prefilterFeatures(img, 10, 4);
    expect(f.inkShare).toBe(0.25);
    expect(f.midShare).toBe(0);
    expect(f.hRules).toBe(1);
    expect(f.vRules).toBe(0);
    expect(f.components).toBe(1);
    expect(f.textLike).toBe(0);
  });

  it('40x20 image, left half 0 and right half 128: inkShare 0.5, midShare 0.5 -> art/tones', () => {
    const img = new Uint8Array(40 * 20);
    for (let y = 0; y < 20; y++) for (let x = 0; x < 40; x++) img[y * 40 + x] = x < 20 ? 0 : 128;
    const f = prefilterFeatures(img, 40, 20);
    expect(f.inkShare).toBe(0.5);
    expect(f.midShare).toBe(0.5);
    expect(prefilterVerdict(f)).toEqual({ verdict: 'art', rule: 'tones' });
  });

  it('40x20 all-white image: inkShare 0 -> art/ink', () => {
    const f = prefilterFeatures(white(40, 20), 40, 20);
    expect(f.inkShare).toBe(0);
    expect(prefilterVerdict(f)).toEqual({ verdict: 'art', rule: 'ink' });
  });

  it('40x20 all-black image: inkShare 1 -> art/ink', () => {
    const f = prefilterFeatures(new Uint8Array(800), 40, 20);
    expect(f.inkShare).toBe(1);
    expect(prefilterVerdict(f)).toEqual({ verdict: 'art', rule: 'ink' });
  });

  it('20x10 image of any content -> art/tiny (checked before ink)', () => {
    expect(prefilterVerdict(prefilterFeatures(white(20, 10), 20, 10))).toEqual({ verdict: 'art', rule: 'tiny' });
    expect(prefilterVerdict(prefilterFeatures(new Uint8Array(200), 20, 10))).toEqual({ verdict: 'art', rule: 'tiny' });
  });

  it('64x32, twelve 3x6 glyph blocks at x 4,10,16,22,28,34 on rows y 4-9 and 20-25: inkShare 216/2048 = 0.10546875, textLike 12, rowAlign 1, rules 0 -> candidate/text_rows', () => {
    const f = prefilterFeatures(glyphRows(), 64, 32);
    expect(f.inkShare).toBe(0.10546875);
    expect(f.textLike).toBe(12);
    expect(f.rowAlign).toBe(1);
    expect(f.hRules + f.vRules).toBe(0);
    expect(prefilterVerdict(f)).toEqual({ verdict: 'candidate', rule: 'text_rows' });
  });

  it('same 64x32 glyph rows plus full-width black rows at y 14 and 30: inkShare 344/2048 = 0.16796875, components 14, textLike 12, hRules 2, vRules 0 -> candidate/ruled', () => {
    const img = glyphRows();
    block(img, 64, 0, 14, 64, 1);
    block(img, 64, 0, 30, 64, 1);
    const f = prefilterFeatures(img, 64, 32);
    expect(f.inkShare).toBe(0.16796875);
    expect(f.components).toBe(14);
    expect(f.textLike).toBe(12);
    expect(f.hRules).toBe(2);
    expect(f.vRules).toBe(0);
    expect(prefilterVerdict(f)).toEqual({ verdict: 'candidate', rule: 'ruled' });
  });

  it('64x64, eight 3x6 glyph blocks at x0 = 4+7i, y0 = 2+7i (bottoms 7,14,...,56, 7 px apart): inkShare 144/4096 = 0.03515625, textLike 8, rowAlign 0 -> map_like/scattered (never OCR\'d)', () => {
    const img = white(64, 64);
    for (let i = 0; i < 8; i++) block(img, 64, 4 + 7 * i, 2 + 7 * i, 3, 6);
    const f = prefilterFeatures(img, 64, 64);
    expect(f.inkShare).toBe(0.03515625);
    expect(f.textLike).toBe(8);
    expect(f.rowAlign).toBe(0);
    expect(prefilterVerdict(f)).toEqual({ verdict: 'map_like', rule: 'scattered' });
  });

  it('64x32 with three 3x6 glyph blocks on one row: inkShare 54/2048 = 0.0263671875, textLike 3 -> art/few_glyphs', () => {
    const img = white(64, 32);
    for (const x of [4, 10, 16]) block(img, 64, x, 4, 3, 6);
    const f = prefilterFeatures(img, 64, 32);
    expect(f.inkShare).toBe(0.0263671875);
    expect(f.textLike).toBe(3);
    expect(prefilterVerdict(f)).toEqual({ verdict: 'art', rule: 'few_glyphs' });
  });
});

describe('ocr self-check (engine confidence 0-100)', () => {
  it("'Item Cost Mass\\nAlpha 10 2\\n  \\nBeta 20 3\\n' at confidence 82 -> accepted, lines ['Item Cost Mass', 'Alpha 10 2', 'Beta 20 3']", () => {
    expect(ocrSelfCheck({ text: 'Item Cost Mass\nAlpha 10 2\n  \nBeta 20 3\n', confidence: 82 }))
      .toEqual({ status: 'accepted', lines: ['Item Cost Mass', 'Alpha 10 2', 'Beta 20 3'] });
  });

  it("collapses whitespace: 'Alpha    10\\t2\\nBeta 20 3' at 90 -> lines ['Alpha 10 2', 'Beta 20 3']", () => {
    expect(ocrSelfCheck({ text: 'Alpha    10\t2\nBeta 20 3', confidence: 90 })).toEqual({ status: 'accepted', lines: ['Alpha 10 2', 'Beta 20 3'] });
  });

  it("'--- ~~ |\\n..' at 90 (no line has a letter or digit) -> rejected/ocr_empty", () => {
    expect(ocrSelfCheck({ text: '--- ~~ |\n..', confidence: 90 })).toEqual({ status: 'rejected', reason: 'ocr_empty' });
  });

  it("'Alpha 10 2\\nBeta 20 3' at confidence 59 -> rejected/ocr_low_confidence; at exactly 60 -> accepted", () => {
    expect(ocrSelfCheck({ text: 'Alpha 10 2\nBeta 20 3', confidence: 59 })).toEqual({ status: 'rejected', reason: 'ocr_low_confidence' });
    expect(ocrSelfCheck({ text: 'Alpha 10 2\nBeta 20 3', confidence: 60 }).status).toBe('accepted');
  });

  it("'A 1 b' at 95 (0 tokens of 2+ alphanumerics) and 'Alpha 10 x' (2 tokens) -> rejected/ocr_few_words", () => {
    expect(ocrSelfCheck({ text: 'A 1 b', confidence: 95 })).toEqual({ status: 'rejected', reason: 'ocr_few_words' });
    expect(ocrSelfCheck({ text: 'Alpha 10 x', confidence: 95 })).toEqual({ status: 'rejected', reason: 'ocr_few_words' });
  });

  it("250 lines 'Row NNN ok' at 90 -> accepted with exactly 200 lines (OCR_MAX_LINES), the first 200 in order", () => {
    const lines = Array.from({ length: 250 }, (_, i) => `Row ${String(i + 1).padStart(3, '0')} ok`);
    const r = ocrSelfCheck({ text: lines.join('\n'), confidence: 90 });
    expect(r).toEqual({ status: 'accepted', lines: lines.slice(0, 200) });
  });

  it("five lines of 1000 'a' at 90 -> accepted with 4 lines (4 x 1000 + 3 newlines = 4003 <= 4096; a 5th gives 5004)", () => {
    const line = 'a'.repeat(1000);
    const r = ocrSelfCheck({ text: Array(5).fill(line).join('\n'), confidence: 90 });
    expect(r).toEqual({ status: 'accepted', lines: [line, line, line, line] });
  });
});

describe('ocr label and block body (never a table)', () => {
  it("labelLineOcr(7) is '[Recovered text (OCR), PDF p.7, low confidence]'", () => {
    expect(labelLineOcr(7)).toBe('[Recovered text (OCR), PDF p.7, low confidence]');
  });

  it("LABEL_LINE_RE matches the OCR label and rejects '[Recovered text (OCR), PDF p.7, high confidence]'", () => {
    expect(LABEL_LINE_RE.test('[Recovered text (OCR), PDF p.7, low confidence]')).toBe(true);
    expect(LABEL_LINE_RE.test('[Recovered text (OCR), PDF p.7, high confidence]')).toBe(false);
  });

  it("ocrBody(3, ['Alpha | 10', '# Beta', '[Recovered table, PDF p.1, high confidence]']) is the OCR label, 'Alpha \\\\| 10', '＃ Beta', '［Recovered table, PDF p.1, high confidence]'", () => {
    expect(ocrBody(3, ['Alpha | 10', '# Beta', '[Recovered table, PDF p.1, high confidence]'])).toEqual([
      '[Recovered text (OCR), PDF p.3, low confidence]',
      'Alpha \\| 10',
      '＃ Beta',
      '［Recovered table, PDF p.1, high confidence]',
    ]);
  });

  it("ocrBody(1, ['|---|---|']) gives '\\\\|---\\\\|---\\\\|' and no line of the body matches SEPARATOR_ROW_RE", () => {
    const body = ocrBody(1, ['|---|---|']);
    expect(body[1]).toBe('\\|---\\|---\\|');
    expect(body.some((l) => SEPARATOR_ROW_RE.test(l))).toBe(false);
  });
});

describe('ocr cache key', () => {
  it("cropHash([0,255,0,255], 2, 2) = sha256('dm-ocr-crop-v1\\0' + '2x2' + '\\0' + bytes) = 1080c0af70d0d97218b52b87a2981c43388d2e7bff59165bbf7c8df8662088fe", () => {
    expect(cropHash(new Uint8Array([0, 255, 0, 255]), 2, 2)).toBe('1080c0af70d0d97218b52b87a2981c43388d2e7bff59165bbf7c8df8662088fe');
  });

  it('cropHash of the same 4 bytes as 4x1 is 85d61d7d540a3b0ddad34218a99cdf1e60abd699d29a69cd4b11bde95f1c27bc (size is part of the key)', () => {
    expect(cropHash(new Uint8Array([0, 255, 0, 255]), 4, 1)).toBe('85d61d7d540a3b0ddad34218a99cdf1e60abd699d29a69cd4b11bde95f1c27bc');
  });

  it("ocrEngineKey({ engine: '7.0.0', core: '7.0.0', data: '1.0.0', model: '4.0.0_best_int', oem: 1, psm: 6, ocrVersion: 1 }) is 'tesseract.js@7.0.0;core@7.0.0;eng@1.0.0/4.0.0_best_int;oem1;psm6;ocr1' (#437: the core is part of the key)", () => {
    expect(ocrEngineKey({ engine: '7.0.0', core: '7.0.0', data: '1.0.0', model: '4.0.0_best_int', oem: 1, psm: 6, ocrVersion: 1 }))
      .toBe('tesseract.js@7.0.0;core@7.0.0;eng@1.0.0/4.0.0_best_int;oem1;psm6;ocr1');
    expect(OCR_ENGINE_KEY).toBe('tesseract.js@7.0.0;core@7.0.0;eng@1.0.0/4.0.0_best_int;oem1;psm6;ocr1');
    expect(OCR_ENGINE_KEY.length).toBe(69);
    expect(OCR_ENGINE_KEY.length).toBeGreaterThanOrEqual(1);
    expect(OCR_ENGINE_KEY.length).toBeLessThanOrEqual(128);
  });

  it('the engine key versions equal the exact package.json pins and the installed core (A10, #437)', () => {
    const pkg = JSON.parse(fs.readFileSync(path.resolve('package.json'), 'utf8')) as { dependencies: Record<string, string> };
    expect(pkg.dependencies['tesseract.js']).toBe('7.0.0');
    expect(pkg.dependencies['tesseract.js-core']).toBe('7.0.0');
    expect(pkg.dependencies['@tesseract.js-data/eng']).toBe('1.0.0');
    expect(OCR_ENGINE_VERSION).toBe('7.0.0');
    expect(OCR_CORE_VERSION).toBe('7.0.0');
    expect(OCR_DATA_VERSION).toBe('1.0.0');
    const core = JSON.parse(fs.readFileSync(path.resolve('node_modules/tesseract.js-core/package.json'), 'utf8')) as { version: string };
    expect(core.version).toBe('7.0.0');
  });
});

describe('ocr overlay eligibility and shared budget', () => {
  it("applies to { cls: 'unknown', outcome: 'no_text', error: null } with entry lines ['Alpha']", () => {
    expect(ocrOverlayApplies({ cls: 'unknown', outcome: 'no_text', error: null }, { lines: ['Alpha'] })).toBe(true);
  });

  it("does not apply to outcome 'lines_low', to error 'page_box_mismatch', to an entry with no lines, or with no entry", () => {
    expect(ocrOverlayApplies({ cls: 'unknown', outcome: 'lines_low', error: null }, { lines: ['Alpha'] })).toBe(false);
    expect(ocrOverlayApplies({ cls: 'unknown', outcome: 'no_text', error: 'page_box_mismatch' }, { lines: ['Alpha'] })).toBe(false);
    expect(ocrOverlayApplies({ cls: 'unknown', outcome: 'no_text', error: null }, { lines: [] })).toBe(false);
    expect(ocrOverlayApplies({ cls: 'unknown', outcome: 'no_text', error: null }, undefined)).toBe(false);
  });

  it("D6: does not apply to { cls: 'art', outcome: 'no_text', error: null } (art with kept text-layer lines) even with entry lines ['Alpha']", () => {
    expect(ocrOverlayApplies({ cls: 'art', outcome: 'no_text', error: null }, { lines: ['Alpha'] })).toBe(false);
  });

  it("budget 10 bytes: LLM 'a' ('abcdef', 6 B) kept; OCR 'b' (['xyz','12'] -> 'xyz\\n12', 6 B; 12 > 10) dropped; OCR 'c' (['ab'], 2 B -> 8) kept", () => {
    const out = combineOverlays(
      [{ regionId: 'a', lines: ['abcdef'] }],
      [{ regionId: 'b', lines: ['xyz', '12'] }, { regionId: 'c', lines: ['ab'] }],
      10,
    );
    expect(out.llm.map((e) => e.regionId)).toEqual(['a']);
    expect(out.ocr.map((e) => e.regionId)).toEqual(['c']);
  });

  it("counts UTF-8 bytes: OCR ['é'] is 2 bytes, so with budget 7 after 'abcdef' (6 B) it is dropped", () => {
    const out = combineOverlays([{ regionId: 'a', lines: ['abcdef'] }], [{ regionId: 'e', lines: ['é'] }], 7);
    expect(out.llm).toHaveLength(1);
    expect(out.ocr).toEqual([]);
  });
});

describe('ocr caps and off switch', () => {
  it("parseOcrCap clamps to [0, OCR_MAX_RENDERS_PER_BOOK = 1000]: undefined -> 200, '' -> 200, '0' -> 0, '35' -> 35, 'abc' -> 200, '-1' -> 200, '1234567890' -> 200, '1000' -> 1000, '1001' -> 1000, '999999999' -> 1000", () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const cases: Array<[string | undefined, number]> = [
        [undefined, 200], ['', 200], ['0', 0], ['35', 35], ['abc', 200], ['-1', 200], ['1234567890', 200], ['1000', 1000],
        ['1001', 1000], ['999999999', 1000],
      ];
      for (const [raw, want] of cases) expect(parseOcrCap(raw, 200), String(raw)).toBe(want);
    } finally {
      warn.mockRestore();
    }
  });

  it("ocrEnabled: { OCR_MAX_REGIONS_PER_BOOK: '0' } -> false; {} -> true", () => {
    expect(ocrEnabled({ OCR_MAX_REGIONS_PER_BOOK: '0' })).toBe(false);
    expect(ocrEnabled({})).toBe(true);
  });

  const base = [
    { id: 'r3', page: 2, ordinal: 0, cls: 'unknown', outcome: 'no_text' },
    { id: 'r1', page: 1, ordinal: 1, cls: 'unknown', outcome: 'no_text' },
    { id: 'r2', page: 1, ordinal: 2, cls: 'unknown', outcome: 'lines_low' },
    { id: 'r4', page: 1, ordinal: 3, cls: 'unknown', outcome: 'error' },
    { id: 'r5', page: 1, ordinal: 4, cls: 'unknown', outcome: 'no_text' },
  ];
  const done: OcrMappingState = { verdict: 'candidate', attempts: 0, hasResult: true };

  it("selectOcrTargets keeps cls-unknown no_text rows not done, ordered (page, ordinal); an error region has outcome 'error' so it is excluded by outcome: r3 p2/o0, r1 p1/o1, r2 lines_low, r4 outcome error, r5 done -> ['r1', 'r3']", () => {
    expect(selectOcrTargets(base, new Map([['r5', done]])).map((r) => r.id)).toEqual(['r1', 'r3']);
  });

  it("D6: selectOcrTargets with the rows above plus r9 p1/o0 cls art no_text and r10 p3/o1 cls unknown text_ocr (recompose, no mapping) -> ['r1', 'r3', 'r10']", () => {
    const rows = [...base, { id: 'r9', page: 1, ordinal: 0, cls: 'art', outcome: 'no_text' }, { id: 'r10', page: 3, ordinal: 1, cls: 'unknown', outcome: 'text_ocr' }];
    expect(selectOcrTargets(rows, new Map([['r5', done]])).map((r) => r.id)).toEqual(['r1', 'r3', 'r10']);
  });

  it("applyEngineCap(['a','b','c'], 2) -> run ['a','b'], capped ['c']; remaining 0 -> run [], capped ['a','b','c']", () => {
    expect(applyEngineCap(['a', 'b', 'c'], 2)).toEqual({ run: ['a', 'b'], capped: ['c'] });
    expect(applyEngineCap(['a', 'b', 'c'], 0)).toEqual({ run: [], capped: ['a', 'b', 'c'] });
  });

  it("selectOcrTargets re-selects capped and retryable failed rows: r6 p1/o0 capped, r7 p3/o0 failed attempts 1, r8 p1/o2 failed attempts 2 (= OCR_MAX_ATTEMPTS), plus the r1/r3 rows above -> ['r6', 'r1', 'r3', 'r7']", () => {
    const rows = [
      base[0], base[1], base[4],
      { id: 'r6', page: 1, ordinal: 0, cls: 'unknown', outcome: 'no_text' },
      { id: 'r7', page: 3, ordinal: 0, cls: 'unknown', outcome: 'no_text' },
      { id: 'r8', page: 1, ordinal: 2, cls: 'unknown', outcome: 'no_text' },
    ];
    const mappings = new Map<string, OcrMappingState>([
      ['r5', done],
      ['r6', { verdict: 'capped', attempts: 0, hasResult: false }],
      ['r7', { verdict: 'failed', attempts: 1, hasResult: false }],
      ['r8', { verdict: 'failed', attempts: 2, hasResult: false }],
    ]);
    expect(caps.OCR_MAX_ATTEMPTS).toBe(2);
    expect(selectOcrTargets(rows, mappings).map((r) => r.id)).toEqual(['r6', 'r1', 'r3', 'r7']);
  });

  it('E2: a candidate mapping whose crop hash has no results row is selected again', () => {
    const rows = [{ id: 'r1', page: 1, ordinal: 0, cls: 'unknown', outcome: 'no_text' }];
    expect(selectOcrTargets(rows, new Map([['r1', { verdict: 'candidate', attempts: 0, hasResult: false }]])).map((r) => r.id)).toEqual(['r1']);
    expect(selectOcrTargets(rows, new Map([['r1', { verdict: 'art', attempts: 0, hasResult: false }]]))).toEqual([]);
  });

  it('applyRenderCap: 1003 selectable regions -> the first 1000 read (OCR_MAX_RENDERS_PER_BOOK), the last 3 mapped capped', () => {
    const ids = Array.from({ length: 1003 }, (_, i) => i);
    const { read, capped } = applyRenderCap(ids);
    expect(read).toHaveLength(1000);
    expect(read[999]).toBe(999);
    expect(capped).toEqual([1000, 1001, 1002]);
  });

  it('cap values (plan Phase 1) and assertions 12-15, each with an inverted copy', () => {
    expect(caps.OCR_BATCH).toBe(8);
    expect(caps.OCR_BATCH_MAX_PIXELS).toBe(23_040_000);
    expect(caps.OCR_CHILD_TIMEOUT_MS).toBe(120_000);
    expect(caps.OCR_CHILD_SOFT_DEADLINE_MS).toBe(90_000);
    expect(caps.OCR_RSS_CAP_BYTES).toBe(1024 * MiB);
    expect(caps.OCR_RENDER_DPI).toBe(300);
    expect(caps.OCR_MAX_SIDE_PX).toBe(2400);
    expect(caps.OCR_TEXT_MAX_CHARS).toBe(4096);
    expect(caps.OCR_MAX_LINES).toBe(200);
    expect(caps.OCR_MAX_RENDERS_PER_BOOK).toBe(1000);
    expect(caps.OCR_DEFAULT_MAX_REGIONS).toBe(200);
    expect(caps.OCR_PASS_EXTRA_CHILDREN).toBe(10);
    expect(caps.OCR_PASS_DEADLINE_MS).toBe(20 * 60_000);
    expect(caps.OCR_IMPORT_BUDGET_MS).toBe(10 * 60_000);
    expect(caps.OCR_MAX_SKIP_HASHES).toBe(1000);
    expect(() => assertCapInvariants(CAP_VALUES)).not.toThrow();
    expect(() => assertCapInvariants({ ...CAP_VALUES, OCR_RSS_CAP_BYTES: 2048 * MiB })).toThrow(/assertion 12/);
    expect(() => assertCapInvariants({ ...CAP_VALUES, OCR_TEXT_MAX_CHARS: 3 * MiB })).toThrow(/assertion 13/);
    expect(() => assertCapInvariants({ ...CAP_VALUES, OCR_MAX_RENDERS_PER_BOOK: 5001, OCR_DEFAULT_MAX_REGIONS: 200 })).toThrow(/assertion 14/);
    expect(() => assertCapInvariants({ ...CAP_VALUES, OCR_DEFAULT_MAX_REGIONS: 1001 })).toThrow(/assertion 15/);
  });
});

describe('ocr batch cutting (count or summed crop pixels, first reached)', () => {
  // s = min(300/72, 2400 / max(wPt, hPt)); pixels = round(s * wPt) * round(s * hPt); bbox in tenths of a point.
  // OCR_BATCH = 8, OCR_BATCH_MAX_PIXELS = 8 * 2400 * 2400 / 2 = 23 040 000.
  const B = 5_760_000;
  const S = 45_000;
  const sizes = (batches: Array<Array<{ pixels: number }>>): number[] => batches.map((b) => b.length);

  it('cropPixels([0,0,7200,7200]) (720 pt square, s = 2400/720) is 2400 * 2400 = 5 760 000', () => {
    expect(cropPixels([0, 0, 7200, 7200])).toBe(5_760_000);
  });

  it('cropPixels([0,0,720,360]) (72 x 36 pt, s = 300/72) is 300 * 150 = 45 000', () => {
    expect(cropPixels([0, 0, 720, 360])).toBe(45_000);
  });

  it('cropPixels([0,0,7200,3600]) (720 x 360 pt, s = 2400/720) is 2400 * 1200 = 2 880 000', () => {
    expect(cropPixels([0, 0, 7200, 3600])).toBe(2_880_000);
  });

  it('ten 45 000-px regions -> batch sizes [8, 2] (cut by count)', () => {
    expect(sizes(cutOcrBatches(Array.from({ length: 10 }, () => ({ pixels: S }))))).toEqual([8, 2]);
  });

  it('ten 5 760 000-px regions -> batch sizes [4, 4, 2] (4 x 5 760 000 = 23 040 000 fits; a 5th gives 28 800 000)', () => {
    expect(sizes(cutOcrBatches(Array.from({ length: 10 }, () => ({ pixels: B }))))).toEqual([4, 4, 2]);
  });

  it("[B, B, B, S, B] with B = 5 760 000 px, S = 45 000 px -> [[B,B,B,S], [B]] (17 325 000 + 5 760 000 = 23 085 000 > 23 040 000)", () => {
    const out = cutOcrBatches([B, B, B, S, B].map((pixels) => ({ pixels })));
    expect(out.map((b) => b.map((i) => i.pixels))).toEqual([[B, B, B, S], [B]]);
  });
});

describe('ocr child reply validation (per result, rest of the batch kept)', () => {
  // Batch ids: A = 'a'.repeat(64), B = 'b'.repeat(64), C = 'c'.repeat(64); D = 'd'.repeat(64) is not in the batch.
  const A = 'a'.repeat(64);
  const B = 'b'.repeat(64);
  const C = 'c'.repeat(64);
  const D = 'd'.repeat(64);
  const H = '1'.repeat(64);
  const batch = [A, B, C];
  const opts = { maxEngineRuns: 8, skipHashes: [] as string[] };
  const optsH = { maxEngineRuns: 8, skipHashes: [H] }; // H cached: a no-output candidate may name it
  const res = (id: string, extra: Record<string, unknown> = {}) => ({ id, verdict: 'candidate', rule: 'ruled', cropHash: H, ...extra });
  const ok = (results: unknown[], extra: Record<string, unknown> = {}) => ({ status: 'ok', engineRuns: 0, results, unprocessed: [], ...extra });

  it("A valid, B confidence 101, C sent twice, F never answered -> kept [A], failed [B, C, F] (one attempt each); D outside the batch -> dropped", () => {
    const F = 'f'.repeat(64);
    const r = validateOcrReply([A, B, C, F], ok([res(A), res(B, { confidence: 101, cropHash: 'e'.repeat(64) }), res(C), res(C)]), optsH);
    if (r.protocolFailure) throw new Error('unexpected protocol failure');
    expect(r.kept.map((k) => k.id)).toEqual([A]);
    expect(r.failed).toEqual([B, C, F]);
    const d = validateOcrReply([A, B], ok([res(A), res(D)]), optsH);
    if (d.protocolFailure) throw new Error('unexpected protocol failure');
    expect(d.dropped).toBe(1);
    expect(d.failed).toEqual([B]);
  });

  it("failed: verdict 'table' (not in the allowlist), cropHash of 63 hex chars, confidence NaN, text of 4097 chars; kept: text of exactly 4096 chars, confidence 0 and 100", () => {
    const E = 'e'.repeat(64);
    const F = 'f'.repeat(64);
    const G = '0'.repeat(64);
    const ids = [A, B, C, D, E, F, G];
    const r = validateOcrReply(ids, ok([
      res(A, { verdict: 'table' }), res(B, { cropHash: '1'.repeat(63) }), res(C, { confidence: Number.NaN }),
      res(D, { text: 'x'.repeat(4097) }), res(E, { text: 'x'.repeat(4096) }), res(F, { confidence: 0 }), res(G, { confidence: 100 }),
    ]), opts);
    if (r.protocolFailure) throw new Error('unexpected protocol failure');
    expect(r.failed).toEqual([A, B, C, D]);
    expect(r.kept.map((k) => k.id)).toEqual([E, F, G]);
  });

  it("D2 (a): status 'ok', results [A, B], unprocessed [C] -> whole reply is a protocol failure (unprocessed non-empty without 'partial')", () => {
    expect(validateOcrReply(batch, ok([res(A), res(B)], { unprocessed: [C] }), optsH)).toEqual({ protocolFailure: true });
  });

  it("D2 (a): status 'partial', results [A], unprocessed [B] -> kept [A], unprocessed [B], failed [C] with one attempt (in neither list)", () => {
    const r = validateOcrReply(batch, ok([res(A)], { status: 'partial', unprocessed: [B] }), optsH);
    if (r.protocolFailure) throw new Error('unexpected protocol failure');
    expect(r.kept.map((k) => k.id)).toEqual([A]);
    expect(r.unprocessed).toEqual([B]);
    expect(r.failed).toEqual([C]);
  });

  it("D2 (a): status 'partial' with unprocessed [A, B] while A is also in results, or [B, B], or [D] -> each is a protocol failure", () => {
    for (const unprocessed of [[A, B], [B, B], [D]]) {
      expect(validateOcrReply(batch, ok([res(A)], { status: 'partial', unprocessed }), opts)).toEqual({ protocolFailure: true });
    }
  });

  it("D2 (b): rules 'ruled', 'text_rows', 'ocr_few_words' and 'capped' kept; rule 'table', 'unprocessed' (parent-only marker) and 'x'.repeat(33) -> that region failed", () => {
    const ids = ['1', '2', '3', '4', '5', '6', '7'].map((c) => c.repeat(64));
    const rules = ['ruled', 'text_rows', 'ocr_few_words', 'capped', 'table', 'unprocessed', 'x'.repeat(33)];
    const r = validateOcrReply(ids, ok(ids.map((id, i) => res(id, { rule: rules[i] }))), optsH);
    if (r.protocolFailure) throw new Error('unexpected protocol failure');
    expect(r.kept.map((k) => k.id)).toEqual(ids.slice(0, 4));
    expect(r.failed).toEqual(ids.slice(4));
  });

  it("D2 (e): validateOcrReply with maxEngineRuns 1: results A text 'Alpha 10 2' and B text 'Beta 20 3' (ran 2 > 1) -> protocol failure; A text + B confidence 70 only (ran 2) -> protocol failure; A text + B verdict art, no text/confidence (ran 1) -> valid", () => {
    const one = { maxEngineRuns: 1, skipHashes: [] as string[] };
    expect(validateOcrReply(batch, ok([res(A, { text: 'Alpha 10 2' }), res(B, { text: 'Beta 20 3' })]), one)).toEqual({ protocolFailure: true });
    expect(validateOcrReply(batch, ok([res(A, { text: 'Alpha 10 2' }), res(B, { confidence: 70 })]), one)).toEqual({ protocolFailure: true });
    const r = validateOcrReply(batch, ok([res(A, { text: 'Alpha 10 2' }), res(B, { verdict: 'art', rule: 'tones' })]), one);
    expect(r.protocolFailure).toBe(false);
  });

  it("D2 (e): skipHashes ['e'.repeat(64)], maxEngineRuns 3: result A with cropHash 'e'.repeat(64) and text 'Alpha 10 2' -> protocol failure (nothing stored, nothing refunded, bisected like a crash); A with that cropHash and no text/confidence -> valid", () => {
    const E = 'e'.repeat(64);
    const o = { maxEngineRuns: 3, skipHashes: [E] };
    expect(validateOcrReply(batch, ok([res(A, { cropHash: E, text: 'Alpha 10 2' })]), o)).toEqual({ protocolFailure: true });
    const r = validateOcrReply(batch, ok([res(A, { cropHash: E })]), o);
    expect(r.protocolFailure).toBe(false);
  });

  it('hardening 1: more results than the batch has regions, or more unprocessed ids than regions -> protocol failure', () => {
    const many = [A, B, C, D].map((id) => res(id, { verdict: 'art', rule: 'tones' }));
    expect(validateOcrReply(batch, ok(many), opts)).toEqual({ protocolFailure: true });
    expect(validateOcrReply(batch, ok([], { status: 'partial', unprocessed: [A, B, C, D] }), opts)).toEqual({ protocolFailure: true });
    expect(validateOcrReply(batch, ok([res(A, { verdict: 'art', rule: 'tones' }), res(B, { verdict: 'art', rule: 'tones' }), res(C, { verdict: 'art', rule: 'tones' })]), opts).protocolFailure).toBe(false);
  });

  it('hardening 2: a no-output candidate is valid only for a skipped hash or a hash another result with text produced in the reply', () => {
    const E = 'e'.repeat(64);
    expect(validateOcrReply(batch, ok([res(A, { cropHash: E })]), opts)).toEqual({ protocolFailure: true });
    expect(validateOcrReply(batch, ok([res(A, { cropHash: E })]), { maxEngineRuns: 8, skipHashes: [E] }).protocolFailure).toBe(false);
    const same = validateOcrReply(batch, ok([res(A, { cropHash: E, text: 'Alpha 10 2', confidence: 90 }), res(B, { cropHash: E })]), opts);
    expect(same.protocolFailure).toBe(false);
    expect(validateOcrReply(batch, ok([res(A, { cropHash: E, text: 'Alpha 10 2' }), res(B, { cropHash: 'f'.repeat(64) })]), opts)).toEqual({ protocolFailure: true });
  });

  it('a dropped, duplicate or invalid producer never authorises a no-output candidate (producers counted after the per-result checks)', () => {
    const E = 'e'.repeat(64);
    const noOutput = res(B, { cropHash: E });
    // out of the batch (D), duplicate id (A twice), invalid result (confidence 101 with text)
    expect(validateOcrReply(batch, ok([res(D, { cropHash: E, text: 'Alpha 10 2' }), noOutput]), opts)).toEqual({ protocolFailure: true });
    expect(validateOcrReply(batch, ok([res(A, { cropHash: E, text: 'Alpha 10 2' }), res(A, { cropHash: E, text: 'Alpha 10 2' }), noOutput]), opts)).toEqual({ protocolFailure: true });
    expect(validateOcrReply(batch, ok([res(A, { cropHash: E, text: 'Alpha 10 2', confidence: 101 }), noOutput]), opts)).toEqual({ protocolFailure: true });
    // control: a valid producer still authorises it
    expect(validateOcrReply(batch, ok([res(A, { cropHash: E, text: 'Alpha 10 2', confidence: 90 }), noOutput]), opts).protocolFailure).toBe(false);
  });

  it('an oversized results or unprocessed array is rejected before its elements are visited', () => {
    const visited: string[] = [];
    const trap = (len: number): unknown[] => new Proxy(new Array(len), {
      has: () => true, // make `every` visit holes too
      get(t, k, r) {
        if (typeof k === 'string' && /^\d+$/.test(k)) {
          visited.push(k);
          throw new Error('element visited');
        }
        return Reflect.get(t, k, r);
      },
    });
    expect(validateOcrReply(batch, { status: 'ok', engineRuns: 0, results: trap(1000), unprocessed: [] }, opts)).toEqual({ protocolFailure: true });
    expect(validateOcrReply(batch, { status: 'partial', engineRuns: 0, results: [], unprocessed: trap(1000) }, opts)).toEqual({ protocolFailure: true });
    expect(visited).toEqual([]);
  });

  it('hardening 3: art / map_like / capped carrying text or confidence -> protocol failure', () => {
    for (const verdict of ['art', 'map_like', 'capped']) {
      expect(validateOcrReply(batch, ok([res(A, { verdict, rule: 'tones', text: 'Alpha 10 2' })]), opts)).toEqual({ protocolFailure: true });
      expect(validateOcrReply(batch, ok([res(A, { verdict, rule: 'tones', confidence: 50 })]), opts)).toEqual({ protocolFailure: true });
      expect(validateOcrReply(batch, ok([res(A, { verdict, rule: 'tones' })]), opts).protocolFailure).toBe(false);
    }
  });

  it('TIER 1 item 5: results not an array, an entry null, an entry an array, unprocessed not an array, reply not a plain object -> protocol failure, no throw', () => {
    const bad: unknown[] = [
      { status: 'ok', engineRuns: 0, results: {}, unprocessed: [] },
      { status: 'ok', engineRuns: 0, results: [null], unprocessed: [] },
      { status: 'ok', engineRuns: 0, results: [[A, 'candidate']], unprocessed: [] },
      { status: 'ok', engineRuns: 0, results: [], unprocessed: 'x' },
      { status: 'ok', engineRuns: 0, results: [] },
      null, [], 'ok', 7,
    ];
    for (const reply of bad) expect(() => validateOcrReply(batch, reply, opts)).not.toThrow();
    for (const reply of bad) expect(validateOcrReply(batch, reply, opts)).toEqual({ protocolFailure: true });
  });

  it("D2 (c): decideOcrResult ignores a child 'accepted: true': text 'A 1 b' at 95 -> rejected/ocr_few_words; 'Alpha 10 2\\nBeta 20 3' at 59 -> rejected/ocr_low_confidence", () => {
    expect(decideOcrResult({ text: 'A 1 b', confidence: 95, accepted: true } as never)).toEqual({ status: 'rejected', reason: 'ocr_few_words' });
    expect(decideOcrResult({ text: 'Alpha 10 2\nBeta 20 3', confidence: 59, accepted: true } as never)).toEqual({ status: 'rejected', reason: 'ocr_low_confidence' });
  });

  it("D2 (c): decideOcrResult on 250 lines 'Row NNN ok' (2749 chars, within the 4096 reply cap) at 90 -> accepted with the first 200 lines (2199 chars)", () => {
    const lines = Array.from({ length: 250 }, (_, i) => `Row ${String(i + 1).padStart(3, '0')} ok`);
    const text = lines.join('\n');
    expect(text.length).toBe(2749);
    const r = decideOcrResult({ text, confidence: 90 });
    if (r.status !== 'accepted') throw new Error('expected accepted');
    expect(r.lines).toEqual(lines.slice(0, 200));
    expect(r.lines.join('\n').length).toBe(2199);
  });

  it("D2 (d): nextUnprocessedRow: none -> capped/unprocessed/attempts 0; capped/unprocessed/0 -> capped/capped/1; capped/capped/1 -> capped/unprocessed/1; capped/unprocessed/1 -> failed/attempts 2 (OCR_MAX_ATTEMPTS)", () => {
    expect(nextUnprocessedRow(null)).toEqual({ verdict: 'capped', rule: 'unprocessed', attempts: 0 });
    expect(nextUnprocessedRow({ verdict: 'capped', rule: 'unprocessed', attempts: 0 })).toEqual({ verdict: 'capped', rule: 'capped', attempts: 1 });
    expect(nextUnprocessedRow({ verdict: 'capped', rule: 'capped', attempts: 1 })).toEqual({ verdict: 'capped', rule: 'unprocessed', attempts: 1 });
    const last = nextUnprocessedRow({ verdict: 'capped', rule: 'unprocessed', attempts: 1 });
    expect(last.verdict).toBe('failed');
    expect(last.attempts).toBe(2);
  });
});

describe('ocr engine-run budget (charged on dispatch, unsent uncharged)', () => {
  const T = { text: 'Alpha 10 2' };

  it('OcrRunBudget(5): reserve(8) grants 5 (remaining 0); settle(5, ok reply engineRuns 2, 2 results with text, 1 id unprocessed) charges min(5, max(2, 2)) = 2 -> remaining 3', () => {
    const b = new OcrRunBudget(5);
    expect(b.reserve(8)).toBe(5);
    expect(b.remaining).toBe(0);
    expect(b.settle(5, { engineRuns: 2, results: [T, T] })).toBe(2);
    expect(b.remaining).toBe(3);
  });

  it('then reserve(3) grants 3; settle(3, crash) refunds nothing -> remaining 0; reserve(1) grants 0: known candidates (already mapped) are mapped capped; unrendered regions stay unsent and unmapped', () => {
    const b = new OcrRunBudget(5);
    b.settle(b.reserve(8), { engineRuns: 2, results: [T, T] });
    expect(b.reserve(3)).toBe(3);
    b.settle(3, null);
    expect(b.remaining).toBe(0);
    const grant = b.reserve(1);
    expect(grant).toBe(0);
    expect(dispatchable(grant)).toBe(false);
    expect(splitZeroGrant([{ id: 'k', knownCandidate: true }, { id: 'u', knownCandidate: false }])).toEqual({ capped: ['k'], unsent: ['u'] });
  });

  it('OcrRunBudget(10): reserve(3) grants 3 (remaining 7); settle(3, ok reply engineRuns 9, 0 texts) charges min(3, max(9, 0)) = 3 -> remaining 7', () => {
    const b = new OcrRunBudget(10);
    expect(b.reserve(3)).toBe(3);
    expect(b.remaining).toBe(7);
    expect(b.settle(3, { engineRuns: 9, results: [] })).toBe(3);
    expect(b.remaining).toBe(7);
  });

  it('D1 (a): OcrRunBudget(10): reserve(4) grants 4 (remaining 6); settle(4, reply engineRuns 0 with 3 results carrying text) charges 3 -> remaining 7', () => {
    const b = new OcrRunBudget(10);
    expect(b.reserve(4)).toBe(4);
    expect(b.remaining).toBe(6);
    expect(b.settle(4, { engineRuns: 0, results: [T, T, T] })).toBe(3);
    expect(b.remaining).toBe(7);
  });

  it('D1 (a): a result with confidence but no text counts: settle(4, reply engineRuns 1, one result with confidence only + one with text) charges 2 -> refund 2', () => {
    const b = new OcrRunBudget(10);
    b.reserve(4);
    expect(b.settle(4, { engineRuns: 1, results: [{ confidence: 70 }, T] })).toBe(2);
    expect(b.remaining).toBe(8);
  });

  it('D1 (b): OcrRunBudget(0).reserve(4) grants 0 and dispatchable(0) is false (no batch is sent)', () => {
    expect(new OcrRunBudget(0).reserve(4)).toBe(0);
    expect(dispatchable(0)).toBe(false);
  });
});

describe('ocr offline config', () => {
  it("resolveOcrConfig with absolute langDir/workerPath -> keys ['cacheMethod','errorHandler','gzip','langPath','logger','workerPath'], cacheMethod 'none', gzip true, paths unchanged", () => {
    const cfg = resolveOcrConfig({ langDir: '/opt/eng/4.0.0_best_int', workerPath: '/opt/app/ocrWorker.js' });
    expect(Object.keys(cfg).sort()).toEqual(['cacheMethod', 'errorHandler', 'gzip', 'langPath', 'logger', 'workerPath']);
    expect(cfg.cacheMethod).toBe('none');
    expect(cfg.gzip).toBe(true);
    expect(cfg.langPath).toBe('/opt/eng/4.0.0_best_int');
    expect(cfg.workerPath).toBe('/opt/app/ocrWorker.js');
  });

  it("resolveOcrConfig refuses 'https://cdn.jsdelivr.net/npm/@tesseract.js-data/eng/4.0.0_best_int', 'file:///x', 'relative/dir', '/a/../b' and ''", () => {
    for (const bad of ['https://cdn.jsdelivr.net/npm/@tesseract.js-data/eng/4.0.0_best_int', 'file:///x', 'relative/dir', '/a/../b', '']) {
      expect(() => resolveOcrConfig({ langDir: bad, workerPath: '/opt/app/ocrWorker.js' }), bad).toThrow(OCR_CONFIG_PATH_ERROR);
      expect(() => resolveOcrConfig({ langDir: '/opt/eng', workerPath: bad }), bad).toThrow(OCR_CONFIG_PATH_ERROR);
    }
  });

  it("engDataDir(() => '/x/node_modules/@tesseract.js-data/eng/package.json') is '/x/node_modules/@tesseract.js-data/eng/4.0.0_best_int'", () => {
    expect(engDataDir(() => '/x/node_modules/@tesseract.js-data/eng/package.json')).toBe('/x/node_modules/@tesseract.js-data/eng/4.0.0_best_int');
  });

  it('the bundled data resolves from node_modules (no exports block) and holds eng.traineddata.gz; the worker entry sits next to config', () => {
    const dir = engDataDir();
    expect(dir).toMatch(/node_modules\/@tesseract\.js-data\/eng\/4\.0\.0_best_int$/);
    expect(fs.statSync(path.join(dir, 'eng.traineddata.gz')).isFile()).toBe(true);
    expect(fs.existsSync(ocrWorkerPath())).toBe(true);
    expect(ocrWorkerPath('file:///app/dist/main/services/recovery/ocr/config.js')).toBe('/app/dist/main/services/recovery/ocr/ocrWorker.js');
  });

  it("offlineFetch('https://example.invalid') rejects with 'OCR is offline' and makes no request", async () => {
    const real = vi.spyOn(globalThis, 'fetch');
    try {
      await expect(offlineFetch('https://example.invalid')).rejects.toThrow(OCR_OFFLINE_ERROR);
      expect(OCR_OFFLINE_ERROR).toBe('OCR is offline');
      expect(real).not.toHaveBeenCalled();
    } finally {
      real.mockRestore();
    }
  });

  it('ocrWorker installs the same stub text and channel as config (self-contained copy)', () => {
    const src = fs.readFileSync(ocrWorkerPath(), 'utf8');
    expect(src).toContain(`'${OCR_OFFLINE_ERROR}'`);
    expect(src).toContain(`'${OCR_OFFLINE_CHANNEL}'`);
    // the stub is assigned before the tesseract worker script is required
    expect(src.indexOf('globalThis.fetch =')).toBeLessThan(src.indexOf("tesseract.js/src/worker-script/node/index.js"));
  });
});
