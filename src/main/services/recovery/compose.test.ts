// #273 P3 compose, composeFallback and the compose child (plan Phase 3; appendix §B.3-§B.5, §C). Expected values
// come from the plan, not from the code. Fixtures are synthetic: no RTG text. Coordinates: in-memory integer
// tenths of a point; the helper takes points.
import { createHash } from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { v4 as uuidv4 } from 'uuid';
import { gzipSync } from 'zlib';
import { decode, encode, encodeRegion, encodeTextlayerGz } from './codec.js';
import { compose, composeFallback, composePathFor } from './compose.js';
import { DEFAULT_COMPOSE_LIMITS, handleComposeRequest, runComposeChild } from './compose.child.js';
import { COMPOSE_DOCLING_MD_MAX_BYTES } from './caps.js';
import {
  BLOCK_CLOSE_RE,
  BLOCK_OPEN_RE,
  PAGE_MARKER_RE,
  picToken,
  type ComposeFileRequest,
  type ComposeImportRequest,
  type PageSize,
  type RegionRecord,
  type TextLine,
  type TextlayerFile,
} from './types.js';
import { RECOVERY_VERSION } from './version.js';

const NONCE = 'a1b2c3d4e5f60718';
const SHA_A = 'a'.repeat(64);
const SHA_B = 'b'.repeat(64);
const T = (v: number): number => Math.round(v * 10);
const id = (name: string): string => createHash('sha256').update(name).digest('hex');

let seq = 0;
function line(text: string, x: number, baseline: number, o: { size?: number; bold?: boolean; hidden?: number } = {}): TextLine {
  const size = o.size ?? 10;
  const w = 0.5 * size;
  return {
    seq: seq++,
    dir: 0,
    hidden: o.hidden ?? 0,
    bbox: [T(x), T(baseline - 0.8 * size), T(x + Math.max(1, text.length) * w), T(baseline + 0.2 * size)],
    text,
    chars: [...text].map((c, i) => ({
      c, x0: T(x + i * w), x1: T(x + (i + 1) * w), baseline: T(baseline), size: T(size), flags: o.bold ? 1 : 0,
    })),
  };
}
function region(name: string, page: number, lines: TextLine[], o: Partial<RegionRecord> = {}): RegionRecord {
  return {
    id: id(name), page, ordinal: 0, bbox: [T(40), T(80), T(560), T(700)], pageSize: [T(612), T(792)],
    placement: 'token', error: null, lines, ...o,
  };
}
const pages = (...ns: number[]): PageSize[] => ns.map((page) => ({ page, width: T(612), height: T(792) }));

/** 3 columns x 4 rows, bold header, numeric body: a high table. */
function table3x4(): TextLine[] {
  const out = [line('Tier', 50, 100, { bold: true }), line('Cost', 150, 100, { bold: true }), line('Uses', 250, 100, { bold: true })];
  [['1', '20', '3'], ['2', '40', '5'], ['3', '60', '7']].forEach((r, i) => {
    out.push(line(r[0], 50, 115 + 15 * i), line(r[1], 150, 115 + 15 * i), line(r[2], 250, 115 + 15 * i));
  });
  return out;
}
const textRegionLines = (): TextLine[] => [line('Night Market Hours', 50, 300)];

/** Docling md with absolute markers and tokens for the table (page 12) and the text region (page 12). */
function fixture(): { md: string; file: TextlayerFile } {
  const table = region('table', 12, table3x4());
  const text = region('text', 12, textRegionLines(), { placement: 'page_end', bbox: [T(40), T(280), T(560), T(320)] });
  const orphan = region('orphan', 14, [line('Loading dock schedule', 50, 100)], { placement: 'page_end' });
  const md = [
    '## Page 11', '', 'Intro paragraph.', '',
    '## Page 12', '', 'Before the table.', '', picToken(table.id), '', 'After the table.', '', picToken(text.id), '',
    '## Page 13', '', 'Closing words.', '',
  ].join('\n');
  return {
    md,
    file: { format: 1, pdf_sha256: SHA_A, nonce: NONCE, pages: pages(11, 12, 13, 14), status: 'ok', hidden_counts: { covered: 2 }, regions: [table, text, orphan] },
  };
}

function shuffleInputs(file: TextlayerFile): TextlayerFile {
  return { ...file, regions: [...file.regions].reverse().map((r) => ({ ...r, lines: [...r.lines].reverse() })) };
}

/** Blocks of the output: region id -> inner lines (label first). */
function blocks(md: string): Map<string, string[]> {
  const out = new Map<string, string[]>();
  let cur: { id: string; lines: string[] } | null = null;
  for (const l of md.split('\n')) {
    const open = BLOCK_OPEN_RE.exec(l);
    if (open) {
      cur = { id: open[2], lines: [] };
      continue;
    }
    if (cur && BLOCK_CLOSE_RE.test(l)) {
      out.set(cur.id, cur.lines);
      cur = null;
      continue;
    }
    if (cur) cur.lines.push(l);
  }
  return out;
}

