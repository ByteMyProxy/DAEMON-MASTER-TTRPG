import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { VectorizationService } from './VectorizationService.js';
import { ChromaDBService } from './chromadb.js';
import { DatabaseService } from '../database/sqlite.js';
import fs from 'fs';
import path from 'path';

const TEST_DB_DIR = './test-data-vector';
const TEST_DB = path.join(TEST_DB_DIR, 'test.sqlite');

let db: DatabaseService;
let vectorService: VectorizationService;
let mockChromadb: ChromaDBService;

beforeEach(() => {
  if (fs.existsSync(TEST_DB_DIR)) {
    fs.rmSync(TEST_DB_DIR, { recursive: true });
  }

  db = new DatabaseService(TEST_DB);

  // Create mock ChromaDB service
  mockChromadb = {
    isHealthy: vi.fn().mockResolvedValue(true),
    addDocuments: vi.fn().mockResolvedValue(undefined),
    generateEmbeddings: vi.fn().mockResolvedValue([[0.1, 0.2, 0.3]]),
    query: vi.fn().mockResolvedValue({
      ids: [['chunk-1', 'chunk-2']],
      documents: [['text 1', 'text 2']],
      metadatas: [[
        { document_id: 'doc-1', chunk_index: '0', page_start: '1', page_end: '1', filename: 'test.pdf' },
        { document_id: 'doc-1', chunk_index: '1', page_start: '1', page_end: '2', filename: 'test.pdf' },
      ]],
      distances: [[0.1, 0.3]],
    }),
    deleteDocuments: vi.fn().mockResolvedValue(undefined),
    countDocuments: vi.fn().mockResolvedValue(5),
    getOrCreateCollection: vi.fn().mockResolvedValue({}),
  } as unknown as ChromaDBService;

  vectorService = new VectorizationService(mockChromadb, db);
});

afterEach(() => {
  db.close();
  if (fs.existsSync(TEST_DB_DIR)) {
    fs.rmSync(TEST_DB_DIR, { recursive: true });
  }
});

describe('VectorizationService - vectorize', () => {
  it('vectorizes chunks in batches', async () => {
    const now = new Date().toISOString();
    db.getDatabase().prepare(
      'INSERT INTO campaigns (id, name, created_at, tone, corpo_heat_decay, reputation_base) VALUES (?, ?, ?, ?, ?, ?)'
    ).run('00000000-0000-4000-8000-000000000001', 'Test', now, 'gritty', 0.1, 0);

    db.getDatabase().prepare(
      'INSERT INTO documents (id, campaign_id, filename, file_hash, uploaded_at, status, source_type) VALUES (?, ?, ?, ?, ?, ?, ?)'
    ).run('doc-1', '00000000-0000-4000-8000-000000000001', 'test.pdf', 'hash', now, 'chunking', 'pdf');

    const chunks = [
      { id: 'c1', document_id: 'doc-1', chunk_index: 0, content: 'text 1', page_start: 1, page_end: 1, token_count: 2 },
      { id: 'c2', document_id: 'doc-1', chunk_index: 1, content: 'text 2', page_start: 1, page_end: 2, token_count: 2 },
    ];

    await vectorService.vectorizeDocument(
      { scope: 'campaign', campaignId: '00000000-0000-4000-8000-000000000001' },
      'doc-1',
      chunks,
      'test.pdf'
    );

    expect(mockChromadb.addDocuments).toHaveBeenCalledTimes(1);
    expect(mockChromadb.isHealthy).toHaveBeenCalled();

    // Check status was updated to ready
    const doc = db.getDatabase().prepare('SELECT status FROM documents WHERE id = ?').get('doc-1') as { status: string };
    expect(doc.status).toBe('ready');
  });

  it('throws ServiceUnavailableError when ChromaDB is down', async () => {
    (mockChromadb.isHealthy as ReturnType<typeof vi.fn>).mockResolvedValue(false);

    await expect(
      vectorService.vectorizeDocument({ scope: 'campaign', campaignId: '00000000-0000-4000-8000-000000000001' }, 'doc-1', [], 'test.pdf')
    ).rejects.toThrow('not available');
  });

  it('builds enriched text and passes pre-computed embeddings to addDocuments', async () => {
    const mockChunks = [
      {
        id: 'chunk-1',
        document_id: 'doc-1',
        chunk_index: 0,
        content: 'Initiative rules content',
        page_start: 1,
        page_end: 1,
        token_count: 6,
        section_title: 'Initiative',
        section_path: 'Combat Rules > Initiative',
      },
    ];

    await vectorService.vectorizeDocument(
      { scope: 'campaign', campaignId: '00000000-0000-4000-8000-000000000001' },
      'doc-1',
      mockChunks,
      'combat.pdf'
    );

    // generateEmbeddings was called with enriched text (not raw content)
    expect(mockChromadb.generateEmbeddings).toHaveBeenCalledWith([
      'Source: combat.pdf | Section: Combat Rules > Initiative\n\nInitiative rules content',
    ]);

    // addDocuments was called with 5 args including embeddings
    expect(mockChromadb.addDocuments).toHaveBeenCalledWith(
      expect.any(String),
      ['Initiative rules content'],
      expect.any(Array),
      ['chunk-1'],
      [[0.1, 0.2, 0.3]]
    );
  });
});

describe('VectorizationService - search', () => {
  it('returns ranked results with similarity scores', async () => {
    const results = await vectorService.search(
      { scope: 'campaign', campaignId: '00000000-0000-4000-8000-000000000001' },
      'test query'
    );

    expect(results).toHaveLength(2);
    expect(results[0].chunk_id).toBe('chunk-1');
    expect(results[0].score).toBeCloseTo(0.9); // 1 - 0.1
    expect(results[1].score).toBeCloseTo(0.7); // 1 - 0.3
    expect(results[0].metadata.filename).toBe('test.pdf');
  });

  it('rejects empty query', async () => {
    await expect(
      vectorService.search({ scope: 'campaign', campaignId: '00000000-0000-4000-8000-000000000001' }, '  ')
    ).rejects.toThrow('empty');
  });

  it('rejects invalid campaign UUID', async () => {
    await expect(
      vectorService.search({ scope: 'campaign', campaignId: 'not-a-uuid' }, 'test query')
    ).rejects.toThrow('Invalid campaign ID');
  });

  it('returns empty array when ChromaDB is unavailable', async () => {
    (mockChromadb.query as ReturnType<typeof vi.fn>).mockRejectedValue(new Error('connection refused'));

    const results = await vectorService.search(
      { scope: 'campaign', campaignId: '00000000-0000-4000-8000-000000000001' },
      'test query'
    );

    expect(results).toHaveLength(0);
  });
});

describe('VectorizationService - health', () => {
  it('returns healthy status', async () => {
    const health = await vectorService.healthCheck();
    expect(health.healthy).toBe(true);
  });

  it('returns unhealthy when ChromaDB is down', async () => {
    (mockChromadb.isHealthy as ReturnType<typeof vi.fn>).mockResolvedValue(false);
    const health = await vectorService.healthCheck();
    expect(health.healthy).toBe(false);
  });
});
