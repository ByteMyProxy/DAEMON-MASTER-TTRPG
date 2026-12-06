// #336 Phase 2: eval engine (classifier mode, compose mode, harm report, report rendering). Expected values are
// computed by hand from the synthetic [EXAMPLE] book below, never from running the code. No RTG text.
//
// Book "ex" (page 612 x 792 pt; lines size 10 pt, width 5 pt per character, height 12 pt):
// - T (p1, right): a 3x3 grid, bold header row "Item Cost Mass", rows "Alpha 10 2" and "Beta 20 3", columns
//   left-aligned at x 320/400/480. 4 of 9 lines are bare numbers (bareNum 0.44 < 1, shortShare 0.44 < 0.5), 4 marker
//   fragments (< 5, not scattered), every row has 3 cells on shared left edges: gridScore 1, 3 cols, 3 rows -> rule
//   grid -> table.
// - M (p2, right): markers 1..6 on a diagonal 40 pt apart plus legend lines "1. Old Tower", "2. Market Hall", each
//   on its own visual row. nMarkers 6, col/row max share 1/6, gridScore 0, bareNum 6/8 = 0.75 (not markers_only);
//   shortShare 0.75 but digitShare 8/28 = 0.29 >= 0.2 (not a banner) -> rule legend_markers -> map.
// - N1..N4 (p1..p4, left): the nav strip "Home", "Gear", "Rules", "Index" (4 unique lines, signature 21 chars >= the #422 floor of 20; one column: grid gate low) on 4
//   pages -> one template group -> rule boilerplate -> furniture in classifier mode.
// Gold: T table, M map, N1..N3 furniture, N4 label (a deliberate miss): fine 5/6 correct, label -> furniture 1.
import { createHash } from 'crypto';
import { regionId } from '../codec.js';
import { compose, type ComposeResult } from '../compose.js';
import { RECOVERY_VERSION } from '../version.js';
import { pageMarker, picToken } from '../types.js';
import { classifyBook, composeBook, evaluateBooks, harm, HARNESS_NONCE } from './evaluate.js';
import { renderReport, RESEARCH_REFERENCE } from './report.js';
import { harnessRegionsJsonl, importResearchRegions, parseHarnessRegionsJsonl } from './research.js';
import { reviewSheetHtml } from './sheet.js';
import { researchLineToTextLine } from './units.js';
import type { FineClass, HarnessRegion, ResearchLine } from './types.js';

const id = (n: number): string => n.toString(16).padStart(64, '0');
const PAGE: [number, number] = [6120, 7920];

let seq = 0;
function L(t: string, x: number, y: number, bold = false): ResearchLine {
  return { x, y, w: 5 * t.length, h: 12, t, size: 10, weight: bold ? 'bold' : 'normal', wmode: 0 };
}
function region(key: string, page: number, bbox: [number, number, number, number], lines: ResearchLine[]): HarnessRegion {
  return {
    key, book: 'ex', page, ordinal: 0, bbox: bbox.map((v) => v * 10) as [number, number, number, number],
    pageSize: PAGE, lines: lines.map((l) => researchLineToTextLine(l, seq++)),
  };
}

const T = id(1);
const M = id(2);
const N = [id(11), id(12), id(13), id(14)];

function book(): HarnessRegion[] {
  const table = region(T, 1, [300, 100, 560, 200], [
    L('Item', 320, 110, true), L('Cost', 400, 110, true), L('Mass', 480, 110, true),
    L('Alpha', 320, 130), L('10', 400, 130), L('2', 480, 130),
    L('Beta', 320, 150), L('20', 400, 150), L('3', 480, 150),
  ]);
  const map = region(M, 2, [300, 100, 560, 500], [
    L('1', 320, 120), L('2', 360, 180), L('3', 400, 240), L('4', 440, 300), L('5', 480, 360), L('6', 520, 420),
    L('1. Old Tower', 320, 460), L('2. Market Hall', 420, 480),
  ]);
  const nav = N.map((k, i) => region(k, i + 1, [20, 100, 80, 200], [L('Home', 30, 110), L('Gear', 30, 130), L('Rules', 30, 150), L('Index', 30, 170)]));
  return [table, map, ...nav];
}

const gold = new Map<string, FineClass>([[T, 'table'], [M, 'map'], [N[0], 'furniture'], [N[1], 'furniture'], [N[2], 'furniture'], [N[3], 'label']]);

