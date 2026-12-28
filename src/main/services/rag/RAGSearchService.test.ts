import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { RAGSearchService, escapeLikePattern, escapeXml, sanitizeFtsQuery, rrfMerge, rrfMergeMulti, RRF_K, mmrSelect, MMR_LAMBDA_DEFAULT } from './RAGSearchService.js';
import { VectorizationService } from './VectorizationService.js';
import type { HyDEService } from './HyDEService.js';
import type { QueryDecompositionService } from './QueryDecompositionService.js';
import type { RerankService } from './RerankService.js';
import { DatabaseService } from '../database/sqlite.js';
import fs from 'fs';
import { randomUUID } from 'crypto';
import path from 'path';
import type { ChunkResult } from '../../../shared/types/rag.js';

const TEST_DB_DIR = './test-data-rag-search';
const TEST_DB = path.join(TEST_DB_DIR, 'test.sqlite');
const CAMPAIGN_ID = '00000000-0000-4000-8000-000000000001';

let db: DatabaseService;
let mockVectorService: VectorizationService;
let service: RAGSearchService;

function insertTestData() {
  const now = new Date().toISOString();

  db.getDatabase().prepare(
    'INSERT OR IGNORE INTO campaigns (id, name, created_at, tone, corpo_heat_decay, reputation_base) VALUES (?, ?, ?, ?, ?, ?)'
  ).run(CAMPAIGN_ID, 'Test Campaign', now, 'gritty', 0.1, 0);

  db.getDatabase().prepare(
    'INSERT INTO documents (id, campaign_id, filename, file_hash, uploaded_at, status, source_type) VALUES (?, ?, ?, ?, ?, ?, ?)'
  ).run('doc-1', CAMPAIGN_ID, 'rulebook.pdf', 'hash123', now, 'ready', 'pdf');

  db.getDatabase().prepare(
    'INSERT INTO text_chunks (id, document_id, chunk_index, content, page_start, page_end, token_count) VALUES (?, ?, ?, ?, ?, ?, ?)'
  ).run('chunk-1', 'doc-1', 0, 'Rules about netrunning in Night City', 1, 2, 100);
}

function insertEntity(name: string, type: string, description: string, properties: Record<string, unknown> = {}) {
  const now = new Date().toISOString();
  db.getDatabase().prepare(
    'INSERT INTO entities (id, document_id, chunk_id, name, entity_type, description, properties, source_text, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)'
  ).run(`entity-${name.toLowerCase().replace(/\s/g, '-')}`, 'doc-1', 'chunk-1', name, type, description, JSON.stringify(properties), 'Source text', now);
}

/** #25: an entry of the world reader, in a global book. */
function insertWorldEntry(name: string, type: string, description: string, properties: Record<string, unknown> = {}, book: { enabled?: 0 | 1; readVersion?: number | null } = {}) {
  const raw = db.getDatabase();
  raw.prepare(`INSERT OR IGNORE INTO documents (id, scope, source_name, filename, file_hash, uploaded_at, status, enabled)
    VALUES ('book-1', 'global', 'example-book', 'b.pdf', 'h-book', '2026-01-01', 'ready', ?)`).run(book.enabled ?? 1);
  raw.prepare(`INSERT INTO entities (id, document_id, name, entity_type, description, properties, source_text, created_at, read_version)
    VALUES (?, 'book-1', ?, ?, ?, ?, '', '2026-01-01', ?)`).run(randomUUID(), name, type, description, JSON.stringify(properties), book.readVersion === undefined ? 1 : book.readVersion);
}

beforeEach(() => {
  if (fs.existsSync(TEST_DB_DIR)) fs.rmSync(TEST_DB_DIR, { recursive: true });

  db = new DatabaseService(TEST_DB);
  insertTestData();

  mockVectorService = {
    search: vi.fn().mockResolvedValue([]),
    vectorizeDocument: vi.fn(),
    removeDocument: vi.fn(),
    healthCheck: vi.fn(),
    generateEmbeddings: vi.fn().mockResolvedValue([]),
  } as unknown as VectorizationService;

  service = new RAGSearchService(mockVectorService, db);
});

afterEach(() => {
  db.close();
  if (fs.existsSync(TEST_DB_DIR)) fs.rmSync(TEST_DB_DIR, { recursive: true });
});

describe('escapeLikePattern', () => {
  it('escapes % wildcard', () => {
    expect(escapeLikePattern('100%')).toBe('100\\%');
  });

  it('escapes _ wildcard', () => {
    expect(escapeLikePattern('a_b')).toBe('a\\_b');
  });

  it('escapes backslash first to avoid double-escaping', () => {
    expect(escapeLikePattern('a\\b')).toBe('a\\\\b');
  });

  it('escapes combined wildcards', () => {
    expect(escapeLikePattern('%_\\')).toBe('\\%\\_\\\\');
  });

  it('passes through normal text unchanged', () => {
    expect(escapeLikePattern('hello world')).toBe('hello world');
  });
});

describe('escapeXml', () => {
  it('escapes ampersand', () => {
    expect(escapeXml('a & b')).toBe('a &amp; b');
  });

  it('escapes angle brackets', () => {
    expect(escapeXml('<script>alert(1)</script>')).toBe('&lt;script&gt;alert(1)&lt;/script&gt;');
  });

  it('escapes quotes', () => {
    expect(escapeXml('"hello" & \'world\'')).toBe('&quot;hello&quot; &amp; &apos;world&apos;');
  });

  it('strips control characters', () => {
    expect(escapeXml('hello\x00\x01\x08\x0B\x0C\x0E\x1Fworld')).toBe('helloworld');
  });

  it('preserves newlines and tabs', () => {
    expect(escapeXml('hello\n\t\rworld')).toBe('hello\n\t\rworld');
  });
});

