// Issue #265 (Commit B of #258's plan) tests for /api/sourcebooks: the 'gamedata' import reservation and the safe
// delete for reserved legacy rows (Phase B2), plus the error_message writers (Phase B3, still pending below).
//
// Harness: mirrors sourcebooks.test.ts (vi.mock of '../services/pdf/index.js' and 'fs/promises', mock services).
// sourcebooks.ts only type-imports server.js, so no server mock is needed. Additions for this file:
//  - fs/promises mock default includes access: resolves (the re-index route calls fs.access before its 202).
//  - mock services: vectorService.removeDocument, chromadb.deleteCollection, markdownExtractor.reindexFromMarkdown.
//  - re-index rows use a RELATIVE md_cache_path ('my-book.md') so the CACHE_DIR confinement check passes.
//  - ADMIN_TOKEN is stubbed to '' in beforeEach (the import/DELETE/re-index routes are behind importAuthMiddleware).
//  - A FRESH router per test (vi.resetModules): importRateLimit is module-level, 5 requests per minute.
// Persisted error_message assertions read the shared `run` mock: db.getDatabase().prepare().run.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import request from 'supertest';
import express from 'express';

// #273 (P5 harness): the recovery children never spawn here; compose answers with the Docling md unchanged.
vi.mock('../services/recovery/compose.child.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../services/recovery/compose.child.js')>();
  const fsSync = await import('fs');
  return {
    ...actual,
    runComposeChild: vi.fn(async (req: { doclingMdPath: string; gzTmpPath?: string }) => {
      const md = fsSync.readFileSync(req.doclingMdPath, 'utf8');
      if (req.gzTmpPath) fsSync.writeFileSync(req.gzTmpPath, '');
      return { status: 'ok', md, sidecarCounts: { counts: {}, hidden_counts: {}, page_box_mismatch_pages: 0 }, regions: [], suppressedContentWords: 0 };
    }),
  };
});
vi.mock('../services/pdf/textlayer/runTextLayer.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../services/pdf/textlayer/runTextLayer.js')>();
  return { ...actual, runTextLayer: vi.fn(async () => ({ status: 'ok', reasons: [], pages: [], regions: [] })) };
});

vi.mock('../services/pdf/index.js', () => ({
  createPdfConverter: vi.fn().mockResolvedValue({
    convert: vi.fn().mockResolvedValue({ markdown: '# Mocked Markdown\n\nContent here.', imagePageAnalysis: [] }),
  }),
}));

vi.mock('fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('fs/promises')>();
  const enoent = () => { const e = Object.assign(new Error('ENOENT: no such file'), { code: 'ENOENT' }); throw e; };
  return {
    ...actual,
    default: {
      ...actual,
      stat: vi.fn().mockImplementation(enoent),
      readFile: vi.fn().mockImplementation(enoent),
      access: vi.fn().mockResolvedValue(undefined),
      mkdir: vi.fn().mockResolvedValue(undefined),
      writeFile: vi.fn().mockResolvedValue(undefined),
      unlink: vi.fn().mockResolvedValue(undefined),
      rm: vi.fn().mockResolvedValue(undefined),
    },
  };
});

let sourcebookRoutes: express.Router;
let errors: typeof import('../../shared/errors.js');

beforeEach(async () => {
  vi.stubEnv('ADMIN_TOKEN', '');
  vi.resetModules();
  ({ default: sourcebookRoutes } = await import('./sourcebooks.js'));
  // AppError classes from the same fresh registry as the route (instanceof inside publicErrorMessage)
  errors = await import('../../shared/errors.js');
});

afterEach(() => {
  vi.unstubAllEnvs();
});

