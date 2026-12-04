// Tests for #273 (plan .omc/02_plans/issue-273.md P4, appendix §C).
// Expected values come from the plan, not from the code. Fixtures are synthetic: no RTG text.
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'fs';
import path from 'path';
import { DocumentChunker, RECOVERED_BLOCK_MAX_CHARS, type RawChunk, type Section } from './chunking.js';
import { MarkdownExtractor } from '../services/markdown/MarkdownExtractor.js';
import { DatabaseService } from '../services/database/sqlite.js';

const NONCE = '0123456789abcdef';
const OTHER_NONCE = 'fedcba9876543210';
const RID = 'ab'.repeat(32);
const RID2 = 'cd'.repeat(32);
const LABEL = '[Recovered table, PDF p.3, high confidence]';

function block(lines: string[], nonce = NONCE, regionId = RID): string {
  return [`<!-- dm:block ${nonce} ${regionId} -->`, ...lines, `<!-- /dm:block ${nonce} -->`].join('\n');
}

/** The pre-#273 window (chunking.ts:62-112 at 1e9d74f), the reference for byte identity. */
function legacyWindow(sections: Section[], chunkSize = 1024, chunkOverlap = 150): RawChunk[] {
  const normalizedTexts = sections.map(s => s.text.replace(/[ \t]{2,}/g, ' '));
  const fullText = normalizedTexts.join('\n');
  if (fullText.trim().length === 0) return [];
  const sectionOffsets: Array<{ start: number; end: number; section: number }> = [];
  let offset = 0;
  for (let i = 0; i < sections.length; i++) {
    const len = normalizedTexts[i].length;
    sectionOffsets.push({ start: offset, end: offset + len, section: sections[i].index });
    offset += len + 1;
  }
  const chunks: RawChunk[] = [];
  let chunkStart = 0;
  while (chunkStart < fullText.length) {
    const chunkEnd = Math.min(chunkStart + chunkSize, fullText.length);
    const content = fullText.slice(chunkStart, chunkEnd);
    let sectionStart = sections[0]?.index ?? 1;
    let sectionEnd = sections[0]?.index ?? 1;
    for (const so of sectionOffsets) {
      if (chunkStart >= so.start && chunkStart < so.end) sectionStart = so.section;
      if (chunkEnd > so.start && chunkEnd <= so.end) sectionEnd = so.section;
      if (chunkEnd > so.start) sectionEnd = so.section;
    }
    chunks.push({ content, section_start: sectionStart, section_end: sectionEnd, token_count: Math.ceil(content.length / 4) });
    const advance = chunkSize - chunkOverlap;
    chunkStart += advance;
    if (advance <= 0) break;
  }
  return chunks;
}

const chunker = new DocumentChunker();
const one = (text: string): Section[] => [{ index: 1, text }];

