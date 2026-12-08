/**
 * #426 identity harness (plan Phase 1). The indexing path is rewritten for heap only; this file proves that sections,
 * `page_count`, parent sections and chunks stay byte-identical, so no RECOVERY_VERSION / CONVERTER_VERSION bump.
 *
 * Expected values never come from the new implementation:
 * - `ref*` functions are verbatim frozen copies of the production code at 95d6bc1.
 * - `GOLDEN_*` digests were printed by the UNCHANGED production code at 95d6bc1 (`PRINT_GOLDEN=1`, only Phase 1 test
 *   and fixture files dirty) and pasted here.
 * Both blocks are frozen: later phases only append `describe` blocks. A mismatch names the entry and both digests.
 *
 * Every corpus entry runs through every path: `direct` (string into `parseSections` / `chunkSections`; GOLDEN_CHUNKS,
 * GOLDEN_REINDEX), `read` (file -> processUpload; CRLF becomes LF before parsing; GOLDEN_UPLOAD) and, for the CRLF
 * entries listed in SWAP_ENTRIES, `swap` (`opts.markdownText`; GOLDEN_SWAP). Synthetic [EXAMPLE] data only.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { MarkdownExtractor, sectionPath } from './MarkdownExtractor.js';
import { DatabaseService } from '../database/sqlite.js';
import { DocumentChunker, findBlocks, normalizeNonceSection, TABLE_FALLBACK_WARNING } from '../../utils/chunking.js';
import { HEAP_KINDS, HEAP_NONCE, heapFixture, type HeapKind } from '../recovery/__fixtures__/heapFixtures.js';

// ============================================================================================================
// FROZEN reference copies (95d6bc1). Never edit.
// ============================================================================================================

/* eslint-disable */
const REF_PAGE_MARKER_RE = /^## Page (\d{1,5})$/;
const REF_BLOCK_OPEN_RE = /^<!-- dm:block ([0-9a-f]{16}) ([0-9a-f]{64}) -->$/;
const REF_BLOCK_CLOSE_RE = /^<!-- \/dm:block ([0-9a-f]{16}) -->$/;
const REF_SEPARATOR_LINE_MAX_CHARS = 65536;

/** chunking.ts:170-172 at 95d6bc1. */
function refNormalizeTableWhitespace(text: string): string {
  return /[ \t]{2,}/.test(text) ? text.replace(/[ \t]{2,}/g, ' ') : text;
}

const REF_SEP_BODY = '[ \\t]*\\|(?=.*-{4})(?:[ \\t]*:?-+:?[ \\t]*\\|)+[ \\t]*';
const REF_SEP_CHANGE_RE = new RegExp('^' + REF_SEP_BODY + '$', 'm');
const REF_SEP_ROW_G_RE = new RegExp('^' + REF_SEP_BODY + '$', 'gm');

/** chunking.ts:184-194 at 95d6bc1. */
function refHasOverlongLine(t: string): boolean {
  if (t.length <= REF_SEPARATOR_LINE_MAX_CHARS) return false;
  let start = 0;
  for (;;) {
    const nl = t.indexOf('\n', start);
    const end = nl === -1 ? t.length : nl;
    if (end - start > REF_SEPARATOR_LINE_MAX_CHARS) return true;
    if (nl === -1) return false;
    start = nl + 1;
  }
}

/** chunking.ts:196-208 at 95d6bc1. */
function refCompactSeparatorRows(t: string): string {
  if (!refHasOverlongLine(t)) {
    return REF_SEP_CHANGE_RE.test(t) ? t.replace(REF_SEP_ROW_G_RE, (r) => r.replace(/-{3,}/g, '---')) : t;
  }
  let changed = false;
  const lines = t.split('\n').map((line) => {
    if (line.length > REF_SEPARATOR_LINE_MAX_CHARS || !REF_SEP_CHANGE_RE.test(line)) return line;
    changed = true;
    return line.replace(REF_SEP_ROW_G_RE, (r) => r.replace(/-{3,}/g, '---'));
  });
  return changed ? lines.join('\n') : t;
}

/** chunking.ts:215-220 at 95d6bc1. */
function refNormalizeNonceSection(text: string): string {
  let t = refNormalizeTableWhitespace(text);
  if (/\r(?=\n|$)/.test(t)) t = t.replace(/(?<!\r)\r+(?=\n|$)/g, '');
  t = refCompactSeparatorRows(t);
  return t;
}

interface RefBlockSpan { start: number; end: number; regionId: string; inner: string[] }

/** chunking.ts:80-101 at 95d6bc1. */
function refFindBlocks(fullText: string, nonce: string): RefBlockSpan[] {
  const blocks: RefBlockSpan[] = [];
  let open: { start: number; regionId: string; innerFrom: number } | null = null;
  let pos = 0;
  while (pos <= fullText.length) {
    const nl = fullText.indexOf('\n', pos);
    const lineEnd = nl === -1 ? fullText.length : nl;
    const line = fullText.slice(pos, lineEnd);
    const openMatch = REF_BLOCK_OPEN_RE.exec(line);
    if (openMatch && openMatch[1] === nonce) {
      open = { start: pos, regionId: openMatch[2], innerFrom: lineEnd + 1 };
    } else if (open) {
      const closeMatch = REF_BLOCK_CLOSE_RE.exec(line);
      if (closeMatch && closeMatch[1] === nonce) {
        const innerText = open.innerFrom <= pos - 1 ? fullText.slice(open.innerFrom, pos - 1) : '';
        blocks.push({ start: open.start, end: lineEnd, regionId: open.regionId, inner: innerText === '' ? [] : innerText.split('\n') });
        open = null;
      }
    }
    if (nl === -1) break;
    pos = nl + 1;
  }
  return blocks;
}

interface RefSection { index: number; text: string; title?: string; path?: string; pdfPageStart?: number; pdfPageEnd?: number }