function createMockServices(overrides = {}) {
  return {
    db: {
      getDatabase: vi.fn().mockReturnValue({ transaction: (fn: (...a: unknown[]) => unknown) => fn,
        prepare: vi.fn().mockReturnValue({
          all: vi.fn().mockReturnValue([]),
          get: vi.fn().mockReturnValue(null),
          run: vi.fn().mockReturnValue({ changes: 1 }),
        }),
      }),
    },
    markdownExtractor: {
      processUpload: vi.fn().mockResolvedValue({
        document: { id: 'doc-uuid-1', source_name: 'test-book', status: 'chunking' },
        chunks: [{ id: 'chunk-1', content: 'test' }],
      }),
      reindexFromMarkdown: vi.fn(),
    },
    vectorService: {
      vectorizeDocument: vi.fn().mockResolvedValue(undefined),
      syncGameData: vi.fn().mockResolvedValue(undefined),
      removeDocument: vi.fn().mockResolvedValue(undefined),
      // #273 (R2): rebuildDocument replaces vectors by document_id before re-chunking
      removeVectorsByDocumentId: vi.fn().mockResolvedValue(undefined),
    },
    chromadb: { deleteCollection: vi.fn().mockResolvedValue(undefined) },
    gameDataService: { reloadGameData: vi.fn() },
    // #359: DELETE removes the corrections of a fully gone name
    correctionStore: { deleteBySlug: vi.fn().mockReturnValue(0) },
    gameDataExtractor: { extract: vi.fn().mockResolvedValue(undefined) },
    ragSearch: { detectExpectedCategories: vi.fn().mockResolvedValue(new Set()) },
    ...overrides,
  };
}

function buildApp(services = createMockServices()) {
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => { (req as any).services = services; next(); });
  app.use('/api/sourcebooks', sourcebookRoutes);
  app.use((err: any, _req: any, res: any, _next: any) => {
    res.status(err.statusCode ?? 500).json({ error: err.message || 'Internal server error' });
  });
  return app;
}

describe('POST /api/sourcebooks/import reserved import name (#265 Phase B2)', () => {
  it('source_name "gamedata" returns 400 and never starts processing', async () => {
    const services = createMockServices();
    const res = await request(buildApp(services))
      .post('/api/sourcebooks/import')
      .field('source_name', 'gamedata')
      .attach('file', Buffer.from('# Test'), 'test.md');
    expect(res.status).toBe(400);
    expect(res.body.error).toBe('source_name cannot be a reserved word');
    expect(services.markdownExtractor.processUpload).not.toHaveBeenCalled();
  });
});

describe('POST /api/sourcebooks/import background .catch error_message (#265 Phase B3)', () => {
  const IMPORT_MSG = 'Sourcebook processing failed. See server logs for details.';
  // After resetModules the route sees a FRESH fs/promises mock instance; stub that one, not a top-level import.
  const freshFs = async () => (await import('fs/promises')).default;
  const runOf = (services: ReturnType<typeof createMockServices>) =>
    services.db.getDatabase().prepare('x').run as ReturnType<typeof vi.fn>;
  const postImport = (services: ReturnType<typeof createMockServices>) =>
    request(buildApp(services)).post('/api/sourcebooks/import').field('source_name', 'test-book').attach('file', Buffer.from('# Test'), 'test.md');

  it('a pre-RAG fs failure persists the fixed message, not the raw error with its path', async () => {
    const fs = await freshFs();
    vi.mocked(fs.readFile).mockRejectedValueOnce(
      Object.assign(new Error("ENOENT: no such file or directory, open '/tmp/dm 258 y/up.md'"), { code: 'ENOENT' }));
    const services = createMockServices();
    const res = await postImport(services);
    expect(res.status).toBe(202);
    const run = runOf(services);
    await vi.waitFor(() => expect(run).toHaveBeenCalledWith(IMPORT_MSG, res.body.id));
    for (const call of run.mock.calls) for (const arg of call) expect(String(arg)).not.toContain('dm 258 y');
  });

  it('a pre-RAG AppError keeps its own message', async () => {
    const fs = await freshFs();
    vi.mocked(fs.readFile).mockResolvedValueOnce('# md' as never);
    vi.mocked(fs.stat).mockResolvedValueOnce({ size: 4 } as never);
    const services = createMockServices({
      markdownExtractor: { processUpload: vi.fn().mockRejectedValue(new errors.ValidationError('Invalid sourcebook path')) },
    });
    const res = await postImport(services);
    expect(res.status).toBe(202);
    await vi.waitFor(() => expect(runOf(services)).toHaveBeenCalledWith('Invalid sourcebook path', res.body.id));
  });

  it('a game-data AppError keeps its own message (game-data catch now uses publicErrorMessage)', async () => {
    const fs = await freshFs();
    vi.mocked(fs.readFile).mockResolvedValueOnce('# md' as never);
    vi.mocked(fs.stat).mockResolvedValueOnce({ size: 4 } as never);
    const services = createMockServices({
      gameDataExtractor: { extract: vi.fn().mockRejectedValue(new errors.ServiceUnavailableError('LLM provider unavailable')) },
    });
    const res = await postImport(services);
    expect(res.status).toBe(202);
    await vi.waitFor(() => expect(runOf(services)).toHaveBeenCalledWith('LLM provider unavailable', 'doc-uuid-1'));
  });
});

