// Tests for #273 (plan .omc/02_plans/issue-273.md P4 "Search"). Expected values come from the plan, not from the code.
// Fixtures are synthetic: no RTG text.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import fs from 'fs';
import path from 'path';
import { RAGSearchService, MAX_GLOBAL_SOURCES } from './RAGSearchService.js';
import type { VectorizationService, CollectionTarget } from './VectorizationService.js';
import type { HyDEService } from './HyDEService.js';
import type { QueryDecompositionService } from './QueryDecompositionService.js';
import { DatabaseService } from '../database/sqlite.js';
import type { ChunkResult } from '../../../shared/types/rag.js';

const uuid = (n: number): string => `${String(n).padStart(8, '0')}-0000-4000-8000-000000000000`;
const chunkUuid = (n: number): string => `${String(n).padStart(8, '0')}-1111-4111-8111-111111111111`;

let dir: string;
let db: DatabaseService;
let search: ReturnType<typeof vi.fn>;
let service: RAGSearchService;

function addDoc(id: string, sourceName: string, status = 'ready'): void {
  db.getDatabase().prepare(`INSERT INTO documents (id, scope, source_name, filename, file_hash, uploaded_at, status)
    VALUES (?, 'global', ?, ?, ?, '2026-01-01', ?)`).run(id, sourceName, `${sourceName}.md`, `h-${id}`, status);
}
function addChunk(id: string, docId: string, content: string, pdf?: [number, number]): void {
  db.getDatabase().prepare(`INSERT INTO text_chunks (id, document_id, chunk_index, content, page_start, page_end, token_count,
    pdf_page_start, pdf_page_end) VALUES (?, ?, (SELECT COUNT(*) FROM text_chunks WHERE document_id = ?), ?, 2, 2, 5, ?, ?)`)
    .run(id, docId, docId, content, pdf?.[0] ?? null, pdf?.[1] ?? null);
}
function hit(chunkId: string, docId: string, score: number, extra: Record<string, unknown> = {}): ChunkResult {
  return {
    chunk_id: chunkId, content: `content of ${chunkId}`, score,
    metadata: { document_id: docId, chunk_index: 0, page_start: 5, page_end: 5, filename: 'book.md', ...extra },
  } as ChunkResult;
}

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(process.env.DATA_DIR!, 'rag-sources-'));
  db = new DatabaseService(path.join(dir, 'test.sqlite'));
  search = vi.fn().mockResolvedValue([]);
  service = new RAGSearchService({ search } as unknown as VectorizationService, db);
});

