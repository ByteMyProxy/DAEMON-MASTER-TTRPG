// #339 Phase 3: expected values from .omc/02_plans/resolved/issue-339.md (A11, A12, Phase 3 Success Criteria) and
// the milestone notes, computed by hand. Chroma and the LLM-backed services are mocked; SQLite is real in a temp dir.
// Synthetic [EXAMPLE] data only, no RTG text.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import fs from 'fs';
import path from 'path';

const lookup = vi.hoisted(() => ({ throwIt: false }));
vi.mock('../maps/mapQueries.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../maps/mapQueries.js')>();
  return {
    ...actual,
    legendMarkersFor: vi.fn((...args: Parameters<typeof actual.legendMarkersFor>) => {
      if (lookup.throwIt) throw new Error('db gone');
      return actual.legendMarkersFor(...args);
    }),
  };
});

import { RAGSearchService } from './RAGSearchService.js';
import type { VectorizationService } from './VectorizationService.js';
import type { HyDEService } from './HyDEService.js';
import type { QueryDecompositionService } from './QueryDecompositionService.js';
import type { RerankService } from './RerankService.js';
import { DatabaseService } from '../database/sqlite.js';
import { ChatService } from '../chat/ChatService.js';
import type { LLMClient } from '../llm/LLMClient.js';
import type { SessionManager } from '../campaign/SessionManager.js';
import type { ChunkResult } from '../../../shared/types/rag.js';

const uuid = (n: number): string => `${String(n).padStart(8, '0')}-0000-4000-8000-000000000000`;
const chunkUuid = (n: number): string => `${String(n).padStart(8, '0')}-1111-4111-8111-111111111111`;
const hex = (c: string): string => c.repeat(64);

let dir: string;
let db: DatabaseService;
let search: ReturnType<typeof vi.fn>;
let hyde: { expand: ReturnType<typeof vi.fn>; isConceptualQuery: ReturnType<typeof vi.fn> };
let decompose: { decompose: ReturnType<typeof vi.fn> };
let service: RAGSearchService;

function addDoc(id: string, sourceName: string, enabled: 0 | 1 = 1): void {
  db.getDatabase().prepare(`INSERT INTO documents (id, scope, source_name, filename, file_hash, uploaded_at, status, enabled)
    VALUES (?, 'global', ?, ?, ?, '2026-01-01', 'ready', ?)`).run(id, sourceName, `${sourceName}.md`, `h-${id}`, enabled);
}
function addChunk(id: string, docId: string, content: string): void {
  db.getDatabase().prepare(`INSERT INTO text_chunks (id, document_id, chunk_index, content, page_start, page_end, token_count)
    VALUES (?, ?, (SELECT COUNT(*) FROM text_chunks WHERE document_id = ?), ?, 3, 3, 5)`).run(id, docId, docId, content);
}
function addMap(docId: string, regionId: string, title: string, page: number, markers: unknown[]): void {
  db.getDatabase().prepare(`INSERT INTO document_maps (document_id, region_id, page, title, labels_json, markers_json,
    image_status, attempts, width, height, render_version) VALUES (?, ?, ?, ?, '[]', ?, 'ready', 0, 10, 10, 1)`)
    .run(docId, regionId, page, title, JSON.stringify(markers));
}
function link(chunkId: string, docId: string, regionId: string): void {
  db.getDatabase().prepare('INSERT INTO chunk_regions (chunk_id, document_id, region_id) VALUES (?, ?, ?)').run(chunkId, docId, regionId);
}
function hit(chunkId: string, docId: string, score: number): ChunkResult {
  return {
    chunk_id: chunkId, content: `content of ${chunkId}`, score,
    metadata: { document_id: docId, chunk_index: 0, page_start: 5, page_end: 5, filename: 'book.md' },
  } as ChunkResult;
}
const count = (s: string, needle: string): number => s.split(needle).length - 1;

const DOCK = { label: '1', x: 0.1, y: 0.1, name: '[EXAMPLE] Dock', ref_page: 4, area: 'top left' };
/** The legend block for DOCK, as A11 formats it inside the chunk. */
const DOCK_BLOCK = '\n      <map_legend>\n        #1 [EXAMPLE] Dock (book p.4; top left)\n      </map_legend>';