describe('DELETE /api/sourcebooks/:id reserved source names (#265 Phase B2)', () => {
  const ID = '33333333-3333-4333-8333-333333333333';
  const withRow = (sourceName: string) => {
    const services = createMockServices();
    const get = services.db.getDatabase().prepare('x').get as ReturnType<typeof vi.fn>;
    // 1st get = document lookup; 2nd get = rejectIfExtracting (none running) falls back to the default null
    get.mockReturnValueOnce({ id: ID, source_name: sourceName, md_cache_path: null });
    return services;
  };

  it('a legacy row with source_name "gamedata" never calls deleteCollection', async () => {
    const services = withRow('gamedata');
    const res = await request(buildApp(services)).delete(`/api/sourcebooks/${ID}`);
    expect(res.status).toBe(204);
    expect(services.chromadb.deleteCollection).not.toHaveBeenCalled();
    expect(services.vectorService.removeDocument).toHaveBeenCalledWith({ scope: 'global', sourceName: 'gamedata' }, ID);
  });

  it('a normal sourcebook still drops its whole collection', async () => {
    const services = withRow('my-book');
    const res = await request(buildApp(services)).delete(`/api/sourcebooks/${ID}`);
    expect(res.status).toBe(204);
    expect(services.chromadb.deleteCollection).toHaveBeenCalledTimes(1);
    expect(services.chromadb.deleteCollection).toHaveBeenCalledWith('global_my-book_chunks');
    expect(services.vectorService.removeDocument).not.toHaveBeenCalled();
  });
});

describe('DELETE /api/sourcebooks/:id shared source_name (#283)', () => {
  const ID = '44444444-4444-4444-8444-444444444444';
  const OTHER = '55555555-5555-4555-8555-555555555555';

  it('deleting an orphan row that shares source_name with a real book keeps the real book collection, files and cache', async () => {
    const services = createMockServices();
    const db = services.db.getDatabase();
    const get = db.prepare('x').get as ReturnType<typeof vi.fn>;
    // 1st get = this row; 2nd = rejectIfExtracting (none); 3rd = sibling row with the same source_name
    get.mockReturnValueOnce({ id: ID, source_name: 'my-book', md_cache_path: 'my-book.md' });
    get.mockReturnValueOnce(null);
    get.mockReturnValueOnce({ id: OTHER });
    const fsp = (await import('fs/promises')).default;
    (fsp.unlink as ReturnType<typeof vi.fn>).mockClear();
    const res = await request(buildApp(services)).delete(`/api/sourcebooks/${ID}`);
    expect(res.status).toBe(204);
    expect(services.chromadb.deleteCollection).not.toHaveBeenCalled();
    // only this row's own chunks are dropped (a no-op for a placeholder), never the shared collection
    expect(services.vectorService.removeDocument).toHaveBeenCalledWith({ scope: 'global', sourceName: 'my-book' }, ID);
    expect(fsp.unlink).not.toHaveBeenCalled();
    // Only a row that owns data (file_hash set) protects it. The orphan placeholder has file_hash NULL, so
    // deleting the REAL book while the orphan card exists must still run the full cleanup.
    const siblingSql = (db.prepare as ReturnType<typeof vi.fn>).mock.calls
      .map((c) => String(c[0])).find((s) => s.includes('ORDER BY uploaded_at DESC, id LIMIT 1'));
    expect(siblingSql).toContain('file_hash IS NOT NULL');
    // the orphan row itself is still removed
    const run = db.prepare('x').run as ReturnType<typeof vi.fn>;
    expect(run).toHaveBeenCalledWith(ID);
  });
});