describe('RAGSearchService - search', () => {
  it('rejects empty query', async () => {
    await expect(service.search({ query: '', campaign_id: CAMPAIGN_ID }))
      .rejects.toThrow('Search query required');
  });

  it('rejects query over 1000 characters', async () => {
    const longQuery = 'a'.repeat(1001);
    await expect(service.search({ query: longQuery, campaign_id: CAMPAIGN_ID }))
      .rejects.toThrow('query must be <= 1000 characters');
  });

  it('rejects invalid campaign_id format', async () => {
    await expect(service.search({ query: 'test', campaign_id: 'not-a-uuid' }))
      .rejects.toThrow('Invalid campaign_id format');
  });

  it('rejects invalid entity_types', async () => {
    await expect(service.search({
      query: 'test',
      campaign_id: CAMPAIGN_ID,
      entity_types: ['invalid' as any],
    })).rejects.toThrow('entity_type must be one of: npc, location, corporation, gear');
  });

  it('fires vector and entity queries in parallel', async () => {
    insertEntity('Rogue', 'npc', 'A famous fixer');

    const mockChunks: ChunkResult[] = [{
      chunk_id: 'chunk-1',
      content: 'Rules about netrunning',
      score: 0.9,
      metadata: { document_id: 'doc-1', chunk_index: 0, page_start: 1, page_end: 2, filename: 'rulebook.pdf' },
    }];

    (mockVectorService.search as ReturnType<typeof vi.fn>).mockResolvedValue(mockChunks);

    const result = await service.search({ query: 'Rogue', campaign_id: CAMPAIGN_ID });

    expect(result.chunks).toHaveLength(1);
    expect(result.entities).toHaveLength(1);
    expect(result.total_results).toBe(2);
    expect(result.query).toBe('Rogue');
  });

  it('scores exact name match as 1.0', async () => {
    insertEntity('Rogue', 'npc', 'A famous fixer');

    const result = await service.search({ query: 'Rogue', campaign_id: CAMPAIGN_ID });

    expect(result.entities[0].relevance).toBe(1.0);
    expect(result.entities[0].match_type).toBe('name');
  });

  it('scores partial name match as 0.8', async () => {
    insertEntity('Rogue Amendiares', 'npc', 'A famous fixer');

    const result = await service.search({ query: 'Rogue', campaign_id: CAMPAIGN_ID });

    expect(result.entities[0].relevance).toBe(0.8);
    expect(result.entities[0].match_type).toBe('name');
  });

  it('scores description-only match as 0.5', async () => {
    insertEntity('The Fixer', 'npc', 'Rogue is a famous fixer in Night City');

    const result = await service.search({ query: 'Rogue', campaign_id: CAMPAIGN_ID });

    expect(result.entities[0].relevance).toBe(0.5);
    expect(result.entities[0].match_type).toBe('description');
  });

  it('clamps max_results to 1-20', async () => {
    const result = await service.search({
      query: 'test',
      campaign_id: CAMPAIGN_ID,
      max_results: 100,
    });

    // Should have been clamped to 20
    expect((mockVectorService.search as ReturnType<typeof vi.fn>).mock.calls[0][2]).toBe(20);
  });

  it('defaults max_results to 8', async () => {
    await service.search({ query: 'test', campaign_id: CAMPAIGN_ID });

    expect((mockVectorService.search as ReturnType<typeof vi.fn>).mock.calls[0][2]).toBe(8);
  });

  it('passes document_filter to vectorService', async () => {
    const docFilterId = '12345678-1234-4567-8901-234567890abc';
    await service.search({
      query: 'test',
      campaign_id: CAMPAIGN_ID,
      document_filter: docFilterId,
    });

    expect((mockVectorService.search as ReturnType<typeof vi.fn>).mock.calls[0][3]).toBe(docFilterId);
  });

  it('returns empty result when no matches', async () => {
    const result = await service.search({ query: 'nonexistent', campaign_id: CAMPAIGN_ID });

    expect(result.chunks).toEqual([]);
    expect(result.entities).toEqual([]);
    expect(result.total_results).toBe(0);
  });

  it('returns entity-only results when vector returns empty', async () => {
    insertEntity('Rogue', 'npc', 'A famous fixer');
    (mockVectorService.search as ReturnType<typeof vi.fn>).mockResolvedValue([]);

    const result = await service.search({ query: 'Rogue', campaign_id: CAMPAIGN_ID });

    expect(result.chunks).toEqual([]);
    expect(result.entities).toHaveLength(1);
  });

  it('filters by entity_types', async () => {
    insertEntity('Rogue', 'npc', 'A famous fixer');
    insertEntity('Afterlife', 'location', 'A famous bar');

    const result = await service.search({
      query: 'famous',
      campaign_id: CAMPAIGN_ID,
      entity_types: ['location'],
    });

    expect(result.entities).toHaveLength(1);
    expect(result.entities[0].entity.entity_type).toBe('location');
  });

  it('parses entity properties from JSON', async () => {
    insertEntity('Rogue', 'npc', 'A fixer', { role: 'fixer', faction: 'independent' });

    const result = await service.search({ query: 'Rogue', campaign_id: CAMPAIGN_ID });

    expect(result.entities[0].entity.properties).toEqual({ role: 'fixer', faction: 'independent' });
  });

  it('handles malformed properties JSON gracefully', async () => {
    // Insert entity with invalid JSON in properties
    const now = new Date().toISOString();
    db.getDatabase().prepare(
      'INSERT INTO entities (id, document_id, chunk_id, name, entity_type, description, properties, source_text, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)'
    ).run('entity-bad-json', 'doc-1', 'chunk-1', 'BadEntity', 'npc', 'Has bad JSON', 'not-json', 'Source', now);

    const result = await service.search({ query: 'BadEntity', campaign_id: CAMPAIGN_ID });

    expect(result.entities[0].entity.properties).toEqual({});
  });

  it('LIKE wildcard query % does not match all entities', async () => {
    insertEntity('Alpha', 'npc', 'First');
    insertEntity('Beta', 'npc', 'Second');

    // The query "%" should be escaped to "\%" and only match entities with literal % in name/desc
    const result = await service.search({ query: '%', campaign_id: CAMPAIGN_ID });

    expect(result.entities).toHaveLength(0);
  });

  it('LIKE wildcard query _ does not match single characters', async () => {
    insertEntity('A', 'npc', 'Single char name');

    // The query "_" should be escaped to "\_" and not match single-char names
    const result = await service.search({ query: '_', campaign_id: CAMPAIGN_ID });

    expect(result.entities).toHaveLength(0);
  });
});

describe('RAGSearchService - getGMContext', () => {
  it('returns empty context when no results', async () => {
    const context = await service.getGMContext({ query: 'nonexistent', campaign_id: CAMPAIGN_ID });

    expect(context).toBe('<world_context query="nonexistent"></world_context>');
  });

  it('includes chunk data in XML format', async () => {
    const mockChunks: ChunkResult[] = [{
      chunk_id: 'chunk-1',
      content: 'Netrunning rules text',
      score: 0.85,
      metadata: { document_id: 'doc-1', chunk_index: 0, page_start: 12, page_end: 13, filename: 'rulebook.pdf' },
    }];

    (mockVectorService.search as ReturnType<typeof vi.fn>).mockResolvedValue(mockChunks);

    const context = await service.getGMContext({ query: 'netrunning', campaign_id: CAMPAIGN_ID });

    expect(context).toContain('<world_context query="netrunning">');
    expect(context).toContain('<relevant_rules>');
    expect(context).toContain('<chunk source="rulebook.pdf" pages="12-13" relevance="0.03">');
    expect(context).toContain('Netrunning rules text');
    expect(context).toContain('</relevant_rules>');
    expect(context).toContain('</world_context>');
  });

  it('includes entity data in XML format', async () => {
    insertWorldEntry('Rogue', 'npc', 'A famous fixer', { role: 'fixer', affiliation: 'independent', secret: 'x' });

    const context = await service.getGMContext({ query: 'Rogue', campaign_id: CAMPAIGN_ID });

    expect(context).toContain('<entities>');
    expect(context).toContain('<npc name="Rogue"');
    expect(context).toContain('<description>A famous fixer</description>');
    expect(context).toContain('<properties role="fixer" affiliation="independent" />');
    expect(context).toContain('</npc>');
    expect(context).toContain('</entities>');
  });

  // #25: the LIKE over the whole message would put 20 entries in front of the rules for "no", and none for a sentence.
  it('takes entries by their name in the message, a few of them, and leaves the rest of the space to the chunks', async () => {
    insertWorldEntry('Examplecorp', 'corporation', 'Notable, known and honoured [EXAMPLE]');
    for (let i = 0; i < 10; i++) insertWorldEntry(`Northside ${i}`, 'location', 'No one goes there. '.repeat(30));
    const ask = (query: string) => service.getGMContext({ query, campaign_id: CAMPAIGN_ID }, 2000);
    expect(await ask('no')).not.toContain('<entities>');
    const one = await ask('I ask the guard about Examplecorp and go home.');
    expect(one).toContain('<corporation name="Examplecorp" source="example-book">');
    expect(one).not.toContain('Northside');
    // chunks that would fill everything: the entry keeps its place, and entries stay within a quarter
    (mockVectorService.search as ReturnType<typeof vi.fn>).mockResolvedValue(Array.from({ length: 12 }, (_, i) => ({
      chunk_id: `c-${i}`, content: 'rule '.repeat(60), score: 0.9, metadata: { chunk_index: i, page_start: 1, page_end: 1, filename: 'b.pdf' },
    })));
    const full = await ask(`Examplecorp, ${Array.from({ length: 10 }, (_, i) => `Northside ${i}`).join(', ')}`);
    expect(full).toContain('<relevant_rules>');
    const part = full.slice(full.indexOf('<entities>'), full.indexOf('</entities>'));
    expect(part).toContain('Examplecorp');
    expect(part.length).toBeLessThanOrEqual(500);
    expect(full.length).toBeLessThanOrEqual(2000);
  });

  it.each([['a disabled book', { enabled: 0 as const }], ['the older extract route', { readVersion: null }]])('never tells the GM an entry of %s (#25)', async (_, book) => {
    insertWorldEntry('Examplecorp', 'corporation', 'Hidden [EXAMPLE]', {}, book);
    expect(await service.getGMContext({ query: 'Examplecorp', campaign_id: CAMPAIGN_ID })).not.toContain('Hidden');
  });

  it('escapes XML special characters in entity names', async () => {
    insertWorldEntry('Test<script>', 'npc', 'XSS attempt & more');

    const context = await service.getGMContext({ query: 'Test<script>', campaign_id: CAMPAIGN_ID });

    expect(context).toContain('&lt;script&gt;');
    expect(context).toContain('&amp; more');
    expect(context).not.toContain('<script>');
  });

  it('escapes query attribute in world_context tag', async () => {
    const context = await service.getGMContext({ query: 'test "query" & <more>', campaign_id: CAMPAIGN_ID });

    expect(context).toContain('query="test &quot;query&quot; &amp; &lt;more&gt;"');
  });

  it('strips XML control characters from content', async () => {
    insertEntity('Test\x00\x01Entity', 'npc', 'Description\x0B\x0Cwith\x0Econtrols');

    const context = await service.getGMContext({ query: 'TestEntity', campaign_id: CAMPAIGN_ID });

    expect(context).toContain('TestEntity');
    expect(context).not.toContain('\x00');
    expect(context).not.toContain('\x01');
  });

  it('respects maxLength truncation', async () => {
    // Insert many entities to exceed a small budget
    for (let i = 0; i < 10; i++) {
      insertEntity(`Entity${i}`, 'npc', `Description for entity ${i} with some extra text to take up space`);
    }

    const context = await service.getGMContext(
      { query: 'Entity', campaign_id: CAMPAIGN_ID },
      500 // Very small budget
    );

    expect(context.length).toBeLessThanOrEqual(500);
    expect(context).toContain('<world_context');
    expect(context).toContain('</world_context>');
  });

  it('shows single page number when start equals end', async () => {
    const mockChunks: ChunkResult[] = [{
      chunk_id: 'chunk-1',
      content: 'Single page content',
      score: 0.9,
      metadata: { document_id: 'doc-1', chunk_index: 0, page_start: 5, page_end: 5, filename: 'test.pdf' },
    }];

    (mockVectorService.search as ReturnType<typeof vi.fn>).mockResolvedValue(mockChunks);

    const context = await service.getGMContext({ query: 'test', campaign_id: CAMPAIGN_ID });

    expect(context).toContain('pages="5"');
    expect(context).not.toContain('pages="5-5"');
  });
});