afterEach(() => {
  db.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

const globalTargets = (): string[] => search.mock.calls
  .map(c => c[0] as CollectionTarget)
  .filter((t): t is { scope: 'global'; sourceName: string } => t.scope === 'global' && t.sourceName !== 'gamedata')
  .map(t => t.sourceName);

describe('RAGSearchService global sources (#273 P4)', () => {
  it('queries all 11 ready global sources (previously capped at 10 with no ORDER BY)', async () => {
    const names = Array.from({ length: 11 }, (_, i) => `book-${String.fromCharCode(107 - i)}`); // book-k .. book-a
    names.forEach((n, i) => addDoc(uuid(i + 1), n));
    addDoc(uuid(50), 'book-errored', 'error');
    await service.search({ query: 'zzznomatch' });
    expect(globalTargets()).toEqual([...names].sort());
    expect(service.globalSourceNames()).toEqual([...names].sort());

    // Cap 32 in source_name order
    for (let i = 0; i < 30; i++) addDoc(uuid(100 + i), `more-${String(i).padStart(2, '0')}`);
    const all = service.globalSourceNames();
    expect(MAX_GLOBAL_SOURCES).toBe(32);
    expect(all).toHaveLength(32);
    expect(all).toEqual([...all].sort());
    expect(all[0]).toBe('book-a');
  });

  it('returns pdf_page_start/pdf_page_end on results', async () => {
    addDoc(uuid(1), 'book-a');
    addChunk(chunkUuid(1), uuid(1), 'vector chunk text', [7, 8]);
    search.mockResolvedValue([hit(chunkUuid(1), uuid(1), 0.9, { pdf_page_start: 7, pdf_page_end: 8 })]);
    const viaVector = await service.search({ query: 'zzznomatch' });
    expect(viaVector.chunks[0].metadata).toMatchObject({ pdf_page_start: 7, pdf_page_end: 8 });

    // BM25-only hit carries the stored columns too
    search.mockResolvedValue([]);
    addChunk(chunkUuid(2), uuid(1), 'quarkwidget synthetic row', [12, 12]);
    const viaBm25 = await service.search({ query: 'quarkwidget' });
    const b = viaBm25.chunks.find(c => c.chunk_id === chunkUuid(2))!;
    expect(b.metadata).toMatchObject({ pdf_page_start: 12, pdf_page_end: 12 });

    // A legacy chunk has none (absent, never 0)
    addChunk(chunkUuid(3), uuid(1), 'legacyterm synthetic', undefined);
    const legacy = (await service.search({ query: 'legacyterm' })).chunks.find(c => c.chunk_id === chunkUuid(3))!;
    expect(legacy.metadata.pdf_page_start).toBeUndefined();
    expect(legacy.metadata.pdf_page_end).toBeUndefined();
  });

  it('drops vector results whose document_id is not a ready row (an error row and a missing row -> 0 of their hits returned)', async () => {
    addDoc(uuid(1), 'book-ready');
    addDoc(uuid(2), 'book-error', 'error');
    addChunk(chunkUuid(1), uuid(1), 'a');
    addChunk(chunkUuid(2), uuid(2), 'b');
    search.mockResolvedValue([
      hit(chunkUuid(1), uuid(1), 0.9),
      hit(chunkUuid(2), uuid(2), 0.8),
      hit(chunkUuid(3), uuid(3), 0.7), // no row at all
      hit('gamedata-weapon-1', '', 0.6), // game data: no document
    ]);
    const prepare = vi.spyOn(db.getDatabase(), 'prepare');
    const result = await service.search({ query: 'zzznomatch' });
    const ids = result.chunks.map(c => c.chunk_id);
    expect(ids).toContain(chunkUuid(1));
    expect(ids).not.toContain(chunkUuid(2));
    expect(ids).not.toContain(chunkUuid(3));
    expect(ids).toContain('gamedata-weapon-1');
    const readyChecks = prepare.mock.calls.filter(c => /status = 'ready' AND id IN/.test(String(c[0])));
    expect(readyChecks).toHaveLength(1);
  });

  it('#438: drops a vector hit whose document_id is a ready row with a non-v4 (v1-shaped) id', async () => {
    const v1 = '0a1b2c3d-4e5f-1a6b-8c7d-0123456789ab';
    addDoc(v1, 'book-v1');
    addDoc(uuid(1), 'book-ready');
    search.mockResolvedValue([hit(chunkUuid(1), v1, 0.9), hit(chunkUuid(2), uuid(1), 0.8)]);
    const ids = (await service.search({ query: 'zzznomatch' })).chunks.map(c => c.chunk_id);
    expect(ids).not.toContain(chunkUuid(1));
    expect(ids).toContain(chunkUuid(2));
  });

  it('#438: a lone hit whose document_id is UUID-shaped but not v4 is dropped even when the batch has no v4 id (fail-closed)', async () => {
    const v1 = '00000000-0000-1000-8000-000000000000';
    addDoc(v1, 'book-v1-only');
    search.mockResolvedValue([hit(chunkUuid(3), v1, 0.9)]);
    const ids = (await service.search({ query: 'zzznomatch' })).chunks.map(c => c.chunk_id);
    expect(ids).not.toContain(chunkUuid(3));
  });

  it("interpolates pdf_page into the GM context pages attribute only when Number.isInteger and >= 1 (metadata '3\" x=\"' -> falls back to the section value)", async () => {
    addDoc(uuid(1), 'book-a');
    search.mockResolvedValue([
      hit(chunkUuid(1), uuid(1), 0.9, { pdf_page_start: '3" x="', pdf_page_end: 3 }),
    ]);
    const forged = await service.getGMContext({ query: 'zzznomatch' });
    expect(forged).toContain('pages="5"');
    expect(forged).not.toContain('x=');

    search.mockResolvedValue([hit(chunkUuid(2), uuid(1), 0.9, { pdf_page_start: 0, pdf_page_end: 0 })]);
    expect(await service.getGMContext({ query: 'zzznomatch' })).toContain('pages="5"');

    search.mockResolvedValue([hit(chunkUuid(3), uuid(1), 0.9, { pdf_page_start: 2.5, pdf_page_end: 3 })]);
    expect(await service.getGMContext({ query: 'zzznomatch' })).toContain('pages="5"');

    search.mockResolvedValue([hit(chunkUuid(4), uuid(1), 0.9, { pdf_page_start: 7, pdf_page_end: 8 })]);
    expect(await service.getGMContext({ query: 'zzznomatch' })).toContain('pages="7-8"');
  });

  it('selfTestRetrieve is scoped to one document and makes no LLM call', async () => {
    const hyde = { expand: vi.fn(), isConceptualQuery: vi.fn().mockReturnValue(false) } as unknown as HyDEService;
    const decompose = { decompose: vi.fn() } as unknown as QueryDecompositionService;
    const svc = new RAGSearchService({ search } as unknown as VectorizationService, db, hyde, decompose);
    addDoc(uuid(1), 'book-new', 'vectorizing'); // e.g. a swap's new row before its commit
    addDoc(uuid(2), 'book-other');
    addChunk(chunkUuid(1), uuid(1), 'zorblax synthetic probe row', [4, 4]);
    addChunk(chunkUuid(2), uuid(2), 'zorblax synthetic probe row elsewhere');
    search.mockResolvedValue([hit(chunkUuid(9), uuid(1), 0.5)]);

    const results = await svc.selfTestRetrieve(uuid(1), 'zorblax', 8);

    expect(search).toHaveBeenCalledTimes(1);
    expect(search).toHaveBeenCalledWith({ scope: 'global', sourceName: 'book-new' }, 'zorblax', 8, uuid(1));
    expect(results.map(r => r.chunk_id).sort()).toEqual([chunkUuid(1), chunkUuid(9)].sort());
    expect(results.every(r => r.metadata.document_id === uuid(1))).toBe(true);
    expect(hyde.expand).not.toHaveBeenCalled();
    expect(decompose.decompose).not.toHaveBeenCalled();
    expect(await svc.selfTestRetrieve(uuid(77), 'zorblax', 8)).toEqual([]);
  });

  it('selfTestBm25 returns child chunk ids of one document only, any status, at most k (<= 20)', () => {
    addDoc(uuid(1), 'book-new', 'vectorizing');
    addDoc(uuid(2), 'book-other');
    for (let i = 0; i < 25; i++) addChunk(chunkUuid(100 + i), uuid(1), `glimmerot synthetic row ${i}`);
    addChunk(chunkUuid(200), uuid(2), 'glimmerot synthetic row elsewhere');

    const ids = service.selfTestBm25(uuid(1), 'glimmerot', 8);
    expect(ids).toHaveLength(8);
    expect(ids.every(id => id.endsWith('-1111-4111-8111-111111111111') && id !== chunkUuid(200))).toBe(true);
    expect(service.selfTestBm25(uuid(1), 'glimmerot', 50)).toHaveLength(20);
    expect(service.selfTestBm25(uuid(2), 'glimmerot', 8)).toEqual([chunkUuid(200)]);
    expect(service.selfTestBm25(uuid(77), 'glimmerot', 8)).toEqual([]);
    expect(() => service.selfTestBm25('not-a-uuid', 'glimmerot', 8)).toThrow(/Invalid document id/);
    expect(search).not.toHaveBeenCalled();
  });
});