describe('classifier mode (production computeFeatures + classifyRegion + findTemplates)', () => {
  it('the 3x3 grid is table/grid, the scattered markers are map/legend_markers, the 4 nav strips are furniture/boilerplate', () => {
    const preds = new Map(classifyBook(book()).map((p) => [p.key, p]));
    expect([preds.get(T)!.fine, preds.get(T)!.rule]).toEqual(['table', 'grid']);
    expect([preds.get(M)!.fine, preds.get(M)!.rule]).toEqual(['map', 'legend_markers']);
    for (const k of N) expect([preds.get(k)!.fine, preds.get(k)!.rule, preds.get(k)!.cls]).toEqual(['furniture', 'boilerplate', 'furniture']);
  });

  it('with gold T table, M map, N1-N3 furniture, N4 label: fine accuracy 5/6, one label -> furniture cell, per book ex {ok 5, n 6}', () => {
    const e = evaluateBooks([{ book: 'ex', regions: book(), gold, researchPred: null, doclingMd: null }], 'classifier');
    const c = e.classifier!;
    expect(c.fine.n).toBe(6);
    expect(c.fine.correct).toBe(5);
    expect(c.fine.matrix.label.furniture).toBe(1);
    expect(c.coarse.correct).toBe(5);
    expect(c.perBook).toEqual({ ex: { ok: 5, n: 6 } });
    expect(c.ruleCalibration.boilerplate).toEqual({ ok: 3, n: 4 });
    expect(c.ruleCalibration.grid).toEqual({ ok: 1, n: 1 });
  });

  it('drift vs research predictions: research said prose for T and map for M -> 1 drift row (T: research prose, production table)', () => {
    const researchPred = new Map<string, FineClass>([[T, 'prose'], [M, 'map']]);
    const e = evaluateBooks([{ book: 'ex', regions: book(), gold, researchPred, doclingMd: null }], 'classifier');
    expect(e.classifier!.drift).toEqual([{ id: T, research: 'prose', production: 'table' }]);
  });
});

describe('compose mode (production compose; rule re-derived)', () => {
  it('synthetic md: the first nav copy is kept as text (rule short -> label), N2-N4 stay suppressed (rule boilerplate), suppressed_content_words 0', () => {
    const c = composeBook(book(), null);
    expect(c.result.suppressed_content_words).toBe(0);
    const preds = new Map(c.predictions.map((p) => [p.key, p]));
    expect([preds.get(N[0])!.rule, preds.get(N[0])!.fine]).toEqual(['short', 'label']);
    for (const k of N.slice(1)) {
      expect([preds.get(k)!.rule, preds.get(k)!.fine, preds.get(k)!.outcome, preds.get(k)!.placement]).toEqual(['boilerplate', 'furniture', 'skipped_class', 'none']);
    }
    expect(['table_high', 'table_medium']).toContain(preds.get(T)!.outcome);
  });

  it('a Docling md whose native text holds "Home Gear Rules Index": all 4 nav copies suppressed (skipped_class), suppressed_content_words 0', () => {
    const regions = book();
    const md = [1, 2, 3, 4].flatMap((p) => [
      pageMarker(p), '', ...(p === 1 ? ['[EXAMPLE] Home Gear Rules Index', ''] : []),
      ...regions.filter((r) => r.page === p).flatMap((r) => [picToken(r.key), '']),
    ]).join('\n');
    const c = composeBook(regions, md);
    expect(c.result.suppressed_content_words).toBe(0);
    for (const k of N) expect(c.predictions.find((p) => p.key === k)!.outcome).toBe('skipped_class');
  });

  it('the synthetic md holds one page marker per page and one dm:pic token per region (the same compose input as a fixed hand-built md)', () => {
    const regions = book();
    const md = [1, 2, 3, 4].flatMap((p) => [pageMarker(p), '', ...regions.filter((r) => r.page === p).flatMap((r) => [picToken(r.key), ''])]).join('\n');
    const a = composeBook(regions, null).result.md;
    const b = composeBook(regions, md).result.md;
    expect(a).toBe(b);
  });

  it('features null: a region with no lines is bucket art; a region in error is bucket error and counts as wrong against gold prose', () => {
    const empty: HarnessRegion = { ...region(id(21), 5, [20, 100, 80, 200], []) };
    const broken: HarnessRegion = { ...region(id(22), 5, [300, 100, 560, 200], [L('Alpha', 320, 110)]), error: 'timeout' };
    const e = evaluateBooks([{
      book: 'ex', regions: [empty, broken], gold: new Map([[id(21), 'art'], [id(22), 'prose']]), researchPred: null, doclingMd: null,
    }], 'compose');
    const preds = new Map(e.compose!.predictions.map((p) => [p.key, p]));
    expect([preds.get(id(21))!.fine, preds.get(id(21))!.rule]).toEqual(['art', null]);
    expect([preds.get(id(22))!.fine, preds.get(id(22))!.outcome]).toEqual(['error', 'error']);
    expect(e.compose!.fine.correct).toBe(1);
    expect(e.compose!.fine.matrix.prose.error).toBe(1);
  });

  it('compose of the same book is byte-identical to calling production compose with the harness nonce', () => {
    const regions = book();
    const c = composeBook(regions, null);
    const records = regions.map((r) => ({ id: r.key, page: r.page, ordinal: r.ordinal, bbox: r.bbox, pageSize: r.pageSize, placement: 'token' as const, error: null, lines: r.lines }));
    const md = [1, 2, 3, 4].flatMap((p) => [pageMarker(p), '', ...regions.filter((r) => r.page === p).flatMap((r) => [picToken(r.key), ''])]).join('\n');
    expect(c.result.md).toBe(compose(md, { regions: records }, RECOVERY_VERSION, HARNESS_NONCE).md);
  });
});

