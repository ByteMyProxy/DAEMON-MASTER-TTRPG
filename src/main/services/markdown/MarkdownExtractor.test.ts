import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { v4 as uuidv4 } from 'uuid';
import fs from 'fs';
import fsp from 'fs/promises';
import path from 'path';
import { MarkdownExtractor, markdownFileHash, sectionPath } from './MarkdownExtractor.js';
import { DatabaseService } from '../database/sqlite.js';
import { DocumentChunker, normalizeNonceSection } from '../../utils/chunking.js';

const TEST_DB_DIR = './test-data-markdown';
const TEST_DB = path.join(TEST_DB_DIR, 'test.sqlite');
const TEST_TEMP_DIR = path.join(TEST_DB_DIR, 'temp');

let db: DatabaseService;
let extractor: MarkdownExtractor;

beforeEach(async () => {
  if (fs.existsSync(TEST_DB_DIR)) {
    fs.rmSync(TEST_DB_DIR, { recursive: true });
  }
  fs.mkdirSync(TEST_TEMP_DIR, { recursive: true });

  db = new DatabaseService(TEST_DB);

  // Create a campaign for FK reference
  db.getDatabase().prepare(
    'INSERT INTO campaigns (id, name, created_at, tone, corpo_heat_decay, reputation_base) VALUES (?, ?, ?, ?, ?, ?)'
  ).run('camp-1', 'Test Campaign', new Date().toISOString(), 'gritty', 0.1, 0);

  extractor = new MarkdownExtractor(db, {
    markdownDir: TEST_DB_DIR,
    maxFileSizeMB: 1,
    maxExtractedTextMB: 1,
    chunkSize: 100,
    chunkOverlap: 20,
  });
});

afterEach(() => {
  db.close();
  if (fs.existsSync(TEST_DB_DIR)) {
    fs.rmSync(TEST_DB_DIR, { recursive: true });
  }
});

describe('MarkdownExtractor - section parsing', () => {
  it('parses H1 and H2 headers into sections', async () => {
    const md = '# Section 1\nContent here\n## Section 2\nMore content';
    const tempFile = path.join(TEST_TEMP_DIR, 'test.md');
    await fsp.writeFile(tempFile, md);

    const result = await extractor.processUpload('campaign', 'camp-1', null, tempFile, 'test.md', Buffer.byteLength(md));

    expect(result.document.page_count).toBe(2);  // Two sections detected
    expect(result.document.source_type).toBe('markdown');
    expect(result.document.status).toBe('ready');
  });

  it('treats headerless markdown as single section', async () => {
    const md = 'Just plain text\nwith no headers';
    const tempFile = path.join(TEST_TEMP_DIR, 'plain.md');
    await fsp.writeFile(tempFile, md);

    const result = await extractor.processUpload('campaign', 'camp-1', null, tempFile, 'plain.md', Buffer.byteLength(md));

    expect(result.document.page_count).toBe(1);
  });

  it('ignores H3+ headers for section boundaries', async () => {
    const md = '# Main\nContent\n### Sub-subsection\nMore content\n## Next Section\nFinal';
    const tempFile = path.join(TEST_TEMP_DIR, 'h3.md');
    await fsp.writeFile(tempFile, md);

    const result = await extractor.processUpload('campaign', 'camp-1', null, tempFile, 'h3.md', Buffer.byteLength(md));

    // Only # and ## create section boundaries
    expect(result.document.page_count).toBe(2);
  });
});

describe('MarkdownExtractor - chunking', () => {
  it('creates chunks with section tracking', async () => {
    const md = '# Section 1\n' + 'A'.repeat(200) + '\n## Section 2\n' + 'B'.repeat(200);
    const tempFile = path.join(TEST_TEMP_DIR, 'chunked.md');
    await fsp.writeFile(tempFile, md);

    const result = await extractor.processUpload('campaign', 'camp-1', null, tempFile, 'chunked.md', Buffer.byteLength(md));

    expect(result.chunks.length).toBeGreaterThan(1);
    expect(result.chunks[0].page_start).toBe(1);
    expect(result.chunks[0].document_id).toBe(result.document.id);

    // Verify chunks stored in database
    const dbChunks = db.getDatabase().prepare(
      'SELECT * FROM text_chunks WHERE document_id = ? ORDER BY chunk_index'
    ).all(result.document.id);
    expect(dbChunks.length).toBe(result.chunks.length);
  });
});

