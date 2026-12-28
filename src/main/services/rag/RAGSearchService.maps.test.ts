// Tests for #50 (plan .omc/02_plans/resolved/issue-50.md Phase 3 `mapRetrieve` / `mapsForChunks` and Phase 4 GM
// integration). Expected values come from the plan, not from the code. Fixtures are synthetic: no RTG text.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import fs from 'fs';
import path from 'path';
import { RAGSearchService } from './RAGSearchService.js';
import type { VectorizationService, CollectionTarget } from './VectorizationService.js';
import type { HyDEService } from './HyDEService.js';
import type { QueryDecompositionService } from './QueryDecompositionService.js';
import type { RerankService } from './RerankService.js';
import { DatabaseService } from '../database/sqlite.js';
import { mapsForChunks } from '../maps/mapQueries.js';
import { ChatService } from '../chat/ChatService.js';
import type { LLMClient } from '../llm/LLMClient.js';
import type { SessionManager } from '../campaign/SessionManager.js';
import type { ChunkResult } from '../../../shared/types/rag.js';

const uuid = (n: number): string => `${String(n).padStart(8, '0')}-0000-4000-8000-000000000000`;
const chunkUuid = (n: number): string => `${String(n).padStart(8, '0')}-1111-4111-8111-111111111111`;
const parentUuid = (n: number): string => `${String(n).padStart(8, '0')}-2222-4222-8222-222222222222`;
const hex = (c: string): string => c.repeat(64);

let dir: string;
let db: DatabaseService;
let search: ReturnType<typeof vi.fn>;
let hyde: { expand: ReturnType<typeof vi.fn>; isConceptualQuery: ReturnType<typeof vi.fn> };
let decompose: { decompose: ReturnType<typeof vi.fn> };
let rerank: {
  isEnabled: ReturnType<typeof vi.fn>; rerank: ReturnType<typeof vi.fn>; rerankWithStatus: ReturnType<typeof vi.fn>;
};
let service: RAGSearchService;

function addDoc(id: string, sourceName: string, opts: { status?: string; enabled?: 0 | 1 } = {}): void {
  db.getDatabase().prepare(`INSERT INTO documents (id, scope, source_name, filename, file_hash, uploaded_at, status, enabled)
    VALUES (?, 'global', ?, ?, ?, '2026-01-01', ?, ?)`)
    .run(id, sourceName, `${sourceName}.md`, `h-${id}`, opts.status ?? 'ready', opts.enabled ?? 1);
}
function addParent(id: string, docId: string, content: string): void {
  db.getDatabase().prepare(`INSERT INTO parent_sections (id, document_id, content, page_start, page_end)
    VALUES (?, ?, ?, 3, 3)`).run(id, docId, content);
}
function addChunk(id: string, docId: string, content: string, parentId: string | null = null): void {
  db.getDatabase().prepare(`INSERT INTO text_chunks (id, document_id, chunk_index, content, page_start, page_end, token_count,
    parent_chunk_id) VALUES (?, ?, (SELECT COUNT(*) FROM text_chunks WHERE document_id = ?), ?, 3, 3, 5, ?)`)
    .run(id, docId, docId, content, parentId);
}
function addMap(docId: string, regionId: string, title: string, page: number): void {
  db.getDatabase().prepare(`INSERT INTO document_maps (document_id, region_id, page, title, labels_json, markers_json,
    image_status, attempts, width, height, render_version) VALUES (?, ?, ?, ?, '[]', '[]', 'ready', 0, 10, 10, 1)`)
    .run(docId, regionId, page, title);
}
function link(chunkId: string, docId: string, regionId: string): void {
  db.getDatabase().prepare('INSERT INTO chunk_regions (chunk_id, document_id, region_id) VALUES (?, ?, ?)')
    .run(chunkId, docId, regionId);
}
function hit(chunkId: string, docId: string, score: number, extra: Record<string, unknown> = {}): ChunkResult {
  return {
    chunk_id: chunkId, content: `content of ${chunkId}`, score,
    metadata: { document_id: docId, chunk_index: 0, page_start: 5, page_end: 5, filename: 'book.md', ...extra },
  } as ChunkResult;
}

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(process.env.DATA_DIR!, 'rag-maps-'));
  db = new DatabaseService(path.join(dir, 'test.sqlite'));
  search = vi.fn().mockResolvedValue([]);
  hyde = { expand: vi.fn().mockResolvedValue('expanded'), isConceptualQuery: vi.fn().mockReturnValue(false) };
  decompose = { decompose: vi.fn(async (q: string) => [q]) };
  rerank = {
    isEnabled: vi.fn().mockReturnValue(false),
    rerank: vi.fn(async (_q: string, chunks: ChunkResult[], k: number) => chunks.slice(0, k)),
    rerankWithStatus: vi.fn(async (_q: string, chunks: ChunkResult[], k: number) =>
      ({ chunks: chunks.slice(0, k), reranked: false })),
  };
  service = new RAGSearchService(
    { search } as unknown as VectorizationService, db,
    hyde as unknown as HyDEService, decompose as unknown as QueryDecompositionService, rerank as unknown as RerankService,
  );
});