describe('sanitizeFtsQuery', () => {
  it('returns empty string for blank input', () => {
    expect(sanitizeFtsQuery('')).toBe('');
    expect(sanitizeFtsQuery('   ')).toBe('');
  });

  it('returns empty string when all tokens are single characters', () => {
    expect(sanitizeFtsQuery('a b c')).toBe('');
  });

  it('phrase-quotes each multi-char token', () => {
    expect(sanitizeFtsQuery('netrunning hacking')).toBe('"netrunning" "hacking"');
  });

  it('strips FTS5 special characters before tokenizing', () => {
    // Operators AND, OR, NOT become separate quoted tokens (no operator semantics)
    expect(sanitizeFtsQuery('netrunner AND hacker')).toBe('"netrunner" "AND" "hacker"');
  });

  it('strips quote, star, colon, parens, braces, brackets, caret, bang, plus, minus, dot', () => {
    const result = sanitizeFtsQuery('sell*item:now (ok) {x} [y] ^z !a +b -c.d');
    // All special chars become spaces; tokens < 2 chars are dropped
    expect(result).not.toContain('*');
    expect(result).not.toContain(':');
    expect(result).not.toContain('(');
    expect(result).not.toContain('^');
    expect(result).not.toContain('!');
    expect(result).not.toContain('+');
    expect(result).not.toContain('-');
    expect(result).not.toContain('.');
  });

  it('caps token count at 20', () => {
    const manyWords = Array.from({ length: 30 }, (_, i) => `word${i}`).join(' ');
    const result = sanitizeFtsQuery(manyWords);
    const tokenCount = result.split(' ').length;
    expect(tokenCount).toBe(20);
  });

  it('returns phrase query for named entity in lore-phrased query', () => {
    expect(sanitizeFtsQuery('What can you tell me about Culper Ring faction?')).toBe('"Culper Ring"');
  });

  it('returns phrase query for named entity with noise words', () => {
    expect(sanitizeFtsQuery('who is Johnny Silverhand')).toBe('"Johnny Silverhand"');
  });

  it('falls back to AND-tokenization when no named entity detected', () => {
    expect(sanitizeFtsQuery('DV to reload a heavy weapon')).toBe('"DV" "to" "reload" "heavy" "weapon"');
  });
});

describe('RAGSearchService - detectExpectedCategories', () => {
  it('includes a category when top vector score is at or above the threshold', async () => {
    (mockVectorService.search as ReturnType<typeof vi.fn>).mockResolvedValue([
      { chunk_id: 'c1', content: 'weapon text', score: 0.7, metadata: { document_id: 'doc-1', chunk_index: 0, page_start: 1, page_end: 1, filename: 'test.pdf' } },
    ]);

    const result = await service.detectExpectedCategories('doc-1', 'test-book');

    expect(result.has('weapons')).toBe(true);
  });

  it('#259: probes ammunition and weapon-attachments, never skills or critical-injuries', async () => {
    (mockVectorService.search as ReturnType<typeof vi.fn>).mockResolvedValue([
      { chunk_id: 'c1', content: 'text', score: 0.9, metadata: { document_id: 'doc-1', chunk_index: 0, page_start: 1, page_end: 1, filename: 'test.pdf' } },
    ]);

    const result = await service.detectExpectedCategories('doc-1', 'test-book');

    expect([...result].sort()).toEqual(['ammunition', 'armor', 'cyberware', 'fashion', 'gear', 'weapon-attachments', 'weapons']);
  });

  it('excludes a category when top vector score is below the threshold', async () => {
    (mockVectorService.search as ReturnType<typeof vi.fn>).mockResolvedValue([
      { chunk_id: 'c1', content: 'unrelated text', score: 0.2, metadata: { document_id: 'doc-1', chunk_index: 0, page_start: 1, page_end: 1, filename: 'test.pdf' } },
    ]);

    const result = await service.detectExpectedCategories('doc-1', 'test-book');

    // All categories should be absent since all scores are below 0.45
    expect(result.size).toBe(0);
  });

  it('returns empty set when vectorService.search throws for all categories', async () => {
    (mockVectorService.search as ReturnType<typeof vi.fn>).mockRejectedValue(new Error('ChromaDB unavailable'));

    const result = await service.detectExpectedCategories('doc-1', 'test-book');

    expect(result.size).toBe(0);
  });
});

describe('rrfMerge / BM25 integration', () => {
  it('RRF_K is 60', () => {
    expect(RRF_K).toBe(60);
  });

  it('returns empty array when both inputs are empty', () => {
    expect(rrfMerge([], [], 8)).toEqual([]);
  });

  it('returns vector-only results when bm25 is empty', () => {
    const vector: ChunkResult[] = [
      { chunk_id: 'c1', content: 'text', score: 0.9, metadata: { document_id: 'd1', chunk_index: 0, page_start: 1, page_end: 1, filename: 'f.pdf' } },
    ];
    const result = rrfMerge(vector, [], 8);
    expect(result).toHaveLength(1);
    expect(result[0].chunk_id).toBe('c1');
    expect(result[0].score).toBeCloseTo(1 / (60 + 1), 6);
  });

  it('boosts chunk that appears in both vector and BM25 results', () => {
    const vector: ChunkResult[] = [
      { chunk_id: 'c1', content: 'shared', score: 0.9, metadata: { document_id: 'd1', chunk_index: 0, page_start: 1, page_end: 1, filename: 'f.pdf' } },
      { chunk_id: 'c2', content: 'vector only', score: 0.5, metadata: { document_id: 'd1', chunk_index: 1, page_start: 2, page_end: 2, filename: 'f.pdf' } },
    ];
    const bm25 = [
      { chunk_id: 'c1', content: 'shared', document_id: 'd1', chunk_index: 0, page_start: 1, page_end: 1, filename: 'f.pdf', content_type: null, tags: null },
    ];
    const result = rrfMerge(vector, bm25, 8);

    const shared = result.find(r => r.chunk_id === 'c1')!;
    const vectorOnly = result.find(r => r.chunk_id === 'c2')!;

    // Shared chunk gets vector RRF + BM25 RRF contribution
    expect(shared.score).toBeGreaterThan(vectorOnly.score);
    expect(shared.score).toBeCloseTo(2 / (60 + 1), 6);
  });

  it('respects maxResults limit', () => {
    const vector: ChunkResult[] = Array.from({ length: 10 }, (_, i) => ({
      chunk_id: `c${i}`, content: 'x', score: 1 - i * 0.05,
      metadata: { document_id: 'd1', chunk_index: i, page_start: i, page_end: i, filename: 'f.pdf' },
    }));
    expect(rrfMerge(vector, [], 5)).toHaveLength(5);
  });

  it('bm25Search degrades gracefully when FTS5 unavailable', async () => {
    // Query that would trigger bm25Search -- if FTS5 table missing it returns []
    // The service returns a valid result (not throw) even when BM25 degrades
    const result = await service.search({ query: 'netrunning', campaign_id: CAMPAIGN_ID });
    expect(result).toHaveProperty('chunks');
    expect(result).toHaveProperty('entities');
  });

  it('rrfMerge passes content_type and tags from BM25 result to ChunkResult metadata', () => {
    const bm25 = [
      {
        chunk_id: 'c-classified',
        content: 'rule text',
        document_id: 'doc-1',
        chunk_index: 0,
        page_start: 1,
        page_end: 1,
        filename: 'f.pdf',
        content_type: 'rule',
        tags: '["combat","skill"]',
      },
    ];
    const result = rrfMerge([], bm25, 8);
    expect(result[0].metadata.content_type).toBe('rule');
    expect(result[0].metadata.tags).toBe('["combat","skill"]');
  });
});