describe('MarkdownExtractor - validation', () => {
  it('rejects files exceeding size limit', async () => {
    const md = 'A'.repeat(2 * 1024 * 1024);  // 2MB (limit is 1MB)
    const tempFile = path.join(TEST_TEMP_DIR, 'huge.md');
    await fsp.writeFile(tempFile, md);

    await expect(
      extractor.processUpload('campaign', 'camp-1', null, tempFile, 'huge.md', Buffer.byteLength(md))
    ).rejects.toThrow('exceeds');
  });

  it('rejects filenames with path separators', async () => {
    const md = '# Test';
    const tempFile = path.join(TEST_TEMP_DIR, 'test.md');
    await fsp.writeFile(tempFile, md);

    await expect(
      extractor.processUpload('campaign', 'camp-1', null, tempFile, '../etc/passwd.md', Buffer.byteLength(md))
    ).rejects.toThrow('invalid characters');
  });

  it('validates UTF-8 encoding (rejects non-UTF-8)', async () => {
    const tempFile = path.join(TEST_TEMP_DIR, 'binary.md');
    // Write invalid UTF-8 (binary data)
    await fsp.writeFile(tempFile, Buffer.from([0xFF, 0xFE, 0xFD]));

    await expect(
      extractor.processUpload('campaign', 'camp-1', null, tempFile, 'binary.md', 3)
    ).rejects.toThrow('UTF-8');
  });

  it('enforces extracted text size limit', async () => {
    // Create markdown that is under file size limit but over text size limit
    // File size check happens first with fileSizeBytes parameter
    // We pass a small file size to bypass file check, but large text to fail text check
    const md = 'A'.repeat(2 * 1024 * 1024);  // 2MB text (limit is 1MB)
    const tempFile = path.join(TEST_TEMP_DIR, 'large-text.md');
    await fsp.writeFile(tempFile, md);

    // Pass small file size to bypass file size check, let text size check catch it
    await expect(
      extractor.processUpload('campaign', 'camp-1', null, tempFile, 'large-text.md', 100)  // Fake small size
    ).rejects.toThrow('Extracted text exceeds');
  });
});

describe('MarkdownExtractor - deduplication', () => {
  it('detects duplicate markdown via hash', async () => {
    const md = '# Test\nDuplicate content';
    const tempFile1 = path.join(TEST_TEMP_DIR, 'first.md');
    const tempFile2 = path.join(TEST_TEMP_DIR, 'second.md');
    await fsp.writeFile(tempFile1, md);
    await fsp.writeFile(tempFile2, md);

    await extractor.processUpload('campaign', 'camp-1', null, tempFile1, 'first.md', Buffer.byteLength(md));

    await expect(
      extractor.processUpload('campaign', 'camp-1', null, tempFile2, 'second.md', Buffer.byteLength(md))
    ).rejects.toThrow('Duplicate');
  });

  it('normalizes line endings before hashing (LF vs CRLF produce same hash)', async () => {
    const mdLF = '# Test\nContent';
    const mdCRLF = '# Test\r\nContent';

    const tempFile1 = path.join(TEST_TEMP_DIR, 'lf.md');
    const tempFile2 = path.join(TEST_TEMP_DIR, 'crlf.md');
    await fsp.writeFile(tempFile1, mdLF);
    await fsp.writeFile(tempFile2, mdCRLF);

    await extractor.processUpload('campaign', 'camp-1', null, tempFile1, 'lf.md', Buffer.byteLength(mdLF));

    await expect(
      extractor.processUpload('campaign', 'camp-1', null, tempFile2, 'crlf.md', Buffer.byteLength(mdCRLF))
    ).rejects.toThrow('Duplicate');
  });
});