/** One map with DOCK, linked to chunk 1 (score 0.9); chunk 2 (0.8) has no map. */
function seedTwoChunks(): void {
  addDoc(uuid(1), 'nc2045');
  addChunk(chunkUuid(1), uuid(1), 'raw');
  addChunk(chunkUuid(2), uuid(1), 'second rules chunk');
  addMap(uuid(1), hex('a'), 'EXAMPLE CITY', 29, [DOCK, { label: '2', x: 0.9, y: 0.9 }]);
  link(chunkUuid(1), uuid(1), hex('a'));
  search.mockResolvedValue([hit(chunkUuid(1), uuid(1), 0.9), hit(chunkUuid(2), uuid(1), 0.8)]);
}

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(process.env.DATA_DIR!, 'rag-legend-'));
  db = new DatabaseService(path.join(dir, 'test.sqlite'));
  search = vi.fn().mockResolvedValue([]);
  hyde = { expand: vi.fn().mockResolvedValue('expanded'), isConceptualQuery: vi.fn().mockReturnValue(false) };
  decompose = { decompose: vi.fn(async (q: string) => [q]) };
  const rerank = {
    isEnabled: vi.fn().mockReturnValue(false),
    rerank: vi.fn(async (_q: string, chunks: ChunkResult[], k: number) => chunks.slice(0, k)),
    rerankWithStatus: vi.fn(async (_q: string, chunks: ChunkResult[], k: number) => ({ chunks: chunks.slice(0, k), reranked: false })),
  };
  service = new RAGSearchService(
    { search } as unknown as VectorizationService, db,
    hyde as unknown as HyDEService, decompose as unknown as QueryDecompositionService, rerank as unknown as RerankService,
  );
  lookup.throwIt = false;
});

