// Tests for #273 (plan .omc/02_plans/issue-273.md P4 "Chroma primitives", R2/R3).
// Expected values come from the plan, not from the code. Fixtures are synthetic: no RTG text.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import fs from 'fs';
import path from 'path';

type Rec = { id: string; metadata: Record<string, string> };
type Where = { document_id?: { $eq: string } } | undefined;

// In-memory stand-in for the chromadb 3.x client: only what ChromaDBService calls here.
const store = vi.hoisted(() => ({
  collections: new Map<string, Rec[]>(),
  getCalls: [] as Array<{ limit?: number; offset?: number }>,
  failDelete: false,
  getOrCreateCollection: undefined as unknown as ReturnType<typeof vi.fn>,
}));

vi.mock('chromadb', () => {
  class ChromaNotFoundError extends Error {}
  class ChromaClientError extends Error {}
  const matches = (r: Rec, where: Where): boolean =>
    !where?.document_id || r.metadata.document_id === where.document_id.$eq;
  const handle = (name: string) => ({
    async get(args: { where?: Where; limit?: number; offset?: number }) {
      store.getCalls.push({ limit: args.limit, offset: args.offset });
      const all = (store.collections.get(name) ?? []).filter(r => matches(r, args.where));
      const page = all.slice(args.offset ?? 0, (args.offset ?? 0) + (args.limit ?? all.length));
      return { ids: page.map(r => r.id), metadatas: page.map(r => r.metadata) };
    },
    async delete(args: { where?: Where; ids?: string[] }) {
      if (store.failDelete) throw new Error('chroma down');
      const recs = store.collections.get(name) ?? [];
      store.collections.set(name, recs.filter(r => (args.ids ? !args.ids.includes(r.id) : !matches(r, args.where))));
    },
    async add(args: { ids: string[]; metadatas: Record<string, string>[] }) {
      const recs = store.collections.get(name) ?? [];
      args.ids.forEach((id, i) => recs.push({ id, metadata: args.metadatas[i] }));
      store.collections.set(name, recs);
    },
  });
  return {
    ChromaNotFoundError,
    ChromaClientError,
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    ChromaClient: vi.fn(function (this: any) {
      this.heartbeat = vi.fn().mockResolvedValue({});
      this.getOrCreateCollection = vi.fn(async ({ name }: { name: string }) => {
        if (!store.collections.has(name)) store.collections.set(name, []);
        return handle(name);
      });
      store.getOrCreateCollection = this.getOrCreateCollection;
      this.getCollection = vi.fn(async ({ name }: { name: string }) => {
        if (!store.collections.has(name)) throw new ChromaNotFoundError('The requested resource could not be found');
        return handle(name);
      });
      this.listCollections = vi.fn(async () => [...store.collections.keys()]);
    }),
  };
});

import { ChromaDBService } from './chromadb.js';
import { VectorizationService, type CollectionTarget } from './VectorizationService.js';
import { DatabaseService } from '../database/sqlite.js';

const DOC_A = '11111111-1111-4111-8111-111111111111';
const DOC_B = '22222222-2222-4222-8222-222222222222';
const TARGET: CollectionTarget = { scope: 'global', sourceName: 'synthetic-book' };
const COLLECTION = 'global_synthetic-book_chunks';

function seed(name: string, docId: string, n: number): void {
  const recs = store.collections.get(name) ?? [];
  for (let i = 0; i < n; i++) recs.push({ id: `${docId}-${i}`, metadata: { document_id: docId, chunk_index: String(i) } });
  store.collections.set(name, recs);
}
const countIn = (name: string, docId: string): number =>
  (store.collections.get(name) ?? []).filter(r => r.metadata.document_id === docId).length;

let dir: string;
let db: DatabaseService;
let chroma: ChromaDBService;
let vectors: VectorizationService;

