// #253 Phase 2: catalog hits rank below book text, source weights apply after the cross-encoder reranker, and the GM
// context labels catalog chunks. Expected values are hand-derived (plan Testing Strategy), not read from the code.
// Harness: RAGSearchService over a temp DatabaseService (documents rows for book hits), a vectorService mock whose
// search() returns the hits below (no HyDE/decomposition); a rerankerService mock where stated.
// RRF_K = 60, so a vector-only hit at rank i scores 1 / (61 + i). CATALOG_SOURCE_WEIGHT = 0.8, FAQ weight 0.85.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import fs from 'fs';
import path from 'path';
import { RAGSearchService } from './RAGSearchService.js';
import type { VectorizationService } from './VectorizationService.js';
import type { RerankService } from './RerankService.js';
import { DatabaseService } from '../database/sqlite.js';
import type { ChunkResult } from '../../../shared/types/rag.js';

const uuid = (n: number): string => `${String(n).padStart(8, '0')}-0000-4000-8000-000000000000`;
const chunkUuid = (n: number): string => `${String(n).padStart(8, '0')}-1111-4111-8111-111111111111`;

let dir: string;
let db: DatabaseService;
let search: ReturnType<typeof vi.fn>;

function addDoc(id: string, sourceName: string): void {
  db.getDatabase().prepare(`INSERT INTO documents (id, scope, source_name, filename, file_hash, uploaded_at, status)
    VALUES (?, 'global', ?, ?, ?, '2026-01-01', 'ready')`).run(id, sourceName, `${sourceName}.md`, `h-${id}`);
}
function book(n: number, docId: string, score: number, filename = 'core.pdf', page = 12): ChunkResult {
  return {
    chunk_id: chunkUuid(n), content: `book text ${n}`, score,
    metadata: { document_id: docId, chunk_index: 0, page_start: page, page_end: page, filename },
  };
}
function catalog(slug: string, score: number): ChunkResult {
  return {
    chunk_id: `gamedata:weapons:${slug}`, content: `catalog ${slug}`, score,
    metadata: {
      document_id: '', chunk_index: 0, page_start: 0, page_end: 0,
      filename: 'Game data catalog — weapons', origin: 'catalog',
    },
  };
}
function withReranker(scores: Record<string, number>): RAGSearchService {
  const reranker = {
    isEnabled: () => true,
    rerank: vi.fn(async (_q: string, chunks: ChunkResult[], topK: number) =>
      chunks.map(c => ({ ...c, score: scores[c.chunk_id] })).sort((a, b) => b.score - a.score).slice(0, topK)),
  };
  return new RAGSearchService({ search } as unknown as VectorizationService, db, undefined, undefined,
    reranker as unknown as RerankService);
}
const ids = (chunks: ChunkResult[]): string[] => chunks.map(c => c.chunk_id);

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(process.env.DATA_DIR!, 'rag-trust-'));
  db = new DatabaseService(path.join(dir, 'test.sqlite'));
  search = vi.fn().mockResolvedValue([]);
  addDoc(uuid(1), 'core-rulebook');
});

afterEach(() => {
  db.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

describe('RAGSearchService trust ranking (#253)', () => {
  it('demotes a catalog hit below an adjacent book hit (no reranker)', async () => {
    const gd = catalog('heavy-pistol', 0.80);
    const bk = book(1, uuid(1), 0.79);
    search.mockResolvedValue([gd, bk]);
    const svc = new RAGSearchService({ search } as unknown as VectorizationService, db);
    const { chunks } = await svc.search({ query: 'zzznomatch' });
    expect(ids(chunks)).toEqual([bk.chunk_id, gd.chunk_id]);
    expect(chunks[1].score).toBeCloseTo(0.013115, 6);
    expect(chunks[0].score).toBeCloseTo(0.016129, 6);
  });

  it('applies the catalog weight after the cross-encoder reranker', async () => {
    const gd = catalog('heavy-pistol', 0.80);
    const bk = book(1, uuid(1), 0.79);
    search.mockResolvedValue([gd, bk]);
    const { chunks } = await withReranker({ [gd.chunk_id]: 0.90, [bk.chunk_id]: 0.75 }).search({ query: 'zzznomatch' });
    expect(ids(chunks)).toEqual([bk.chunk_id, gd.chunk_id]);
    expect(chunks[1].score).toBeCloseTo(0.72, 6);
    expect(chunks[0].score).toBeCloseTo(0.75, 6);
  });

  it('keeps a clearly more relevant catalog hit first', async () => {
    const gd = catalog('heavy-pistol', 0.80);
    const bk = book(1, uuid(1), 0.79);
    search.mockResolvedValue([gd, bk]);
    const { chunks } = await withReranker({ [gd.chunk_id]: 0.95, [bk.chunk_id]: 0.70 }).search({ query: 'zzznomatch' });
    expect(ids(chunks)).toEqual([gd.chunk_id, bk.chunk_id]);
    expect(chunks[0].score).toBeCloseTo(0.76, 6);
  });

  it('applies the FAQ weight after the reranker too (mechanism test with the existing FAQ key)', async () => {
    addDoc(uuid(2), 'core-rulebook-faq');
    const faq = book(2, uuid(2), 0.80, 'faq.md');
    const core = book(1, uuid(1), 0.79);
    search.mockResolvedValue([faq, core]);
    const { chunks } = await withReranker({ [faq.chunk_id]: 0.90, [core.chunk_id]: 0.80 }).search({ query: 'zzznomatch' });
    expect(ids(chunks)).toEqual([core.chunk_id, faq.chunk_id]);
    expect(chunks[1].score).toBeCloseTo(0.765, 6);
  });

  it('does not change the returned set when no reranker and no MMR', async () => {
    const gd1 = catalog('heavy-pistol', 0.9);
    const gd2 = catalog('medium-pistol', 0.85);
    const b1 = book(1, uuid(1), 0.8);
    const b2 = book(2, uuid(1), 0.7);
    const b3 = book(3, uuid(1), 0.6);
    search.mockResolvedValue([gd1, gd2, b1, b2, b3]);
    const svc = new RAGSearchService({ search } as unknown as VectorizationService, db);
    const { chunks } = await svc.search({ query: 'zzznomatch', max_results: 5 });
    // RRF: gd1 1/61, gd2 1/62, b1 1/63, b2 1/64, b3 1/65; weighted gd1 0.013115, gd2 0.012903 < b3 0.015385
    expect(ids(chunks)).toEqual([b1.chunk_id, b2.chunk_id, b3.chunk_id, gd1.chunk_id, gd2.chunk_id]);
  });
});

describe('getGMContext catalog labelling (#253)', () => {
  it('marks catalog chunks with origin="catalog" and no pages attribute', async () => {
    search.mockResolvedValue([catalog('heavy-pistol', 0.8)]);
    const svc = new RAGSearchService({ search } as unknown as VectorizationService, db);
    const xml = await svc.getGMContext({ query: 'zzznomatch' });
    expect(xml).toContain('<chunk source="Game data catalog — weapons" origin="catalog" relevance="');
    expect(xml).not.toContain('pages="0"');
  });

  it('leaves book chunks unchanged', async () => {
    search.mockResolvedValue([book(1, uuid(1), 0.8)]);
    const svc = new RAGSearchService({ search } as unknown as VectorizationService, db);
    const xml = await svc.getGMContext({ query: 'zzznomatch' });
    expect(xml).toContain('<chunk source="core.pdf" pages="12" relevance="');
    expect(xml).not.toContain('origin=');
  });
});