describe('harm report', () => {
  // Hand-built compose result: A gold label rendered table_medium (non-table as table), B gold table rendered
  // lines_low (table not as table), C unlabelled rendered table_high, D gold table rendered table_high (fine).
  const rep = (key: string, outcome: string, placement = 'token') => ({
    id: key, page: 1, ordinal: 0, cls: 'text', confidence: 'low', outcome, placement, hidden_count: 0, features: null, kept_hash: null,
  });
  const result = {
    md: '', counts: {}, hidden_counts: {}, page_box_mismatch_pages: 0, suppressed_content_words: 2,
    regions: [rep('A', 'table_medium'), rep('B', 'lines_low'), rep('C', 'table_high'), rep('D', 'table_high')],
  } as unknown as ComposeResult;
  const g = new Map<string, FineClass>([['A', 'label'], ['B', 'table'], ['D', 'table']]);

  it('counts suppressed words 2, non-tables as tables 1 (A), tables not as tables 1 (B), unlabelled table outcomes 1 (C)', () => {
    const h = harm([], result, g);
    expect(h.suppressedContentWords).toBe(2);
    expect(h.nonTablesAsTables).toEqual({ count: 1, ids: ['A'] });
    expect(h.tablesNotAsTables).toEqual({ count: 1, ids: ['B'] });
    expect(h.unlabelledTableOutcomes).toBe(1);
  });

  it('counts the words of a placement-none region that are absent from the md, per gold class (2 of "[EXAMPLE] alpha beta" missing)', () => {
    const r: HarnessRegion = { ...region('E', 1, [20, 100, 80, 200], [L('Alpha Beta', 30, 110), L('[EXAMPLE]', 30, 130)]) };
    const res = { ...result, md: 'example', regions: [rep('E', 'skipped_class', 'none')] } as unknown as ComposeResult;
    const h = harm([r], res, new Map([['E', 'furniture']]));
    expect(h.lostWordsByGold.furniture).toEqual({ regions: 1, words: 2 });
  });
});

describe('report', () => {
  it('holds the "per-book (LOBO at fixed thresholds)" table and counts, and no line text of any region', () => {
    const e = evaluateBooks([{ book: 'ex', regions: book(), gold, researchPred: null, doclingMd: null }], 'both');
    const { md, json } = renderReport(e);
    expect(md).toContain('per-book (LOBO at fixed thresholds)');
    expect(md).toContain('5/6');
    for (const word of ['Alpha', 'Beta', 'Home', 'Gear', 'Rules', 'Index', 'Tower', 'Market']) {
      expect(md).not.toContain(word);
      expect(JSON.stringify(json)).not.toContain(word);
    }
  });
});