/** MarkdownExtractor.ts:84-154 at 95d6bc1 (method body verbatim). */
function refParseSections(markdownText: string, trackPages = false, normalize = false): RefSection[] {
  const sectionText = (text: string): string => (normalize ? refNormalizeNonceSection(text) : text);
  const keep = (line: string): string => (normalize ? refNormalizeNonceSection(line) : line);
  const lines = markdownText.split('\n');
  const sections: RefSection[] = [];
  let currentLines: string[] = [];
  let page: number | undefined;
  let sectionFirstPage: number | undefined;
  const pages = (): { pdfPageStart?: number; pdfPageEnd?: number } => {
    if (!trackPages) return {};
    const start = sectionFirstPage ?? page;
    return start === undefined || page === undefined ? {} : { pdfPageStart: start, pdfPageEnd: Math.max(start, page) };
  };
  let currentH1 = '';
  let currentH2 = '';
  let currentTitle = '';
  let currentPath = '';

  for (const line of lines) {
    const h1Match = line.match(/^#\s+(.+)$/);
    const h2Match = line.match(/^##\s+(.+)$/);
    const isHeader = h1Match || h2Match;

    if (isHeader && currentLines.length > 0) {
      sections.push({
        index: sections.length + 1,
        text: currentLines.join('\n'),
        title: currentTitle || undefined,
        path: currentPath || undefined,
        ...pages(),
      });
      currentLines = [keep(line)];
      sectionFirstPage = undefined;
    } else {
      currentLines.push(keep(line));
    }
    if (trackPages) {
      const pm = REF_PAGE_MARKER_RE.exec(line);
      if (pm && Number(pm[1]) >= 1) page = Number(pm[1]);
      if (currentLines.length === 1) sectionFirstPage = page;
    }

    if (h1Match) {
      currentH1 = h1Match[1].trim().slice(0, 500);
      currentH2 = '';
      currentTitle = currentH1;
      currentPath = currentH1;
    } else if (h2Match) {
      currentH2 = h2Match[1].trim().slice(0, 500);
      currentTitle = currentH2;
      currentPath = (currentH1 ? `${currentH1} > ${currentH2}` : currentH2).slice(0, 1000);
    }
  }

  if (currentLines.length > 0) {
    sections.push({
      index: sections.length + 1,
      text: currentLines.join('\n'),
      title: currentTitle || undefined,
      path: currentPath || undefined,
      ...pages(),
    });
  }

  return sections.length > 0 ? sections : [{ index: 1, text: sectionText(markdownText) }];
}
/* eslint-enable */

// ============================================================================================================
// Corpus (deterministic; synthetic [EXAMPLE] data).
// ============================================================================================================

const KiB = 1024;
const N = HEAP_NONCE;
const RID = (i: number): string => i.toString(16).padStart(64, '0');
const open = (i: number, nonce = N): string => `<!-- dm:block ${nonce} ${RID(i)} -->`;
const close = (nonce = N): string => `<!-- /dm:block ${nonce} -->`;
const longRows = Array.from({ length: 60 }, (_, j) => `| [EXAMPLE] row ${j} | ${'v'.repeat(20)} |`).join('\n');

interface Entry { name: string; md: string }

const HAND: Entry[] = [
  { name: 'empty', md: '' },
  { name: 'newline', md: '\n' },
  { name: 'no-newline', md: '[EXAMPLE] text with no newline' },
  { name: 'crlf-throughout', md: '# [EXAMPLE] A\r\nline one\r\n## [EXAMPLE] B\r\n| a  | b |\r\n| ---- | ---- |\r\nline two\r\n' },
  { name: 'crlf-mixed', md: '# A\r\nx\ny\r\n## B\nz\r\n## Page 3\r\nw\n' },
  { name: 'cr-lone-mid', md: 'ab\rcd\n# H\nx\ry\n' },
  { name: 'cr-eof', md: '# H\ntext\r' },
  { name: 'cr-before-multibyte', md: 'a\r＃\n# H\r\nb\r＃' },
  { name: 'cr-cr-lf', md: 'x\r\r\n# H\r\r\ny\r\r\n| ---- |\r\r\n' },
  { name: 'u2028-line', md: 'a\u2028b\n# H\u2028x\n## y\nz\u2029w\n' },
  { name: 'bom', md: '\uFEFF# Title\nbody\n' },
  { name: 'bom-crlf', md: '\uFEFF# Title\r\nbody\r\n## Two\r\nmore\r\n' },
  { name: 'heading-levels', md: '# H1\n## H2\n### H3\ntext\n#### H4\n' },
  { name: 'heading-tab', md: 'pre\n#\tx\nbody\n' },
  { name: 'heading-empty-space', md: 'pre\n# \nbody\n' },
  { name: 'heading-two-spaces', md: 'pre\n#  \nbody\n' },
  { name: 'heading-bom-char', md: 'pre\n#\uFEFFx\nbody\n' },
  { name: 'heading-first-and-last', md: '# first\nbody\n## last' },
  { name: 'heading-consecutive', md: '# a\n# b\n## c\n## d\n' },
  { name: 'page-markers-range', md: '## Page 0\nx\n## Page 99999\ny\n## Page 100000\nz\n' },
  { name: 'page-last-no-nl', md: 'a\n## Page 7' },
  { name: 'page-last-nl', md: 'a\n## Page 7\n' },
  { name: 'block-well-formed', md: `## Page 1\nintro\n${open(1)}\n[Recovered table, PDF p.1, high confidence]\n| a | b |\n|------|------|\n| 1 | 2 |\n${close()}\ntail\n` },
  { name: 'block-unclosed', md: `## Page 1\n${open(2)}\n[Recovered lines]\nline\n` },
  { name: 'block-open-open', md: `## Page 1\n${open(3)}\nx\n${open(4)}\ny\n${close()}\n` },
  { name: 'block-other-nonce', md: `## Page 1\n${open(5, 'fedcba9876543210')}\nx\n${close('fedcba9876543210')}\n` },
  { name: 'block-empty-inner', md: `## Page 2\n${open(6)}\n${close()}\nafter\n` },
  { name: 'block-large-header', md: `## Page 3\n${open(7)}\n[Recovered table, PDF p.3, medium confidence]\n| Name | Value |\n|---|---|\n${longRows}\n${close()}\n` },
  { name: 'block-dash-rows', md: `## Page 4\n${open(8)}\n[Recovered table]\n| a | b |\n| ------ | ------ |\n| 1 | 2 |\n|----|\n${close()}\n` },
  { name: 'tables-t1-t2-t3', md: `## Page 1\n[EXAMPLE] Caption\n| H | I |\n|---|---|\n| 1 | 2 |\n\n| a | b | c |\n| d | e | f |\n\n| X | Y |\n|---|---|\n| 1 | 2 |\n## Page 2\n| 3 | 4 |\n| 5 | 6 |\nprose\n` },
  { name: 'ws-run-a', md: 'a  '.repeat(33_334) + '\nnext\n' },
  { name: 'ws-run-tabs', md: ' \t'.repeat(50_000) + '\nnext\n' },
  { name: 'ws-one-run', md: 'x\n' + ' '.repeat(1000) + '\ny\n' },
  { name: 'fullwidth', md: '＃ ＡＢＣ  ｄ\n# Ｔｉｔｌｅ\n|  ＡＢ  | ｃ |\n' },
  { name: 'separator-4m', md: '|-'.repeat(2_000_000) + '|\n' },
  { name: 'line-70k-and-rows', md: 'x'.repeat(70_000) + '\n| ---- | ---- |\n| ---- |\n' },
  { name: 'abc-cr-sep', md: 'abc\r|----|\n' },
  { name: 'overcap-sep-compact', md: '|  ----  '.repeat(8000) + '|\n' },
  { name: 'overcap-sep-compact-cr', md: '|  ----  '.repeat(8000) + '|\r\n' },
  { name: 'overcap-dense', md: ('a'.repeat(9) + '  ').repeat(6600) + '\n' },
  { name: 'overcap-dense-cr', md: ('a'.repeat(9) + '  ').repeat(6600) + '\r\n' },
  { name: 'strip-boundary-cr', md: '|' + '-'.repeat(65534) + '|' + '\r' },
  { name: 'strip-boundary-cr-cr', md: '|' + '-'.repeat(65534) + '|' + '\r\r' },
  { name: 'strip-boundary-cr-nl', md: '|' + '-'.repeat(65534) + '|' + '\r\nafter\n' },
  { name: 'path-long-h1-h2', md: `# ${'A'.repeat(500)}\nx\n## ${'B'.repeat(500)}\ny\n` },
  { name: 'path-two-byte-h1', md: `# ${'Ｔ'.repeat(600)}\nx\n## y\nz\n` },
  { name: 'path-h2-before-h1', md: 'pre\n## first h2\nx\n# h1\n## h2\ny\n' },
  { name: 'path-h1-trims-empty', md: 'pre\n#  \t\nx\n## after\ny\n' },
  { name: 'path-h2-trims-empty', md: '# x\nbody\n##  \nz\n' },
  { name: 'redos-h1-cr', md: '#' + ' '.repeat(2000) + '\r\nx\n' },
  { name: 'redos-h2-u2028', md: '## ' + ' '.repeat(2000) + '\u2028\nx\n' },
  { name: 'redos-h1-cr-then-x', md: '#\r x\ny\n' },
  { name: 'redos-h1-u2029', md: '# \u2029x\ny\n' },
  { name: 'redos-h1-x-cr', md: '#' + ' '.repeat(50) + 'x\r\ny\n' },
  { name: 'redos-controls', md: '# x\n## x\n#x\n' },
  { name: 'section-boundary-pin', md: '# A\nx\n## B\nchanged  line\n##  Title  b\ny\n' },
];

const HEAP_ENTRIES: Entry[] = [
  ...HEAP_KINDS.filter((k) => k !== 'jwn').map((k: HeapKind) => ({ name: `heap-${k}`, md: heapFixture(k, 256 * KiB, { param: 40 }) })),
  { name: 'heap-il-two', md: heapFixture('il', 256 * KiB, { twoByte: true }) },
  { name: 'heap-jl-two', md: heapFixture('jl', 256 * KiB, { twoByte: true }) },
  { name: 'heap-k-longpath-two', md: heapFixture('k-longpath', 256 * KiB, { twoByte: true }) },
  { name: 'heap-k-longH2-two', md: heapFixture('k-longH2', 256 * KiB, { twoByte: true }) },
];

const CORPUS: Entry[] = [...HAND, ...HEAP_ENTRIES];
const SWAP_ENTRIES = ['crlf-throughout', 'bom-crlf', 'heap-f'];
const NONCES: Array<string | null> = [N, null];
const nk = (nonce: string | null): string => (nonce === null ? 'null' : 'nonce');

// ============================================================================================================
// Projections and digests.
// ============================================================================================================

/** JSON with sorted object keys (undefined members dropped, as JSON does). */
function canon(v: unknown): string {
  if (v === null || typeof v !== 'object') return JSON.stringify(v) ?? 'null';
  if (Array.isArray(v)) return '[' + v.map((x) => (x === undefined ? 'null' : canon(x))).join(',') + ']';
  const o = v as Record<string, unknown>;
  return '{' + Object.keys(o).filter((k) => o[k] !== undefined).sort().map((k) => JSON.stringify(k) + ':' + canon(o[k])).join(',') + '}';
}
const sha = (v: unknown): string => crypto.createHash('sha256').update(canon(v)).digest('hex');
const omitId = <T extends { id?: unknown }>(x: T): Omit<T, 'id'> => {
  const { id: _id, ...rest } = x;
  return rest;
};

let db: DatabaseService;
let extractor: MarkdownExtractor;
let dir: string;
let warnCount = 0;
const origWarn = console.warn;

function project(documentId: string, returned: unknown): unknown {
  const d = db.getDatabase();
  const doc = d.prepare('SELECT page_count, file_hash FROM documents WHERE id = ?').get(documentId);
  const parents = d.prepare('SELECT * FROM parent_sections WHERE document_id = ? ORDER BY page_start').all(documentId) as Array<Record<string, unknown>>;
  const parentPage = new Map(parents.map((p) => [p.id, p.page_start]));
  const chunks = (d.prepare('SELECT * FROM text_chunks WHERE document_id = ? ORDER BY chunk_index').all(documentId) as Array<Record<string, unknown>>)
    .map((c) => ({ ...omitId(c), parent_chunk_id: c.parent_chunk_id === null ? null : parentPage.get(c.parent_chunk_id) }));
  const regions = d.prepare(`SELECT tc.chunk_index, cr.region_id FROM chunk_regions cr JOIN text_chunks tc ON tc.id = cr.chunk_id
    WHERE cr.document_id = ? ORDER BY tc.chunk_index, cr.region_id`).all(documentId);
  const report = (extractor as unknown as { chunker: DocumentChunker }).chunker.lastTableReport;
  return { doc, parents: parents.map(omitId), chunks, regions, returned, report, warns: warnCount };
}

/** Keeps the database small: every FK-checked DELETE then stays linear in the entry's own rows. */
function dropDocument(id: string): void {
  const d = db.getDatabase();
  d.prepare('DELETE FROM chunk_regions WHERE document_id = ?').run(id);
  d.prepare('DELETE FROM text_chunks WHERE document_id = ?').run(id);
  d.prepare('DELETE FROM parent_sections WHERE document_id = ?').run(id);
  d.prepare('DELETE FROM documents WHERE id = ?').run(id);
}

let uploadSeq = 0;
const docId = (i: number): string => `00000000-0000-4000-8000-${i.toString(16).padStart(12, '0')}`;

async function uploadDigest(e: Entry, nonce: string | null, swap = false): Promise<{ id: string; digest: string }> {
  const i = ++uploadSeq;
  const id = docId(i);
  const file = path.join(dir, `idt-${i}.md`);
  if (!swap) fs.writeFileSync(file, e.md);
  warnCount = 0;
  const { document, chunks } = await extractor.processUpload('global', null, `idt-${i}`, file, 'idt.md', Buffer.byteLength(e.md), id,
    swap ? { blockNonce: nonce, markdownText: e.md } : (nonce === null ? undefined : { blockNonce: nonce }));
  return { id, digest: sha(project(id, { page_count: document.page_count, status: document.status, chunks: chunks.map(omitId) })) };
}

beforeAll(() => {
  dir = fs.mkdtempSync(path.join(process.env.DATA_DIR!, 'identity-'));
  db = new DatabaseService(path.join(dir, 'identity.sqlite'));
  extractor = new MarkdownExtractor(db);
  console.warn = (...a: unknown[]): void => {
    if (a[0] === TABLE_FALLBACK_WARNING) warnCount++;
  };
});

afterAll(() => {
  console.warn = origWarn;
  db.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

const PRINT = process.env.PRINT_GOLDEN === '1';
function checkDigests(table: string, golden: Record<string, string>, actual: Record<string, string>): void {
  if (PRINT) {
    // The digest table goes to a file (vitest may swallow test stdout); paste it into the GOLDEN block.
    fs.appendFileSync(process.env.GOLDEN_OUT ?? path.join(process.env.DATA_DIR!, '..', 'golden.txt'),
      `const ${table}: Record<string, string> = ${JSON.stringify(actual, null, 2)};\n`);
    return;
  }
  const mismatches = Object.keys({ ...golden, ...actual })
    .filter((k) => golden[k] !== actual[k])
    .map((k) => `${k}: expected ${golden[k]} got ${actual[k]}`);
  expect(mismatches, mismatches.join('\n')).toEqual([]);
}

/** Production section projection: the same fields as the ref (#426 Phase 3: the path is built by `sectionPath`). */
const prodPath = (s: Record<string, unknown>): unknown => sectionPath(s as never);
const projectSections = (list: Array<Record<string, unknown>>, prod: boolean): unknown[] => list.map((s) => ({
  index: s.index, text: s.text, title: s.title, path: prod ? prodPath(s) : s.path,
  pdfPageStart: s.pdfPageStart, pdfPageEnd: s.pdfPageEnd,
  pdfKeys: ['pdfPageStart', 'pdfPageEnd'].filter((k) => k in s),
}));

// ============================================================================================================
// FROZEN golden digests (printed by 95d6bc1 production code). Never edit.
// ============================================================================================================

const GOLDEN_CHUNKS: Record<string, string> = {
  "empty|nonce": "4f53cda18c2baa0c0354bb5f9a3ecbe5ed12ab4d8e11ba873c2f11161202b945",
  "empty|null": "4f53cda18c2baa0c0354bb5f9a3ecbe5ed12ab4d8e11ba873c2f11161202b945",
  "newline|nonce": "4f53cda18c2baa0c0354bb5f9a3ecbe5ed12ab4d8e11ba873c2f11161202b945",
  "newline|null": "4f53cda18c2baa0c0354bb5f9a3ecbe5ed12ab4d8e11ba873c2f11161202b945",
  "no-newline|nonce": "c189c1281ae677a6dc475f496c235d8ab7066e533fad2790f32367d0d6bc830f",
  "no-newline|null": "c189c1281ae677a6dc475f496c235d8ab7066e533fad2790f32367d0d6bc830f",
  "crlf-throughout|nonce": "82db5268597813a9ae411271ac1a1352f87aee0fa4a3357459c7e59c24ac3872",
  "crlf-throughout|null": "de7179a8ca32f1cdd5b5c71341463d8d1a833df59a6ae2dff8be1b383838d596",
  "crlf-mixed|nonce": "a184204d7fb3525b9f44e45457c239302181b1a189a3dd088573d0c9b41f3d63",
  "crlf-mixed|null": "188a2e8977910fcc01adb346fe043f30c5b4ada392616c09bf7881fde585a872",
  "cr-lone-mid|nonce": "b0f31e15e978da516c37845b0054947890ae11b340b0096fb0cff54f25ca3faa",
  "cr-lone-mid|null": "b0f31e15e978da516c37845b0054947890ae11b340b0096fb0cff54f25ca3faa",
  "cr-eof|nonce": "c0b31675839fb223794b6f90d7fa56c75c3a10eb97869941af1ecfe28f9f5e49",
  "cr-eof|null": "aba299f8807e2bed3a271b10d5c7ea2420bed7d1cf09d95d91bc1be5178243ff",
  "cr-before-multibyte|nonce": "be253428670c316d51635590f22bdac1005a376b9144ef609ff1b7eca7f32635",
  "cr-before-multibyte|null": "31980a0a7747e6a848ca3f765bb32a005fb7d004a9c57ff97c194bfe9d834120",
  "cr-cr-lf|nonce": "e5980e43e065242a8feb7afb2d0d96d8318ebdce5114e6b0e991591c2a64d8b7",
  "cr-cr-lf|null": "def8ba4c5557dfae77bb24abbb5a56ae26918718a1aa563341ec283e2b6f7032",
  "u2028-line|nonce": "f3a495f199e04e024456826e6eaaa37608be0565ba5889217fedab6e7cdc1d9f",
  "u2028-line|null": "f3a495f199e04e024456826e6eaaa37608be0565ba5889217fedab6e7cdc1d9f",
  "bom|nonce": "3c752aa73346816730505a19aff6edd2db2e3ef0b7f6fcf6cee58425f0485cf7",
  "bom|null": "3c752aa73346816730505a19aff6edd2db2e3ef0b7f6fcf6cee58425f0485cf7",
  "bom-crlf|nonce": "aa5ffc0e2a43135bfe0418594271535799f2c50407ed3db284ed642606d3cf3c",
  "bom-crlf|null": "38d224c2a1cdbd57aa3e0aa1aed12581e97b2d3d128e521a8d6401dd120231f0",
  "heading-levels|nonce": "9114152588be50eb8747c3765bb2a58232297d555b747a0ae6341e7b2a0793f7",
  "heading-levels|null": "9114152588be50eb8747c3765bb2a58232297d555b747a0ae6341e7b2a0793f7",
  "heading-tab|nonce": "96df5a4b5c29afcffd5c0f05fd0c035796faced8d7ea5968e9db131e56ceb8fb",
  "heading-tab|null": "96df5a4b5c29afcffd5c0f05fd0c035796faced8d7ea5968e9db131e56ceb8fb",
  "heading-empty-space|nonce": "3d1c58881db934c09fa1bd4502a78b22801d5be86b35297cf9400948b04869ef",
  "heading-empty-space|null": "3d1c58881db934c09fa1bd4502a78b22801d5be86b35297cf9400948b04869ef",
  "heading-two-spaces|nonce": "b4d73101d452e124a4ea09ab06675c305413b847d92486a943e8f2b855290b2f",
  "heading-two-spaces|null": "b4d73101d452e124a4ea09ab06675c305413b847d92486a943e8f2b855290b2f",
  "heading-bom-char|nonce": "1a2ec4f22945792089e410d8226fef2e1c48191aac6c8112f745533a8adf7901",
  "heading-bom-char|null": "1a2ec4f22945792089e410d8226fef2e1c48191aac6c8112f745533a8adf7901",
  "heading-first-and-last|nonce": "5bd3f7051864ccf1ea0a9a7b1a2bc75710ef20e1c7863310b0a23545480c554e",
  "heading-first-and-last|null": "5bd3f7051864ccf1ea0a9a7b1a2bc75710ef20e1c7863310b0a23545480c554e",
  "heading-consecutive|nonce": "78e4861f05cd9320953c81d7e96dddc11d666a594d5f3853b98ccaacb4d8f554",
  "heading-consecutive|null": "78e4861f05cd9320953c81d7e96dddc11d666a594d5f3853b98ccaacb4d8f554",
  "page-markers-range|nonce": "1ceb5f7ecd6ebf1cdcc0d4460794cc0895eb9608f68731c9f8b4aae346313e72",
  "page-markers-range|null": "8e06417781b7fba3ed9afbbf8c5f26b008958b3608f3752d83256f7da209877c",
  "page-last-no-nl|nonce": "61c9d8ef0e1ad8efa04ae7e44f606bb516c54d26fef9e4a1523827f53b270905",
  "page-last-no-nl|null": "f8411c01a79d3d3eac2dfa68deff448b5ed164282351e85e88ce92bce73314d6",
  "page-last-nl|nonce": "5e4bf028c1067b8c63c6a2a84d33ada67eec9907e2184eea26a61d7b73a4df89",
  "page-last-nl|null": "c23cfd4faf43ebd26219dd509bafb2d90d5184f2210d1c1237e2d48b9a874789",
  "block-well-formed|nonce": "b76b35d86e9ff859aa532b794b034ec0e23467e9cfbe7b9d33dd8991aad77239",
  "block-well-formed|null": "1748510a8285cdbda3bc344932fa9becccf3dd1873d3ba767f4f6d095dfbfc62",
  "block-unclosed|nonce": "3e9c3942dcd8709f3c7854e04ce1e58c80452496dd2e1c35ae46a7b35ef3ef38",
  "block-unclosed|null": "d34aa56d3317a743db2648cf0ddd36c9e3035a3db2b5003a68e03e90eafdd1c2",
  "block-open-open|nonce": "763244aefc48f6bbeba180b5404b7092d615e8323e133e513340a1c570a55258",
  "block-open-open|null": "3eb89b9124b7bebfcd1dbad6ecf04c134e94031f56d07974d56a4afbd6fa02e1",
  "block-other-nonce|nonce": "815024d62ec4adcd7b0566d8306b5a95d5981f85c89537a4ab126fbf14233c30",
  "block-other-nonce|null": "2bd2302c3e302f50a997e04a2921a024f524e17a7279f9995e86566687898277",
  "block-empty-inner|nonce": "58b4b397cb5f8c071ee05bf21561d162282a9896638972f36c8fc1a3e06dce90",
  "block-empty-inner|null": "dee8a2c0cb17e67420ce9910bd8fbd7cae6887c44775f7ef8d4b66933f1ed229",
  "block-large-header|nonce": "f0b5c64f404b4612750c6db24f0ea745f1c7dcebcd4f71e7d9bebe9f8e23219d",
  "block-large-header|null": "90409bcac73141e6076ea5c77ed17f7cb77d717b24e8fd6f16e2caaa000d9009",
  "block-dash-rows|nonce": "f62fb785def281d16ba0e4109f38a8223674fb18e19e87b80d6c7586bc545502",
  "block-dash-rows|null": "cc0d8afb44c5fbd5b73bbac1dd0aadb86b16891a6b88817be325b82b590b9177",
  "tables-t1-t2-t3|nonce": "46b7e0d700acef2148801d2d9b9754da5f5daca4fb33ff18208b0ecc23fdfe30",
  "tables-t1-t2-t3|null": "4a6fe6d083d1a31f80e03161d178cc32db9b2ac84966cef5a446da29d1b6c696",
  "ws-run-a|nonce": "b52c0b511769ec4f8b38343ff2c02190ca14d8801ab62afac9ddb83134f4a6c5",
  "ws-run-a|null": "b52c0b511769ec4f8b38343ff2c02190ca14d8801ab62afac9ddb83134f4a6c5",
  "ws-run-tabs|nonce": "a6623e4bddcef4e356d099e3e13d1b12337c424cf005c1623c062426a70c28b4",
  "ws-run-tabs|null": "a6623e4bddcef4e356d099e3e13d1b12337c424cf005c1623c062426a70c28b4",
  "ws-one-run|nonce": "6a675ce90d8b1c5fd2c1f7f5b0f38ca2ab4cb7d0d4bf75aa835cde6dae31b0b3",
  "ws-one-run|null": "6a675ce90d8b1c5fd2c1f7f5b0f38ca2ab4cb7d0d4bf75aa835cde6dae31b0b3",
  "fullwidth|nonce": "02be69c471bd50a7efd45b7e6aa5b0228a9dc1d2aa7b62dceebdb1ba42f65931",
  "fullwidth|null": "02be69c471bd50a7efd45b7e6aa5b0228a9dc1d2aa7b62dceebdb1ba42f65931",
  "separator-4m|nonce": "ec08be51917330df646b25d447f543eba9777200dc38e36cb87b2e93254b4af7",
  "separator-4m|null": "ec08be51917330df646b25d447f543eba9777200dc38e36cb87b2e93254b4af7",
  "line-70k-and-rows|nonce": "dd28ac861cd7eb581e227628dc915f4c0bc6b50390f3d9255e31509ef15add89",
  "line-70k-and-rows|null": "e1ba695cf108eceb5f0da24b551e9ba996f89922cb3dfac45e823adb52821f73",
  "abc-cr-sep|nonce": "4977fb1aff1be377ff0e984ef10d181ff1fc5d2c80b99632895e465bacb0761f",
  "abc-cr-sep|null": "e88ca0310ddfff211028193ad7efd16972092fba05df34da632c77aa3fbdb513",
  "overcap-sep-compact|nonce": "766c3b3689508d55257cd5e2cd6c2aea79a1cffb3f421963c30ec6570d26b014",
  "overcap-sep-compact|null": "4f79ec7fe6953be41f1234e00d083f836765fbfd67a62545949ad7e0b77c21fd",
  "overcap-sep-compact-cr|nonce": "766c3b3689508d55257cd5e2cd6c2aea79a1cffb3f421963c30ec6570d26b014",
  "overcap-sep-compact-cr|null": "360029d711b85b8f8c1d53bfafb1c6f1069e19999fa6c8ebe95c0dab21ec0a60",
  "overcap-dense|nonce": "a892f54b9c8b4507fceaf8543f2bee6092e8ac46438255b96a7ceef8e2a62f55",
  "overcap-dense|null": "a892f54b9c8b4507fceaf8543f2bee6092e8ac46438255b96a7ceef8e2a62f55",
  "overcap-dense-cr|nonce": "a892f54b9c8b4507fceaf8543f2bee6092e8ac46438255b96a7ceef8e2a62f55",
  "overcap-dense-cr|null": "18f9e522cb9d7695ca1dc332af98be86df3347cce48f6ce698b282583dd01509",
  "strip-boundary-cr|nonce": "fc63bbf6cecce21dbd18b5ac458bdb6ff7ded251d1ed90cc72c80416bd31cc98",
  "strip-boundary-cr|null": "3aa1121f710040b564b57f1eeacd3f2efd49023ddac3640042d650067380c0fa",
  "strip-boundary-cr-cr|nonce": "fc63bbf6cecce21dbd18b5ac458bdb6ff7ded251d1ed90cc72c80416bd31cc98",
  "strip-boundary-cr-cr|null": "8fb78c286722ee2f2e2ffc91d4c2b2215b1cf2072259cabbad29f18abcdecd1e",
  "strip-boundary-cr-nl|nonce": "08903159d0bbe8d81c2b8024ea5a2444321a37a611109e6423d0c9ca349c9ca1",
  "strip-boundary-cr-nl|null": "25412c0f59b48554c2d47882360fc89bfe5765f3ff7553b8f4f4b14fc154c23b",
  "path-long-h1-h2|nonce": "777d8482b89b7338db8e4c389e6718a173e272c50374121a4f6b058793bd0860",
  "path-long-h1-h2|null": "777d8482b89b7338db8e4c389e6718a173e272c50374121a4f6b058793bd0860",
  "path-two-byte-h1|nonce": "601bce0279b4af629642c98aba07c4fc718a9380ed6e0b021e0dd858bfb5a892",
  "path-two-byte-h1|null": "601bce0279b4af629642c98aba07c4fc718a9380ed6e0b021e0dd858bfb5a892",
  "path-h2-before-h1|nonce": "6d123fba6d8e6639f7feceedf62b81fe09d83972de6cf3b8e90490d88e9ba3d3",
  "path-h2-before-h1|null": "6d123fba6d8e6639f7feceedf62b81fe09d83972de6cf3b8e90490d88e9ba3d3",
  "path-h1-trims-empty|nonce": "aaa3d5647629d7c1c30dc07e0b41842dd54e9fa9e134c148223048b30fd7af7d",
  "path-h1-trims-empty|null": "aaa3d5647629d7c1c30dc07e0b41842dd54e9fa9e134c148223048b30fd7af7d",
  "path-h2-trims-empty|nonce": "f505365a79b8ea72b71adf6bc8df57ef0f4b6dd0eb9732248ac11d49ef5f1007",
  "path-h2-trims-empty|null": "f505365a79b8ea72b71adf6bc8df57ef0f4b6dd0eb9732248ac11d49ef5f1007",
  "redos-h1-cr|nonce": "6fae49d377c7a6594fe57572633e4fa5459d7eb64ada64a8687b1e2c00ac5c5f",
  "redos-h1-cr|null": "9a1f5289850e71fe16c50a931b0d38a9a91cfe48f6b4cd90ecc31f068010f236",
  "redos-h2-u2028|nonce": "07ba473f5c553e465458784a41073c2d719334431fdabce096ddf620f0713c0e",
  "redos-h2-u2028|null": "07ba473f5c553e465458784a41073c2d719334431fdabce096ddf620f0713c0e",
  "redos-h1-cr-then-x|nonce": "519d03bdf0ce9488f93e57ae93247e5cb53e791f524ee38fef3b7c11b20de622",
  "redos-h1-cr-then-x|null": "519d03bdf0ce9488f93e57ae93247e5cb53e791f524ee38fef3b7c11b20de622",
  "redos-h1-u2029|nonce": "9847a71925ac90f980df1f0883b337033637043f0804e1a36dd6059bc8f99ddc",
  "redos-h1-u2029|null": "9847a71925ac90f980df1f0883b337033637043f0804e1a36dd6059bc8f99ddc",
  "redos-h1-x-cr|nonce": "604b4a5a23a98afea9d5342fd736f4f94036de35132a8d33844cbead97893ac2",
  "redos-h1-x-cr|null": "fd0bff067249a2d3516d56ad48a78b40b9b93f2a2de56adf16f7fcfa8993e4d5",
  "redos-controls|nonce": "693c9c2ed6419f090521930447dae31d9f4a0d49ddad955bcdff45c2f678f377",
  "redos-controls|null": "693c9c2ed6419f090521930447dae31d9f4a0d49ddad955bcdff45c2f678f377",
  "section-boundary-pin|nonce": "e872b7124f89056bb8a8a9a5175885610c100168319a200f865ddbb98fdaa946",
  "section-boundary-pin|null": "e872b7124f89056bb8a8a9a5175885610c100168319a200f865ddbb98fdaa946",
  "heap-a|nonce": "ee8d3e50cb635f5651fe18fe13d3639cd1cd7f3330b7b81745d7852e6906233d",
  "heap-a|null": "8470ec5158a73ed21062f23c2e492d81ba8d7a4a5e8efc4c6f2e1cb84ca9c946",
  "heap-b|nonce": "d7a8908103f23986e4e8bfc5cb6aecc0cd4e07a9cbcf5d5c59c27b35a3fd1838",
  "heap-b|null": "d7a8908103f23986e4e8bfc5cb6aecc0cd4e07a9cbcf5d5c59c27b35a3fd1838",
  "heap-c|nonce": "acfdb17811b6ab98f5183dc3616ef983ee5c071d544b8a6ed784bd7a558f64e7",
  "heap-c|null": "8f1342aa5bbd2cc4b118d38b1581dfd2f3f4b26af2cf8df9ddb91f1a1465b268",
  "heap-c2|nonce": "d620516b6626a5ccbcb65bae8ed112c77054a35cbbce24c7d5b122d05ff18486",
  "heap-c2|null": "94be1404be47e91e1cb07e96e9c7553828df8486f6475c39da4f43311929d80f",
  "heap-d|nonce": "cbbfb06b89f84de3beb04a3695c272bbfebf6db29019a53da0c1c0fc429a8e84",
  "heap-d|null": "4f3d6250141b020c56c4eb5425c618e1a8ba161c77d653d94d926c343a89faf9",
  "heap-e|nonce": "94029a3880add9ceee9df29136d2ea96d241e4b0d307d9886286d18826f3a979",
  "heap-e|null": "5626936d170e11e33bdce67f99bece1e7d34785e4fb261b933f9028436985a61",
  "heap-f|nonce": "cd564332fad4eac4b294ecbd1a72af9eb85ed04e6229feece2bbfb0382339b88",
  "heap-f|null": "05f8940a6a8002a991f42dd4025d2e32d0323bcf041dff8a1012b8adbbd1593c",
  "heap-g|nonce": "1f383349818ac466c5795c431f9132695b2321d87cb01c73a0e9e5efa9273544",
  "heap-g|null": "ae5b91a2634284e702747e7e7730b909a84af55d95314b1d49bdcff9f50a3733",
  "heap-h|nonce": "64e94c2218a4a92495a4b74ed3b57dd3a86c74008b8b3eb90bdec2ea66b1604e",
  "heap-h|null": "30f07ba2e17fe7822351924c658c44658542673b1a26b44b08743f366b34ca2a",
  "heap-i|nonce": "6ad02030af7b56954350a631c4845004efd1c828ad992f5dfbcd369cfc8524b9",
  "heap-i|null": "d3f62d9e158e1a51bcb29fd201d3fa0a9f1da3dadecbbed867ed8a1e73412838",
  "heap-i2|nonce": "4f53cda18c2baa0c0354bb5f9a3ecbe5ed12ab4d8e11ba873c2f11161202b945",
  "heap-i2|null": "4f53cda18c2baa0c0354bb5f9a3ecbe5ed12ab4d8e11ba873c2f11161202b945",
  "heap-i2u|nonce": "73fa023e2535a8b4a2e99663f4554b69eb8a4c2772eb38cc498c2eeab5ea5997",
  "heap-i2u|null": "73fa023e2535a8b4a2e99663f4554b69eb8a4c2772eb38cc498c2eeab5ea5997",
  "heap-il|nonce": "ede77fbde86d3bbda1f9e8ed5693fb9941ff1dc97edc187d592fc1db8ac12960",
  "heap-il|null": "ede77fbde86d3bbda1f9e8ed5693fb9941ff1dc97edc187d592fc1db8ac12960",
  "heap-jb|nonce": "9d2cff4baa24303ff037eb39d08dd7c280d1d880418446c686280a42165aff99",
  "heap-jb|null": "9d2cff4baa24303ff037eb39d08dd7c280d1d880418446c686280a42165aff99",
  "heap-jd|nonce": "790317ee27ea5c593fe8cd6e60bbb94e4110b3fa8cd8745aed3ec9646433d4e8",
  "heap-jd|null": "b563220b8a8a1b2688f5e39f84b65c322df61c24b80b2fcedd44f8188fc5c5fe",
  "heap-jw|nonce": "bbf503f397a72b7036c732675524c5040a515bf2c4e40eb5d5ba01fe12cde3d7",
  "heap-jw|null": "bbf503f397a72b7036c732675524c5040a515bf2c4e40eb5d5ba01fe12cde3d7",
  "heap-jl|nonce": "54bc35813fd4c1ecc26fc0f9651b56eca6f5c9cb0c7c50782880a77181fc518f",
  "heap-jl|null": "54bc35813fd4c1ecc26fc0f9651b56eca6f5c9cb0c7c50782880a77181fc518f",
  "heap-k|nonce": "8177b92dd633572086661904830d3b871c05b83bfc32bc276341557cf6d98112",
  "heap-k|null": "1135e0e3f2e0c0e4e602bb8d97ed6936f45711610894e50fccc96b4ead81fe47",
  "heap-k-longpath|nonce": "167ec2a68c8a04a2cd37ff3adf58ec10af65362249dcc51bd173048ada4984c8",
  "heap-k-longpath|null": "167ec2a68c8a04a2cd37ff3adf58ec10af65362249dcc51bd173048ada4984c8",
  "heap-k-longH2|nonce": "1a1660f9077c685552683aa7fa6abdb76865a1da8c7ffe5932032e850fde3dd1",
  "heap-k-longH2|null": "1a1660f9077c685552683aa7fa6abdb76865a1da8c7ffe5932032e850fde3dd1",
  "heap-il-two|nonce": "73ac5afc642a32589762f52a6023317fdf3e43e4694cd5133f7a8d9f4ab07ac0",
  "heap-il-two|null": "73ac5afc642a32589762f52a6023317fdf3e43e4694cd5133f7a8d9f4ab07ac0",
  "heap-jl-two|nonce": "dc2abb9b29239594f6f9ffdeb35f103541f6af3cf436673e9457520c3d1691fb",
  "heap-jl-two|null": "dc2abb9b29239594f6f9ffdeb35f103541f6af3cf436673e9457520c3d1691fb",
  "heap-k-longpath-two|nonce": "cb993df843d5a392ebbf8326e63918ebf9dd0d62a837563ae5172d50cc71b30a",
  "heap-k-longpath-two|null": "cb993df843d5a392ebbf8326e63918ebf9dd0d62a837563ae5172d50cc71b30a",
  "heap-k-longH2-two|nonce": "20e39820edba32fc2c49447eac254ea8c8ffdb2c7b3b68e2b15b22c735402cab",
  "heap-k-longH2-two|null": "20e39820edba32fc2c49447eac254ea8c8ffdb2c7b3b68e2b15b22c735402cab"
};
const GOLDEN_UPLOAD: Record<string, string> = {
  "empty|nonce": "77ade63936cf8fd29a8b8af625532b680347a219fb090687e57f711a074c5cca",
  "empty|null": "d4fda3244eba384a966a006240a5dca9ddf247b987abfb7175d2f0dca5d52799",
  "newline|nonce": "62ea4bac0b9acf87c01303f1ad019a5f8265c3513597f9950e41e2e6330ef9b0",
  "newline|null": "695a5a22eb6a7f7288602113bc794abfc3ad4355f91f7e9241680b7170c127e2",
  "no-newline|nonce": "4009b672c02edae47466bcbabb8a880fb70042aff9d417d4b105a70a9a3824a5",
  "no-newline|null": "cef7503f40c528105f400f5c8ddb63b5b17d6afde95f528e823f3b67bb8023f3",
  "crlf-throughout|nonce": "6363f30c6acc087a1f4607d0619e31b5cebb5d8f787a5f07b122746d84d5e91a",
  "crlf-throughout|null": "b40d2ac0c003ac1a47a71548ba193573b8dfe134aa63e50b9590cd6597c10872",
  "crlf-mixed|nonce": "a4fb257dcc850dba3f21c24e2c39f680a55f3a86c92ba50b64854ee9dc6fc36f",
  "crlf-mixed|null": "e9e18072acbef560c7c66ee41864a4332ad438b8eeabdd9a3c7d0b957593a4ea",
  "cr-lone-mid|nonce": "91831ae6785041eb6859b2e10dfb8dcc83365a690c3df31a923322e0798285c8",
  "cr-lone-mid|null": "3df6874bc77cce30d67c8c6a3ce2d1c95567b25a50081d5896d5b468c59d65b1",
  "cr-eof|nonce": "d5fb01e3cf482b516297f8a759918e14aa73b8e53e272a89a8c263650dbe4439",
  "cr-eof|null": "1c7704faed2c993151fb0d018dfd9e6120f9e267a6f13b15a97472a8c86ebf57",
  "cr-before-multibyte|nonce": "902202ceecb4e508eb36cbc7938272196706d2828e892d771031ae963436659b",
  "cr-before-multibyte|null": "053b3865675bd119662a04cbcebfb02d5920dcd5c4c8fb2e85c7e578b6a89760",
  "cr-cr-lf|nonce": "00904f8a50690553922714ad9fa180d727d6d544589acaf0eb8d906f0490d0ca",
  "cr-cr-lf|null": "32740df7c3672b7a33a4023ec16891f481d90413f0c836daa7ccc8754fe3dedf",
  "u2028-line|nonce": "dc19d1112b80eca139260d8dc114c3454e82ade679af72a42e847eff526c298d",
  "u2028-line|null": "43e1729b02363692bda0333f3b1bec3f426d9433ff65b117853796a5fab6f39c",
  "bom|nonce": "e8b6b0051faebe0e450b883aa33e2302d19682cc2b84e9c7b3906c1ffe1c3751",
  "bom|null": "98cb13915d0892034a2ce85a1a6883a27607af75128b089c62b31d7a929c637f",
  "bom-crlf|nonce": "6aa071274bc4ad67fa32bdb528a15bbd19c8e8c6127cb8e783d757247a25931c",
  "bom-crlf|null": "70ba28d79e1e35248391309bc12fa4f498c31f68483d25e159e13a84b4860a63",
  "heading-levels|nonce": "06705befb24d79bee0b17935f31727c9ebcc1465fb3ba67008a7e3091ed47d6a",
  "heading-levels|null": "ee8baec5ec3a17dda8c548a2489be7b1620cbb2ec379131388c954a7ad7299cf",
  "heading-tab|nonce": "60145c8435d92f3fc762c57f4f12b5bfdf043dd4a229ccd0d910891475121bfe",
  "heading-tab|null": "89fa36a5de5d0bf7078efab6cde7f12beefb71fd9586a0dd395f154e052d30fb",
  "heading-empty-space|nonce": "467b41931f1e8d65e47410474a30c4e67ad7397f1e4748a3fd1064116c3f1510",
  "heading-empty-space|null": "ef1ae3d3ecaad8cff94c2647f2b26971108e6330cccdb3468c73243bace5d276",
  "heading-two-spaces|nonce": "8ced33588c85d49931459986dfdb51475b04006424eaa1e290df5c8ec9dac6b0",
  "heading-two-spaces|null": "8a915109b1aea3b3eac136e6d8c67dfd9e85f143bc949cd21237cca167899638",
  "heading-bom-char|nonce": "d6d96843666b4fb89a284d9a1132360e5e51e6cd5358dcc0c03ad032d4cb05d7",
  "heading-bom-char|null": "13c3447c83b9ab194eefcaa527b7f726aa74747424ed84bd70b405c268cc76d8",
  "heading-first-and-last|nonce": "baec01d4c52b2a2b84188af0cf1e0a7026b2094b1e44e896ca8263e71fc9c607",
  "heading-first-and-last|null": "bb2be74b98aaf3667b55c17d627353d2f2a99236dd921c709bb015d098850b85",
  "heading-consecutive|nonce": "fcd44cf8c938b8182706da347817e57d565c611e1fcc460c1c15c2b037ca5d9d",
  "heading-consecutive|null": "4609ff5251ac8e2bac2917e3a3d77ae845708ee2a5e300bfe5597161cad73d1e",
  "page-markers-range|nonce": "ec3b042a6036ae3be23fbab7fcff46f2c5491c49bbc7ead3cf1ec3ad79c739d7",
  "page-markers-range|null": "01c60525c346be7dc5c37da92e16d81bde60599cfa308de14e553ab629cd8690",
  "page-last-no-nl|nonce": "ca94af32b8dac95980da5d710d0ed46cf4d1cd880c0ef0909d649dd78791cfde",
  "page-last-no-nl|null": "5d634e2d10ac0b6b3a8d48a18b05d66f7005b3c37eaac9600c1cbfa89c12cc2f",
  "page-last-nl|nonce": "5ea050a0a13b06bb0b3a630211d071d9d6ff5a1bc48d3c32ca0d7c53b64d95fa",
  "page-last-nl|null": "e9845702076060e74c09efbab0866e3d3be001e82723f46cadf95f42885d294f",
  "block-well-formed|nonce": "ec9a1bfc925bfca927f7b37bdd7712ae723f2c00361943b5bd524b65ee62051f",
  "block-well-formed|null": "a1d49195fd76b50248b2c0d0ccbfffc9501a101b1a3c1c0248ed2a850d96c853",
  "block-unclosed|nonce": "a04a5eeb27729cd07cecc6a8f333e9f291c1210dcbdfe9b6039e232d28c4b59c",
  "block-unclosed|null": "e54e1c2ac59c0211aa59f0eb5e1412415b9ee01d2efc116e5023088979d3f873",
  "block-open-open|nonce": "eba15056f50b6397d1f39ec3c8cc023383a07fe5f2d35e5cffe9d1c9026be7b6",
  "block-open-open|null": "d0eedf212b9cad0d89457a4b6c401cfd780b8b6fa77a74c80f9ae417b00b5c9a",
  "block-other-nonce|nonce": "81affdb218743597012c7e18a73a8ec883e040d3a446c45859a23addbedb0af6",
  "block-other-nonce|null": "d32a2b9f68127b78ef3ab396ff176ee5aa9addb1d7c0881378dd6a92895e2158",
  "block-empty-inner|nonce": "5fe2d217ac5499590bc8c68532ebbbef9ade5597693e0f9aabca7c7fb5fc55ae",
  "block-empty-inner|null": "b9ffb1fafe4c2c532eab17cf9274f2d5db51a9c9d2a67611a1644d4937d61605",
  "block-large-header|nonce": "66363df757830b9d0ce6b19ba50e31c2124af83087d9efd4c129f01fb944c4ee",
  "block-large-header|null": "88a6916417dad3079afad3dbfd9b3766b367d14611a5a9435daec47f14a8a740",
  "block-dash-rows|nonce": "1221c3ddbdd638ec88760ccd81aab5652f711df1edb8a583c10977cb8a775ce5",
  "block-dash-rows|null": "3e8f430c7abadc4ef827c1e86ce1ee696c1e432aae3f230ce95e590d7bc4822c",
  "tables-t1-t2-t3|nonce": "607e51a3c4796e7a48ede776079d88310ed5b7fea1cb8df49c26d5a58cadee3f",
  "tables-t1-t2-t3|null": "289b6d132c9983087f32b117017926c7b5a76d346b1b0b30057f15a98e04276e",
  "ws-run-a|nonce": "8da14816466275c7e44f997b2b3d6dfef18d806d6fbb4e421edc82a3a0654c81",
  "ws-run-a|null": "2ca53488a4f60fd840c9282a34a9a66945b1e6de8d105511b04b18680a71f2a1",
  "ws-run-tabs|nonce": "455380d42dc185dc75410e2497834926c65d62f60c3cb6c9dec9afa2fa35db8e",
  "ws-run-tabs|null": "2d22dd303feaf0cacd7acc0d5038262fcdc5228f0abff205a37cce98689f7aad",
  "ws-one-run|nonce": "c32404022098dd6a4996c0718c6173a49aa0a8c4389f112d2c9d9ac5b4f29b77",
  "ws-one-run|null": "bbf10b07eb597ab1959e789da8089bf270735d2b6e019bb31b42bc5e431f1be8",
  "fullwidth|nonce": "aa98b62431b4333c4d738c2bffcf6858362288e79ce70dd447533553ba0142c6",
  "fullwidth|null": "c8dab53a9e7c99b52168fc85f8c800567ba69c6f3feb9764056b75d545eea0d0",
  "separator-4m|nonce": "270cabe5db0b9aaff709c2487caa60d525924df6efe4de17c825072094682f65",
  "separator-4m|null": "1ea1a81d9865262310787c02f730560c565a1c1e55cf06c9729a95703543c2c2",
  "line-70k-and-rows|nonce": "7fdd52cf8bb0b700625c2c23a8b7ef6bbe3a84a691138bb430288ea7c6dd6ebe",
  "line-70k-and-rows|null": "e30386823b86de8885c4a8103fbfd0a056af6dffa6331c91c7df284de8d07c1d",
  "abc-cr-sep|nonce": "acf7131d42a8caf5adcef935b714154be07c7a15bd821119cac8f973574ca3d7",
  "abc-cr-sep|null": "b28359886aa56d05f9c57b15cf6a5f78d335b987d24c10309f52802be4768efc",
  "overcap-sep-compact|nonce": "74a0262dbfcc5eb67d0a63b7b9cd79e85dcea44203e3b22226bec8d77796662f",
  "overcap-sep-compact|null": "aa0f228d375642208b8ff3831b87d2ee94a9c74c4ba9ce338525f63681284bf8",
  "overcap-sep-compact-cr|nonce": "6aaec7268a2f9a47de27d949ac24f4b820575e3629bf8545a3a59cb9db9c5e35",
  "overcap-sep-compact-cr|null": "b6ffc91f8a2df91237b3e7c4f345ecd6f6251fb3d65e3de159982502a51a1b5a",
  "overcap-dense|nonce": "1742e103ff0ed91491fde81b4ed68046bd5cc4aad601a380226fde49a8d2eb47",
  "overcap-dense|null": "0de44530be47d505fb816b355551e7510c0c5f2d64358c261bc923ef08bb8e45",
  "overcap-dense-cr|nonce": "214631bd0784fc453750255490b8709034dfcd7f8e1cddb0e2f4a82c81198969",
  "overcap-dense-cr|null": "6e16c3b1c723e9ed82f9cfb4714b42270398cd976d23151286e3776d953f064d",
  "strip-boundary-cr|nonce": "1477be34a314bfcc7103a2067f1c527b57064c56b564a71068cc1e0498b09242",
  "strip-boundary-cr|null": "a414a9b5da4774272c063bd226ba2af128db200e6f4a48f3ba489d78cb821372",
  "strip-boundary-cr-cr|nonce": "2e2ed892da20a6a09fc179c6a0c3f2a158c811ab218053cd60f2ef13727a1cbc",
  "strip-boundary-cr-cr|null": "c508e8f5cf097b8892e83d6106151b413f8e4f23959ebc26e5be611a88fdcaae",
  "strip-boundary-cr-nl|nonce": "aa8e18619ed5266bce7d82e7af849d7a0ccc71d1b2c8cf6eef906102207ec468",
  "strip-boundary-cr-nl|null": "e5ec420750c49b97e8cf7ee2e520baf025bb317b183c725b8031bb4ac75525b0",
  "path-long-h1-h2|nonce": "542c15d52f5eed6a09590860466bb75d19ea2b5557cd05dc1f50671bf78ac37f",
  "path-long-h1-h2|null": "07ab4052bc17d19a569a9c75d8356546bbc6fa99cc3ffc3546b5d6a6381547b5",
  "path-two-byte-h1|nonce": "46286e1cccca4dfe07702006ebe04cfae8275ff01b5147369f2b19e3eee725c4",
  "path-two-byte-h1|null": "efd55de9f606630b570b74a2979b32c11e1ae5a2728c0def5291528b3c2a8b2f",
  "path-h2-before-h1|nonce": "7b7ec4b7686abcfb4eeda9f7f1642a029b447048ff00d58c84d999383631c8af",
  "path-h2-before-h1|null": "09767dae63bcd96af87265fecbaeb4382e47197d55ed8f2003443265ebdac6d4",
  "path-h1-trims-empty|nonce": "1ab2618de0b3aa823f1ffc4fee0b03b1469dc52e77e8ba6861909de2e74ccd66",
  "path-h1-trims-empty|null": "7024ac7574405369dd6b58a3cf565099439b71bb9cd386c58b593dcc02369309",
  "path-h2-trims-empty|nonce": "684222888878d35dbb687c8609c4d55ea452e13745cea4291f037c1d230fd6bd",
  "path-h2-trims-empty|null": "4ae4641f7d83390ac0432e5a9afa521aecc8acef916de7979dbe723b3653171a",
  "redos-h1-cr|nonce": "820120250ab1be8acd23f0185a83b2e594497ca72aeea81c6ec23a3001ff8793",
  "redos-h1-cr|null": "dc5b55b792caea161ea65b99568782667e41a16afbcfc676d612d91da95ad15a",
  "redos-h2-u2028|nonce": "90ae4ac26c4f446783e5fa4a261b91602ea0d328295bafc1fd79899d7d185c84",
  "redos-h2-u2028|null": "374d701f1f000bd9d07ceec0de0c415b4ca147284bef175a3c9435569bf90786",
  "redos-h1-cr-then-x|nonce": "de3348cc7bdec67855723e392366b6fe22d686f88c32e928a7dbf4d9088eb702",
  "redos-h1-cr-then-x|null": "05aa09f04878f8d97cf3cca72dd980a3cec3506948acc1a78dd384b897fe31d6",
  "redos-h1-u2029|nonce": "26863102a5a13a8a0265bca977fb131c7681a387d613d389b66c8af9cd4ed7b8",
  "redos-h1-u2029|null": "78777d58bb161fb319955bebadcf06a380e06626b7e04afbee3a863e084e6395",
  "redos-h1-x-cr|nonce": "39d206293c3611e2a7048832988f9a0f8d5adbf3db35425eb6e4dd764d83120f",
  "redos-h1-x-cr|null": "aa1bbcf3cf2c59e818437d000bdaee69e10893ae33f5e60e7649e8950dbb80a5",
  "redos-controls|nonce": "3d5962b5ea5d80fa4ba4c6242d70e34f3c177362b273bd3387e0791e80c941d3",
  "redos-controls|null": "eaa1149851879ca63488ae156e3658092b718394f30652de4bfa145a718d976f",
  "section-boundary-pin|nonce": "3d0f3ec371c84156674281ddd9a0300f9f8db11b463dfc7ecd9272f26364a3ec",
  "section-boundary-pin|null": "a10073aeee69b91e2fbe224fef618b90a2a0bce7910b9387e1d4d88e67859459",
  "heap-a|nonce": "4eaa607c278956a95b9d5265ddaa5909cee071209a4ec1781567339007d05c09",
  "heap-a|null": "363a8e3e9e4394b5dc48483235e388a3a73d84a4b83cf2667b72ff52e0cb994f",
  "heap-b|nonce": "ca931a6943c75de8a2492f6bfc93ba05b04724f8b9bedf9aa03ba929a4bcb869",
  "heap-b|null": "d278ace10311e9f078e1ca6836c305a8bbe2cb6cc40d25a7b734b7d81ec97095",
  "heap-c|nonce": "4f72d96ad41b8931636a0d88b9e1c003e22088a909f63020074c3a205bd81753",
  "heap-c|null": "76cb21a29626e8ee0d7dd9e8b236e9390c7139e19e95b1dfa6bf5e4325fbaf74",
  "heap-c2|nonce": "bd4055c179acc9655f02ed3806d26be4831e900527b6b77af4796ec436ddd6f3",
  "heap-c2|null": "e2bc761db30a4730cc2ca7b6001c61378c84e66eb3f831760fc3a34ae5af1fa5",
  "heap-d|nonce": "3730a598bb214c28625f476cb009dbe2bf9f8bca488825dbcc9ad54e95a992a8",
  "heap-d|null": "43bcf918d84dc73e2e177eeecafbfb527f8146bbd9f5f88f8e686706ed71c118",
  "heap-e|nonce": "1b678947766b7712c86be0d9bf85f3ab891f7c1e1cdfaabdc6468a3764f930d5",
  "heap-e|null": "697b6c8771ebe7fd62f1f4d615f9d007d40524578bde21c62fec0166c7407067",
  "heap-f|nonce": "81d6efd484cddcfbb09b425f89b973bf3cdf9cc48078c168dedfccfb500eef5b",
  "heap-f|null": "e9856e4a0f4fc2adbcb6429f4ed97e482dbe7fe5bc134be05b9c1e552a5fd017",
  "heap-g|nonce": "7574b97364721d9c17e7c44b67c08bfa6189cc7096271a8dac6922477f23ab36",
  "heap-g|null": "763646e41d680401d751f694cdb84648d178a53acba46af7f18fc18ae3f05325",
  "heap-h|nonce": "815bca763d6cc952beeaed842ab923039077cef36ce9a3e3322865332b97a21b",
  "heap-h|null": "03590dda4ca0dcd27082934309c50a02538d427e021529ee44d767fd5ff95488",
  "heap-i|nonce": "145389ab5a854e13db073b9eafc561e588784c232ade6095b8a29bfdfc9df43e",
  "heap-i|null": "e97e80a1ef72a01ac88c140348201aaad58c19469b657256b30796d05a5ac101",
  "heap-i2|nonce": "2febf60d7309922c786f58f8f9b05da4b1590637578c8d23616b13740a8ba518",
  "heap-i2|null": "a3aad7c522c3c647add29ac85101dfa18db1c5a246705bd26023f7ca7c8b85a1",
  "heap-i2u|nonce": "83d7d2816facbd8802481eca7fbd60b35818d15edc3bee614dfd711a7cf712ca",
  "heap-i2u|null": "a708984061bc7f928ff80221e1bc8379b7a70813ea7e91884cd86cccc153b5f7",
  "heap-il|nonce": "aabc54c701f1a68e922ae0d645ab8bba8d096409e21a1da3b2e36f34f9a9f1df",
  "heap-il|null": "9386215e48740ad74753e42525f55dc09f558c93ac2dd8feaf87776cc9348ee0",
  "heap-jb|nonce": "821e3676bffc8d686b27855f2b944f8be268662bc2f50cc5fbeefb5330ec9b08",
  "heap-jb|null": "bb832de267957cfc454dc1972ce55d276153e08542c191b86056dad37af7440d",
  "heap-jd|nonce": "405216f18a7f442ad0fa351585a4a9f3dd4f96737d91e3ec164cdf548bc6d2fb",
  "heap-jd|null": "9ce8fd228e5b74ecba4dfdcf441f03ca155bdede8da5a6e68b2e13dc26ed5e88",
  "heap-jw|nonce": "dbc0e03812b18b71d203645eca99897943150a8a11c72fd3ab7c93fe7aadf4a4",
  "heap-jw|null": "d5396b38d4b91c44171b50d4027f11a4c411cd7a71dd0641fdbff01b5692c0bf",
  "heap-jl|nonce": "51e03076c03fcff2398d89c9dc24f78f2fc0ac08f687e305bc22fd013c14e954",
  "heap-jl|null": "1dd006035ad52cdd302f97d681a21717eb28e9bf95d076838a1d1c55fd9c943f",
  "heap-k|nonce": "213228f18c9e9994303c4b3e25b382afa86f5b580c04ec7a6eec00b0df91438e",
  "heap-k|null": "9e3b67deec4411183b6fda2efd043e681dc99ee2afbca52b189ae42840b1deb7",
  "heap-k-longpath|nonce": "97f8fbfd418148ed734962527551f2f57490757c8e57918dba89f3aa20b47c49",
  "heap-k-longpath|null": "338b86252cc5d2e5a6332149761447760dc7d875270c9a6e2aeb93b9ba3907d0",
  "heap-k-longH2|nonce": "3919ed537f0031fbf03f0f7e1c69b41fec10693c909d117323eaad7f3726d23c",
  "heap-k-longH2|null": "2f3c095e2a99c5a85b9d35f5d7e806c04c974aaa8d7c95859cdde710b690c50a",
  "heap-il-two|nonce": "1d8f3a2ca3a1dfd2bd54b947fa4bc6a42f05895de7823266c2d7c4fba242a4aa",
  "heap-il-two|null": "1083d3781bc11f78f150889ed70030b115098a836e89397c13a1719ceaee4ff1",
  "heap-jl-two|nonce": "1972e1ad8b3687a91dd6c3ee470cb916b0734e049b7c2c16cba16a23389b24ed",
  "heap-jl-two|null": "745037b737787544d3b65fe037e14105c32069a28483319525e015f9be5795fa",
  "heap-k-longpath-two|nonce": "9771d69f0ad56e98c1b35b4bac1adaef2c4d48d133be8ed7b5b47527b40b58f9",
  "heap-k-longpath-two|null": "d709951a84331254f9dcf7848f133f4e20bc67a0cae89866e5d590b3aa76cd97",
  "heap-k-longH2-two|nonce": "0a6c570c9728b67f485389698fca3c1f3efbd1711d870830c606c92e5db45b14",
  "heap-k-longH2-two|null": "7d39bd552c1c6c6c108756378fe3b877c78160a38b13070c272b831d887f3185"
};
const GOLDEN_REINDEX: Record<string, string> = {
  "empty|nonce": "dd4e21bbf98a75596473f0a9884071f674c5f60a95c57d7734929580c781a490",
  "empty|null": "87607a5ae9a73fbb3d443ef16c765540a6abd70f61bbece9fccf67042027575b",
  "newline|nonce": "dfbc0aa3526c9262e2e1120a2404a76f39b3cbd806ea219418aadacdd54acc89",
  "newline|null": "ff625c7114df0db8f90fc7e9341d9c6388f1d39fbb84435d340001aa0bc9fd39",
  "no-newline|nonce": "47298d9cca349f3d603f7b5319e69d1f1653c393db555e9bf9ba4d64e9f2978a",
  "no-newline|null": "19011816bfc6f55eb667d788ad8a6c343e6d63668029d591c2575ac8fd894b19",
  "crlf-throughout|nonce": "1c4323b81b66c7a05614df2a4fcf8e34216cad60a06adf51074525622a109a9f",
  "crlf-throughout|null": "2dfd4afe3fd0a1ae05caeecfaebfd4d99b80dc3cbef125f46d950dd922733957",
  "crlf-mixed|nonce": "2f9e4e1f0062e4e9678754277cdf7e3946e64b428dcc275984c42a52a8e8c87f",
  "crlf-mixed|null": "e6d82a05e7e21418884d7c308cc81b764adada89a2c6312fc9a621ee7c3c38d2",
  "cr-lone-mid|nonce": "eb03fcffa76cf57e3af814723465174f86e34d5506a96e22d6ea38daf2b22518",
  "cr-lone-mid|null": "3f5ee9c78da19a3082aeb61aaa781c36a1af76363424a017132acbee81a31ccc",
  "cr-eof|nonce": "59f0474170aa13f8045625f810515310e5fc30bdef680849b30655b7f0c8c7f0",
  "cr-eof|null": "18eaa81f1f0c31d7ca7350aed406e285bc8b9dbadd7ca18605fbefa6c90fdd05",
  "cr-before-multibyte|nonce": "26f962bdcf5826732b045e724d5509efdf03e8f7ecf9f18d8f84640ecad6fd1c",
  "cr-before-multibyte|null": "6a6dc5725d9dfe4e5379c1328d7db972d01d38075dc2ec1f2e9f6db940a7c469",
  "cr-cr-lf|nonce": "c9e175be1be95b1a3be1e71da53dede240ac5f3928c2d758f48bd1c23658f3bb",
  "cr-cr-lf|null": "b38cae693b1894fab2f7dc20cb3888b3b714e7a18e4445e200fa8852d4db8285",
  "u2028-line|nonce": "2cc91f80315d3d68cc3a76cd868a1f278c8a65e4dbdd4a1945ec12c715939c5e",
  "u2028-line|null": "0820c062f136787e44d333614482e3bd449532f3d8e5cef36e93ad726e874a0d",
  "bom|nonce": "13898a67e8b36234a00b56e867bafb7acc243dd492c41daf089d29d16ebfb073",
  "bom|null": "0a7a9e85002b6d21bda479aeb95b62bf9b4a3f4aba01f990b6982b782fbc50b7",
  "bom-crlf|nonce": "1bd33b19370756cbf0707e59893a75a994409f4ea41d289933d22d1811630c1e",
  "bom-crlf|null": "23fee90ec88eecb4bd470605e58d36cf1508ac32ab02e17a31b4c61794fe13c8",
  "heading-levels|nonce": "12b2fbe43f23e7306c4388246e8f131e329218b669c8e9d1656bbeba14d38f0c",
  "heading-levels|null": "84cfc16ddfd43c92c528cf1106b5065a0272a39a4912c0f311dcbe5c4219151e",
  "heading-tab|nonce": "a521bc48655ffcc7e33094842a509dbb540a7d12477e6f11424d98365c209d8a",
  "heading-tab|null": "fd959ad86780a0d714e377c7e1f84f2bd6ad588854644c273abfc6d332c58d2e",
  "heading-empty-space|nonce": "5ae7f2356d2fa95cfbb171a0877b09fa925657f9ab10ee14e235268c5b9a03fb",
  "heading-empty-space|null": "039e8e1b2fa9f6335c46bc47ddf487eec3e4bce70b4360f40ad2fbb677a5e271",
  "heading-two-spaces|nonce": "2aca6273e88ecda95eb0c9afe8bbca5744f90b56b5c3a9c40347c8d3c7a48fda",
  "heading-two-spaces|null": "e4e2a8a4841c1ca3ab563d5433a3d0b55cd93d9d98ab033c1cf73c062a67e63f",
  "heading-bom-char|nonce": "2985a22e9e7ee98cc873d2f466a5e4de67acafb9083a9ff8d41c79e9038fa34d",
  "heading-bom-char|null": "873ac22c7ab725d0619b000b780e3889f7c75f1e14b7ec8a5e91b0d27b91ff44",
  "heading-first-and-last|nonce": "b89649da4d39e12f9f628ab6c2f393acc98e30467fdbafd004b993750d7b6b6e",
  "heading-first-and-last|null": "fe971d6665a0ce4e670bf8668f1398da9b9d58488cda6616b45eef3019a30d40",
  "heading-consecutive|nonce": "ba16fdc527694edf967193804edab876b3ed652b5743f23dd0a2f467f34f00e7",
  "heading-consecutive|null": "86b463268de24af44f7bbd3ebd9c82917e134ba493a87d940ffc8727ee77bcdf",
  "page-markers-range|nonce": "54ebdf91b40e477239d40ded6f8266771718a355baca9aeb4ec1e68f18c0ae69",
  "page-markers-range|null": "fa5bcab7763e8dc5f58e3fd47299d981aeda4e3f35c7b2a8e891a502df50282a",
  "page-last-no-nl|nonce": "db901fb246a94ff4e5eb5c26d03236b0c0679cdd413100a58555d3b30ca8af5d",
  "page-last-no-nl|null": "a62bd852a4d8a6b49018be0270ec57afd9fa44134169863ccca56cb477d4e4c7",
  "page-last-nl|nonce": "c9bfe6674a7d2690dee89db5ef3b02cdac20d4bb196f8e365c673597005ffbe2",
  "page-last-nl|null": "0cdde25d78386fa82ca295dd30d59d696519989e952b994b5b7fee85d697db8d",
  "block-well-formed|nonce": "909211285e7d8ab391d2d6f5d3bb4f41fb20a2b14f889b491a370b24142480b3",
  "block-well-formed|null": "f3cae4046dae43b6f6e0669e6062bfc3b8d98026c19679f2fdb847f854323b1e",
  "block-unclosed|nonce": "487b1c4b9d0cd44fd1f027e917eb931a567e9249eff56693462b1d66d40e522a",
  "block-unclosed|null": "7c0df87c9c67cbbd5487bc059fe36a4224bce31f15181cee840ee66313ab4ed0",
  "block-open-open|nonce": "5b75c482162c91c2777ed8ce566c173943a0104e76c71d30a2e30531b128066d",
  "block-open-open|null": "7556faf1aacbb5610da5dc0bb55e27cb7a08fce1dd8f58e15286934d692fdcca",
  "block-other-nonce|nonce": "d6a1b59757db0e438e0f7860f3242991198cbd4150e750f231d87be1734a5c3e",
  "block-other-nonce|null": "abf8a805fe9511d72b6dbfd3e1376f3a238268eb68ae5c43d29cd2f6a13ed21c",
  "block-empty-inner|nonce": "0cafa1c3282a05dc4e51e8a448a97aad70f35c6e98fa46cc73d9f04cf3ae5be9",
  "block-empty-inner|null": "fa1f17fc9e6e824320f631b7eaae92a257c744efc730a43bb44da0d8f16a9887",
  "block-large-header|nonce": "bdf6fd0fe5e5008b8c00fb1f8f2978453cc1ec10cc490da5f35eb2310f593cd1",
  "block-large-header|null": "48309ae524498be249aa016322537c7233a1a0a3bbeef5d7fec5a52cc519e01b",
  "block-dash-rows|nonce": "9fd34028ec81c6ee32c141f67e2eafd82d4ee8d9cf66cca102309bc8ce8cfd3b",
  "block-dash-rows|null": "d537a4621129b7cebda3a47578ef6c65688f3db301fc6293038aa13cdc62c113",
  "tables-t1-t2-t3|nonce": "f0a44360967d350cb24d686045e38dc8fc92e56259b49ceb55858fdecf6494a1",
  "tables-t1-t2-t3|null": "7da920160d8ed3077f3f1e0661bb498e0ccc0c941750fee98620bfb9957e8fc7",
  "ws-run-a|nonce": "55fd811008911da00931ccb7a0033f8ebe31d6891c7dd56e32e539b0ce198867",
  "ws-run-a|null": "e99dfdc84e3b991befb53ccc6a3912ebc804f683f19976a983b86f5bac288627",
  "ws-run-tabs|nonce": "dc086c7d181c981aec248484342b61b6d8e1fe7b9fcb22bfc4b57847fea7d28d",
  "ws-run-tabs|null": "7c0abd3f10b43b4e78efb3c333e8380d667073e0b12374d65369fd513a3eeca7",
  "ws-one-run|nonce": "03d1437db2195a774885f7b13fd5616bedd40850ac5d629679d28de1ef97a3be",
  "ws-one-run|null": "c18bdabd9e3c67a817869d3b79e37d46b1f87ef8eb81ba91092b6703dcfca3d1",
  "fullwidth|nonce": "5cee517c876e97fd03fcdb60d130540aac789a2c04a5f6fb576e2176aaf909fe",
  "fullwidth|null": "dbfb096adad24849afe2f368a989c38cf2b9d59cc3921ec07ee863a739166745",
  "separator-4m|nonce": "e95acd500fac485b50d9140eaa36329332603cfc7ef588f2c386c3f83b697e00",
  "separator-4m|null": "3b5e33ee6404c55d66d4b3bab78f1294c6469e24d22454ed0e401b8bd457c291",
  "line-70k-and-rows|nonce": "8d6060c4acc97c44fe2c939daecd786f883d1d424abf7a261aa20e9bb7856a36",
  "line-70k-and-rows|null": "df36cc90bb12543fb4282df58ba490043371332f69ea03533ad473c05e1a8353",
  "abc-cr-sep|nonce": "864ae73b64d735a5056df51058a21c51968edf8cbb160b7b464335e5d91ed799",
  "abc-cr-sep|null": "c1412f5ffbf1526638f58d433fcf103e264d74dc6aa1944c6dd6abb89d51061c",
  "overcap-sep-compact|nonce": "ab0137d49cdd37dd47618b9b23b054aebcbf15ed2ea50007eecb408bb6713666",
  "overcap-sep-compact|null": "088b855d8d9637de9f22a65664a3edc637e28508c2c0f7e9d34a9e8abc8d52a0",
  "overcap-sep-compact-cr|nonce": "faf787bb2fdc089adfa44998174d37ec8b283101f1a3d1b9a7dbc48967996dc6",
  "overcap-sep-compact-cr|null": "91d25d22ade15afb607f0fb3d7eec4a905c25eb40f5393b951d7838d2b89a6cd",
  "overcap-dense|nonce": "ba3c4d209897f744822cbc9ede536fe785e5b5fa12f8f9a5c10be9c9ad6e44a5",
  "overcap-dense|null": "07ed0c8fcc207ef3b326b0fa111c9dc0ecd6c5b5d05a0b85fa6b7fea70119693",
  "overcap-dense-cr|nonce": "d284e43b0bea2c016b96c63ae0117f68211e74e93be74a0280e17e7e0cf47a7c",
  "overcap-dense-cr|null": "ecff6c5b3f428d718c4fbe5119f25c6d9ec905b666d9197989247b2a4dfa6762",
  "strip-boundary-cr|nonce": "5cb6f3c7610922a22578a19a8fb5f6ca99c3ce33d103a50d8a611fc043787390",
  "strip-boundary-cr|null": "862d4d34ae8d72c7660330593e02e3a46a4394d79b7f143239db143303ccad23",
  "strip-boundary-cr-cr|nonce": "ad8003c004dea7b706b3901bc1cd04809b49a8375b8d5d8c80883eb9d1b7f9e5",
  "strip-boundary-cr-cr|null": "6291ad296f30a5d4787bed9bda1355093f2391f33cb7ff7528a910974885bcfb",
  "strip-boundary-cr-nl|nonce": "d23c2579de1e805ec2ccd258e2eda9db361363134ce881b83380c52adb1164d8",
  "strip-boundary-cr-nl|null": "fca1f01945c9e86e3def079906c75b18f79e02f86568efe4ed050b6d7b52092a",
  "path-long-h1-h2|nonce": "c559a5614e920e15e1732f2e767bbf6caba58fc857e7109e712cd48fdbe372b3",
  "path-long-h1-h2|null": "d413a7648668a98a1f6a4715524779b707909ea774cb610d622c7d52865c317b",
  "path-two-byte-h1|nonce": "edaffe945c40412123104ea5859120be44040e67d2bd6d0733b029a251ec2878",
  "path-two-byte-h1|null": "b22aa52f85ab1995a047aa5d6f9424557f0ffe5d8fffba63792a1d3d83f5bf8e",
  "path-h2-before-h1|nonce": "00a7e69cde21570582fc33c71e14d4f2f5531228330011f0f3e118c8b6aab245",
  "path-h2-before-h1|null": "10c93f0cc78b77b2e9a0a38d9b279e89f16d3de8ae43aed06beeb5e909912b7a",
  "path-h1-trims-empty|nonce": "25e7886eb4bee3d75e611fed2b58384f64f8ce0750d141a0eb86b3558d10d4d4",
  "path-h1-trims-empty|null": "b049e62395f5f622562ae85cbd9f761c9ff1161789216c3b53dc55ee1f2c49a7",
  "path-h2-trims-empty|nonce": "f57e89319a6af98999ae3a651d594908a0f27f2375b025caad187bf9cc16a335",
  "path-h2-trims-empty|null": "3344e1467ca3c25a7938902e2073f2adbfc6d7da278db36a9cdfdcacec98111b",
  "redos-h1-cr|nonce": "6ed73319cb5018b15714038b8ce14c403267709c276727596a8d03ecaa92692a",
  "redos-h1-cr|null": "59b9462f7fe32fb3f8a62dea32d0e1e0ddfa64433cfd557634b6176118e34d33",
  "redos-h2-u2028|nonce": "4cc1bae0083e85a64953032bfdef72a94dbc33324dce8d2f17c362c24c97d916",
  "redos-h2-u2028|null": "ab29d9870beda33df673bb33c1853ab90f252453cce61ca8acab35cb57beae9f",
  "redos-h1-cr-then-x|nonce": "a6591ea2d1f8c062f290df6c60ba03127bc314e95f3061a2053d35ee5b77a340",
  "redos-h1-cr-then-x|null": "f8e6efc563f88b1600e5e365871a749fc6b0356d508e56c45ab182029a1d7b41",
  "redos-h1-u2029|nonce": "fa10f438cbd0e06981fa2a97239cf028bf19fd8bd8128aa024bf361fb5a8e4e2",
  "redos-h1-u2029|null": "5bc7fd34c3fd4d54f500c6eef0ab4d3fe88bc8fa3a072975d2bc69f6b392d3df",
  "redos-h1-x-cr|nonce": "879d54bff446c8cb7d618372077cf76f35295c1ca4d7dd7400fdd539194a15f8",
  "redos-h1-x-cr|null": "c57388f67e766e8731dce9e16819172dee39dad7af09823182f1f3ebed20722a",
  "redos-controls|nonce": "197b206a95eff3ab68cab0de3088af9835281ed70e8c58b8f9196fe86305454e",
  "redos-controls|null": "435d5ae07114138c832b3e5415dd73e411c41fcb79c1407948606f6c3c81dcc7",
  "section-boundary-pin|nonce": "0f6e9ddd56c5858c331d51d5ead9d0ee1677aebc7ac42e3bae6dfd30a4844624",
  "section-boundary-pin|null": "97d9e558a083b4eaff09e11c025361e94132d70d638e2b391f64ed83c0a18b7a",
  "heap-a|nonce": "be8b60b6f9d53a602074c13f746712c95077b714fcb97579961a373c34cb1a16",
  "heap-a|null": "0274cc8a6d979771db76345feec538bb1567c854eaab031033a5d457e5444264",
  "heap-b|nonce": "df624ac17dd2f695230d2bac13bdd77c34c54b97390a3b9b36ba55a91ab47937",
  "heap-b|null": "07dee54ef815f5b5ea3e5d5d6355c4a345a9e54f68c33b3c7ce4a1715e7616a3",
  "heap-c|nonce": "90cb30957a079a620764125bfd70c5414f333c444af42d9b88c0749dbcfd93e3",
  "heap-c|null": "7c2625ff8d4d52d0de54d11a47276ec6e46febd967335d5ec9d6faa09cf67ca9",
  "heap-c2|nonce": "38d198faea8f14448c2fefb0bf91c355fe5b5af31449519fa6f77cc7db77c1b7",
  "heap-c2|null": "f18111065f0998e9d75eedc45256231be3c62e4f84055237ad6593ad28270bf6",
  "heap-d|nonce": "b136c980174fa62e2c8b74b036336608c2b3d888726bcfdaab7a63beba780d59",
  "heap-d|null": "833eda221b9e53d0ad2bac93e028398a31c4ae825a7ee1e125d8c2ab16fc0fff",
  "heap-e|nonce": "c1bea4db39510d1c1bf238b8dee49eb233cd66bbde4a4382179a4e81cd5c74b0",
  "heap-e|null": "6629dbdab53c93c3a2b67a353e28fccfd32537e6af00536f311ea6579465ca1f",
  "heap-f|nonce": "84caacfa9d165f89fc238fc9b9ea384cc1cf2c2460b888cb72b9e0b3b221c44e",
  "heap-f|null": "31d46809bb722d902245ee15d399e69199bf978912434e6f417fb9c18f2620b0",
  "heap-g|nonce": "0c5da7fd2b55c7bd27c9082079b09643043d40117f83046a74cfb9c10a4f898a",
  "heap-g|null": "3572412d630a0cc61f5b34b5d6446bafce7a2b0b78a878451d219525bdcf9a81",
  "heap-h|nonce": "81b8564f2ef17be9ef0a96e758c9fbb857d6c18173a5cce4d2aa37bcb4d51ed0",
  "heap-h|null": "a465430968818cdbda4448d3abe3f31b80105ce42c856d0c6ea45c94f5f399a5",
  "heap-i|nonce": "ce774e49320123476474abaa809d487eae4d1f377644df850653db1fe209bd19",
  "heap-i|null": "e16fd283fbe4b83d09c18cd3037f84096885073ff08a2c94956fb8ea4240014f",
  "heap-i2|nonce": "58774f3af1f63f6e1e2d5b1026dbfef34cbe6b1710c246e005c0ecf537e063b7",
  "heap-i2|null": "b19c57cabd11cd774a5f1625b8f31155710058eb6d665caa52beb80e783d6907",
  "heap-i2u|nonce": "41c774eba144c65ddb1cbc02250f3c2b82c6ccf82bcba41a96ef587381e99e52",
  "heap-i2u|null": "120639ba57370361b552a9778421e46b51595ee0bb976fbac04bf9e4f9792634",
  "heap-il|nonce": "b4cd1d8e82df238d34599781f9b808adb6ccaed0e595843cd46900a30ee877d1",
  "heap-il|null": "0bf63612099e60280d3797019468bcbb024eefe538dded2d1a18feb9616e0b21",
  "heap-jb|nonce": "8c43ce6b36586e48f8f89e5290fa81e3226f394ad331e9ae82c66269991d13d1",
  "heap-jb|null": "aec587a372d8fe3a0d8783e0c693a37780da9b23172aa805760fadf96ea3df6e",
  "heap-jd|nonce": "24b28bd37df5259edfe418d48be370c38254a239564c298dcb714b4062607e2c",
  "heap-jd|null": "a1b205c034d1982b6b7a01861966aea353b1fb67991ac814cec9b32c19a8e4f0",
  "heap-jw|nonce": "ab9aa559a19fbaa886d268d7f158ee6208f7838084463b3460bb6b01494ec4bc",
  "heap-jw|null": "0c7e74751488ff6ac0b8d01b4af1c8c2e999becc54eca984703b4c38245171cf",
  "heap-jl|nonce": "e3c344f09b5edbe26118242bee3f35408adaf82e4d00a1204237e0314910ee2f",
  "heap-jl|null": "9d9eb1375de9551659683551bc4d9bf57293bfcc96b6bfefb5a4bfb2567b1270",
  "heap-k|nonce": "989a5a4e3775677689b566601335b4587d7052b9b5b7be986fe73df679b8d61f",
  "heap-k|null": "a5bce10eeb8ffe70c6679557a0c25b737581cc4519d69f101292ad9bbbee493f",
  "heap-k-longpath|nonce": "b91265c39a1e7eff0dcbb99d70e5ffadae414265d034b632ad3dc0deff0ac683",
  "heap-k-longpath|null": "524108f60ed9d441e47485c37997569b6a510bc115527b1305b03aed439fc26b",
  "heap-k-longH2|nonce": "142da1804a4ca34c177f80bf2415ab426837ba9f7a0c6adc0b106e11cf333010",
  "heap-k-longH2|null": "7c9fedf2710a3180d385787074d987d27592be12fbb17d222b0279a289e8370a",
  "heap-il-two|nonce": "b30c7e1f94c43dbc38bd26f4b8c7d3e35e51535cd064c2bb835ec519c01ba17c",
  "heap-il-two|null": "18d03339c268a328fa0e014c305daa85ed053fc6bc686ded5fea1777b7737a14",
  "heap-jl-two|nonce": "af084e1cc800c75ded74b0f35aee59f73ac85cb4c7f00994c28e4cb8f33830dd",
  "heap-jl-two|null": "42e62b3c124a131b8b6d3c779effd048ceecc49cb37fca87ecb553dda6c675b4",
  "heap-k-longpath-two|nonce": "e3d1eb99b0a8ebe5ec9c57d75d7a9407bf5bee4fba83e34323b5ae51f7dc2be3",
  "heap-k-longpath-two|null": "5cbeca6e0763e52eff71d8a84577de68c1b158dcf8a0df20c8e3692b83f48606",
  "heap-k-longH2-two|nonce": "19cad1870895b249b9665ae6cd9f7e9e69ad8d067cf6fe279f3b5e926d94e74a",
  "heap-k-longH2-two|null": "ec1832a18542389f83922a2402f9094eaf3c63fe9f053ec1ee1cee32d460fe47"
};
const GOLDEN_SWAP: Record<string, string> = {
  "crlf-throughout|nonce": "f80bc28c3b73b86087b74ae1f49410bb9cadbcade9d1e4539d89a99194ec4658",
  "crlf-throughout|null": "8fa70905e8fedda7bc5da560dcb97277d7afe80d461fbbc7b58113e5a7d445e3",
  "bom-crlf|nonce": "83ac56c27c6e5f7ddccb589dbc00ee326b010b734b92bb47d60638e7072197b0",
  "bom-crlf|null": "9ff760663bf5d9b8af7ae47737869ed9d902dbb6c40b76480d52d4dff8947380",
  "heap-f|nonce": "d97f9e50f8d8914426c7a66f81085ac2f3142d77b8f417b3712e749648248c4b",
  "heap-f|null": "451e032a734299160ca9b970bfab95fb0f44462ff32f2162a601df416b0b9600"
};
const GOLDEN_BLOCKS: Record<string, string> = {
  "block-well-formed": "efcbc158c7bfd2ef0d594058718061e8f1e647f2b4b2ac5d9207e13344f5286a",
  "block-open-open": "8cf0c8149bf22e2aaba77ff7fece3d0002f0e1bb46aa794e83a37f74a7436c44",
  "block-empty-inner": "cf1cbb66a638b4860a516671fb74850e6ccf787fe6c4c8d29e9c04efe880bd05",
  "block-large-header": "a10d4d14521277bc0cfcc7b898f4568782a6cf55e6367d517a164dda8459d792",
  "block-dash-rows": "63d3707df0040ff47ef92d43a93b31ddb62c298c2fad064f0801603a390d00e5",
  "heap-g": "f74fc03e91ef5d2db78c09a7f4b17a215921164503089ccf44c1c64eb6314311"
};

// ============================================================================================================
// Phase 1 seams.
// ============================================================================================================

describe('#426 identity: parseSections, normalisation and findBlocks against the frozen 95d6bc1 copies', () => {
  it('parseSections deep-equals refParseSections for all four (trackPages, normalize) pairs over the corpus', () => {
    const parse = (extractor as unknown as { parseSections: (md: string, t: boolean, n: boolean) => Array<Record<string, unknown>> }).parseSections.bind(extractor);
    for (const e of CORPUS) {
      for (const [t, n] of [[false, false], [true, false], [false, true], [true, true]] as const) {
        const got = projectSections(parse(e.md, t, n), true);
        const want = projectSections(refParseSections(e.md, t, n) as unknown as Array<Record<string, unknown>>, false);
        expect(got, `${e.name} (${t}, ${n})`).toStrictEqual(want);
      }
    }
  }, 60_000);

  it('normalizeNonceSection(x) === refNormalizeNonceSection(x) on every corpus string', () => {
    for (const e of CORPUS) expect(normalizeNonceSection(e.md) === refNormalizeNonceSection(e.md), e.name).toBe(true);
  }, 60_000);

  it('findBlocks(md, nonce) deep-equals refFindBlocks over the corpus', () => {
    for (const e of CORPUS) expect(findBlocks(e.md, N), e.name).toStrictEqual(refFindBlocks(e.md, N));
  }, 60_000);
});

describe('#426 identity: golden digests pinned on 95d6bc1', () => {
  it('GOLDEN_CHUNKS: chunkSections(refParseSections(md, n, n), { blockNonce }) for nonce and null', () => {
    const actual: Record<string, string> = {};
    for (const e of CORPUS) {
      for (const nonce of NONCES) {
        const n = nonce !== null;
        actual[`${e.name}|${nk(nonce)}`] = sha(new DocumentChunker().chunkSections(refParseSections(e.md, n, n), { blockNonce: nonce }));
      }
    }
    checkDigests('GOLDEN_CHUNKS', GOLDEN_CHUNKS, actual);
  }, 60_000);

  it('GOLDEN_UPLOAD and GOLDEN_REINDEX: processUpload from a temp file (INSERT path, fixed id) and reindexFromMarkdown(raw md) on the same row', async () => {
    const up: Record<string, string> = {};
    const re: Record<string, string> = {};
    for (const e of CORPUS) {
      for (const nonce of NONCES) {
        const key = `${e.name}|${nk(nonce)}`;
        const { id, digest } = await uploadDigest(e, nonce);
        up[key] = digest;
        warnCount = 0;
        const chunks = await extractor.reindexFromMarkdown(id, e.md, { blockNonce: nonce });
        const doc = db.getDatabase().prepare('SELECT status FROM documents WHERE id = ?').get(id) as { status: string };
        re[key] = sha(project(id, { status: doc.status, chunks: chunks.map(omitId) }));
        dropDocument(id);
      }
    }
    checkDigests('GOLDEN_UPLOAD', GOLDEN_UPLOAD, up);
    checkDigests('GOLDEN_REINDEX', GOLDEN_REINDEX, re);
  }, 60_000);

  it('GOLDEN_SWAP: processUpload with opts.markdownText (CRLF entries)', async () => {
    const actual: Record<string, string> = {};
    for (const e of CORPUS.filter((x) => SWAP_ENTRIES.includes(x.name))) {
      for (const nonce of NONCES) {
        const { id, digest } = await uploadDigest(e, nonce, true);
        actual[`${e.name}|${nk(nonce)}`] = digest;
        dropDocument(id);
      }
    }
    checkDigests('GOLDEN_SWAP', GOLDEN_SWAP, actual);
  }, 60_000);

  it('GOLDEN_BLOCKS: chunkRecoveredBlock on every well-formed nonce block of the corpus', () => {
    const actual: Record<string, string> = {};
    for (const e of CORPUS) {
      const blocks = refFindBlocks(e.md, N);
      if (blocks.length === 0) continue;
      actual[e.name] = sha(blocks.map((b) => extractor.chunkRecoveredBlock('doc', e.md.slice(b.start, b.end), N).map(omitId)));
    }
    checkDigests('GOLDEN_BLOCKS', GOLDEN_BLOCKS, actual);
  }, 60_000);
});

// ============================================================================================================
// Phase 2 seams (chunking.ts): expected values from the frozen refs or the regex the primitive replaces.
// ============================================================================================================

/** Seeded PRNG (mulberry32), fixed seed: the fuzz is deterministic. */
function mulberry32(seed: number): () => number {
  let a = seed;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Every line of every corpus entry, plus the named over-cap and strip-boundary lines. */
function corpusLines(): string[] {
  const out: string[] = [];
  for (const e of CORPUS) for (const l of e.md.split('\n')) out.push(l);
  out.push('|' + '-'.repeat(65534) + '|' + '\r', '|' + '-'.repeat(65534) + '|' + '\r\r', '|  ----  '.repeat(8000) + '|',
    '|  ----  '.repeat(8000) + '|\r', ('a'.repeat(9) + '  ').repeat(6600), ('a'.repeat(9) + '  ').repeat(6600) + '\r');
  return out;
}

describe('#426 identity: chunking.ts primitives (Phase 2)', () => {
  it('pushCollapsedRuns equals refNormalizeTableWhitespace on every corpus line and s.replace(/[ \\t]{2,}/g, " ") on 300 000 seeded strings (0 mismatches)', async () => {
    const { pushCollapsedRuns, textWriter } = await import('../../utils/chunking.js');
    const collapse = (s: string, a = 0, b = s.length): string => {
      const w = textWriter();
      pushCollapsedRuns(w, s, a, b);
      return w.finish();
    };
    for (const l of corpusLines()) expect(collapse(l) === refNormalizeTableWhitespace(l)).toBe(true);
    const rnd = mulberry32(426);
    const alphabet = [' ', '\t', 'a', '\r', '\u3000', '\v', '\f', '\uFF03', '|', '-'];
    let mismatches = 0;
    for (let k = 0; k < 300_000; k++) {
      const len = Math.floor(rnd() * 21);
      let s = '';
      for (let i = 0; i < len; i++) s += alphabet[Math.floor(rnd() * alphabet.length)];
      if (collapse(s) !== s.replace(/[ \t]{2,}/g, ' ')) mismatches++;
    }
    expect(mismatches).toBe(0);
    // A sub-range collapses only its own characters.
    expect(collapse('xx  a  yy', 2, 7)).toBe(' a ');
  }, 60_000);

  it('lineNeedsChange === (refNormalizeNonceSection(line) !== line) and normalizeNonceLine pushes refNormalizeNonceSection(line) for every corpus line (incl. both over-cap nonce lines and the strip-only boundary lines, which must be compacted)', async () => {
    const { lineNeedsChange, normalizeNonceLine, textWriter } = await import('../../utils/chunking.js');
    for (const l of corpusLines()) {
      const ref = refNormalizeNonceSection(l);
      expect(lineNeedsChange(l, 0, l.length), JSON.stringify(l.slice(0, 40))).toBe(ref !== l);
      // Embedded in a larger string, by offsets.
      const host = 'pre\n' + l + '\npost';
      expect(lineNeedsChange(host, 4, 4 + l.length)).toBe(ref !== l);
      const w = textWriter();
      const n = normalizeNonceLine(w, host, 4, 4 + l.length);
      const got = w.finish();
      expect(got === ref, JSON.stringify(l.slice(0, 40))).toBe(true);
      expect(n).toBe(ref.length);
    }
    const b1 = '|' + '-'.repeat(65534) + '|' + '\r';
    const b2 = '|' + '-'.repeat(65534) + '|' + '\r\r';
    for (const b of [b1, b2]) {
      const w = textWriter();
      normalizeNonceLine(w, b, 0, b.length);
      expect(w.finish()).toBe('|---|');
      expect(refNormalizeNonceSection(b)).toBe('|---|');
    }
  }, 60_000);

  it('nonceSectionNeedsChange(t) === (refNormalizeNonceSection(t) !== t) on every corpus entry and every ref section', async () => {
    const { nonceSectionNeedsChange } = await import('../../utils/chunking.js');
    for (const e of CORPUS) {
      expect(nonceSectionNeedsChange(e.md), e.name).toBe(refNormalizeNonceSection(e.md) !== e.md);
      for (const s of refParseSections(e.md, true, false)) expect(nonceSectionNeedsChange(s.text)).toBe(refNormalizeNonceSection(s.text) !== s.text);
    }
  }, 60_000);

  it('findBlockSpans offsets give the refFindBlocks blocks; chunkSections with a sourceText that differs by one char or in length gives the join output; null-nonce whitespace sections give the ref output', async () => {
    const { findBlockSpans } = await import('../../utils/chunking.js');
    for (const e of CORPUS) {
      const ref = refFindBlocks(e.md, N);
      const spans = findBlockSpans(e.md, N);
      expect(spans.map((b) => ({ start: b.start, end: b.end, regionId: e.md.slice(b.regionAt, b.regionAt + 64),
        inner: (b.innerStart < b.innerEnd ? e.md.slice(b.innerStart, b.innerEnd) : '') })), e.name)
        .toStrictEqual(ref.map((b) => ({ start: b.start, end: b.end, regionId: b.regionId, inner: b.inner.join('\n') })));
    }
    for (const e of CORPUS) {
      for (const nonce of NONCES) {
        const n = nonce !== null;
        const secs = refParseSections(e.md, n, n);
        const want = sha(new DocumentChunker().chunkSections(refParseSections(e.md, n, n), { blockNonce: nonce }));
        const joined = secs.map((s) => s.text).join('\n');
        const variants = [joined, joined + 'x', joined.length > 0 ? 'Z' + joined.slice(1) : 'Z', joined.slice(0, -1)];
        for (const sourceText of variants) {
          expect(sha(new DocumentChunker().chunkSections(secs, { blockNonce: nonce, sourceText })), `${e.name}|${nk(nonce)}`).toBe(want);
        }
      }
    }
  }, 60_000);
});

describe('#426 identity: sentinel edge cases (findBlocks / findBlockSpans vs refFindBlocks)', () => {
  it('grammar pin: the live BLOCK_OPEN_RE / BLOCK_CLOSE_RE (recovery/types.ts) equal the frozen copies findBlockSpans mirrors', async () => {
    // findBlockSpans checks sentinels without these regexes. A grammar change in types.ts must fail here and be
    // mirrored in chunking.ts findBlockSpans (and its RECOVERY_VERSION rule) before this pin is updated.
    const { BLOCK_OPEN_RE, BLOCK_CLOSE_RE } = await import('../recovery/types.js');
    expect([BLOCK_OPEN_RE.source, BLOCK_OPEN_RE.flags]).toStrictEqual([REF_BLOCK_OPEN_RE.source, REF_BLOCK_OPEN_RE.flags]);
    expect([BLOCK_CLOSE_RE.source, BLOCK_CLOSE_RE.flags]).toStrictEqual([REF_BLOCK_CLOSE_RE.source, REF_BLOCK_CLOSE_RE.flags]);
  });
  it('exact sentinel forms: case, length, trailing \\r/space, other nonce, non-hex nonce, open at EOF, close first', async () => {
    const { findBlockSpans } = await import('../../utils/chunking.js');
    const rid = 'a'.repeat(64);
    const cases = [
      `${open(1)}\nx\n${close()}`,
      `<!-- dm:block ${N} ${'A'.repeat(64)} -->\nx\n${close()}\n`,
      `<!-- dm:block ${N} ${'a'.repeat(63)} -->\nx\n${close()}\n`,
      `<!-- dm:block ${N} ${rid} -->\r\nx\n${close()}\n`,
      `<!-- dm:block ${N} ${rid} --> \nx\n${close()}\n`,
      `${open(1)}\nx\n${close()}\r\n`,
      `${open(1)}\nx\n${close()} \n${close()}\n`,
      `${open(1)}\n${open(2, 'fedcba9876543210')}\nx\n${close('fedcba9876543210')}\n${close()}\n`,
      `${close()}\n${open(1)}\n${close()}\n`,
      `${open(1)}`,
      `${open(1)}\n`,
      `x\n${open(1)}\n\n${close()}\n${open(2)}\n${close()}`,
      `<!-- dm:block ${N}  ${rid} -->\nx\n${close()}\n`,
      `<!-- dm:block ${N.toUpperCase()} ${rid} -->\nx\n<!-- /dm:block ${N.toUpperCase()} -->\n`,
    ];
    for (const md of cases) {
      for (const nonce of [N, N.toUpperCase(), 'xyz', 'fedcba9876543210', '']) {
        const ref = refFindBlocks(md, nonce);
        expect(findBlocks(md, nonce), JSON.stringify([md.slice(0, 60), nonce])).toStrictEqual(ref);
        expect(findBlockSpans(md, nonce).map((b) => [b.start, b.end, md.slice(b.regionAt, b.regionAt + 64)])).toStrictEqual(ref.map((b) => [b.start, b.end, b.regionId]));
      }
    }
  });
});

// ============================================================================================================
// Phase 3 seams (MarkdownExtractor): heading helper, heading cap, bind-time section paths.
// ============================================================================================================

const H1_REF = /^#\s+(.+)$/;
const H2_REF = /^##\s+(.+)$/;
/** Number of H1/H2 header lines as the frozen 95d6bc1 regexes see them (small inputs only). */
const refHeadingCount = (md: string): number => md.split('\n').filter((l) => H1_REF.test(l) || H2_REF.test(l)).length;
const MiB = 1024 * 1024;

describe('#426 Phase 3: heading helper (CWE-1333), heading cap and section paths', () => {
  it('isHeadingWs matches /\\s/ and isDotTerminator matches !/^.$/ over all 65 536 code units', async () => {
    const { isHeadingWs, isDotTerminator } = await import('./MarkdownExtractor.js');
    for (let c = 0; c < 65536; c++) {
      const ch = String.fromCharCode(c);
      expect(isHeadingWs(c), `ws ${c}`).toBe(/\s/.test(ch));
      expect(isDotTerminator(c), `dot ${c}`).toBe(!/^.$/.test(ch));
    }
  }, 60_000);

  it('headingCapture(line, k) equals the H1/H2 regex capture for every code unit in eight line shapes', async () => {
    const { headingCapture } = await import('./MarkdownExtractor.js');
    for (let c = 0; c < 65536; c++) {
      const ch = String.fromCharCode(c);
      for (const line of ['#' + ch + 'x', '# ' + ch, '#' + ch, '# x' + ch, '#' + ch + ch + 'x', '## ' + ch + 'y', '##' + ch + 'y', '#' + ch + '\r' + ch]) {
        expect(headingCapture(line, 1), JSON.stringify(line)).toBe(H1_REF.exec(line)?.[1] ?? null);
        expect(headingCapture(line, 2), JSON.stringify(line)).toBe(H2_REF.exec(line)?.[1] ?? null);
      }
    }
  }, 60_000);

  it('countSectionHeadings equals the frozen regex header-line count over the corpus; every corpus entry is under the cap', async () => {
    const { countSectionHeadings, headingCap } = await import('./MarkdownExtractor.js');
    for (const e of CORPUS) {
      expect(countSectionHeadings(e.md), e.name).toBe(refHeadingCount(e.md));
      expect(countSectionHeadings(e.md) <= headingCap(e.md.length), e.name).toBe(true);
    }
    expect(headingCap(0)).toBe(4096);
    // max(4096, floor(len / 256)): the plan's /128 divisor moved to /256 by its first stop rule (k-longpath two-byte).
    expect(headingCap(20 * MiB)).toBe(81_920);
    expect(headingCap(20 * MiB + 255)).toBe(81_920);
    expect(headingCap(20 * MiB + 256)).toBe(81_921);
    expect(headingCap(1_048_575)).toBe(4096);
  }, 60_000);

  it('A2 guard: every heap fixture at 20 MiB (both widths where it has two) is under the heading cap, so no digest moves', async () => {
    const { countSectionHeadings, headingCap } = await import('./MarkdownExtractor.js');
    const kinds: Array<[HeapKind, boolean]> = [...HEAP_KINDS.map((k): [HeapKind, boolean] => [k, false]),
      ['il', true], ['jl', true], ['k-longpath', true], ['k-longH2', true]];
    for (const [k, two] of kinds) {
      let md = heapFixture(k, 20 * MiB, { twoByte: two, param: 3500 });
      if (md.includes('\r\n')) md = md.replace(/\r\n/g, '\n');
      expect(countSectionHeadings(md) <= headingCap(md.length), `${k}${two ? ' two' : ''}`).toBe(true);
    }
    const over = heapFixture('k', 20 * MiB, { overCap: true });
    expect(countSectionHeadings(over)).toBe(headingCap(over.length) + 1);
  }, 60_000);

  it('sectionPath: a 500-char H1 + 500-char H2 path is sliced to 1000; H1 only, H2 before H1, H1 trimmed to "" and "# x" then "##  " give the ref paths', () => {
    const parse = (extractor as unknown as { parseSections: (md: string, t: boolean, n: boolean) => Array<Record<string, unknown>> }).parseSections.bind(extractor);
    const cases = ['path-long-h1-h2', 'path-two-byte-h1', 'path-h2-before-h1', 'path-h1-trims-empty', 'path-h2-trims-empty'];
    for (const name of cases) {
      const md = CORPUS.find((e) => e.name === name)!.md;
      expect(parse(md, false, false).map((s) => sectionPath(s as never)), name).toStrictEqual(refParseSections(md).map((s) => s.path));
    }
    const long = parse(CORPUS.find((e) => e.name === 'path-long-h1-h2')!.md, false, false);
    expect(sectionPath(long[long.length - 1] as never)).toHaveLength(1000);
  });

  it('timing (CWE-1333): parseSections, processUpload and reindexFromMarkdown on 4 MiB "#"+spaces+terminator lines each finish in < 1 s', async () => {
    const parse = (extractor as unknown as { parseSections: (md: string, t: boolean, n: boolean) => unknown[] }).parseSections.bind(extractor);
    const spaces = ' '.repeat(4 * MiB);
    for (const md of ['#' + spaces + '\r', '#' + spaces + ' ', '##' + spaces + '\r']) {
      const t0 = performance.now();
      parse(md, true, true);
      expect(performance.now() - t0).toBeLessThan(1000);
    }
    for (const md of ['#' + spaces + '\rx', '#' + spaces + ' x']) {
      const e: Entry = { name: 'redos-upload', md };
      const t0 = performance.now();
      const { id } = await uploadDigest(e, null);
      expect(performance.now() - t0).toBeLessThan(1000);
      dropDocument(id);
    }
    const { id } = await uploadDigest({ name: 'redos-reindex', md: 'x\n' }, null);
    const t0 = performance.now();
    await extractor.reindexFromMarkdown(id, '#' + spaces + '\r\n', { blockNonce: null });
    expect(performance.now() - t0).toBeLessThan(1000);
    dropDocument(id);
  }, 60_000);

  it('heading cap: fixture k at the cap (nonce and null) is accepted; one heading over is refused with exactly HEADING_CAP_ERROR, no documents row, the working copy removed', async () => {
    const { HEADING_CAP_ERROR } = await import('./MarkdownExtractor.js');
    expect(HEADING_CAP_ERROR).toBe('Markdown has too many headings to index');
    for (const nonce of NONCES) {
      const at = heapFixture('k', 1 * MiB);
      const { id } = await uploadDigest({ name: 'k-at-cap', md: at }, nonce);
      dropDocument(id);
      const over = heapFixture('k', 1 * MiB, { overCap: true });
      const i = ++uploadSeq;
      const file = path.join(dir, `idt-${i}.md`);
      fs.writeFileSync(file, over);
      await expect(extractor.processUpload('global', null, `idt-${i}`, file, 'idt.md', Buffer.byteLength(over), docId(i),
        nonce === null ? undefined : { blockNonce: nonce })).rejects.toThrow(HEADING_CAP_ERROR);
      expect(db.getDatabase().prepare('SELECT COUNT(*) AS n FROM documents WHERE id = ?').get(docId(i))).toEqual({ n: 0 });
      expect(fs.existsSync(file)).toBe(false);
    }
  }, 60_000);

  it('heading cap: a file over both the text-size cap and the heading cap still answers 413 (PayloadTooLargeError first)', async () => {
    const { PayloadTooLargeError } = await import('../../../shared/errors.js');
    const small = new MarkdownExtractor(db, { maxFileSizeMB: 10, maxExtractedTextMB: 1 });
    const md = heapFixture('k', 2 * MiB, { overCap: true });
    const file = path.join(dir, 'over-both.md');
    fs.writeFileSync(file, md);
    const err = await small.processUpload('campaign', null, null, file, 'o.md', Buffer.byteLength(md)).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(PayloadTooLargeError);
    expect(fs.existsSync(file)).toBe(false);
  }, 60_000);

  it('heading cap: reindexFromMarkdown over the cap throws HEADING_CAP_ERROR before any write (rows and status unchanged); rebuildDocument ends the row error with the fixed text', async () => {
    const { HEADING_CAP_ERROR } = await import('./MarkdownExtractor.js');
    const { rebuildDocument } = await import('../sourcebooks/rebuild.js');
    const { id } = await uploadDigest({ name: 'reindex-cap', md: '# [EXAMPLE] A\nx\n## B\ny\n' }, null);
    const d = db.getDatabase();
    const snapshot = (): unknown => [d.prepare('SELECT status, page_count, error_message FROM documents WHERE id = ?').get(id),
      d.prepare('SELECT content, section_path FROM parent_sections WHERE document_id = ? ORDER BY page_start').all(id),
      d.prepare('SELECT content, chunk_index FROM text_chunks WHERE document_id = ? ORDER BY chunk_index').all(id)];
    const before = snapshot();
    const over = heapFixture('k', 1 * MiB, { overCap: true });
    await expect(extractor.reindexFromMarkdown(id, over, { blockNonce: null })).rejects.toThrow(HEADING_CAP_ERROR);
    expect(snapshot()).toStrictEqual(before);

    d.prepare("UPDATE documents SET source_name = 'idt-rebuild', status = 'ready' WHERE id = ?").run(id);
    const mdPath = path.join(dir, 'rebuild-over.md');
    fs.writeFileSync(mdPath, over);
    const dirs = { cacheDir: path.join(dir, 'c'), stagingDir: path.join(dir, 's'), expansionsDir: path.join(dir, 'e'), pdfDir: path.join(dir, 'p') };
    const vectorService = { removeVectorsByDocumentId: async () => {}, vectorizeDocument: async () => {} };
    const result = await rebuildDocument({ db, dirs, markdownExtractor: extractor, vectorService: vectorService as never, log: () => {} },
      id, mdPath, { writeStaging: false, nonce: null });
    expect(result).toBe('error');
    expect(d.prepare('SELECT status, error_message FROM documents WHERE id = ?').get(id)).toEqual({ status: 'error', error_message: HEADING_CAP_ERROR });
    dropDocument(id);
  }, 60_000);

  it('HEADING_CAP_ERROR is in the server SAFE_MESSAGES list', () => {
    const server = fs.readFileSync(path.resolve('src/main/server.ts'), 'utf8');
    const block = server.slice(server.indexOf('const SAFE_MESSAGES = new Set(['), server.indexOf(']);', server.indexOf('const SAFE_MESSAGES')));
    expect(block).toContain('HEADING_CAP_ERROR');
  });
});

// ============================================================================================================
// Phase 4 seam: CRLF stripped on the read Buffer before the fatal decode.
// ============================================================================================================

describe('#426 Phase 4: CRLF on the read Buffer', () => {
  it('stripCrBeforeLf + fatal decode equals decode + replace(/\\r\\n/g, "\\n") (CRLF, BOM, multi-byte before CRLF, "\\r\\r\\n", lone "\\r", no CRLF)', async () => {
    const { stripCrBeforeLf } = await import('./MarkdownExtractor.js');
    const texts = ['a\r\nb\r\n', '﻿# T\r\nx\r\n', '＃\r\n＃\r\n', 'x\r\r\ny\r\r\n', 'a\rb\nc\r', 'plain\n', '', '\r\n', '\r\n\r\n',
      ...CORPUS.filter((e) => e.md.includes('\r')).map((e) => e.md)];
    for (const t of texts) {
      const buf = Buffer.from(t, 'utf8');
      // Expected: the 95d6bc1 read path (fatal decode, which drops a BOM, then the one-pass replace).
      const want = new TextDecoder('utf-8', { fatal: true }).decode(Buffer.from(buf)).replace(/\r\n/g, '\n');
      const got = new TextDecoder('utf-8', { fatal: true }).decode(stripCrBeforeLf(buf));
      expect(got === want, JSON.stringify(t.slice(0, 30))).toBe(true);
    }
    const noCrlf = Buffer.from('a\rb\n');
    expect(stripCrBeforeLf(noCrlf)).toBe(noCrlf);
  });

  it('invalid UTF-8 with CRLF (a 0x0D inside a multi-byte sequence) is still refused with the fixed text', async () => {
    for (const bytes of [[0x23, 0x20, 0xe2, 0x0d, 0x0a, 0x82, 0x0a], [0xff, 0x0d, 0x0a], [0x61, 0x0d, 0x0a, 0xc3]]) {
      const file = path.join(dir, 'bad.md');
      fs.writeFileSync(file, Buffer.from(bytes));
      await expect(extractor.processUpload('campaign', null, null, file, 'bad.md', bytes.length)).rejects.toThrow('File must be valid UTF-8 encoded text');
    }
  });

  it('a CRLF upload with a multi-byte char before every CRLF stores the same rows as its LF form', async () => {
    const lf = '# ＴＩＴＬＥ\n| a  | b ＃ |\n| ---- | ---- |\n＃\n## Page 2\n＃ tail\n';
    const crlf = lf.replace(/\n/g, '\r\n');
    const rows = async (md: string, nonce: string | null): Promise<string> => {
      const i = ++uploadSeq;
      const file = path.join(dir, `idt-${i}.md`);
      fs.writeFileSync(file, md);
      const { chunks } = await extractor.processUpload('global', null, `idt-${i}`, file, 'idt.md', Buffer.byteLength(md), docId(i),
        nonce === null ? undefined : { blockNonce: nonce });
      const text = canon(project(docId(i), chunks.map(omitId))).split(docId(i)).join('ID');
      dropDocument(docId(i));
      return text;
    };
    for (const nonce of NONCES) expect(await rows(crlf, nonce)).toBe(await rows(lf, nonce));
  });
});

describe('#426 Phase 4: markdownFileHash without the replaced copy', () => {
  it('markdownFileHash(md) equals sha256(md.replace(/\\r\\n/g, "\\n")) on every corpus entry and on CRLF / "\\r\\r\\n" / surrogate cases', async () => {
    const { markdownFileHash } = await import('./MarkdownExtractor.js');
    const extra = ['', '\r\n', '\r\r\n', 'a\r\n\r\nb', '😀\r\n😀', 'x\r', '\r\n\r\n\r\n'];
    for (const md of [...CORPUS.map((e) => e.md), ...extra]) {
      expect(markdownFileHash(md)).toBe(crypto.createHash('sha256').update(md.replace(/\r\n/g, '\n')).digest('hex'));
    }
  }, 60_000);
});