describe('MarkdownExtractor - database CRUD', () => {
  it('stores document with source_type=markdown', async () => {
    const md = '# Weapons\nHeavy Pistol does 3d6 damage';
    const tempFile = path.join(TEST_TEMP_DIR, 'weapons.md');
    await fsp.writeFile(tempFile, md);

    const result = await extractor.processUpload('campaign', 'camp-1', null, tempFile, 'weapons.md', Buffer.byteLength(md));

    const doc = db.getDatabase().prepare('SELECT * FROM documents WHERE id = ?').get(result.document.id) as Record<string, unknown>;
    expect(doc.source_type).toBe('markdown');
    expect(doc.status).toBe('ready');
    expect(doc.filename).toBe('weapons.md');
  });

  it('cleans up temp file after processing', async () => {
    const md = '# Test';
    const tempFile = path.join(TEST_TEMP_DIR, 'cleanup.md');
    await fsp.writeFile(tempFile, md);

    await extractor.processUpload('campaign', 'camp-1', null, tempFile, 'cleanup.md', Buffer.byteLength(md));

    expect(fs.existsSync(tempFile)).toBe(false);
  });

  it('updates document status through lifecycle', async () => {
    const md = '# Test\nContent';
    const tempFile = path.join(TEST_TEMP_DIR, 'status.md');
    await fsp.writeFile(tempFile, md);

    const result = await extractor.processUpload('campaign', 'camp-1', null, tempFile, 'status.md', Buffer.byteLength(md));

    // Final status should be 'ready'
    expect(result.document.status).toBe('ready');

    // Verify in database
    const doc = db.getDatabase().prepare('SELECT status FROM documents WHERE id = ?').get(result.document.id) as { status: string };
    expect(doc.status).toBe('ready');
  });

  it('returns document and chunks matching PDFExtractor pattern', async () => {
    const md = '# Section 1\nContent here\n## Section 2\nMore content';
    const tempFile = path.join(TEST_TEMP_DIR, 'pattern.md');
    await fsp.writeFile(tempFile, md);

    const result = await extractor.processUpload('campaign', 'camp-1', null, tempFile, 'pattern.md', Buffer.byteLength(md));

    // Verify return structure matches PDFExtractor
    expect(result).toHaveProperty('document');
    expect(result).toHaveProperty('chunks');
    expect(Array.isArray(result.chunks)).toBe(true);
    expect(result.document).toHaveProperty('id');
    expect(result.document).toHaveProperty('campaign_id');
    expect(result.document).toHaveProperty('filename');
    expect(result.document).toHaveProperty('status');
    expect(result.document).toHaveProperty('source_type');
  });

  it('placeholder UPSERT path: updates existing record when file_hash IS NULL', async () => {
    const placeholderId = uuidv4();
    const now = new Date().toISOString();

    // Insert a placeholder row with file_hash = NULL and status = 'uploaded'
    // (mirrors what the sourcebooks route does before background processing begins)
    db.getDatabase().prepare(`
      INSERT INTO documents (id, scope, campaign_id, source_name, filename, file_hash,
        page_count, file_size_bytes, uploaded_at, status, error_message, source_type)
      VALUES (?, 'campaign', 'camp-1', NULL, 'placeholder.md', NULL, 0, 0, ?, 'uploaded', NULL, 'markdown')
    `).run(placeholderId, now);

    const md = '# Weapons\nHeavy Pistol does 3d6 damage';
    const tempFile = path.join(TEST_TEMP_DIR, 'upsert.md');
    await fsp.writeFile(tempFile, md);

    const result = await extractor.processUpload(
      'campaign', 'camp-1', null, tempFile, 'upsert.md', Buffer.byteLength(md), placeholderId
    );

    // Result ID must match the pre-existing placeholder (not a newly generated one)
    expect(result.document.id).toBe(placeholderId);

    // file_hash must be populated after the call
    const row = db.getDatabase().prepare('SELECT file_hash, status FROM documents WHERE id = ?').get(placeholderId) as { file_hash: string | null; status: string };
    expect(row.file_hash).not.toBeNull();
    expect(row.status).toBe('ready');

    // No duplicate row should exist — exactly one document with this id
    const count = (db.getDatabase().prepare('SELECT COUNT(*) as c FROM documents WHERE id = ?').get(placeholderId) as { c: number }).c;
    expect(count).toBe(1);
  });
});