describe('DELETE vs re-extract race (#259 security)', () => {
  const ID = '77777777-7777-4777-8777-777777777777';

  it('re-extract and a second DELETE get 409 while a DELETE awaits ChromaDB', async () => {
    const services = createMockServices();
    const get = services.db.getDatabase().prepare('x').get as ReturnType<typeof vi.fn>;
    const row = { id: ID, source_name: 'my-book', md_cache_path: null, game_data_status: 'extraction_complete' };
    // DELETE: doc lookup, extraction guard (none running), sibling lookup (#283, none); then re-extract lookup, second DELETE lookup + guard
    get.mockReturnValueOnce(row).mockReturnValueOnce(null).mockReturnValueOnce(null).mockReturnValueOnce(row).mockReturnValueOnce(row).mockReturnValueOnce(null);
    let release!: () => void;
    (services.chromadb.deleteCollection as ReturnType<typeof vi.fn>).mockReturnValueOnce(new Promise<void>(r => { release = r; }));
    const app = buildApp(services);

    const first = request(app).delete(`/api/sourcebooks/${ID}`).then(r => r);
    await vi.waitFor(() => expect(services.chromadb.deleteCollection).toHaveBeenCalled());

    const reextract = await request(app).post(`/api/sourcebooks/${ID}/re-extract`).send({});
    expect(reextract.status).toBe(409);
    const second = await request(app).delete(`/api/sourcebooks/${ID}`);
    expect(second.status).toBe(409);
    // PATCH enabled would rename the file in the gap between DELETE's two unlinks
    get.mockReturnValueOnce({ id: ID, source_name: 'my-book', enabled: 1 }).mockReturnValueOnce(null);
    const patched = await request(app).patch(`/api/sourcebooks/${ID}/enabled`).send({ enabled: true });
    expect(patched.status).toBe(409);

    release();
    expect((await first).status).toBe(204);
  });
});

describe('DELETE /api/sourcebooks/:id/cache vs a same-name ingest (epic #291 architect A2)', () => {
  const ID = '88888888-8888-4888-8888-888888888888';
  const OTHER = '99999999-9999-4999-8999-999999999999';

  it('answers 409 with the fixed import text and keeps the cache while the name is ingesting, then deletes it', async () => {
    const guard = await import('../utils/extractionGuard.js');
    const services = createMockServices();
    const get = services.db.getDatabase().prepare('x').get as ReturnType<typeof vi.fn>;
    const row = { id: ID, source_name: 'my-book', md_cache_path: 'my-book.md' };
    get.mockReturnValueOnce(row).mockReturnValueOnce(row);
    const fsp = (await import('fs/promises')).default;
    (fsp.unlink as ReturnType<typeof vi.fn>).mockClear();
    const app = buildApp(services);

    guard.beginIngest(OTHER, 'my-book');
    try {
      const res = await request(app).delete(`/api/sourcebooks/${ID}/cache`);
      expect(res.status).toBe(409);
      expect(res.body.error).toBe('A sourcebook with this name is being imported or re-indexed. Try again when it finishes.');
      expect(fsp.unlink).not.toHaveBeenCalled();
    } finally {
      guard.endIngest(OTHER);
    }

    const ok = await request(app).delete(`/api/sourcebooks/${ID}/cache`);
    expect(ok.status).toBe(204);
    // #273 (plan §5.7): the cache file plus the three recovery companions (.docling.md, .textlayer.json.gz, .regions.json)
    expect(fsp.unlink).toHaveBeenCalledTimes(4);
  });

  it('holds the name delete claim only while unlinking, and answers 409 to a sibling delete (#309)', async () => {
    const guard = await import('../utils/extractionGuard.js');
    const services = createMockServices();
    const get = services.db.getDatabase().prepare('x').get as ReturnType<typeof vi.fn>;
    const row = { id: ID, source_name: 'my-book', md_cache_path: 'my-book.md' };
    get.mockReturnValueOnce(row).mockReturnValueOnce(row);
    const app = buildApp(services);

    guard.beginDelete(OTHER, 'my-book');
    try {
      const res = await request(app).delete(`/api/sourcebooks/${ID}/cache`);
      expect(res.status).toBe(409);
    } finally {
      guard.endDelete(OTHER, 'my-book');
    }

    const ok = await request(app).delete(`/api/sourcebooks/${ID}/cache`);
    expect(ok.status).toBe(204);
    expect(guard.isDeleting(ID)).toBe(false);
    expect(guard.isDeletingName('my-book')).toBe(false);
  });

  it('clears md_cache_path only while it still holds the unlinked path (#309)', async () => {
    const services = createMockServices();
    const db = services.db.getDatabase();
    const get = db.prepare('x').get as ReturnType<typeof vi.fn>;
    get.mockReturnValueOnce({ id: ID, source_name: 'my-book', md_cache_path: 'my-book.md' });
    const prepare = db.prepare as ReturnType<typeof vi.fn>;
    prepare.mockClear();
    const run = db.prepare('x').run as ReturnType<typeof vi.fn>;
    run.mockClear();

    const res = await request(buildApp(services)).delete(`/api/sourcebooks/${ID}/cache`);
    expect(res.status).toBe(204);
    const updateCall = prepare.mock.calls.map(c => String(c[0])).find(q => q.startsWith('UPDATE documents SET md_cache_path = NULL'));
    expect(updateCall).toContain('AND md_cache_path = ?');
    expect(run).toHaveBeenCalledWith(ID, 'my-book.md');
  });
});