describe('review sheet (milestone TIER 1 item 7)', () => {
  const hex = id(7);
  const html = reviewSheetHtml('[EXAMPLE] <book>', ['prose', 'label'], [
    // nosemgrep: javascript.lang.security.audit.unknown-value-with-script-tag.unknown-value-with-script-tag -- test-only synthetic line; the assertions below check the escaper escapes any <script element
    { id: hex, page: 3, pred: 'table', rule: 'grid', outcome: 'table_high', crop: true, lines: [`a & b < c > d " e ' f <script>x</script>`] },
    { id: '../evil', page: 4, pred: 'label', rule: null, outcome: null, crop: true, lines: [] },
  ]);

  it('escapes & < > " \' in every text node and holds no <script element', () => {
    expect(html).toContain('a &amp; b &lt; c &gt; d &quot; e &#39; f &lt;script&gt;x&lt;/script&gt;');
    expect(html).toContain('[EXAMPLE] &lt;book&gt;');
    expect(html).not.toMatch(/<script/i);
  });

  it('the CSP meta is the first element in <head>', () => {
    const head = html.slice(html.indexOf('<head>') + '<head>'.length);
    expect(head.startsWith(`<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src 'self'; style-src 'unsafe-inline'">`)).toBe(true);
  });

  it('references a crop only by its 64-hex name (crops/<id>.png); a non-hex id gets no img', () => {
    const srcs = [...html.matchAll(/<img src="([^"]*)"/g)].map((m) => m[1]);
    expect(srcs).toEqual([`crops/${hex}.png`]);
  });
});

describe('research import', () => {
  // Two regions on page 2 with the same bbox (rounded to 0.5 pt) get ordinals 0 and 1; a third on page 3 ordinal 0.
  const row = (rid: string, page: number, x0: number, lines: object[] = []) =>
    JSON.stringify({ id: rid, book: 'ex', page, idx: 0, W: 612, H: 792, bbox: { x0, x1: x0 + 100, y0: 50, y1: 150 }, lines });
  const text = [
    row('ex:2:0', 2, 10.1, [{ x: 20, y: 90, w: 20, h: 12, t: 'Beta', size: 10, weight: 'normal', wmode: 0 }]),
    row('ex:2:1', 2, 10.2, [{ x: 20, y: 60, w: 25, h: 12, t: 'Alpha', size: 10, weight: 'normal', wmode: 0 }]),
    row('ex:3:0', 3, 10.1),
  ].join('\n');

  it('keys regions by regionId(sha256("harness:research:ex"), page, bbox, ordinal) with ordinals 0, 1, 0 and keeps the research id', () => {
    const { regions, idMap } = importResearchRegions(text, 'ex');
    const sha = createHash('sha256').update('harness:research:ex').digest('hex');
    expect(regions.map((r) => r.ordinal)).toEqual([0, 1, 0]);
    expect(regions[0].key).toBe(regionId(sha, 2, [10.1, 50, 110.1, 150], 0));
    expect(regions[1].key).toBe(regionId(sha, 2, [10.2, 50, 110.2, 150], 1));
    expect(idMap.get('ex:3:0')).toBe(regions[2].key);
    expect(regions[1].researchId).toBe('ex:2:1');
    expect(regions[0].bbox).toEqual([101, 500, 1101, 1500]);
    expect(regions[0].pageSize).toEqual([6120, 7920]);
  });

  it('seq is a page-level index in y order: Alpha (y 60) seq 0, Beta (y 90) seq 1', () => {
    const { regions } = importResearchRegions(text, 'ex');
    expect(regions[1].lines[0].seq).toBe(0);
    expect(regions[0].lines[0].seq).toBe(1);
  });

  it('a row without numeric bbox is refused with fixed text naming the line, and regions.jsonl round-trips', () => {
    expect(() => importResearchRegions('{"id":"ex:1:0","page":1,"W":1,"H":1,"bbox":{},"lines":[]}', 'ex')).toThrow(/regions line 1: invalid research region/);
    const { regions } = importResearchRegions(text, 'ex');
    expect(parseHarnessRegionsJsonl(harnessRegionsJsonl(regions))).toEqual(regions);
  });
});

describe('report reference tables', () => {
  it('book-keyed reference maps have no prototype: "constructor" and "__proto__" resolve to undefined, "nc" to 587/597', () => {
    expect(RESEARCH_REFERENCE.perBook['constructor']).toBeUndefined();
    expect(RESEARCH_REFERENCE.loboTuned['__proto__']).toBeUndefined();
    expect(RESEARCH_REFERENCE.perBook['nc']).toEqual({ ok: 587, n: 597 });
  });
});