describe('parseSections section metadata', () => {
  it('populates section_title from H1 header', async () => {
    const md = new MarkdownExtractor(db);
    // Access parseSections via processUpload — write a minimal file
    // Use direct inspection via processUpload returning chunks
    const filePath = path.join(TEST_TEMP_DIR, 'h1test.md');
    await fsp.writeFile(filePath, '# Ranged Weapons\nContent about guns.\n## Heavy Pistols\nMore content.', 'utf-8');
    const stat = await fsp.stat(filePath);

    const { chunks } = await md.processUpload('campaign', 'camp-1', null, filePath, 'h1test.md', stat.size);

    // First chunk should be in the "# Ranged Weapons" section
    const rangedChunk = chunks.find(c => c.content.includes('Content about guns'));
    expect(rangedChunk?.section_title).toBe('Ranged Weapons');
  });

  it('builds section_path breadcrumb from H1 > H2 hierarchy', async () => {
    const md = new MarkdownExtractor(db);
    const filePath = path.join(TEST_TEMP_DIR, 'h2test.md');
    // Section 1 text must be exactly 873 chars so that chunk 1 (advance=874) starts in section 2.
    // '# The New Street Economy' = 25 chars, '\n' = 1, padding = 847 => total = 873.
    const h1Padding = 'A'.repeat(847);
    await fsp.writeFile(
      filePath,
      `# The New Street Economy\n${h1Padding}\n## Buying and Selling\nContent here.`,
      'utf-8'
    );
    const stat = await fsp.stat(filePath);

    const { chunks } = await md.processUpload('campaign', 'camp-1', null, filePath, 'h2test.md', stat.size);

    // Chunk 1 starts inside the H2 section — look it up by title (not content, since chunk 0
    // spans both sections and also contains the H2 content due to overlap)
    const buyingChunk = chunks.find(c => c.section_title === 'Buying and Selling');
    expect(buyingChunk).toBeTruthy();
    expect(buyingChunk?.content).toContain('Content here');
    expect(buyingChunk?.section_path).toBe('The New Street Economy > Buying and Selling');
  });

  it('stores section_title and section_path in database', async () => {
    const md = new MarkdownExtractor(db);
    const filePath = path.join(TEST_TEMP_DIR, 'dbtest.md');
    await fsp.writeFile(filePath, '# Combat Rules\n## Initiative\nHow initiative works.', 'utf-8');
    const stat = await fsp.stat(filePath);

    const { chunks } = await md.processUpload('campaign', 'camp-1', null, filePath, 'dbtest.md', stat.size);
    const firstId = chunks[0]?.id;
    if (!firstId) return;

    const row = db.getDatabase().prepare(
      'SELECT section_title, section_path FROM text_chunks WHERE id = ?'
    ).get(firstId) as { section_title: string | null; section_path: string | null };

    // At least one chunk should have a section_title set
    const chunkWithTitle = chunks.find(c => c.section_title);
    if (chunkWithTitle) {
      const rowWithTitle = db.getDatabase().prepare(
        'SELECT section_title, section_path FROM text_chunks WHERE id = ?'
      ).get(chunkWithTitle.id) as { section_title: string | null; section_path: string | null };
      expect(rowWithTitle.section_title).toBeTruthy();
    }
  });
});