describe('RAGSearchService - content_type filtering', () => {
  it('bm25Search filters by content_type when specified', async () => {
    const now = new Date().toISOString();
    // Insert a global document and chunk
    db.getDatabase().prepare(
      `INSERT INTO documents (id, filename, file_hash, uploaded_at, status, source_type, scope, source_name) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
    ).run('doc-global', 'global.pdf', 'gh', now, 'ready', 'pdf', 'global', 'test-source');
    db.getDatabase().prepare(
      `INSERT INTO text_chunks (id, document_id, chunk_index, content, page_start, page_end, token_count, content_type) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
    ).run('chunk-rule', 'doc-global', 0, 'initiative rule netrunning', 1, 1, 10, 'rule');

    // Query with content_type='lore' — chunk is 'rule' so it should NOT be returned via BM25
    const result = await service.search({ query: 'netrunning', content_type: 'lore' });
    const bm25Ids = result.chunks.map(c => c.chunk_id);
    expect(bm25Ids).not.toContain('chunk-rule');
  });

  it('bm25Search returns chunk when content_type matches', async () => {
    const now = new Date().toISOString();
    db.getDatabase().prepare(
      `INSERT OR IGNORE INTO documents (id, filename, file_hash, uploaded_at, status, source_type, scope, source_name) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
    ).run('doc-global-2', 'global2.pdf', 'gh2', now, 'ready', 'pdf', 'global', 'test-source-2');
    db.getDatabase().prepare(
      `INSERT INTO text_chunks (id, document_id, chunk_index, content, page_start, page_end, token_count, content_type) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
    ).run('chunk-lore', 'doc-global-2', 0, 'night city lore netrunning', 1, 1, 10, 'lore');

    const result = await service.search({ query: 'netrunning', content_type: 'lore' });
    const bm25Ids = result.chunks.map(c => c.chunk_id);
    expect(bm25Ids).toContain('chunk-lore');
  });

  it('search() backfills content_type from SQLite for vector-only hits', async () => {
    const now = new Date().toISOString();
    db.getDatabase().prepare(
      `INSERT OR IGNORE INTO documents (id, filename, file_hash, uploaded_at, status, source_type, scope, source_name) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
    ).run('doc-backfill', 'backfill.pdf', 'bfh', now, 'ready', 'pdf', 'global', 'test-backfill');
    db.getDatabase().prepare(
      `INSERT INTO text_chunks (id, document_id, chunk_index, content, page_start, page_end, token_count, content_type, tags) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run('chunk-vec-only', 'doc-backfill', 0, 'vector only result', 1, 1, 10, 'mechanic', '["netrunning"]');

    // Vector returns chunk-vec-only (not in BM25 results)
    (mockVectorService.search as ReturnType<typeof vi.fn>).mockResolvedValue([{
      chunk_id: 'chunk-vec-only',
      content: 'vector only result',
      score: 0.95,
      metadata: { document_id: 'doc-backfill', chunk_index: 0, page_start: 1, page_end: 1, filename: 'backfill.pdf' },
    }]);

    const result = await service.search({ query: 'vector', campaign_id: CAMPAIGN_ID });
    const hit = result.chunks.find(c => c.chunk_id === 'chunk-vec-only');
    expect(hit).toBeDefined();
    expect(hit!.metadata.content_type).toBe('mechanic');
    expect(hit!.metadata.tags).toBe('["netrunning"]');
  });
});

describe('RAGSearchService - getGMContext classification attributes', () => {
  it('includes type attribute in chunk XML when content_type is set', async () => {
    const mockChunks: ChunkResult[] = [{
      chunk_id: 'chunk-typed',
      content: 'Combat rules text',
      score: 0.85,
      metadata: { document_id: 'doc-1', chunk_index: 0, page_start: 5, page_end: 5, filename: 'rulebook.pdf', content_type: 'rule' },
    }];
    (mockVectorService.search as ReturnType<typeof vi.fn>).mockResolvedValue(mockChunks);

    const context = await service.getGMContext({ query: 'combat', campaign_id: CAMPAIGN_ID });

    expect(context).toContain('type="rule"');
  });

  it('includes tags attribute in chunk XML when tags are set', async () => {
    const mockChunks: ChunkResult[] = [{
      chunk_id: 'chunk-tagged',
      content: 'Initiative rules',
      score: 0.85,
      metadata: { document_id: 'doc-1', chunk_index: 0, page_start: 5, page_end: 5, filename: 'rulebook.pdf', tags: '["combat","skill"]' },
    }];
    (mockVectorService.search as ReturnType<typeof vi.fn>).mockResolvedValue(mockChunks);

    const context = await service.getGMContext({ query: 'initiative', campaign_id: CAMPAIGN_ID });

    expect(context).toContain('tags="combat,skill"');
  });
});

describe('RAGSearchService - resolveParentSections', () => {
  // Real UUIDs required — the UUID validation guard in resolveParentSections()
  // filters non-UUID chunk IDs, returning them as-is without parent lookup.
  const DOC_ID   = '10000000-0000-4000-8000-000000000001';
  const PS_1_ID  = '20000000-0000-4000-8000-000000000001';
  const PS_2_ID  = '20000000-0000-4000-8000-000000000002';
  const C_1_ID   = '30000000-0000-4000-8000-000000000001';
  const C_2A_ID  = '30000000-0000-4000-8000-000000000002';
  const C_2B_ID  = '30000000-0000-4000-8000-000000000003';
  const C_LEG_ID = '30000000-0000-4000-8000-000000000004';

  function insertParentDoc() {
    const now = new Date().toISOString();
    db.getDatabase().prepare(
      `INSERT OR IGNORE INTO documents (id, campaign_id, filename, file_hash, uploaded_at, status, source_type)
       VALUES (?, ?, 'rulebook.md', 'hashParent', ?, 'ready', 'markdown')`
    ).run(DOC_ID, CAMPAIGN_ID, now);
  }

  function insertParentSection(id: string, content: string, pageStart: number) {
    db.getDatabase().prepare(
      `INSERT INTO parent_sections (id, document_id, content, page_start, page_end) VALUES (?, ?, ?, ?, ?)`
    ).run(id, DOC_ID, content, pageStart, pageStart);
  }

  function insertChildChunk(id: string, parentId: string | null, chunkIndex: number, pageStart: number) {
    db.getDatabase().prepare(
      `INSERT INTO text_chunks (id, document_id, chunk_index, content, page_start, page_end, token_count, parent_chunk_id)
       VALUES (?, ?, ?, 'child content', ?, ?, 5, ?)`
    ).run(id, DOC_ID, chunkIndex, pageStart, pageStart, parentId);
  }

  function makeChunkResult(chunkId: string, score: number): ChunkResult {
    return {
      chunk_id: chunkId,
      content: 'child content',
      score,
      metadata: { document_id: DOC_ID, chunk_index: 0, page_start: 1, page_end: 1, filename: 'rulebook.md' },
    };
  }

  it('swaps child content for parent content and adds trace fields', async () => {
    insertParentDoc();
    insertParentSection(PS_1_ID, 'Full parent section about combat rules', 1);
    insertChildChunk(C_1_ID, PS_1_ID, 0, 1);

    (mockVectorService.search as ReturnType<typeof vi.fn>).mockResolvedValue([makeChunkResult(C_1_ID, 0.9)]);

    const result = await service.search({ query: 'zzznomatch', campaign_id: CAMPAIGN_ID });

    const hit = result.chunks.find(c => c.chunk_id === PS_1_ID);
    expect(hit).toBeDefined();
    expect(hit!.content).toBe('Full parent section about combat rules');
    expect(hit!.metadata.child_chunk_id).toBe(C_1_ID);
    expect(hit!.metadata.child_chunk_index).toBe(0);
  });

  it('deduplicates: two child hits in same parent return one result with highest score', async () => {
    insertParentDoc();
    insertParentSection(PS_2_ID, 'Parent with two child hits', 2);
    insertChildChunk(C_2A_ID, PS_2_ID, 0, 2);
    insertChildChunk(C_2B_ID, PS_2_ID, 1, 2);

    // Provide in descending score order (as ChromaDB returns them) so C_2B_ID gets rank 0
    (mockVectorService.search as ReturnType<typeof vi.fn>).mockResolvedValue([
      makeChunkResult(C_2B_ID, 0.95),
      makeChunkResult(C_2A_ID, 0.7),
    ]);

    const result = await service.search({ query: 'zzznomatch', campaign_id: CAMPAIGN_ID });

    const parentHit = result.chunks.find(c => c.chunk_id === PS_2_ID);
    expect(parentHit).toBeDefined();
    expect(parentHit!.score).toBeGreaterThan(0); // RRF transforms scores; winner has highest RRF rank
    expect(parentHit!.metadata.child_chunk_id).toBe(C_2B_ID); // highest-ranked child wins
    // PS_2_ID should appear only once
    expect(result.chunks.filter(c => c.chunk_id === PS_2_ID)).toHaveLength(1);
  });

  it('returns chunk as-is when it has no parent (legacy null parent_chunk_id)', async () => {
    insertParentDoc();
    // text_chunks row exists but parent_chunk_id is NULL
    db.getDatabase().prepare(
      `INSERT INTO text_chunks (id, document_id, chunk_index, content, page_start, page_end, token_count)
       VALUES (?, ?, 0, 'legacy child', 1, 1, 5)`
    ).run(C_LEG_ID, DOC_ID);

    (mockVectorService.search as ReturnType<typeof vi.fn>).mockResolvedValue([makeChunkResult(C_LEG_ID, 0.8)]);

    const result = await service.search({ query: 'zzznomatch', campaign_id: CAMPAIGN_ID });

    const hit = result.chunks.find(c => c.chunk_id === C_LEG_ID);
    expect(hit).toBeDefined();
    expect(hit!.content).toBe('child content'); // original child content preserved
    expect(hit!.metadata.child_chunk_id).toBeUndefined();
  });

  it('returns chunk as-is when chunk_id is not a UUID (game data or invalid)', async () => {
    (mockVectorService.search as ReturnType<typeof vi.fn>).mockResolvedValue([{
      chunk_id: 'not-a-uuid',
      content: 'game data content',
      score: 0.8,
      metadata: { document_id: 'gd', chunk_index: 0, page_start: 0, page_end: 0, filename: 'gamedata' },
    }]);

    const result = await service.search({ query: 'zzznomatch', campaign_id: CAMPAIGN_ID });

    const hit = result.chunks.find(c => c.chunk_id === 'not-a-uuid');
    expect(hit).toBeDefined();
    expect(hit!.content).toBe('game data content');
  });

  it('returns empty chunks for empty vector and BM25 results', async () => {
    (mockVectorService.search as ReturnType<typeof vi.fn>).mockResolvedValue([]);
    const result = await service.search({ query: 'zzznomatch', campaign_id: CAMPAIGN_ID });
    expect(result.chunks).toHaveLength(0);
  });
});

describe('RAGSearchService - HyDE integration (A4)', () => {
  let db: DatabaseService;

  beforeEach(() => {
    db = new DatabaseService(':memory:');
  });

  afterEach(() => {
    db.close();
  });

  it('calls hydeService.expand() with the raw query for vector search', async () => {
    const mockHyDE = { expand: vi.fn().mockResolvedValue('hypothetical passage'), isConceptualQuery: vi.fn().mockReturnValue(false) } as unknown as HyDEService;
    const mockVec = { search: vi.fn().mockResolvedValue([]), healthCheck: vi.fn(), generateEmbeddings: vi.fn().mockResolvedValue([]) } as unknown as VectorizationService;
    const svc = new RAGSearchService(mockVec, db, mockHyDE);

    await svc.search({ query: 'describe Night City factions' });

    expect(mockHyDE.expand).toHaveBeenCalledWith('describe Night City factions');
    expect(mockVec.search).toHaveBeenCalledWith(
      expect.anything(),
      'hypothetical passage',
      expect.any(Number),
      undefined
    );
  });

  it('uses raw query for vector search when hydeService is not injected (no-HyDE path)', async () => {
    const mockVec = { search: vi.fn().mockResolvedValue([]), healthCheck: vi.fn(), generateEmbeddings: vi.fn().mockResolvedValue([]) } as unknown as VectorizationService;
    const svc = new RAGSearchService(mockVec, db); // no hydeService

    await svc.search({ query: 'describe Night City factions' });

    expect(mockVec.search).toHaveBeenCalledWith(
      expect.anything(),
      'describe Night City factions',
      expect.any(Number),
      undefined
    );
  });
});

describe('RAGSearchService - BM25 conceptual query skip (issue #211)', () => {
  let db: DatabaseService;

  beforeEach(() => {
    db = new DatabaseService(':memory:');
    // Insert a global document and a chunk so BM25 has something to match
    const now = new Date().toISOString();
    db.getDatabase().prepare(
      'INSERT INTO documents (id, filename, file_hash, uploaded_at, status, source_type, scope, source_name) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
    ).run('doc-bm25', 'rules.pdf', 'hashbm25', now, 'ready', 'pdf', 'global', 'test-source');
    db.getDatabase().prepare(
      'INSERT INTO text_chunks (id, document_id, chunk_index, content, page_start, page_end, token_count) VALUES (?, ?, ?, ?, ?, ?, ?)'
    ).run('chunk-bm25', 'doc-bm25', 0, 'Night City history lore background', 1, 2, 10);
  });

  afterEach(() => {
    db.close();
  });

  it('skips BM25 for conceptual queries when hydeService is injected', async () => {
    const mockHyDE = {
      expand: vi.fn().mockResolvedValue('hypothetical passage'),
      isConceptualQuery: vi.fn().mockReturnValue(true),
    } as unknown as HyDEService;
    const mockVec = { search: vi.fn().mockResolvedValue([]), healthCheck: vi.fn(), generateEmbeddings: vi.fn().mockResolvedValue([]) } as unknown as VectorizationService;
    const svc = new RAGSearchService(mockVec, db, mockHyDE);

    const result = await svc.search({ query: 'who is Johnny Silverhand and what happened to him' });

    expect(mockHyDE.isConceptualQuery).toHaveBeenCalledWith('who is Johnny Silverhand and what happened to him');
    // BM25 skipped — vector-only results (empty mock), so chunks array is empty
    expect(result.chunks).toHaveLength(0);
  });

  it('runs BM25 for mechanical queries when hydeService is injected', async () => {
    const mockHyDE = {
      expand: vi.fn().mockResolvedValue('raw query'),
      isConceptualQuery: vi.fn().mockReturnValue(false),
    } as unknown as HyDEService;
    const mockVec = { search: vi.fn().mockResolvedValue([]), healthCheck: vi.fn(), generateEmbeddings: vi.fn().mockResolvedValue([]) } as unknown as VectorizationService;
    const svc = new RAGSearchService(mockVec, db, mockHyDE);

    const result = await svc.search({ query: 'reload action DV roll damage' });

    expect(mockHyDE.isConceptualQuery).toHaveBeenCalledWith('reload action DV roll damage');
    // BM25 ran — chunk-bm25 content won't match "reload DV" tokens, but the call was made (no skip)
    expect(result.chunks).toBeDefined();
  });

  it('runs BM25 when hydeService is not injected (graceful degradation)', async () => {
    const mockVec = { search: vi.fn().mockResolvedValue([]), healthCheck: vi.fn(), generateEmbeddings: vi.fn().mockResolvedValue([]) } as unknown as VectorizationService;
    const svc = new RAGSearchService(mockVec, db); // no hydeService

    // Should not throw — BM25 fires normally
    const result = await svc.search({ query: 'who is Johnny Silverhand and what happened to him' });
    expect(result.chunks).toBeDefined();
  });

  it('excludes index chunks from BM25 results', async () => {
    // Insert an index-typed chunk that would otherwise match the query
    db.getDatabase().prepare(
      'INSERT INTO text_chunks (id, document_id, chunk_index, content, page_start, page_end, token_count, content_type) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
    ).run('chunk-index', 'doc-bm25', 1, 'reload attack damage wound DV roll contents index chapter', 1, 2, 10, 'index');

    const mockVec = { search: vi.fn().mockResolvedValue([]), healthCheck: vi.fn(), generateEmbeddings: vi.fn().mockResolvedValue([]) } as unknown as VectorizationService;
    const svc = new RAGSearchService(mockVec, db); // no hydeService so BM25 always fires

    const result = await svc.search({ query: 'reload attack damage DV roll' });

    const chunkIds = result.chunks.map(c => c.chunk_id);
    expect(chunkIds).not.toContain('chunk-index');
  });
});

describe('rrfMergeMulti', () => {
  const chunk = (id: string, score: number): ChunkResult => ({
    chunk_id: id,
    content: 'text',
    score,
    metadata: { document_id: 'd1', chunk_index: 0, page_start: 1, page_end: 1, filename: 'f.pdf' },
  });

  it('returns empty array for empty input', () => {
    expect(rrfMergeMulti([], 8)).toEqual([]);
  });

  it('returns empty array for list of empty lists', () => {
    expect(rrfMergeMulti([[], []], 8)).toEqual([]);
  });

  it('merges a single list correctly using RRF scores', () => {
    const list = [chunk('c1', 0.9), chunk('c2', 0.7)];
    const result = rrfMergeMulti([list], 8);
    expect(result).toHaveLength(2);
    expect(result[0].chunk_id).toBe('c1');
    expect(result[0].score).toBeCloseTo(1 / (RRF_K + 1), 6);
  });

  it('boosts a chunk that appears in multiple sub-query lists', () => {
    const list1 = [chunk('shared', 0.9), chunk('only-in-1', 0.5)];
    const list2 = [chunk('shared', 0.8), chunk('only-in-2', 0.5)];
    const result = rrfMergeMulti([list1, list2], 8);

    const shared = result.find(r => r.chunk_id === 'shared')!;
    const only1 = result.find(r => r.chunk_id === 'only-in-1')!;

    // shared gets rank-0 contribution from both lists
    expect(shared.score).toBeCloseTo(2 / (RRF_K + 1), 6);
    // only-in-1 gets rank-1 contribution from list1 only
    expect(shared.score).toBeGreaterThan(only1.score);
  });

  it('respects maxResults limit', () => {
    const list = Array.from({ length: 10 }, (_, i) => chunk(`c${i}`, 1 - i * 0.05));
    expect(rrfMergeMulti([list], 5)).toHaveLength(5);
  });
});

describe('RAGSearchService - decomposed path (issue #65)', () => {
  let decompositionDb: DatabaseService;

  beforeEach(() => {
    decompositionDb = new DatabaseService(':memory:');
  });

  afterEach(() => {
    decompositionDb.close();
  });

  it('fans out per sub-query and merges results via rrfMergeMulti', async () => {
    const mockDecomp = {
      decompose: vi.fn().mockResolvedValue(['How is damage calculated?', 'How does initiative work?']),
    } as unknown as QueryDecompositionService;
    const mockHyDE = {
      expand: vi.fn().mockResolvedValue('should not be called'),
      isConceptualQuery: vi.fn().mockReturnValue(false),
    } as unknown as HyDEService;
    const mockVec = { search: vi.fn().mockResolvedValue([]), healthCheck: vi.fn(), generateEmbeddings: vi.fn().mockResolvedValue([]) } as unknown as VectorizationService;
    const svc = new RAGSearchService(mockVec, decompositionDb, mockHyDE, mockDecomp);

    const result = await svc.search({ query: 'how do damage and initiative work' });

    expect(mockDecomp.decompose).toHaveBeenCalledWith('how do damage and initiative work', undefined);
    // HyDE must NOT be called on sub-queries — they are already LLM-refined
    expect(mockHyDE.expand).not.toHaveBeenCalled();
    expect(result).toHaveProperty('chunks');
    expect(result).toHaveProperty('entities');
    expect(result.query).toBe('how do damage and initiative work');
  });

  it('falls through to normal path when decompose returns a single query', async () => {
    const mockDecomp = {
      decompose: vi.fn().mockResolvedValue(['how do damage and initiative work']),
    } as unknown as QueryDecompositionService;
    const mockHyDE = {
      expand: vi.fn().mockResolvedValue('hypothetical passage'),
      isConceptualQuery: vi.fn().mockReturnValue(false),
    } as unknown as HyDEService;
    const mockVec = { search: vi.fn().mockResolvedValue([]), healthCheck: vi.fn(), generateEmbeddings: vi.fn().mockResolvedValue([]) } as unknown as VectorizationService;
    const svc = new RAGSearchService(mockVec, decompositionDb, mockHyDE, mockDecomp);

    await svc.search({ query: 'how do damage and initiative work' });

    // Normal path: HyDE expand() called for vector query
    expect(mockHyDE.expand).toHaveBeenCalledWith('how do damage and initiative work');
  });

  it('passes campaign_id to decompose()', async () => {
    const mockDecomp = {
      decompose: vi.fn().mockResolvedValue(['Sub A']),
    } as unknown as QueryDecompositionService;
    const mockVec = { search: vi.fn().mockResolvedValue([]), healthCheck: vi.fn(), generateEmbeddings: vi.fn().mockResolvedValue([]) } as unknown as VectorizationService;
    const svc = new RAGSearchService(mockVec, decompositionDb, undefined, mockDecomp);

    await svc.search({ query: 'test', campaign_id: CAMPAIGN_ID });

    expect(mockDecomp.decompose).toHaveBeenCalledWith('test', CAMPAIGN_ID);
  });
});

describe('RAGSearchService - source weighting (issue #65)', () => {
  let weightDb: DatabaseService;

  beforeEach(() => {
    weightDb = new DatabaseService(':memory:');
  });

  afterEach(() => {
    weightDb.close();
  });

  it('boosts chunks from a FAQ source (corebookfaqv13) by 1.1 (#349)', async () => {
    const now = new Date().toISOString();
    weightDb.getDatabase().prepare(
      `INSERT INTO documents (id, filename, file_hash, uploaded_at, status, source_type, source_name, scope)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
    ).run('faq-doc-1', 'faq.pdf', 'hash-faq', now, 'ready', 'pdf', 'corebookfaqv13', 'global');

    const faqChunk: ChunkResult = {
      chunk_id: '11111111-1111-4111-8111-111111111111',
      content: 'FAQ content',
      score: 0.05,
      metadata: { document_id: 'faq-doc-1', chunk_index: 0, page_start: 1, page_end: 1, filename: 'faq.pdf' },
    };
    const mockVec = { search: vi.fn().mockResolvedValue([faqChunk]), healthCheck: vi.fn(), generateEmbeddings: vi.fn().mockResolvedValue([]) } as unknown as VectorizationService;
    const svc = new RAGSearchService(mockVec, weightDb);

    const result = await svc.search({ query: 'damage rules' });

    // rrfMerge assigns rank-based scores (1/(RRF_K+rank+1)); weight is applied on top
    const rrfScore = 1 / (RRF_K + 0 + 1);
    const returned = result.chunks.find(c => c.metadata.filename === 'faq.pdf');
    expect(returned).toBeDefined();
    expect(returned!.score).toBeCloseTo(rrfScore * 1.1, 5);
  });

  it('does not adjust score for primary sourcebooks (source_name without faq)', async () => {
    const now = new Date().toISOString();
    weightDb.getDatabase().prepare(
      `INSERT INTO documents (id, filename, file_hash, uploaded_at, status, source_type, source_name, scope)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
    ).run('core-doc-1', 'core.pdf', 'hash-core', now, 'ready', 'pdf', 'cyberpunk-red', 'global');

    const coreChunk: ChunkResult = {
      chunk_id: '22222222-2222-4222-8222-222222222222',
      content: 'Core rulebook content',
      score: 0.04,
      metadata: { document_id: 'core-doc-1', chunk_index: 0, page_start: 5, page_end: 5, filename: 'core.pdf' },
    };
    const mockVec = { search: vi.fn().mockResolvedValue([coreChunk]), healthCheck: vi.fn(), generateEmbeddings: vi.fn().mockResolvedValue([]) } as unknown as VectorizationService;
    const svc = new RAGSearchService(mockVec, weightDb);

    const result = await svc.search({ query: 'damage rules' });

    const rrfScore = 1 / (RRF_K + 0 + 1);
    const returned = result.chunks.find(c => c.metadata.filename === 'core.pdf');
    expect(returned).toBeDefined();
    expect(returned!.score).toBeCloseTo(rrfScore, 5);
  });

  it('ranks a FAQ chunk above core rulebook text it trails in vector order (#349)', async () => {
    const now = new Date().toISOString();
    weightDb.getDatabase().prepare(
      `INSERT INTO documents (id, filename, file_hash, uploaded_at, status, source_type, source_name, scope)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
    ).run('faq-doc-2', 'faq.pdf', 'hash-faq2', now, 'ready', 'pdf', 'corebookfaqv13', 'global');
    weightDb.getDatabase().prepare(
      `INSERT INTO documents (id, filename, file_hash, uploaded_at, status, source_type, source_name, scope)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
    ).run('core-doc-2', 'core.pdf', 'hash-core2', now, 'ready', 'pdf', 'cyberpunk-red', 'global');

    // Core is first in vector order (RRF 1/61 vs 1/62); the FAQ boost (1/62 x 1.1) puts the FAQ chunk first
    const faqChunk: ChunkResult = {
      chunk_id: '33333333-3333-4333-8333-333333333333',
      content: 'FAQ content',
      score: 0.06,
      metadata: { document_id: 'faq-doc-2', chunk_index: 0, page_start: 1, page_end: 1, filename: 'faq.pdf' },
    };
    const coreChunk: ChunkResult = {
      chunk_id: '44444444-4444-4444-8444-444444444444',
      content: 'Core rulebook content',
      score: 0.06,
      metadata: { document_id: 'core-doc-2', chunk_index: 0, page_start: 5, page_end: 5, filename: 'core.pdf' },
    };
    const mockVec = {
      search: vi.fn().mockResolvedValue([coreChunk, faqChunk]),
      healthCheck: vi.fn(),
      generateEmbeddings: vi.fn().mockResolvedValue([]),
    } as unknown as VectorizationService;
    const svc = new RAGSearchService(mockVec, weightDb);

    const result = await svc.search({ query: 'damage rules' });

    const indices = { faq: -1, core: -1 };
    result.chunks.forEach((c, i) => {
      if (c.metadata.filename === 'faq.pdf') indices.faq = i;
      if (c.metadata.filename === 'core.pdf') indices.core = i;
    });
    expect(indices.core).toBeGreaterThanOrEqual(0);
    expect(indices.faq).toBeGreaterThanOrEqual(0);
    expect(indices.faq).toBeLessThan(indices.core);
  });
});

describe('RAGSearchService with RerankService', () => {
  let rerankDb: DatabaseService;
  const RERANK_DB_DIR = './test-data-rag-rerank';
  const RERANK_DB = path.join(RERANK_DB_DIR, 'test.sqlite');

  beforeEach(() => {
    if (fs.existsSync(RERANK_DB_DIR)) fs.rmSync(RERANK_DB_DIR, { recursive: true });
    rerankDb = new DatabaseService(RERANK_DB);

    const now = new Date().toISOString();
    rerankDb.getDatabase().prepare(
      'INSERT OR IGNORE INTO campaigns (id, name, created_at, tone, corpo_heat_decay, reputation_base) VALUES (?, ?, ?, ?, ?, ?)'
    ).run(CAMPAIGN_ID, 'Test Campaign', now, 'gritty', 0.1, 0);
    rerankDb.getDatabase().prepare(
      'INSERT INTO documents (id, campaign_id, filename, file_hash, uploaded_at, status, source_type) VALUES (?, ?, ?, ?, ?, ?, ?)'
    ).run('doc-r', CAMPAIGN_ID, 'test.pdf', 'hash-r', now, 'ready', 'pdf');
    rerankDb.getDatabase().prepare(
      'INSERT INTO text_chunks (id, document_id, chunk_index, content, page_start, page_end, token_count) VALUES (?, ?, ?, ?, ?, ?, ?)'
    ).run('chunk-r1', 'doc-r', 0, 'Armor rules content', 1, 2, 50);
    rerankDb.getDatabase().prepare(
      'INSERT INTO text_chunks (id, document_id, chunk_index, content, page_start, page_end, token_count) VALUES (?, ?, ?, ?, ?, ?, ?)'
    ).run('chunk-r2', 'doc-r', 1, 'Selling rules content', 3, 4, 50);
  });

  afterEach(() => {
    rerankDb.close();
    if (fs.existsSync(RERANK_DB_DIR)) fs.rmSync(RERANK_DB_DIR, { recursive: true });
  });

  it('calls reranker with original query (not HyDE-expanded) on single-query path', async () => {
    const chunk1: ChunkResult = {
      chunk_id: 'chunk-r1', content: 'Armor rules', score: 0.9,
      metadata: { document_id: 'doc-r', chunk_index: 0, page_start: 1, page_end: 2, filename: 'test.pdf' },
    };
    const chunk2: ChunkResult = {
      chunk_id: 'chunk-r2', content: 'Selling rules', score: 0.7,
      metadata: { document_id: 'doc-r', chunk_index: 1, page_start: 3, page_end: 4, filename: 'test.pdf' },
    };

    const mockVec = {
      search: vi.fn().mockResolvedValue([chunk1, chunk2]),
      healthCheck: vi.fn(),
      generateEmbeddings: vi.fn().mockResolvedValue([]),
    } as unknown as VectorizationService;

    const mockReranker = {
      rerankWithStatus: vi.fn().mockResolvedValue({ chunks: [chunk2, chunk1], reranked: true }),
      isEnabled: vi.fn().mockReturnValue(true),
    } as unknown as RerankService;

    const svc = new RAGSearchService(mockVec, rerankDb, undefined, undefined, mockReranker);
    await svc.search({ query: 'selling items' });

    expect(mockReranker.rerankWithStatus).toHaveBeenCalledWith(
      'selling items',
      expect.any(Array),
      expect.any(Number)
    );
  });

  it('applies reranker on decomposed path with original query', async () => {
    const chunk1: ChunkResult = {
      chunk_id: 'chunk-r1', content: 'Armor rules', score: 0.9,
      metadata: { document_id: 'doc-r', chunk_index: 0, page_start: 1, page_end: 2, filename: 'test.pdf' },
    };

    const mockVec = {
      search: vi.fn().mockResolvedValue([chunk1]),
      healthCheck: vi.fn(),
      generateEmbeddings: vi.fn().mockResolvedValue([]),
    } as unknown as VectorizationService;

    const mockDecomp = {
      decompose: vi.fn().mockResolvedValue(['sub-query A', 'sub-query B']),
    } as unknown as QueryDecompositionService;

    const mockReranker = {
      rerankWithStatus: vi.fn().mockResolvedValue({ chunks: [chunk1], reranked: true }),
      isEnabled: vi.fn().mockReturnValue(true),
    } as unknown as RerankService;

    const svc = new RAGSearchService(mockVec, rerankDb, undefined, mockDecomp, mockReranker);
    await svc.search({ query: 'compound multi-hop question' });

    expect(mockReranker.rerankWithStatus).toHaveBeenCalledWith(
      'compound multi-hop question',
      expect.any(Array),
      expect.any(Number)
    );
  });

  it('falls back to RRF order when no reranker configured', async () => {
    const chunk1: ChunkResult = {
      chunk_id: 'chunk-r1', content: 'Armor rules', score: 0.9,
      metadata: { document_id: 'doc-r', chunk_index: 0, page_start: 1, page_end: 2, filename: 'test.pdf' },
    };
    const chunk2: ChunkResult = {
      chunk_id: 'chunk-r2', content: 'Selling rules', score: 0.7,
      metadata: { document_id: 'doc-r', chunk_index: 1, page_start: 3, page_end: 4, filename: 'test.pdf' },
    };

    const mockVec = {
      search: vi.fn().mockResolvedValue([chunk1, chunk2]),
      healthCheck: vi.fn(),
      generateEmbeddings: vi.fn().mockResolvedValue([]),
    } as unknown as VectorizationService;

    // No reranker injected
    const svc = new RAGSearchService(mockVec, rerankDb);
    const result = await svc.search({ query: 'test query', max_results: 2 });

    // Should return results without throwing
    expect(result.chunks).toBeDefined();
  });
});

// Helper to build a minimal ChunkResult for mmrSelect tests
function makeChunk(id: string, score = 1.0): ChunkResult {
  return {
    chunk_id: id,
    content: `content of ${id}`,
    score,
    metadata: { document_id: 'doc1', chunk_index: 0, page_start: 1, page_end: 1, filename: 'test.pdf' },
  };
}

describe('mmrSelect', () => {
  // Epic #361 audit follow-through (Fix E): a NaN MMR score never selects index -1.
  it('all-NaN embeddings: returns k distinct defined chunks in relevance (input) order, never undefined', () => {
    const chunks = [makeChunk('a'), makeChunk('b'), makeChunk('c')];
    const nan = [NaN, NaN, NaN];
    const result = mmrSelect(chunks, nan, [nan, nan, nan], 2);
    expect(result.map(c => c?.chunk_id)).toEqual(['a', 'b']);
  });

  it('NaN embeddings with k above the candidate count: every candidate once, no undefined', () => {
    const chunks = [makeChunk('a'), makeChunk('b')];
    const nan = [NaN, NaN];
    const result = mmrSelect(chunks, nan, [nan, nan], 5);
    expect(result.map(c => c?.chunk_id)).toEqual(['a', 'b']);
  });

  it('returns empty array for empty candidates', () => {
    expect(mmrSelect([], [1, 0], [], 3)).toEqual([]);
  });

  it('k > candidates.length: returns all candidates without error', () => {
    const chunks = [makeChunk('a'), makeChunk('b')];
    const qEmbed = [1, 0, 0];
    const cEmbeds = [[1, 0, 0], [0, 1, 0]];
    const result = mmrSelect(chunks, qEmbed, cEmbeds, 5);
    expect(result).toHaveLength(2);
  });

  it('lambda=1.0: selects by pure relevance (highest cosine to query first)', () => {
    const chunks = [makeChunk('low'), makeChunk('high')];
    const qEmbed = [0, 1, 0];
    // high: perfect match, low: no match
    const cEmbeds = [[1, 0, 0], [0, 1, 0]];
    const result = mmrSelect(chunks, qEmbed, cEmbeds, 2, 1.0);
    expect(result[0].chunk_id).toBe('high');
    expect(result[1].chunk_id).toBe('low');
  });

  it('lambda=0.0: avoids selecting near-duplicate chunks', () => {
    // chunk A and B are near-duplicates; C is different
    const chunks = [makeChunk('a'), makeChunk('b'), makeChunk('c')];
    const qEmbed = [1, 0, 0];
    const cEmbeds = [
      [1, 0, 0],   // a: identical to query
      [0.99, 0.14, 0],  // b: near-duplicate of a
      [0, 1, 0],   // c: different direction
    ];
    const result = mmrSelect(chunks, qEmbed, cEmbeds, 2, 0.0);
    // With lambda=0, diversity dominates. After first selection, b should score low (near-dupe of a)
    const ids = result.map(r => r.chunk_id);
    expect(ids).not.toEqual(['a', 'b']);
  });

  it('lambda=0.7 (default): relevance dominates over diversity', () => {
    // At lambda=0.7: a selected first (relevance=1.0, score=0.7).
    // b: 0.7*1.0 - 0.3*1.0 = 0.4 (penalised but still beats c: 0.7*0.0 - 0.3*0.0 = 0.0).
    // Confirms default lambda favours relevant results over maximum diversity.
    const chunks = [makeChunk('a'), makeChunk('b'), makeChunk('c')];
    const qEmbed = [1, 0, 0];
    const cEmbeds = [
      [1, 0, 0],  // a: highly relevant
      [1, 0, 0],  // b: near-duplicate of a
      [0, 1, 0],  // c: different topic, zero relevance
    ];
    const result = mmrSelect(chunks, qEmbed, cEmbeds, 2, MMR_LAMBDA_DEFAULT);
    const ids = result.map(r => r.chunk_id);
    expect(ids[0]).toBe('a');
    expect(ids[1]).toBe('b'); // relevance wins at lambda=0.7
    expect(result).toHaveLength(2);
  });

  it('lambda=0.3: diversity dominates, avoids near-duplicate', () => {
    // At lambda=0.3: a selected first.
    // b: 0.3*1.0 - 0.7*1.0 = -0.4 vs c: 0.3*0.0 - 0.7*0.0 = 0.0 → c wins.
    const chunks = [makeChunk('a'), makeChunk('b'), makeChunk('c')];
    const qEmbed = [1, 0, 0];
    const cEmbeds = [
      [1, 0, 0],  // a: highly relevant
      [1, 0, 0],  // b: near-duplicate of a
      [0, 1, 0],  // c: different topic
    ];
    const result = mmrSelect(chunks, qEmbed, cEmbeds, 2, 0.3);
    const ids = result.map(r => r.chunk_id);
    expect(ids[0]).toBe('a');
    expect(ids[1]).toBe('c'); // diversity wins at lambda=0.3
  });

  it('zero-norm embedding: denom=0 returns similarity=0, no crash', () => {
    const chunks = [makeChunk('a'), makeChunk('b')];
    const qEmbed = [0, 0, 0]; // zero-norm query
    const cEmbeds = [[1, 0, 0], [0, 1, 0]];
    expect(() => mmrSelect(chunks, qEmbed, cEmbeds, 2)).not.toThrow();
    expect(mmrSelect(chunks, qEmbed, cEmbeds, 2)).toHaveLength(2);
  });

  it('#350: uses the given relevance (weighted score) instead of cosine when provided', () => {
    // lambda 0.7, k 1: catalog 0.7 x 0.8 = 0.56 < book 0.7 x 1.0 = 0.70 (cosine ties at 1.0 for both).
    const chunks = [makeChunk('catalog', 0.8), makeChunk('book', 1.0)];
    const result = mmrSelect(chunks, [1, 0, 0], [[1, 0, 0], [1, 0, 0]], 1, 0.7, [0.8, 1.0]);
    expect(result.map(r => r.chunk_id)).toEqual(['book']);
  });

  it('#350: a non-finite relevance falls back to cosine (never an undefined pick)', () => {
    // relevance NaN for both: cosine decides; 'near' (cos 1.0) beats 'far' (cos 0.0).
    const chunks = [makeChunk('far'), makeChunk('near')];
    const result = mmrSelect(chunks, [1, 0, 0], [[0, 1, 0], [1, 0, 0]], 1, 0.7, [Number.NaN, Number.NaN]);
    expect(result.map(r => r.chunk_id)).toEqual(['near']);
  });

  it('dimension mismatch: vectors of different lengths return similarity=0, no crash', () => {
    const chunks = [makeChunk('a'), makeChunk('b')];
    const qEmbed = [1, 0]; // 2-d
    const cEmbeds = [[1, 0, 0], [0, 1, 0]]; // 3-d — mismatch
    expect(() => mmrSelect(chunks, qEmbed, cEmbeds, 2)).not.toThrow();
    expect(mmrSelect(chunks, qEmbed, cEmbeds, 2)).toHaveLength(2);
  });
});