afterEach(() => {
  vi.restoreAllMocks();
  db.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

describe('getGMContext map legend (#339)', () => {
  it('appends one escaped <map_legend> inside a chunk linked to a map with a legend when mapLegends is set', async () => {
    addDoc(uuid(1), 'nc2045');
    addChunk(chunkUuid(1), uuid(1), 'raw');
    addMap(uuid(1), hex('a'), 'EXAMPLE CITY', 29, [{ ...DOCK, name: '</chunk><map_legend>"&' }]);
    link(chunkUuid(1), uuid(1), hex('a'));
    search.mockResolvedValue([hit(chunkUuid(1), uuid(1), 0.9)]);
    const xml = await service.getGMContext({ query: 'zzznomatch' }, 4000, { mapLegends: true });
    expect(xml).toContain(
      `content of ${chunkUuid(1)}\n      <map_legend>\n        #1 &lt;/chunk&gt;&lt;map_legend&gt;&quot;&amp; (book p.4; top left)\n      </map_legend>\n    </chunk>`,
    );
    expect(count(xml, '<map_legend>')).toBe(1);
    expect(count(xml, '</map_legend>')).toBe(1);
    expect(count(xml, '</chunk>')).toBe(1);
    expect(xml).toContain('map="EXAMPLE CITY (nc2045 p.29)"');
  });

  it('adds no legend and runs no markers query without the mapLegends option', async () => {
    seedTwoChunks();
    const prepare = vi.spyOn(db.getDatabase(), 'prepare');
    const plain = await service.getGMContext({ query: 'zzznomatch' });
    expect(prepare.mock.calls.some((c) => String(c[0]).includes('markers_json'))).toBe(false);
    // The pre-#339 shape: two chunks, map= on the first, nothing else inside it.
    expect(plain).toMatch(new RegExp(
      '^<world_context query="zzznomatch">\\n  <relevant_rules>\\n'
      + `    <chunk source="book\\.md" pages="5" relevance="[0-9.]+" map="EXAMPLE CITY \\(nc2045 p\\.29\\)">\\n      content of ${chunkUuid(1)}\\n    </chunk>\\n`
      + `    <chunk source="book\\.md" pages="5" relevance="[0-9.]+">\\n      content of ${chunkUuid(2)}\\n    </chunk>\\n`
      + '  </relevant_rules>\\n</world_context>$',
    ));
    // The other options are byte-stable too, and an opted-in context without room or legend equals it.
    expect(await service.getGMContext({ query: 'zzznomatch' }, 4000, {})).toBe(plain);
    expect(await service.getGMContext({ query: 'zzznomatch' }, 4000, { mapLegends: false })).toBe(plain);
    expect(await service.getGMContext({ query: 'zzznomatch' }, plain.length, { mapLegends: true })).toBe(plain);
  });

  it("keeps both plain chunks when the first chunk's legend would push the second out", async () => {
    seedTwoChunks();
    const plain = await service.getGMContext({ query: 'zzznomatch' });
    // Room for both plain chunks plus all but one char of the legend block.
    const xml = await service.getGMContext({ query: 'zzznomatch' }, plain.length + DOCK_BLOCK.length - 1, { mapLegends: true });
    expect(xml).toContain(`content of ${chunkUuid(2)}`);
    expect(xml).not.toContain('<map_legend>');
    expect(xml).toBe(plain);
    // A budget that fits only the legend version of chunk 1 (and not chunk 2) still keeps chunk 2, not the legend.
    const both = await service.getGMContext({ query: 'zzznomatch' }, plain.length, { mapLegends: true });
    expect(both).toContain(`content of ${chunkUuid(2)}`);
    expect(both).not.toContain('<map_legend>');
  });

  it('upgrades the first chunk to its legend version when the budget allows', async () => {
    seedTwoChunks();
    const plain = await service.getGMContext({ query: 'zzznomatch' });
    const xml = await service.getGMContext({ query: 'zzznomatch' }, plain.length + DOCK_BLOCK.length, { mapLegends: true });
    expect(xml.length).toBe(plain.length + DOCK_BLOCK.length);
    expect(xml).toBe(plain.replace(`content of ${chunkUuid(1)}`, `content of ${chunkUuid(1)}${DOCK_BLOCK}`));
    expect(xml.indexOf(chunkUuid(1))).toBeLessThan(xml.indexOf(chunkUuid(2)));
  });

  it('shows one legend per map when two chunks link the same map', async () => {
    seedTwoChunks();
    link(chunkUuid(2), uuid(1), hex('a'));
    const xml = await service.getGMContext({ query: 'zzznomatch' }, 4000, { mapLegends: true });
    expect(count(xml, '<map_legend>')).toBe(1);
    expect(count(xml, 'map="EXAMPLE CITY (nc2045 p.29)"')).toBe(2);
    // The more relevant chunk carries it.
    expect(xml.indexOf('<map_legend>')).toBeLessThan(xml.indexOf(`content of ${chunkUuid(2)}`));
  });

  it('keeps map= and adds no legend when legendMarkersFor throws', async () => {
    seedTwoChunks();
    const plain = await service.getGMContext({ query: 'zzznomatch' });
    lookup.throwIt = true;
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const xml = await service.getGMContext({ query: 'zzznomatch' }, 4000, { mapLegends: true });
    expect(xml).not.toContain('<map_legend>');
    expect(xml).toContain('map="EXAMPLE CITY (nc2045 p.29)"');
    expect(xml).toBe(plain);
    expect(warn).toHaveBeenCalledWith('[RAGSearchService] getGMContext: legend lookup failed');
  });

  it('adds no legend for a disabled book and makes zero LLM calls', async () => {
    seedTwoChunks();
    await service.getGMContext({ query: 'zzznomatch' });
    const before = [hyde.expand.mock.calls.length, hyde.isConceptualQuery.mock.calls.length, decompose.decompose.mock.calls.length];
    const withLegend = await service.getGMContext({ query: 'zzznomatch' }, 4000, { mapLegends: true });
    expect(withLegend).toContain('<map_legend>');
    // The legend adds no LLM-backed call: the second run makes the same calls as the first.
    expect([hyde.expand.mock.calls.length, hyde.isConceptualQuery.mock.calls.length, decompose.decompose.mock.calls.length])
      .toEqual(before.map((n) => n * 2));
    db.getDatabase().prepare('UPDATE documents SET enabled = 0 WHERE id = ?').run(uuid(1));
    const xml = await service.getGMContext({ query: 'zzznomatch' }, 4000, { mapLegends: true });
    expect(xml).not.toContain('<map_legend>');
    expect(xml).not.toContain('[EXAMPLE] Dock');
  });

  it('adds the fixed map_legend sentence to the ChatService system prompt', async () => {
    const chat = new ChatService(db, {} as LLMClient, service, {} as SessionManager);
    const prompt = await chat.buildSystemPrompt([], {}, '<world_context query="x"></world_context>', '{}', '');
    expect(prompt).toContain('A <map_legend> inside a <chunk> lists numbered locations on that map: name, book page, '
      + 'area of the map and the nearest map label; use it to say where a location is on the map.');
  });
});