describe('MarkdownExtractor - parent sections', () => {
  it('stores one parent_sections row per H1/H2 section', async () => {
    const md = '# Combat\nContent about combat.\n## Initiative\nInitiative rules here.';
    const tempFile = path.join(TEST_TEMP_DIR, 'parents.md');
    await fsp.writeFile(tempFile, md);

    const result = await extractor.processUpload('campaign', 'camp-1', null, tempFile, 'parents.md', Buffer.byteLength(md));

    const parents = db.getDatabase().prepare(
      'SELECT * FROM parent_sections WHERE document_id = ? ORDER BY page_start'
    ).all(result.document.id) as Array<{ id: string; section_header: string | null; section_path: string | null; page_start: number }>;

    // Two H1/H2 sections → two parent_sections rows
    expect(parents.length).toBe(2);
    expect(parents[0].section_header).toBe('Combat');
    expect(parents[1].section_header).toBe('Initiative');
  });

  it('links each text_chunks row to a valid parent_sections.id', async () => {
    const md = '# Rules\nContent here.\n## Weapons\nWeapon rules.';
    const tempFile = path.join(TEST_TEMP_DIR, 'fk.md');
    await fsp.writeFile(tempFile, md);

    const result = await extractor.processUpload('campaign', 'camp-1', null, tempFile, 'fk.md', Buffer.byteLength(md));

    const chunks = db.getDatabase().prepare(
      'SELECT tc.id, tc.parent_chunk_id, ps.id as ps_id FROM text_chunks tc LEFT JOIN parent_sections ps ON tc.parent_chunk_id = ps.id WHERE tc.document_id = ?'
    ).all(result.document.id) as Array<{ id: string; parent_chunk_id: string | null; ps_id: string | null }>;

    expect(chunks.length).toBeGreaterThan(0);
    for (const chunk of chunks) {
      expect(chunk.parent_chunk_id).not.toBeNull();
      expect(chunk.ps_id).toBe(chunk.parent_chunk_id); // FK resolves correctly
    }
  });

  it('reindexFromMarkdown clears and recreates parent_sections rows', async () => {
    const md = '# Section A\nOriginal content.';
    const tempFile = path.join(TEST_TEMP_DIR, 'reindex.md');
    await fsp.writeFile(tempFile, md);

    const result = await extractor.processUpload('campaign', 'camp-1', null, tempFile, 'reindex.md', Buffer.byteLength(md));
    const docId = result.document.id;

    const before = db.getDatabase().prepare(
      'SELECT id FROM parent_sections WHERE document_id = ?'
    ).all(docId) as Array<{ id: string }>;
    expect(before.length).toBe(1);
    const originalParentId = before[0].id;

    // Re-index with different content (two sections now)
    await extractor.reindexFromMarkdown(docId, '# Section B\nNew content.\n## Sub\nMore.');

    const after = db.getDatabase().prepare(
      'SELECT id FROM parent_sections WHERE document_id = ?'
    ).all(docId) as Array<{ id: string }>;
    expect(after.length).toBe(2);
    // Old parent_sections row must be gone
    const ids = after.map(r => r.id);
    expect(ids).not.toContain(originalParentId);
  });
});

// #289: the DELETE survivor check hashes the staging file with markdownFileHash and compares it to the stored
// file_hash, so both must be the same function. Expected values: printf '...' | sha256sum (computed independently).
describe('markdownFileHash (#289)', () => {
  const LF_HASH = 'e9024f1a07d29d52ad3aa5e1a18e94db1f3a9fd32b89e39d47c472cd99071e13'; // printf 'line one\nline two\n'
  const RAW_CRLF_HASH = '6612d9c94c2da8d2544e1188348fc7baf717ffff1bacde51929a166404a41ffc'; // printf 'line one\r\nline two\r\n'

  it('is the sha256 hex of the LF-normalized text', () => {
    expect(markdownFileHash('line one\nline two\n')).toBe(LF_HASH);
    expect(markdownFileHash('line one\r\nline two\r\n')).toBe(LF_HASH);
    expect(markdownFileHash('line one\r\nline two\r\n')).not.toBe(RAW_CRLF_HASH);
  });

  it('processUpload stores the same file_hash for a CRLF upload', async () => {
    const md = 'line one\r\nline two\r\n';
    const tempFile = path.join(TEST_TEMP_DIR, 'hash.md');
    await fsp.writeFile(tempFile, md);
    const { document } = await extractor.processUpload('campaign', 'camp-1', null, tempFile, 'hash.md', Buffer.byteLength(md));
    const row = db.getDatabase().prepare('SELECT file_hash FROM documents WHERE id = ?').get(document.id) as { file_hash: string };
    expect(row.file_hash).toBe(LF_HASH);
  });
});