afterEach(() => {
  db.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

describe('RAGSearchService.mapRetrieve (#50 Phase 3)', () => {
  it('makes zero LLM calls (no HyDE, no decomposition, no reranker) and returns raw chunk ids, not parent sections', async () => {
    addDoc(uuid(1), 'nc2045');
    addParent(parentUuid(1), uuid(1), 'whole section');
    addChunk(chunkUuid(1), uuid(1), 'lightningcats influence zone', parentUuid(1));
    search.mockResolvedValue([hit(chunkUuid(2), uuid(1), 0.9)]);
    addChunk(chunkUuid(2), uuid(1), 'vector only row', parentUuid(1));

    const results = await service.mapRetrieve('lightningcats', 8);

    expect(hyde.expand).not.toHaveBeenCalled();
    expect(hyde.isConceptualQuery).not.toHaveBeenCalled();
    expect(decompose.decompose).not.toHaveBeenCalled();
    expect(rerank.rerank).not.toHaveBeenCalled();
    expect(rerank.rerankWithStatus).not.toHaveBeenCalled();
    expect(results.map(r => r.chunk_id).sort()).toEqual([chunkUuid(1), chunkUuid(2)].sort());
    expect(results.every(r => r.metadata.child_chunk_id === undefined)).toBe(true);
  });

  it('queries every ready global source once with the raw query and never the gamedata collection', async () => {
    addDoc(uuid(1), 'book-a');
    addDoc(uuid(2), 'book-b');
    addDoc(uuid(3), 'book-err', { status: 'error' });
    await service.mapRetrieve('  harbor  ', 5);
    const targets = search.mock.calls.map(c => (c[0] as { sourceName: string }).sourceName);
    expect(targets.sort()).toEqual(['book-a', 'book-b']);
    for (const call of search.mock.calls) {
      expect((call[0] as CollectionTarget).scope).toBe('global');
      expect(call[1]).toBe('harbor');
      expect(call[2]).toBe(5);
    }
  });

  it('clamps k to 1..20', async () => {
    addDoc(uuid(1), 'book-a');
    await service.mapRetrieve('harbor', 0);
    expect(search.mock.calls.at(-1)![2]).toBe(1);
    await service.mapRetrieve('harbor', 100);
    expect(search.mock.calls.at(-1)![2]).toBe(20);
    await service.mapRetrieve('harbor', -5);
    expect(search.mock.calls.at(-1)![2]).toBe(1);
  });

  it('drops vector hits of non-ready documents and survives a failing vector search', async () => {
    addDoc(uuid(1), 'book-a');
    addDoc(uuid(2), 'book-b');
    addChunk(chunkUuid(1), uuid(1), 'a');
    db.getDatabase().prepare("UPDATE documents SET status = 'error' WHERE id = ?").run(uuid(2));
    search.mockImplementation(async (t: { sourceName: string }) => {
      if (t.sourceName === 'book-a') return [hit(chunkUuid(1), uuid(1), 0.9), hit(chunkUuid(5), uuid(2), 0.8)];
      throw new Error('chroma down');
    });
    const results = await service.mapRetrieve('zzznomatch', 8);
    expect(results.map(r => r.chunk_id)).toEqual([chunkUuid(1)]);
  });
});

describe('mapsForChunks (#50 Phase 3)', () => {
  it('matches a raw hit, a child_chunk_id and a sibling child of the same parent; only enabled ready books', () => {
    addDoc(uuid(1), 'nc2045');
    addDoc(uuid(2), 'disabled-book', { enabled: 0 });
    addParent(parentUuid(1), uuid(1), 'section');
    addChunk(chunkUuid(1), uuid(1), 'raw', null);
    addChunk(chunkUuid(2), uuid(1), 'child a', parentUuid(1));
    addChunk(chunkUuid(3), uuid(1), 'child b (sibling)', parentUuid(1));
    addChunk(chunkUuid(4), uuid(2), 'disabled');
    addMap(uuid(1), hex('a'), 'RAW MAP', 10);
    addMap(uuid(1), hex('b'), 'SIBLING MAP', 11);
    addMap(uuid(2), hex('c'), 'HIDDEN MAP', 12);
    link(chunkUuid(1), uuid(1), hex('a'));
    link(chunkUuid(3), uuid(1), hex('b'));
    link(chunkUuid(4), uuid(2), hex('c'));

    const raw = hit(chunkUuid(1), uuid(1), 0.9);
    const parent = hit(parentUuid(1), uuid(1), 0.8, { child_chunk_id: chunkUuid(2) });
    const disabled = hit(chunkUuid(4), uuid(2), 0.7);
    const none = hit(chunkUuid(9), uuid(1), 0.6);
    const out = mapsForChunks(db, [raw, parent, disabled, none], 3);

    expect(out.get(chunkUuid(1))?.map(m => m.title)).toEqual(['RAW MAP']);
    // Accepted (plan Phase 4): a map linked only by a sibling child of the same parent attaches to the section.
    expect(out.get(parentUuid(1))?.map(m => m.title)).toEqual(['SIBLING MAP']);
    expect(out.get(chunkUuid(4)) ?? []).toEqual([]);
    expect(out.get(chunkUuid(9)) ?? []).toEqual([]);
    expect(out.get(chunkUuid(1))![0]).toMatchObject({ document_id: uuid(1), region_id: hex('a'), page: 10, book: 'nc2045' });
  });

  it('matches through child_chunk_id directly and caps at perChunk maps per result', () => {
    addDoc(uuid(1), 'nc2045');
    addParent(parentUuid(1), uuid(1), 'section');
    addChunk(chunkUuid(2), uuid(1), 'child', parentUuid(1));
    for (const c of ['1', '2', '3', '4']) {
      addMap(uuid(1), hex(c), `MAP ${c}`, 20 + Number(c));
      link(chunkUuid(2), uuid(1), hex(c));
    }
    const out = mapsForChunks(db, [hit(parentUuid(1), uuid(1), 0.8, { child_chunk_id: chunkUuid(2) })], 3);
    expect(out.get(parentUuid(1))).toHaveLength(3);
  });

  it('hides maps of a non-ready book and ignores non-UUID ids', () => {
    addDoc(uuid(1), 'nc2045', { status: 'vectorizing' });
    addChunk(chunkUuid(1), uuid(1), 'raw');
    addMap(uuid(1), hex('a'), 'MAP', 3);
    link(chunkUuid(1), uuid(1), hex('a'));
    const out = mapsForChunks(db, [hit(chunkUuid(1), uuid(1), 0.9), hit("x' OR 1=1 --", uuid(1), 0.5)], 3);
    expect(out.size).toBe(0);
  });
});

describe('getGMContext map references (#50 Phase 4)', () => {
  it('adds an escaped map attribute to a chunk linked to a map region (raw hit)', async () => {
    addDoc(uuid(1), 'nc2045');
    addChunk(chunkUuid(1), uuid(1), 'raw');
    addMap(uuid(1), hex('a'), 'NIGHT CITY', 29);
    link(chunkUuid(1), uuid(1), hex('a'));
    search.mockResolvedValue([hit(chunkUuid(1), uuid(1), 0.9)]);
    const xml = await service.getGMContext({ query: 'zzznomatch' });
    expect(xml).toContain('map="NIGHT CITY (nc2045 p.29)"');
  });

  it('XML-escapes a title with & and " (no raw quote can break out of the attribute)', async () => {
    addDoc(uuid(1), 'nc2045');
    addChunk(chunkUuid(1), uuid(1), 'raw');
    addMap(uuid(1), hex('a'), 'Rats & "Cats" <zone>', 7);
    link(chunkUuid(1), uuid(1), hex('a'));
    search.mockResolvedValue([hit(chunkUuid(1), uuid(1), 0.9)]);
    const xml = await service.getGMContext({ query: 'zzznomatch' });
    expect(xml).toContain('map="Rats &amp; &quot;Cats&quot; &lt;zone&gt; (nc2045 p.7)"');
    expect(xml).not.toContain('"Cats"');
  });

  it('adds the attribute to a parent-section result (map linked to a sibling child of the same parent)', async () => {
    addDoc(uuid(1), 'nc2045');
    addParent(parentUuid(1), uuid(1), 'parent section text');
    addChunk(chunkUuid(1), uuid(1), 'child hit', parentUuid(1));
    addChunk(chunkUuid(2), uuid(1), 'sibling with map', parentUuid(1));
    addMap(uuid(1), hex('a'), 'NIGHT CITY', 29);
    link(chunkUuid(2), uuid(1), hex('a'));
    search.mockResolvedValue([hit(chunkUuid(1), uuid(1), 0.9)]);
    const xml = await service.getGMContext({ query: 'zzznomatch' });
    expect(xml).toContain('parent section text');
    expect(xml).toContain('map="NIGHT CITY (nc2045 p.29)"');
  });

  it('uses only the first map when a chunk is linked to several', async () => {
    addDoc(uuid(1), 'nc2045');
    addChunk(chunkUuid(1), uuid(1), 'raw');
    addMap(uuid(1), hex('a'), 'FIRST', 2);
    addMap(uuid(1), hex('b'), 'SECOND', 9);
    link(chunkUuid(1), uuid(1), hex('a'));
    link(chunkUuid(1), uuid(1), hex('b'));
    search.mockResolvedValue([hit(chunkUuid(1), uuid(1), 0.9)]);
    const xml = await service.getGMContext({ query: 'zzznomatch' });
    expect(xml.match(/ map="/g)).toHaveLength(1);
  });

  it('adds no attribute for a map of a disabled book', async () => {
    addDoc(uuid(1), 'nc2045', { enabled: 0 });
    addChunk(chunkUuid(1), uuid(1), 'raw');
    addMap(uuid(1), hex('a'), 'NIGHT CITY', 29);
    link(chunkUuid(1), uuid(1), hex('a'));
    search.mockResolvedValue([hit(chunkUuid(1), uuid(1), 0.9)]);
    const xml = await service.getGMContext({ query: 'zzznomatch' });
    expect(xml).toContain('content of');
    expect(xml).not.toContain('map=');
  });

  it('leaves chunks without a map unchanged', async () => {
    addDoc(uuid(1), 'nc2045');
    addChunk(chunkUuid(1), uuid(1), 'raw');
    search.mockResolvedValue([hit(chunkUuid(1), uuid(1), 0.9)]);
    const xml = await service.getGMContext({ query: 'zzznomatch' });
    expect(xml).toMatch(/<chunk source="book\.md" pages="5" relevance="[0-9.]+">/);
    expect(xml).not.toContain('map=');
  });
});

describe('ChatService system prompt map line (#50 Phase 4)', () => {
  it('tells the GM to cite a chunk map attribute as [map: <value>]', async () => {
    const chat = new ChatService(db, {} as LLMClient, service, {} as SessionManager);
    const prompt = await chat.buildSystemPrompt([], {}, '<world_context query="x"></world_context>', '{}', '');
    expect(prompt).toContain('map');
    expect(prompt).toContain('[map: ');
  });
});