beforeEach(() => {
  store.collections.clear();
  store.getCalls.length = 0;
  store.failDelete = false;
  dir = fs.mkdtempSync(path.join(process.env.DATA_DIR!, 'by-document-'));
  db = new DatabaseService(path.join(dir, 'test.sqlite'));
  chroma = new ChromaDBService('http://localhost:8000');
  vectors = new VectorizationService(chroma, db);
});

afterEach(() => {
  db.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

describe('per-document Chroma primitives (#273 P4, Opus D)', () => {
  it('removeVectorsByDocumentId deletes by deleteWhere({ document_id }) although 0 text_chunks rows exist for the id (3 vectors -> 0)', async () => {
    seed(COLLECTION, DOC_A, 3);
    expect((db.getDatabase().prepare('SELECT COUNT(*) AS n FROM text_chunks').get() as { n: number }).n).toBe(0);
    await vectors.removeVectorsByDocumentId(TARGET, DOC_A);
    expect(countIn(COLLECTION, DOC_A)).toBe(0);
  });

  it('removeVectorsByDocumentId leaves another document in the same collection intact (other doc keeps 5 of 5 vectors)', async () => {
    seed(COLLECTION, DOC_A, 3);
    seed(COLLECTION, DOC_B, 5);
    await vectors.removeVectorsByDocumentId(TARGET, DOC_A);
    expect(countIn(COLLECTION, DOC_A)).toBe(0);
    expect(countIn(COLLECTION, DOC_B)).toBe(5);
  });

  it('removeVectorsByDocumentId throws when Chroma fails (unlike removeDocument, which swallows)', async () => {
    seed(COLLECTION, DOC_A, 3);
    store.failDelete = true;
    await expect(vectors.removeVectorsByDocumentId(TARGET, DOC_A)).rejects.toThrow('chroma down');
    expect(countIn(COLLECTION, DOC_A)).toBe(3);
    // removeDocument swallows the same failure (pre-existing behaviour, kept for its callers)
    db.getDatabase().prepare(`INSERT INTO documents (id, scope, source_name, filename, file_hash, uploaded_at, status)
      VALUES (?, 'global', 'synthetic-book', 'b.md', 'h', 'now', 'ready')`).run(DOC_A);
    db.getDatabase().prepare(`INSERT INTO text_chunks (id, document_id, chunk_index, content, page_start, page_end)
      VALUES (?, ?, 0, 'x', 1, 1)`).run(`${DOC_A}-0`, DOC_A);
    await expect(vectors.removeDocument(TARGET, DOC_A)).resolves.toBeUndefined();
  });

  it('countByDocumentId counts only that document: a collection with documents of 3 and 5 vectors -> 3', async () => {
    seed(COLLECTION, DOC_A, 3);
    seed(COLLECTION, DOC_B, 5);
    expect(await vectors.countByDocumentId(TARGET, DOC_A)).toBe(3);
    expect(await chroma.countByDocumentId(COLLECTION, DOC_B)).toBe(5);
  });

  it('countByDocumentId pages with limit 10000: 25000 vectors for one id -> 25000 over 3 get calls', async () => {
    seed(COLLECTION, DOC_A, 25000);
    seed(COLLECTION, DOC_B, 7);
    store.getCalls.length = 0;
    expect(await chroma.countByDocumentId(COLLECTION, DOC_A)).toBe(25000);
    expect(store.getCalls).toEqual([
      { limit: 10000, offset: 0 },
      { limit: 10000, offset: 10000 },
      { limit: 10000, offset: 20000 },
    ]);
  });

  it('listDocumentIds pages through a collection (limit <= 1000) and returns the distinct document_ids with hasMore', async () => {
    seed(COLLECTION, DOC_A, 1500);
    seed(COLLECTION, DOC_B, 600);
    const first = await chroma.listDocumentIds(COLLECTION, { offset: 0, limit: 5000 });
    expect(store.getCalls.at(-1)).toEqual({ limit: 1000, offset: 0 });
    expect(first).toEqual({ documentIds: [DOC_A], hasMore: true });
    const second = await chroma.listDocumentIds(COLLECTION, { offset: 1000, limit: 1000 });
    expect(second.documentIds.sort()).toEqual([DOC_A, DOC_B]);
    expect(second.hasMore).toBe(true);
    const third = await vectors.listDocumentIds(TARGET, { offset: 2000, limit: 1000 });
    expect(third).toEqual({ documentIds: [DOC_B], hasMore: false });
  });

  it('none of the three creates a missing collection: count -> 0, list -> [], delete -> no-op, and listCollections is unchanged', async () => {
    seed('global_other_chunks', DOC_B, 2);
    const before = [...store.collections.keys()];
    expect(await vectors.countByDocumentId(TARGET, DOC_A)).toBe(0);
    expect(await vectors.listDocumentIds(TARGET, { offset: 0, limit: 100 })).toEqual({ documentIds: [], hasMore: false });
    await expect(vectors.removeVectorsByDocumentId(TARGET, DOC_A)).resolves.toBeUndefined();
    expect([...store.collections.keys()]).toEqual(before);
  });

  it('removeVectorsByDocumentId uses deleteWhereIfExists: on a missing collection it is a no-op and getOrCreateCollection is called 0 times (chromadb.ts:185 creates one today)', async () => {
    const spy = vi.spyOn(chroma, 'deleteWhereIfExists');
    await vectors.removeVectorsByDocumentId(TARGET, DOC_A);
    expect(spy).toHaveBeenCalledWith(COLLECTION, { document_id: DOC_A });
    expect(store.getOrCreateCollection).toHaveBeenCalledTimes(0);
    expect(store.collections.has(COLLECTION)).toBe(false);
    // The filter is still validated: an empty id never becomes an unfiltered delete
    seed(COLLECTION, DOC_B, 2);
    await expect(chroma.deleteWhereIfExists(COLLECTION, { document_id: '' })).rejects.toThrow(/Invalid/);
    expect(countIn(COLLECTION, DOC_B)).toBe(2);
  });

  it("vectorizeDocument(..., { leaveStatus: true }) leaves the row status 'vectorizing'; without the option it still sets 'ready'", async () => {
    vi.spyOn(chroma, 'isHealthy').mockResolvedValue(true);
    vi.spyOn(chroma, 'generateEmbeddings').mockImplementation(async (texts: string[]) => texts.map(() => [0.1]));
    const insertDoc = (id: string): void => {
      db.getDatabase().prepare(`INSERT INTO documents (id, scope, source_name, filename, file_hash, uploaded_at, status)
        VALUES (?, 'global', ?, 'b.md', ?, 'now', 'chunking')`).run(id, `src-${id.slice(0, 4)}`, `h-${id}`);
    };
    const chunk = (docId: string, idx: number) => ({
      id: `${docId.slice(0, 8)}-0000-4000-8000-00000000000${idx}`, document_id: docId, chunk_index: idx,
      content: `synthetic ${idx}`, page_start: 1, page_end: 1, token_count: 2, pdf_page_start: 4, pdf_page_end: 5,
    });
    insertDoc(DOC_A);
    insertDoc(DOC_B);
    await vectors.vectorizeDocument(TARGET, DOC_A, [chunk(DOC_A, 1)], 'b.md', { leaveStatus: true });
    await vectors.vectorizeDocument(TARGET, DOC_B, [chunk(DOC_B, 2)], 'b.md');
    const status = (id: string): string =>
      (db.getDatabase().prepare('SELECT status FROM documents WHERE id = ?').get(id) as { status: string }).status;
    expect(status(DOC_A)).toBe('vectorizing');
    expect(status(DOC_B)).toBe('ready');
    // pdf_page_* reach the Chroma metadata when known (D6)
    const meta = store.collections.get(COLLECTION)!.find(r => r.metadata.document_id === DOC_A)!.metadata;
    expect(meta.pdf_page_start).toBe('4');
    expect(meta.pdf_page_end).toBe('5');
  });
});