describe('POST /api/sourcebooks/:id/re-index error_message (#265 Phase B3)', () => {
  it('a re-index failure with a path containing spaces persists the fixed message', async () => {
    const ID = '55555555-5555-4555-8555-555555555555';
    const fs = (await import('fs/promises')).default;
    vi.mocked(fs.readFile).mockResolvedValueOnce('# md' as never);
    const services = createMockServices({
      markdownExtractor: {
        reindexFromMarkdown: vi.fn().mockRejectedValue(new Error("EACCES: permission denied, open '/tmp/dm 258 z/cache file.md'")),
      },
    });
    // #273: rebuildDocument reads the derived md from disk (never a mocked read), so the cache file must exist.
    const { getDataDir } = await import('../utils/dataDir.js');
    const realFs = await import('fs');
    realFs.default.mkdirSync(`${getDataDir()}/sourcebook-md`, { recursive: true });
    realFs.default.writeFileSync(`${getDataDir()}/sourcebook-md/my-book.md`, '# cached\n');
    const prep = services.db.getDatabase().prepare('x');
    // #273: the route and rebuildDocument look the row up by id; the extractor guard and the swap journal see no row.
    (prep.get as ReturnType<typeof vi.fn>).mockImplementation((...args: unknown[]) => (args[0] === ID
      ? { id: ID, source_name: 'my-book', filename: 'my-book.pdf', status: 'ready', md_cache_path: 'my-book.md', enabled: 1, pdf_source_hash: null }
      : null));
    const res = await request(buildApp(services)).post(`/api/sourcebooks/${ID}/re-index`);
    expect(res.status).toBe(202);
    const run = prep.run as ReturnType<typeof vi.fn>;
    await vi.waitFor(() => expect(run).toHaveBeenCalledWith('Re-index failed. See server logs for details.', ID));
    for (const call of run.mock.calls) {
      for (const arg of call) {
        expect(String(arg)).not.toContain('dm 258 z');
        expect(String(arg)).not.toContain('cache file.md');
      }
    }
  });
});

describe('POST /api/sourcebooks/import UTF-8 filename (epic #249 final review)', () => {
  it('stores a non-ASCII filename as sent (multer defParamCharset utf8), not latin1 mojibake', async () => {
    const services = createMockServices();
    const res = await request(buildApp(services))
      .post('/api/sourcebooks/import')
      .field('source_name', 'black-chrome')
      .attach('file', Buffer.from('# Test'), 'Black Chrome – Édition.md');
    expect(res.status).toBe(202);
    const run = services.db.getDatabase().prepare('x').run as ReturnType<typeof vi.fn>;
    const args = run.mock.calls.flat().map(String);
    expect(args).toContain('Black Chrome – Édition.md');
    expect(args.some(a => a.includes('â\u0080\u0093'))).toBe(false);
  });
});