describe('chunking of recovered blocks (#273 P4)', () => {
  it("compacts separator rows inside recovered blocks only: '|----------|-----|' in a block becomes '|---|---|'", () => {
    const md = ['## Page 3', 'Intro text.', block([LABEL, '| Name | Cost |', '|----------|-----|', '| Alpha | 10 |'])].join('\n');
    const chunks = chunker.chunkSections(one(md), { blockNonce: NONCE });
    const blockChunk = chunks.find(c => c.region_ids)!;
    expect(blockChunk.content).toContain('|---|---|');
    expect(blockChunk.content).not.toContain('|----------|-----|');
  });

  it("#334: a Docling table outside any block is compacted and chunked on its own ('|----------|-----|' -> '|---|---|', no region_ids)", () => {
    const md = ['## Page 3', '| Name | Cost |', '|----------|-----|', '| Alpha | 10 |', block([LABEL, 'x'])].join('\n');
    const chunks = chunker.chunkSections(one(md), { blockNonce: NONCE });
    const table = chunks.filter(c => c.content === '| Name | Cost |\n|---|---|\n| Alpha | 10 |');
    expect(table).toHaveLength(1);
    expect(table[0].region_ids).toBeUndefined();
    expect(chunks.some(c => c.content.includes('|----------|-----|'))).toBe(false);
  });

  it('keeps a recovered block of 1200 chars or less in one chunk', () => {
    const rows = Array.from({ length: 40 }, (_, i) => `| row${String(i).padStart(2, '0')} | v${i} |`);
    const inner = [LABEL, '| K | V |', '|---|---|', ...rows];
    expect(inner.join('\n').length).toBeLessThanOrEqual(RECOVERED_BLOCK_MAX_CHARS);
    expect(inner.join('\n').length).toBeGreaterThan(500);
    const chunks = chunker.chunkSections(one(['## Page 4', block(inner)].join('\n')), { blockNonce: NONCE });
    const blockChunks = chunks.filter(c => c.region_ids);
    expect(blockChunks).toHaveLength(1);
    expect(blockChunks[0].content).toBe(inner.join('\n'));
  });

  it('splits a 3000-char recovered block on row boundaries and repeats the label and header row on each chunk', () => {
    const rows = Array.from({ length: 60 }, (_, i) => `| item-${String(i).padStart(3, '0')} | ${'q'.repeat(30)} | ${i} |`);
    const header = ['| Item | Notes | N |', '|---|---|---|'];
    const inner = [LABEL, ...header, ...rows];
    expect(inner.join('\n').length).toBeGreaterThanOrEqual(3000);
    const chunks = chunker.chunkSections(one(['## Page 5', block(inner)].join('\n')), { blockNonce: NONCE });
    const parts = chunks.filter(c => c.region_ids);
    expect(parts.length).toBeGreaterThanOrEqual(3);
    const seen: string[] = [];
    for (const part of parts) {
      expect(part.content.length).toBeLessThanOrEqual(RECOVERED_BLOCK_MAX_CHARS);
      const lines = part.content.split('\n');
      expect(lines.slice(0, 3)).toEqual([LABEL, ...header]);
      for (const line of lines.slice(3)) {
        expect(rows).toContain(line); // never a cut row
        seen.push(line);
      }
    }
    expect(seen).toEqual(rows); // every row once, in order
  });

  it('sets pdf_page_start/pdf_page_end from the ## Page markers a chunk covers (text across pages 7-8 -> 7, 8)', () => {
    const md = ['## Page 7', 'a'.repeat(300), '## Page 8', 'b'.repeat(300)].join('\n');
    const chunks = chunker.chunkSections(one(md), { blockNonce: NONCE });
    expect(chunks).toHaveLength(1);
    expect(chunks[0].pdf_page_start).toBe(7);
    expect(chunks[0].pdf_page_end).toBe(8);
    const withBlock = ['## Page 7', 'a'.repeat(50), '## Page 9', block([LABEL, '| a | b |'])].join('\n');
    const b = chunker.chunkSections(one(withBlock), { blockNonce: NONCE }).find(c => c.region_ids)!;
    expect([b.pdf_page_start, b.pdf_page_end]).toEqual([9, 9]);
  });

  it('detects blocks by sentinel with the matching nonce only: a visible [Recovered table ...] label without sentinels is plain text', () => {
    const md = ['## Page 2', LABEL, '| a | b |', '|----------|-----|', '| 1 | 2 |'].join('\n');
    const chunks = chunker.chunkSections(one(md), { blockNonce: NONCE });
    expect(chunks.every(c => c.region_ids === undefined)).toBe(true);
    expect(chunks[0].content).toContain(LABEL);
    // #334: the label is the caption of a native (T1) table chunk, whose separator row is compacted.
    expect(chunks.some(c => c.content.includes(LABEL) && c.content.includes('|---|---|'))).toBe(true);
    expect(chunks.some(c => c.content.includes('|----------|-----|'))).toBe(false);
  });

  it('ignores sentinels whose nonce differs from blockNonce, and recognises none when blockNonce is null', () => {
    const foreign = ['## Page 2', block([LABEL, '| a | b |'], OTHER_NONCE)].join('\n');
    const a = chunker.chunkSections(one(foreign), { blockNonce: NONCE });
    expect(a.every(c => c.region_ids === undefined)).toBe(true);
    expect(a[0].content).toContain(`dm:block ${OTHER_NONCE}`);
    const own = ['## Page 2', block([LABEL, '| a | b |'])].join('\n');
    const b = chunker.chunkSections(one(own), { blockNonce: null });
    expect(b.every(c => c.region_ids === undefined)).toBe(true);
    expect(b).toEqual(legacyWindow(one(own)));
  });

  it('strips the dm:block sentinels from chunk content (0 chunks contain "dm:block")', () => {
    const md = ['## Page 1', 'lead', block([LABEL, '| a | b |']), 'middle', block([LABEL, '| c | d |'], NONCE, RID2), 'tail'].join('\n');
    const chunks = chunker.chunkSections(one(md), { blockNonce: NONCE });
    expect(chunks.filter(c => c.content.includes('dm:block'))).toHaveLength(0);
    expect(chunks.filter(c => c.region_ids)).toHaveLength(2);
  });

  it('produces byte-identical chunks to the pre-#273 window for input with no blocks', () => {
    const sections: Section[] = [
      { index: 1, text: '# Title\n' + 'Lorem   ipsum '.repeat(120) },
      { index: 2, text: '## Page 3\n| a  | b |\n|------|-----|\n' + 'x'.repeat(2000) },
      { index: 3, text: 'tail' },
    ];
    const expected = legacyWindow(sections);
    expect(chunker.chunkSections(sections)).toEqual(expected);
    expect(chunker.chunkSections(sections, { blockNonce: null })).toEqual(expected);
    // #334: a nonce book's tables and separators are re-chunked, so the nonce comparison uses input without `|` lines
    // or `\r`.
    const plainSections: Section[] = [sections[0], { index: 2, text: '## Page 3\n' + 'x'.repeat(2000) }, sections[2]];
    const withNonce = chunker.chunkSections(plainSections, { blockNonce: NONCE });
    expect(withNonce.map(c => [c.content, c.section_start, c.section_end, c.token_count]))
      .toEqual(legacyWindow(plainSections).map(c => [c.content, c.section_start, c.section_end, c.token_count]));
    const small = new DocumentChunker({ chunkSize: 100, chunkOverlap: 20 });
    expect(small.chunkSections(sections, { blockNonce: null })).toEqual(legacyWindow(sections, 100, 20));
  });

  it('emits pdf_page_start/pdf_page_end only when blockNonce !== null: legacy md with ## Page markers and blockNonce null -> pdf_page_* undefined on every chunk', () => {
    const md = ['## Page 1', 'a'.repeat(900), '## Page 2', 'b'.repeat(900)].join('\n');
    const chunks = chunker.chunkSections(one(md), { blockNonce: null });
    expect(chunks.length).toBeGreaterThan(1);
    for (const c of chunks) {
      expect(c.pdf_page_start).toBeUndefined();
      expect(c.pdf_page_end).toBeUndefined();
    }
  });

  it('sets region_ids = [regionId] on every chunk of a recovered block (a split block -> each part carries the same id) and no region_ids on plain chunks', () => {
    const rows = Array.from({ length: 80 }, (_, i) => `line ${i} ${'w'.repeat(40)}`);
    const md = ['## Page 6', 'plain before', block(['[Recovered lines, PDF p.6, low confidence]', ...rows]), 'plain after'].join('\n');
    const chunks = chunker.chunkSections(one(md), { blockNonce: NONCE });
    const parts = chunks.filter(c => c.region_ids);
    expect(parts.length).toBeGreaterThan(1);
    for (const p of parts) expect(p.region_ids).toEqual([RID]);
    const plain = chunks.filter(c => !c.region_ids);
    expect(plain.map(c => c.content.trim())).toEqual(['## Page 6\nplain before', 'plain after']);
  });

  describe('persistence', () => {
    let dir: string;
    let db: DatabaseService;
    let extractor: MarkdownExtractor;
    beforeEach(() => {
      dir = fs.mkdtempSync(path.join(process.env.DATA_DIR!, 'chunking-recovered-'));
      db = new DatabaseService(path.join(dir, 'test.sqlite'));
      extractor = new MarkdownExtractor(db);
    });
    afterEach(() => {
      db.close();
      fs.rmSync(dir, { recursive: true, force: true });
    });
    const count = (sql: string, ...args: unknown[]): number =>
      (db.getDatabase().prepare(sql).get(...args) as { n: number }).n;

    it('processUpload and reindexFromMarkdown persist one chunk_regions row per block chunk, and deleting the document cascades them to 0', async () => {
      const rows = Array.from({ length: 60 }, (_, i) => `| r${i} | ${'z'.repeat(30)} |`);
      const md = ['## Page 3', 'intro', block([LABEL, '| A | B |', '|---|---|', ...rows]), '## Page 4',
        block([LABEL, '| c | d |'], NONCE, RID2)].join('\n');
      const file = path.join(dir, 'up.md');
      fs.writeFileSync(file, md);
      const { document, chunks } = await extractor.processUpload('global', null, 'synthetic-book', file, 'up.md',
        Buffer.byteLength(md), undefined, { blockNonce: NONCE });
      const blockChunks = chunks.filter(c => c.region_ids);
      expect(blockChunks.length).toBeGreaterThan(2);
      expect(count('SELECT COUNT(*) AS n FROM chunk_regions WHERE document_id = ?', document.id)).toBe(blockChunks.length);
      expect(count('SELECT COUNT(*) AS n FROM chunk_regions WHERE region_id = ?', RID2)).toBe(1);
      const pageRow = db.getDatabase().prepare(
        'SELECT pdf_page_start AS s, pdf_page_end AS e FROM text_chunks WHERE id = ?'
      ).get(blockChunks[blockChunks.length - 1].id) as { s: number; e: number };
      expect(pageRow).toEqual({ s: 4, e: 4 });
      const parentPages = db.getDatabase().prepare(
        "SELECT pdf_page_start AS s FROM parent_sections WHERE document_id = ? AND section_header = 'Page 4'"
      ).get(document.id) as { s: number };
      expect(parentPages.s).toBe(4);

      const again = await extractor.reindexFromMarkdown(document.id, md, { blockNonce: NONCE });
      expect(count('SELECT COUNT(*) AS n FROM chunk_regions WHERE document_id = ?', document.id))
        .toBe(again.filter(c => c.region_ids).length);
      expect(count('SELECT COUNT(*) AS n FROM chunk_regions cr JOIN text_chunks tc ON tc.id = cr.chunk_id WHERE cr.document_id = ?',
        document.id)).toBe(again.filter(c => c.region_ids).length);

      db.getDatabase().prepare('DELETE FROM documents WHERE id = ?').run(document.id);
      expect(count('SELECT COUNT(*) AS n FROM chunk_regions')).toBe(0);
    });

    it('a markdown upload with blockNonce null stores no chunk_regions and no pdf_page_*', async () => {
      const md = ['## Page 3', 'intro', block([LABEL, '| a | b |'])].join('\n');
      const file = path.join(dir, 'plain.md');
      fs.writeFileSync(file, md);
      const { document } = await extractor.processUpload('global', null, 'synthetic-md', file, 'plain.md',
        Buffer.byteLength(md), undefined, { blockNonce: null });
      expect(count('SELECT COUNT(*) AS n FROM chunk_regions WHERE document_id = ?', document.id)).toBe(0);
      expect(count('SELECT COUNT(*) AS n FROM text_chunks WHERE document_id = ? AND pdf_page_start IS NOT NULL', document.id)).toBe(0);
      expect(count('SELECT COUNT(*) AS n FROM parent_sections WHERE document_id = ? AND pdf_page_start IS NOT NULL', document.id)).toBe(0);
    });

    it('markdownText is used instead of reading filePath, and filePath is left in place', async () => {
      const file = path.join(dir, 'caller-owned.md.tmp');
      fs.writeFileSync(file, 'not what gets indexed');
      const md = '## Page 1\ncaller text';
      const { chunks } = await extractor.processUpload('global', null, 'synthetic-swap', file, 'caller-owned.md',
        Buffer.byteLength(md), undefined, { blockNonce: NONCE, markdownText: md });
      expect(chunks.map(c => c.content).join('')).toContain('caller text');
      expect(fs.existsSync(file)).toBe(true);
    });
  });
});