/** Independent §C.4 check: non-space characters of the input lines vs the block minus label, separators, pipes. */
function inkOfBlock(inner: string[]): string {
  const back: Record<string, string> = { '＃': '#', '＜': '<', '＞': '>', '［': '[' };
  return inner
    .slice(1)
    .filter((l) => !/^\|( *-{3,} *\|)+$/.test(l))
    .map((l) => l.split('\\|').map((p) => p.replace(/\|/g, '')).join('|'))
    .join('')
    .replace(/\s/g, '')
    .split('')
    .map((c) => back[c] ?? c)
    .sort()
    .join('');
}
const inkOfLines = (ls: TextLine[]): string =>
  ls.filter((l) => l.hidden === 0).map((l) => l.text).join('').replace(/[\s\u0000-\u001f]/g, '').split('').sort().join('');

let tmp: string;
beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dm273-compose-'));
});
afterEach(() => {
  fs.rmSync(tmp, { recursive: true, force: true });
});

describe('compose (#273 P3)', () => {
  it('is pure: the same docling md + regions + version + nonce produce identical bytes on two runs', () => {
    const { md, file } = fixture();
    expect(compose(md, file, RECOVERY_VERSION, NONCE).md).toBe(compose(md, fixture().file, RECOVERY_VERSION, NONCE).md);
  });

  it('is order-independent: shuffling the input order of regions and lines produces identical bytes (canonical sort, appendix §B.3)', () => {
    const { md, file } = fixture();
    expect(compose(md, shuffleInputs(file), RECOVERY_VERSION, NONCE).md).toBe(compose(md, file, RECOVERY_VERSION, NONCE).md);
  });

  it('round-trips through the codec: compose(x) === compose(decode(encode(x)))', () => {
    const { md, file } = fixture();
    expect(compose(md, decode(encode(file)), RECOVERY_VERSION, NONCE).md).toBe(compose(md, file, RECOVERY_VERSION, NONCE).md);
  });

  it('never emits a line matching /^#{1,2} / other than the existing ## Page markers', () => {
    const { md, file } = fixture();
    file.regions.push(region('forged', 13, [line('# Fake', 50, 100), line('## Page 99', 50, 115), line('  ## Indented', 50, 130)], { placement: 'page_end' }));
    const out = compose(md, file, RECOVERY_VERSION, NONCE).md;
    const headings = out.split('\n').filter((l) => /^#{1,2} /.test(l));
    expect(headings.length).toBeGreaterThan(0);
    for (const h of headings) expect(h).toMatch(PAGE_MARKER_RE);
    expect(out).not.toContain('## Page 99\n');
  });

  it('conserves characters per region (appendix §C.4): non-space chars kept after steps 1-4 equal the formatter output minus label, sentinels, \\| escapes, fullwidth substitutions, pipes and separator rows', () => {
    const { md, file } = fixture();
    file.regions.push(region('pipes', 13, [line('A|B <!-- c --> # d', 50, 100)], { placement: 'page_end' }));
    const out = compose(md, file, RECOVERY_VERSION, NONCE);
    const bs = blocks(out.md);
    expect(bs.size).toBe(4);
    for (const r of file.regions) expect(inkOfBlock(bs.get(r.id)!)).toBe(inkOfLines(r.lines));
  });

  it('excludes skipped_duplicate, skipped_furniture and no_text regions from the conservation check and counts them', () => {
    const { md, file } = fixture();
    const dupMd = md.replace('Closing words.', 'Name Level Price\n\nVex runner seven hundred\n\nArlo fixer nine hundred');
    file.regions.push(
      region('furniture', 13, [line('12', 50, 760), line('13', 540, 760)], { placement: 'page_end' }),
      region('empty', 13, [], { placement: 'page_end' }),
      region('dup', 13, [line('Name Level Price', 50, 100), line('Vex runner seven hundred', 50, 115), line('Arlo fixer nine hundred', 50, 130)], { placement: 'page_end' }),
    );
    const out = compose(dupMd, file, RECOVERY_VERSION, NONCE);
    expect(out.counts.skipped_class).toBe(1);
    expect(out.counts.no_text).toBe(1);
    expect(out.counts.skipped_duplicate).toBe(1);
    const bs = blocks(out.md);
    for (const name of ['furniture', 'empty', 'dup']) expect(bs.has(id(name))).toBe(false);
    expect(bs.size).toBe(3);
  });

  it('places a recovered block at its dm:pic token, and at the end of its ## Page section when placement is page_end', () => {
    const { md, file } = fixture();
    const out = compose(md, file, RECOVERY_VERSION, NONCE).md;
    const at = (s: string): number => out.indexOf(s);
    const tableOpen = at(`<!-- dm:block ${NONCE} ${id('table')} -->`);
    expect(at('Before the table.')).toBeLessThan(tableOpen);
    expect(tableOpen).toBeLessThan(at('After the table.'));
    const textOpen = at(`<!-- dm:block ${NONCE} ${id('text')} -->`);
    expect(at('After the table.')).toBeLessThan(textOpen);
    expect(textOpen).toBeLessThan(at('## Page 13'));
  });

  it('removes every dm:pic token, including those of skipped, no_text and error regions (output contains 0 "dm:pic")', () => {
    const { md, file } = fixture();
    const skipped = region('furniture', 13, [line('12', 50, 760)]);
    const empty = region('empty', 13, []);
    const err = region('err', 13, [], { error: 'region_bytes', placement: 'page_end' });
    file.regions.push(skipped, empty, err);
    const md2 = md.replace('Closing words.', ['Closing words.', '', picToken(skipped.id), '', picToken(empty.id), '', picToken(err.id), '', picToken(id('unknown'))].join('\n'));
    const out = compose(md2, file, RECOVERY_VERSION, NONCE);
    expect(out.md).not.toContain('dm:pic');
    expect(out.counts.error).toBe(1);
  });

  it("wraps each block in '<!-- dm:block <nonce> <regionId> -->' ... '<!-- /dm:block <nonce> -->' with the given nonce (nonce 'a1b2c3d4e5f60718' -> both sentinels carry it)", () => {
    const { md, file } = fixture();
    const lines = compose(md, file, RECOVERY_VERSION, NONCE).md.split('\n');
    const opens = lines.filter((l) => BLOCK_OPEN_RE.test(l));
    const closes = lines.filter((l) => BLOCK_CLOSE_RE.test(l));
    expect(opens).toHaveLength(3);
    expect(closes).toHaveLength(3);
    expect(opens).toContain(`<!-- dm:block a1b2c3d4e5f60718 ${id('table')} -->`);
    for (const c of closes) expect(c).toBe('<!-- /dm:block a1b2c3d4e5f60718 -->');
  });

  it("neutralises PDF text: a recovered line '# Fake' becomes '＃ Fake', '<!-- x -->' becomes '＜!-- x --＞', '[Recovered table' at line start becomes '［Recovered table'", () => {
    const { md, file } = fixture();
    file.regions.push(region('forged', 13, [line('# Fake', 50, 100), line('<!-- x -->', 50, 115), line('[Recovered table', 50, 130)], { placement: 'page_end' }));
    const inner = blocks(compose(md, file, RECOVERY_VERSION, NONCE).md).get(id('forged'))!.join('\n');
    expect(inner).toContain('＃ Fake');
    expect(inner).toContain('＜!-- x --＞');
    expect(inner).toContain('\n［Recovered table');
    expect(inner).not.toContain('<!-- x');
  });

  it("inserts '## Page N' for a page that has only recovered blocks", () => {
    const { md, file } = fixture();
    const out = compose(md, file, RECOVERY_VERSION, NONCE).md;
    expect(md).not.toContain('## Page 14');
    const at = out.indexOf('\n## Page 14\n');
    expect(at).toBeGreaterThan(out.indexOf('## Page 13'));
    expect(out.indexOf(`<!-- dm:block ${NONCE} ${id('orphan')} -->`)).toBeGreaterThan(at);
  });

  it("drops lines flagged hidden and keeps the visible stat block (invented fixture: hidden 'HP 99', visible 'HP 30' -> output contains 30, not 99)", () => {
    const { md, file } = fixture();
    const hidden = [line('Mook', 50, 100, { hidden: 1 }), line('HP 99', 50, 115, { hidden: 1 }), line('INIT 19', 120, 115, { hidden: 1 })];
    const visible = [line('Mook', 50, 101), line('HP 30', 50, 116), line('INIT 12', 120, 116), line('MOVE 5', 190, 116),
      line('REP 4', 50, 131), line('INT 5 REF 6 DEX 7', 50, 146)];
    file.regions.push(region('npc', 13, [...hidden, ...visible], { placement: 'page_end' }));
    const out = compose(md, file, RECOVERY_VERSION, NONCE);
    const inner = blocks(out.md).get(id('npc'))!.join('\n');
    expect(inner).toContain('30');
    expect(inner).not.toContain('99');
    expect(inner).toMatch(/^\[Recovered stat block, PDF p\.13, (high|medium) confidence\]/);
    expect(out.regions.find((r) => r.id === id('npc'))!.hidden_count).toBe(3);
  });

  it('suppresses a template region repeated on 4 pages; a 13-line non-grid region repeated on 4 pages is a template too (#422) and keeps its first copy', () => {
    // #422: the nav strip needs a signature of >= 20 characters ('gear|home|index|rules' = 21); the 13-line region is
    // no longer protected by a 12-line cap, and as a group with > 12 unique lines it always keeps its first copy.
    const nav = (): TextLine[] => [line('Home', 560, 100), line('Index', 560, 115), line('Gear', 560, 130), line('Rules', 560, 145)];
    const long = (): TextLine[] => Array.from({ length: 13 }, (_, i) => line(`Tier ${i + 1} costs ${(i + 1) * 10}`, 50, 100 + 15 * i));
    const regions: RegionRecord[] = [];
    for (const p of [1, 2, 3, 4]) {
      regions.push(region(`nav${p}`, p, nav(), { placement: 'page_end' }));
      regions.push(region(`long${p}`, p, long(), { placement: 'page_end', bbox: [T(40), T(80), T(300), T(320)] }));
    }
    const md = ['## Page 1', '', 'a', '## Page 2', '', 'b', '## Page 3', '', 'c', '## Page 4', '', 'd'].join('\n');
    const out = compose(md, { regions, hidden_counts: {} }, RECOVERY_VERSION, NONCE);
    // Each group's words exist nowhere else, so each keeps its first copy (no word is lost); 3 + 3 copies are suppressed.
    expect(out.counts.skipped_class).toBe(6);
    expect(out.md.split('Index').length - 1).toBe(1);
    expect(out.md.indexOf('Index')).toBeLessThan(out.md.indexOf('## Page 2'));
    expect(out.md.split('Tier 13 costs 130').length - 1).toBe(1);
    expect(out.md.indexOf('Tier 13 costs 130')).toBeLessThan(out.md.indexOf('## Page 2'));
    expect(out.suppressed_content_words).toBe(0);
  });

  it('counts as suppressed only words absent from the derived md: a nav strip repeated on 6 pages whose words are all in the native text is suppressed on every page with 0 suppressed words (regression, live run)', () => {
    // Pattern from the live run: a short navigation strip (page-reference lines and 4 one-word section names)
    // repeated on 6+ pages, whose words also occur in the book's own text. Before the fix every unique word of the
    // suppressed copies was counted (non-zero) although none was lost.
    const strip = (): TextLine[] => [line('Harbor (page 7)', 560, 100), line('Markets', 560, 115), line('Towers', 560, 130),
      line('Canals (page 19)', 560, 145)];
    const regions: RegionRecord[] = [1, 2, 3, 4, 5, 6].map((p) => region(`strip${p}`, p, strip(), { placement: 'page_end' }));
    // #422: number tokens count as words, so the native text also names pages 7 and 19.
    const md = [1, 2, 3, 4, 5, 6].map((p) => `## Page ${p}\n\nThe harbor (page 7), the markets, the towers and the canals (page 19), page ${p}.\n`).join('\n');
    const out = compose(md, { regions }, RECOVERY_VERSION, NONCE);
    expect(out.counts.skipped_class).toBe(6);
    expect(blocks(out.md).size).toBe(0);
    expect(out.suppressed_content_words).toBe(0);
    expect(out.regions.every((r) => r.cls === 'furniture' && r.outcome === 'skipped_class')).toBe(true);
  });

  it('#422: a group with more than 12 unique lines always keeps its first copy, even when all its words are in the md; 12 unique lines are all suppressed', () => {
    const rows = (n: number) => (): TextLine[] => Array.from({ length: n }, (_, i) => line(`[EXAMPLE] Row ${i + 1}`, 560, 100 + 15 * i));
    const md = [1, 2, 3, 4].map((p) => `## Page ${p}\n\n[EXAMPLE] Row ${Array.from({ length: 13 }, (_, i) => i + 1).join(' ')}.\n`).join('\n');
    const run = (n: number) => compose(md, { regions: [1, 2, 3, 4].map((p) => region(`rows${n}-${p}`, p, rows(n)(), { placement: 'page_end' })) },
      RECOVERY_VERSION, NONCE);
    const twelve = run(12);
    expect(twelve.counts.skipped_class).toBe(4);
    expect(blocks(twelve.md).size).toBe(0);
    expect(twelve.suppressed_content_words).toBe(0);
    const thirteen = run(13);
    expect(thirteen.counts.skipped_class).toBe(3);
    expect(blocks(thirteen.md).size).toBe(1);
    expect(blocks(thirteen.md).has(id('rows13-1'))).toBe(true);
    expect(thirteen.suppressed_content_words).toBe(0);
  });

  it('#422: numbers count as words: a repeated single-column block whose labels are in the md but whose values are not keeps its first copy', () => {
    const block = (): TextLine[] => [line('[EXAMPLE] Alpha cost 1250', 560, 100), line('[EXAMPLE] Beta cost 3340', 560, 115),
      line('[EXAMPLE] Gamma cost 4450', 560, 130), line('[EXAMPLE] Delta cost 5560', 560, 145)];
    const md = [1, 2, 3, 4].map((p) => `## Page ${p}\n\nThe [EXAMPLE] alpha, beta, gamma and delta cost lists, page ${p}.\n`).join('\n');
    const out = compose(md, { regions: [1, 2, 3, 4].map((p) => region(`cost${p}`, p, block(), { placement: 'page_end' })) }, RECOVERY_VERSION, NONCE);
    expect(out.counts.skipped_class).toBe(3);
    expect(out.md.split('1250').length - 1).toBe(1);
    expect(out.suppressed_content_words).toBe(0);
  });

  it('#422: a high-grid table repeated on 4 pages is emitted 4 times; with the shared template grid budget spent (templateGridOps 0) it is a template and keeps one copy', () => {
    const md = [1, 2, 3, 4].map((p) => `## Page ${p}\n\nText ${p}.\n`).join('\n');
    const regions = [1, 2, 3, 4].map((p) => region(`grid${p}`, p, table3x4(), { placement: 'page_end' }));
    const byDefault = compose(md, { regions }, RECOVERY_VERSION, NONCE);
    expect(byDefault.counts.skipped_class).toBe(0);
    expect(blocks(byDefault.md).size).toBe(4);
    const spent = compose(md, { regions }, RECOVERY_VERSION, NONCE, { templateGridOps: 0 });
    expect(spent.counts.skipped_class).toBe(3);
    expect(blocks(spent.md).size).toBe(1);
    expect(spent.suppressed_content_words).toBe(0);
  });

  it("labels blocks '[Recovered table, PDF p.12, high confidence]' using the PDF page number", () => {
    const { md, file } = fixture();
    const out = compose(md, file, RECOVERY_VERSION, NONCE);
    expect(blocks(out.md).get(id('table'))![0]).toBe('[Recovered table, PDF p.12, high confidence]');
    expect(out.counts.table_high).toBe(1);
  });

  it('skips a block whose lines are >= 80% present in the native text of the same page, but never drops its header row', () => {
    const body = (): TextLine[] => [line('Vex runner seven hundred', 50, 115), line('Arlo fixer nine hundred', 50, 130),
      line('Kade medic five hundred', 50, 145)];
    const native = ['## Page 3', '', 'Vex runner seven hundred', '', 'Arlo fixer nine hundred', '', 'Kade medic five hundred', ''];
    const withHeader = [...native, 'Name Level Price'].join('\n');
    const withoutHeader = native.join('\n');
    const regions = [region('r', 3, [line('Name Level Price', 50, 100), ...body()], { placement: 'page_end' })];
    expect(compose(withHeader, { regions }, RECOVERY_VERSION, NONCE).counts.skipped_duplicate).toBe(1);
    const kept = compose(withoutHeader, { regions }, RECOVERY_VERSION, NONCE);
    expect(kept.counts.skipped_duplicate).toBe(0);
    expect(blocks(kept.md).get(id('r'))!.join('\n')).toContain('Name Level Price');
  });

  it('compares a row of 3+ cells as one unit: a one-cell-per-line table that shares only its header and row label with a native sibling table is kept (regression, live run)', () => {
    // Pattern from the live run: two picture tables stacked on one page with the same header row and row label but
    // different values; Docling gave text for the second only. Before the fix the only body unit of 3+ words was the
    // row label, found in the sibling's native text, so the first table was dropped as a duplicate.
    const cells = (y: number, texts: string[]): TextLine[] => texts.map((t, i) => line(t, 50 + i * 60, y));
    const tbl = (values: string[]): TextLine[] => [...cells(100, ['Level', '1', '2', '3', '4', '5']), ...cells(115, ['X.Y. Fee', ...values])];
    const md = ['## Page 4', '', picToken(id('first')), '', picToken(id('second')), '',
      '| Level | 1 | 2 | 3 | 4 | 5 |', '|---|---|---|---|---|---|', '| X.Y. Fee | 20 | 40 | 60 | 80 | 100 |', ''].join('\n');
    const regions = [
      region('first', 4, tbl(['10', '20', '30', '40', '50'])),
      region('second', 4, tbl(['20', '40', '60', '80', '100']), { bbox: [T(40), T(200), T(560), T(300)] }),
    ];
    const out = compose(md, { regions }, RECOVERY_VERSION, NONCE);
    const byId = new Map(out.regions.map((r) => [r.id, r.outcome]));
    expect(byId.get(id('first'))).not.toBe('skipped_duplicate');
    expect(byId.get(id('second'))).toBe('skipped_duplicate');
    expect(blocks(out.md).get(id('first'))!.join('\n')).toContain('50');
  });

  it('renders a region over COMPOSE_REGION_OPS as lines_low instead of a table', () => {
    const { md, file } = fixture();
    const out = compose(md, file, RECOVERY_VERSION, NONCE, { maxRegionOps: 20 });
    const inner = blocks(out.md).get(id('table'))!;
    expect(inner[0]).toBe('[Recovered text, PDF p.12, low confidence]');
    expect(inner.some((l) => l.startsWith('|'))).toBe(false);
    expect(out.counts.table_high).toBe(0);
    expect(inkOfBlock(inner)).toBe(inkOfLines(file.regions[0].lines));
  });

  it('composeFallback keeps every region text as a lines_low block at page_end and removes all tokens', () => {
    const { md, file } = fixture();
    const encoded = file.regions.map((r) => encodeRegion(r));
    const res = composeFallback(md, encoded, NONCE);
    if (res.status !== 'ok') throw new Error('expected ok');
    expect(res.md).not.toContain('dm:pic');
    const bs = blocks(res.md);
    for (const r of file.regions) {
      expect(bs.get(r.id)![0]).toBe(`[Recovered text, PDF p.${r.page}, low confidence]`);
      expect(inkOfBlock(bs.get(r.id)!)).toBe(inkOfLines(r.lines));
    }
    expect(res.md.indexOf(`dm:block ${NONCE} ${id('table')}`)).toBeGreaterThan(res.md.indexOf('After the table.'));
    expect(res.counts.lines_low).toBe(3);
  });

  it('src/main/services/recovery/ contains no localeCompare, Intl., Date. or Math.random (grep is empty)', () => {
    const dir = path.dirname(new URL(import.meta.url).pathname);
    const banned = new RegExp(['locale' + 'Compare', 'Intl' + '\\.', 'Date' + '\\.', 'Math' + '\\.random'].join('|'));
    const hits = fs.readdirSync(dir)
      .filter((f) => f.endsWith('.ts') && !f.endsWith('.test.ts'))
      .filter((f) => banned.test(fs.readFileSync(path.join(dir, f), 'utf8')));
    expect(hits).toEqual([]);
  });

  it("neutralises an embedded control character before the line rules: a recovered line 'A\\n## Page 7' renders 'A ## Page 7' and the output has no extra ## Page line", () => {
    const { md, file } = fixture();
    file.regions.push(region('ctrl', 13, [line('A\n## Page 7', 50, 100)], { placement: 'page_end' }));
    const out = compose(md, file, RECOVERY_VERSION, NONCE).md;
    expect(out).toContain('A ## Page 7');
    expect(out.split('\n').filter((l) => PAGE_MARKER_RE.test(l))).toEqual(['## Page 11', '## Page 12', '## Page 13', '## Page 14']);
  });

  it("compose.child in file mode reads, gunzips and decodes the textlayer path itself and returns { status: 'unreadable' } for a truncated or over-cap gz (no throw)", () => {
    const { md, file } = fixture();
    const mdPath = path.join(tmp, 'book.docling.md');
    fs.writeFileSync(mdPath, md);
    const gz = encodeTextlayerGz(file);
    const truncated = path.join(tmp, 'truncated.textlayer.json.gz');
    fs.writeFileSync(truncated, gz.subarray(0, gz.length >> 1));
    const overCap = path.join(tmp, 'big.textlayer.json.gz');
    fs.writeFileSync(overCap, gzipSync(Buffer.alloc(65 * 1024 * 1024, 0x20)));
    const req = (gzPath: string): ComposeFileRequest => ({ mode: 'file', doclingMdPath: mdPath, gzPath, version: RECOVERY_VERSION, nonce: NONCE, expectSha: SHA_A });
    expect(handleComposeRequest(req(truncated))).toEqual({ status: 'unreadable' });
    expect(handleComposeRequest(req(overCap))).toEqual({ status: 'unreadable' });
    expect(handleComposeRequest(req(path.join(tmp, 'missing.textlayer.json.gz')))).toEqual({ status: 'unreadable' });
  });

  it('compose.child in import mode writes gzTmpPath and composes the decoded read-back: output bytes equal file-mode output for the same inputs', () => {
    const { md, file } = fixture();
    const mdPath = path.join(tmp, 'book.docling.md.tmp');
    fs.writeFileSync(mdPath, md);
    const gzTmpPath = path.join(tmp, 'book.textlayer.json.gz.tmp');
    const imp: ComposeImportRequest = {
      mode: 'import', doclingMdPath: mdPath, header: { pdf_sha256: SHA_A, nonce: NONCE, status: 'ok', hidden_counts: {} },
      pages: file.pages, regions: file.regions.map((r) => encodeRegion(r)), gzTmpPath, version: RECOVERY_VERSION, nonce: NONCE,
    };
    const a = handleComposeRequest(imp);
    expect(a.status).toBe('ok');
    expect(fs.existsSync(gzTmpPath)).toBe(true);
    expect(a.gzBytes).toBe(fs.statSync(gzTmpPath).size);
    const b = handleComposeRequest({ mode: 'file', doclingMdPath: mdPath, gzPath: gzTmpPath, version: RECOVERY_VERSION, nonce: NONCE, expectSha: SHA_A });
    expect(b.status).toBe('ok');
    expect(a.md).toBe(b.md);
    expect(a.md).toBe(compose(md, file, RECOVERY_VERSION, NONCE).md);
    expect(a.sidecarCounts!.counts.table_high).toBe(1);
  });

  it("compose.child file mode returns { status: 'unreadable' } when the gz header pdf_sha256 !== expectSha (header sha A, expectSha B), with no throw (NEW-2)", () => {
    const { md, file } = fixture();
    const mdPath = path.join(tmp, 'book.docling.md');
    const gzPath = path.join(tmp, 'book.textlayer.json.gz');
    fs.writeFileSync(mdPath, md);
    fs.writeFileSync(gzPath, encodeTextlayerGz(file));
    expect(handleComposeRequest({ mode: 'file', doclingMdPath: mdPath, gzPath, version: RECOVERY_VERSION, nonce: NONCE, expectSha: SHA_B })).toEqual({ status: 'unreadable' });
  });

  it("compose.child file mode returns { status: 'unreadable' } when the gz header nonce differs from the request nonce ('a1b2c3d4e5f60718' vs '0000000000000000')", () => {
    const { md, file } = fixture();
    const mdPath = path.join(tmp, 'book.docling.md');
    const gzPath = path.join(tmp, 'book.textlayer.json.gz');
    fs.writeFileSync(mdPath, md);
    fs.writeFileSync(gzPath, encodeTextlayerGz(file));
    expect(handleComposeRequest({ mode: 'file', doclingMdPath: mdPath, gzPath, version: RECOVERY_VERSION, nonce: '0000000000000000', expectSha: SHA_A })).toEqual({ status: 'unreadable' });
  });

  it('compose.child file mode composes when header pdf_sha256 === expectSha and nonce matches (status ok)', async () => {
    const { md, file } = fixture();
    const mdPath = path.join(tmp, 'book.docling.md');
    const gzPath = path.join(tmp, 'book.textlayer.json.gz');
    fs.writeFileSync(mdPath, md);
    fs.writeFileSync(gzPath, encodeTextlayerGz(file));
    const req: ComposeFileRequest = { mode: 'file', doclingMdPath: mdPath, gzPath, version: RECOVERY_VERSION, nonce: NONCE, expectSha: SHA_A };
    const inProcess = handleComposeRequest(req);
    expect(inProcess.status).toBe('ok');
    expect(inProcess.md).toBe(compose(md, file, RECOVERY_VERSION, NONCE).md);
    // The real child entry (spawned through the isolated runner) answers the same bytes.
    const spawned = await runComposeChild(req, { log: () => undefined });
    expect(spawned.status).toBe('ok');
    expect((spawned as { md?: string }).md).toBe(inProcess.md);
  }, 30_000);

  it("a Docling md over COMPOSE_DOCLING_MD_MAX_BYTES (32 MiB; test cap 1 KiB) skips the compose child and runs composeFallback; sidecar compose 'fallback', partial reason 'docling_md'", () => {
    expect(COMPOSE_DOCLING_MD_MAX_BYTES).toBe(32 * 1024 * 1024);
    expect(composePathFor(1024, 1024)).toEqual({ run: 'child' });
    const decision = composePathFor(1025, 1024);
    expect(decision).toEqual({ run: 'fallback', compose: 'fallback', partialReason: 'docling_md' });
    const { md, file } = fixture();
    const res = composeFallback(md + '\n' + 'x'.repeat(1025), file.regions.map((r) => encodeRegion(r)), NONCE);
    expect(res.status).toBe('ok');
    // The child itself refuses a Docling md over its cap.
    const mdPath = path.join(tmp, 'big.docling.md');
    fs.writeFileSync(mdPath, 'y'.repeat(1025));
    const gzPath = path.join(tmp, 'book.textlayer.json.gz');
    fs.writeFileSync(gzPath, encodeTextlayerGz(file));
    const limits = { ...DEFAULT_COMPOSE_LIMITS, doclingMdMaxBytes: 1024 };
    expect(handleComposeRequest({ mode: 'file', doclingMdPath: mdPath, gzPath, version: RECOVERY_VERSION, nonce: NONCE, expectSha: SHA_A }, limits)).toEqual({ status: 'unreadable' });
  });
});

describe('iteration-8 compose child IO (#273 P3, Open Item 13, F7-2)', () => {
  it('import mode reads the Docling md from doclingMdPath (the request carries no doclingMd string) and composes the same bytes as before', () => {
    const { md, file } = fixture();
    const mdPath = path.join(tmp, 'book.docling.md');
    fs.writeFileSync(mdPath, md);
    const imp: ComposeImportRequest = {
      mode: 'import', doclingMdPath: mdPath, header: { pdf_sha256: SHA_A, nonce: NONCE, status: 'ok', hidden_counts: {} },
      pages: file.pages, regions: file.regions.map((r) => encodeRegion(r)), gzTmpPath: path.join(tmp, 'book.textlayer.json.gz.tmp'),
      version: RECOVERY_VERSION, nonce: NONCE,
    };
    expect(Object.keys(imp)).not.toContain('doclingMd');
    expect(JSON.stringify(imp)).not.toContain('Before the table.');
    expect(handleComposeRequest(imp).md).toBe(compose(md, file, RECOVERY_VERSION, NONCE).md);
  });

  it("the compose child returns { status: 'over_cap' } with no md field when the derived md exceeds MAX_INDEX_MD_BYTES (test cap 1 KiB, derived md 1025 bytes); the IPC message is under 1 KiB", () => {
    const { file } = fixture();
    const derived = compose('', file, RECOVERY_VERSION, NONCE).md;
    const pad = 1025 - Buffer.byteLength(derived);
    const md = 'p'.repeat(pad - 1);
    expect(Buffer.byteLength(compose(md, file, RECOVERY_VERSION, NONCE).md)).toBe(1025);
    const mdPath = path.join(tmp, 'book.docling.md');
    const gzPath = path.join(tmp, 'book.textlayer.json.gz');
    fs.writeFileSync(mdPath, md);
    fs.writeFileSync(gzPath, encodeTextlayerGz(file));
    const req: ComposeFileRequest = { mode: 'file', doclingMdPath: mdPath, gzPath, version: RECOVERY_VERSION, nonce: NONCE, expectSha: SHA_A };
    const res = handleComposeRequest(req, { ...DEFAULT_COMPOSE_LIMITS, maxIndexMdBytes: 1024 });
    expect(res).toEqual({ status: 'over_cap' });
    expect('md' in res).toBe(false);
    expect(Buffer.byteLength(JSON.stringify(res))).toBeLessThan(1024);
    expect(handleComposeRequest(req, { ...DEFAULT_COMPOSE_LIMITS, maxIndexMdBytes: 1025 }).status).toBe('ok');
  });
});

describe('compose child region reports (#273 P3, ComposeResponse.regions)', () => {
  function fileReq(): ComposeFileRequest {
    const { md, file } = fixture();
    const mdPath = path.join(tmp, `${uuidv4()}.docling.md`);
    const gzPath = path.join(tmp, `${uuidv4()}.textlayer.json.gz`);
    fs.writeFileSync(mdPath, md);
    fs.writeFileSync(gzPath, encodeTextlayerGz(file));
    return { mode: 'file', doclingMdPath: mdPath, gzPath, version: RECOVERY_VERSION, nonce: NONCE, expectSha: SHA_A };
  }

  it('reports one row per region with class, outcome, label confidence, placement and the hidden count', () => {
    const res = handleComposeRequest(fileReq());
    const table = res.regions!.find((r) => r.id === id('table'))!;
    expect(table).toMatchObject({ page: 12, cls: 'table', outcome: 'table_high', confidence: 'high', placement: 'token', hidden_count: 0 });
    expect(table.features).not.toBeNull();
    expect(res.regions!.find((r) => r.id === id('text'))).toMatchObject({ outcome: 'lines_low', confidence: 'low', placement: 'page_end' });
    expect(res.regions).toHaveLength(3);
    expect(res.suppressedContentWords).toBe(0);
  });

  it('sets a region features to null when its JSON exceeds ROW_FEATURES_JSON_MAX (test cap 10 bytes)', () => {
    const res = handleComposeRequest(fileReq(), { ...DEFAULT_COMPOSE_LIMITS, featuresMaxBytes: 10 });
    expect(res.status).toBe('ok');
    for (const r of res.regions!) expect(r.features).toBeNull();
  });

  it('keeps the whole serialized reply within COMPOSE_OUTPUT_MAX_BYTES: features dropped first, then the reports', () => {
    const full = handleComposeRequest(fileReq());
    const noFeatures = JSON.stringify({ ...full, regions: full.regions!.map((r) => ({ ...r, features: null })) });
    const withoutRegions = JSON.stringify({ ...full, regions: undefined });
    const a = handleComposeRequest(fileReq(), { ...DEFAULT_COMPOSE_LIMITS, outputMaxBytes: Buffer.byteLength(noFeatures) });
    expect(a.regions).toHaveLength(3);
    for (const r of a.regions!) expect(r.features).toBeNull();
    expect(Buffer.byteLength(JSON.stringify(a))).toBeLessThanOrEqual(Buffer.byteLength(noFeatures));
    const b = handleComposeRequest(fileReq(), { ...DEFAULT_COMPOSE_LIMITS, outputMaxBytes: Buffer.byteLength(withoutRegions) });
    expect(b.status).toBe('ok');
    expect(b.regions).toBeUndefined();
    expect(b.md).toBe(full.md);
  });
});