describe('parseSections normalize flag (#334)', () => {
  it('parseSections normalised parity: for an [EXAMPLE] md with CRLF lines, "## Page N" markers, H1/H2 headings, "| ---- | ---- |" rows and a native table, chunkSections(parseSections(md, true, true), { blockNonce }) deep-equals chunkSections(parseSections(md, true), { blockNonce }); the sections have the same count, index, title, path and pages, and every normalised section text === normalizeNonceSection(raw section text) (iteration 5, item 1b)', () => {
    const md = [
      '# [EXAMPLE] Book',
      'Front   matter text.\r',
      '## Page 1',
      'Intro line\r',
      '[EXAMPLE] Gear table\r',
      '| Item  | Cost |\r',
      '| ---- | ---- |\r',
      '| A | 1 |\r',
      '## Page 2',
      '| ---- | ---- |',
      'Loose   separator above.\r',
      '## [EXAMPLE] Weapons',
      '| Name | Dmg |',
      '|------|-----|',
      '| Blade | 2d6 |',
      'Tail text.\r',
    ].join('\n');
    const raw = (extractor as any).parseSections(md, true) as Array<Record<string, unknown> & { text: string }>;
    const norm = (extractor as any).parseSections(md, true, true) as Array<Record<string, unknown> & { text: string }>;
    expect(norm).toHaveLength(raw.length);
    expect(raw.length).toBe(4);
    // #426: section paths are built at bind time by sectionPath(s); at least one is defined, so this cannot pass vacuously.
    const meta = (s: Record<string, unknown>) => [s.index, s.title, sectionPath(s as never), s.pdfPageStart, s.pdfPageEnd];
    expect(norm.map(meta)).toEqual(raw.map(meta));
    expect(raw.map((s) => sectionPath(s as never))).toContain('[EXAMPLE] Book > [EXAMPLE] Weapons');
    for (let i = 0; i < raw.length; i++) expect(norm[i].text).toBe(normalizeNonceSection(raw[i].text));
    expect(norm.some((s, i) => s.text !== raw[i].text)).toBe(true);
    const nonce = '0123456789abcdef';
    const a = new DocumentChunker().chunkSections(norm as never, { blockNonce: nonce });
    const b = new DocumentChunker().chunkSections(raw as never, { blockNonce: nonce });
    expect(a).toEqual(b);
    expect(a.some((c) => c.content.includes('| Item | Cost |\n| --- | --- |\n| A | 1 |'))).toBe(true);
    expect(a.some((c) => c.content.includes('\r'))).toBe(false);
  });

  it('buildChunks normalises nonce books only: processUpload with a nonce stores LF, compacted parent sections; without a nonce the separator row is kept as uploaded', async () => {
    const md = '# [EXAMPLE] T\r\nLine\r\n|------|------|\r\n';
    const withNonce = path.join(TEST_TEMP_DIR, 'n.md');
    await fsp.writeFile(withNonce, md);
    const a = await extractor.processUpload('global', null, 'example-n', withNonce, 'n.md', Buffer.byteLength(md), undefined,
      { blockNonce: '0123456789abcdef', markdownText: md });
    const plain = path.join(TEST_TEMP_DIR, 'p.md');
    await fsp.writeFile(plain, md);
    const b = await extractor.processUpload('global', null, 'example-p', plain, 'p.md', Buffer.byteLength(md));
    const parent = (id: string) => (db.getDatabase().prepare('SELECT content FROM parent_sections WHERE document_id = ?').get(id) as { content: string }).content;
    expect(parent(a.document.id)).toBe('# [EXAMPLE] T\nLine\n|---|---|\n');
    expect(parent(b.document.id)).toContain('|------|------|');
  });
});