describe('processUpload leaveStatus (#273 P4, Critic iteration 5 B-1)', () => {
  let dir: string;
  let db: DatabaseService;
  let extractor: MarkdownExtractor;
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(process.env.DATA_DIR!, 'leave-status-'));
    db = new DatabaseService(path.join(dir, 'test.sqlite'));
    extractor = new MarkdownExtractor(db);
  });
  afterEach(() => {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const md = '# One\ntext a\n## Two\ntext b\n## Three\ntext c';

  it("processUpload(..., { leaveStatus: true }) leaves the row status 'chunking' and sets page_count to the section count", async () => {
    const file = path.join(dir, 'a.md');
    fs.writeFileSync(file, md);
    const { document } = await extractor.processUpload('global', null, 'synthetic-a', file, 'a.md', Buffer.byteLength(md),
      undefined, { blockNonce: null, leaveStatus: true });
    const row = db.getDatabase().prepare('SELECT status, page_count FROM documents WHERE id = ?').get(document.id) as
      { status: string; page_count: number };
    expect(row).toEqual({ status: 'chunking', page_count: 3 });
    expect(document.status).toBe('chunking');
  });

  it("processUpload without leaveStatus still sets status 'ready' (default unchanged)", async () => {
    const file = path.join(dir, 'b.md');
    fs.writeFileSync(file, md);
    const { document } = await extractor.processUpload('global', null, 'synthetic-b', file, 'b.md', Buffer.byteLength(md));
    const row = db.getDatabase().prepare('SELECT status, page_count FROM documents WHERE id = ?').get(document.id) as
      { status: string; page_count: number };
    expect(row).toEqual({ status: 'ready', page_count: 3 });
    expect(fs.existsSync(file)).toBe(false);
  });
});
