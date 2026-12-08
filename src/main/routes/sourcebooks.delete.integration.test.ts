// #289 integration tests (plan: .omc/02_plans/resolved/issue-289.md, Phases 2-4).
//
// Harness: NO fs/promises mock. Real DatabaseService on a temp SQLite file under getDataDir()
// (per-file DATA_DIR from vitest.setup.ts, never ./data); real files under <dataDir>/expansions,
// <dataDir>/expansions/staging and <dataDir>/sourcebook-md, removed in afterEach. Substituted only at declared ports:
// chromadb.deleteCollection, vectorService.removeDocument/syncGameData, gameDataExtractor.extract,
// ragSearch.detectExpectedCategories (resolves new Set()), gameDataService.reloadGameData (vi.fn),
// markdownExtractor.processUpload (vi.fn, import stubs only), markdownExtractor.reindexFromMarkdown (vi.fn, re-index stubs),
// pdfExtractor.getDocument/getChunks and vectorService.vectorizeDocument (vi.fn, vectorize stubs), chromadb.isHealthy (vi.fn,
// own-row vectorize case and the unhealthy import/re-index cases with the real VectorizationService; the global
// /api/rag/upload claim cases stub markdownExtractor.processUpload). The vectorize stubs also import './rag.js' after
// vi.resetModules() and mount it at /api/rag on the same app and services.
// vi.mock('../services/pdf/index.js') as in the sibling test files. Per test: vi.stubEnv('ADMIN_TOKEN', ''),
// vi.resetModules(), THEN await import('./sourcebooks.js'), '../../shared/errors.js' and
// '../utils/extractionGuard.js' (and the real service classes), so the test sees the route's module instances.
// Every fixture INSERT names status, game_data_status and enabled explicitly: the DB default status 'uploaded'
// (sqlite.ts:264) would make a row look like an import in progress and turn DELETE into a 409.
//
// Fixture rows (source_name 'dup-book', scope 'global'):
//   REAL        = '11111111-1111-4111-8111-111111111111', status 'ready', file_hash REAL_HASH, game_data_status 'extraction_complete',
//                 md_cache_path 'dup-book.md', uploaded_at '2026-01-01T00:00:00.000Z', enabled 1
//   PLACEHOLDER = '22222222-2222-4222-8222-222222222222', file_hash NULL, status 'error', game_data_status 'pending', enabled 1
//   SURVIVOR    = '33333333-3333-4333-8333-333333333333', status 'ready', file_hash SURVIVOR_HASH, uploaded_at '2026-02-01T00:00:00.000Z',
//                 game_data_status 'extraction_complete', enabled 1
//   IMPORTING   = '44444444-4444-4444-8444-444444444444', file_hash NULL (status per test)
//   THIRD       = '55555555-5555-4555-8555-555555555555', status 'ready', file_hash THIRD_HASH, uploaded_at '2026-03-01T00:00:00.000Z',
//                 game_data_status 'extraction_complete', enabled 1 (newest data-owning row; only in the 3-row test)
// Staging contents and their independently computed hashes (printf '<text>' | sha256sum, after \r\n -> \n):
//   REAL_MD     = 'real book markdown\n'          REAL_HASH     = '0e01ed06f0b83a0e889655d03265d4fe24f1f03ad8f2aec7150b8d8518dbd320'
//   SURVIVOR_MD = 'survivor book markdown\r\n'    SURVIVOR_HASH = 'fdd9ca35073c9bb3b6073f592b68d849b33052c19bb2491425d1b8cc726b16b5'
//                 (CRLF on disk on purpose: the hash is of the LF-normalized text, as MarkdownExtractor stores it)
//   THIRD_MD    = 'third book markdown\n'         THIRD_HASH    = 'a579c9d9ad91b2c70fdf16a2dd2f7e9fc5412fc381fca6580966e43d0483bfa2'
//   FOREIGN_MD  = 'foreign book markdown\n'       (hash '36ebee48452ed74f783ff6926f17d3c0c9b5180fbcb8de223e9d7a4a75e5bae7', owned by no row)
//   INVALID_MD  = Buffer.from([0xff, 0xfe, 0xfd]) (not valid UTF-8: no row can own it)
// STAGING = path.join(<dataDir>/expansions/staging, 'dup-book.md')
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import request from 'supertest';
import express from 'express';
import fs from 'fs';
import path from 'path';
import { createHash } from 'crypto';
import { getDataDir } from '../utils/dataDir.js';
import { DatabaseService } from '../services/database/sqlite.js';
import { CorrectionStoreService } from '../services/CorrectionStoreService.js';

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

// rag.ts value-imports isValidUUID from '../server.js'; loading server.ts would start the whole app (see rag.test.ts)
vi.mock('../server.js', () => ({
  isValidUUID: (v: string) => /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(v),
}));

const REAL = '11111111-1111-4111-8111-111111111111';
const PLACEHOLDER = '22222222-2222-4222-8222-222222222222';
const SURVIVOR = '33333333-3333-4333-8333-333333333333';
const IMPORTING = '44444444-4444-4444-8444-444444444444';
const CLAIM = '66666666-6666-4666-8666-666666666666';
const REAL_HASH = '0e01ed06f0b83a0e889655d03265d4fe24f1f03ad8f2aec7150b8d8518dbd320';
const SURVIVOR_HASH = 'fdd9ca35073c9bb3b6073f592b68d849b33052c19bb2491425d1b8cc726b16b5';
const REAL_MD = 'real book markdown\n';
const THIRD = '55555555-5555-4555-8555-555555555555';
const THIRD_HASH = 'a579c9d9ad91b2c70fdf16a2dd2f7e9fc5412fc381fca6580966e43d0483bfa2';
const SURVIVOR_MD = 'survivor book markdown\r\n';
const FOREIGN_MD = 'foreign book markdown\n';
const INVALID_MD = Buffer.from([0xff, 0xfe, 0xfd]);

const DELETING_TEXT = 'Sourcebook is being deleted.';
const IMPORTING_TEXT = 'A sourcebook with this name is being imported or re-indexed. Try again when it finishes.';
const EXTRACTING_TEXT = 'Game data extraction in progress for this sourcebook. Try again when it finishes.';

const DATA_DIR = getDataDir();
const EXPANSIONS = path.join(DATA_DIR, 'expansions');
const STAGING_DIR = path.join(EXPANSIONS, 'staging');
const CACHE_DIR = path.join(DATA_DIR, 'sourcebook-md');
const UPLOAD_DIR = path.join(DATA_DIR, 'issue289-uploads');
const JSON_FILE = path.join(EXPANSIONS, 'dup-book.json');
const DISABLED_FILE = path.join(EXPANSIONS, 'dup-book.json.disabled');
const STAGING = path.join(STAGING_DIR, 'dup-book.md');
const CACHE_FILE = path.join(CACHE_DIR, 'dup-book.md');
const JSON_BYTES = '{"fixture":"enabled"}';
const DISABLED_BYTES = '{"fixture":"disabled"}';
const CACHE_BYTES = 'cached markdown\n';

type Row = {
  id: string; status: string; game_data_status: string; enabled?: number; file_hash?: string | null;
  md_cache_path?: string | null; uploaded_at?: string; source_name?: string;
};

let db: DatabaseService;
let dbFile: string;
let dbCounter = 0;

function insertRow(r: Row): void {
  db.getDatabase().prepare(
    `INSERT INTO documents (id, scope, source_name, filename, file_hash, file_size_bytes, uploaded_at, status,
       game_data_status, enabled, md_cache_path, source_type)
     VALUES (?, 'global', ?, 'dup-book.md', ?, 10, ?, ?, ?, ?, ?, 'markdown')`
  ).run(r.id, r.source_name ?? 'dup-book', r.file_hash ?? null, r.uploaded_at ?? '2026-01-01T00:00:00.000Z',
    r.status, r.game_data_status, r.enabled ?? 1, r.md_cache_path ?? null);
}

const realRow = (): Row => ({
  id: REAL, status: 'ready', file_hash: REAL_HASH, game_data_status: 'extraction_complete',
  md_cache_path: 'dup-book.md', uploaded_at: '2026-01-01T00:00:00.000Z', enabled: 1,
});
const placeholderRow = (): Row => ({ id: PLACEHOLDER, status: 'error', game_data_status: 'pending', file_hash: null, enabled: 1 });
const survivorRow = (extra: Partial<Row> = {}): Row => ({
  id: SURVIVOR, status: 'ready', file_hash: SURVIVOR_HASH, game_data_status: 'extraction_complete',
  uploaded_at: '2026-02-01T00:00:00.000Z', enabled: 1, ...extra,
});

function rowOf(id: string): Record<string, unknown> | undefined {
  return db.getDatabase().prepare('SELECT * FROM documents WHERE id = ?').get(id) as Record<string, unknown> | undefined;
}
function countDupBook(): number {
  return (db.getDatabase().prepare("SELECT COUNT(*) AS n FROM documents WHERE source_name = 'dup-book'").get() as { n: number }).n;
}

function writeAllFiles(stagingBytes: string = REAL_MD): void {
  fs.writeFileSync(JSON_FILE, JSON_BYTES);
  fs.writeFileSync(DISABLED_FILE, DISABLED_BYTES);
  fs.writeFileSync(STAGING, stagingBytes);
  fs.writeFileSync(CACHE_FILE, CACHE_BYTES);
}
function expectAllFilesIntact(stagingBytes: string = REAL_MD): void {
  expect(fs.readFileSync(JSON_FILE, 'utf-8')).toBe(JSON_BYTES);
  expect(fs.readFileSync(DISABLED_FILE, 'utf-8')).toBe(DISABLED_BYTES);
  expect(fs.readFileSync(STAGING, 'utf-8')).toBe(stagingBytes);
  expect(fs.readFileSync(CACHE_FILE, 'utf-8')).toBe(CACHE_BYTES);
}

function blocker<T = void>(): { promise: Promise<T>; release: (v: T) => void } {
  let release!: (v: T) => void;
  const promise = new Promise<T>(r => { release = r; });
  return { promise, release };
}

type Guard = typeof import('../utils/extractionGuard.js');
type Errors = typeof import('../../shared/errors.js');

async function setup(opts: { rag?: boolean } = {}) {
  vi.stubEnv('ADMIN_TOKEN', '');
  vi.stubEnv('UPLOAD_TEMP_DIR', UPLOAD_DIR);
  vi.resetModules();
  const mod = await import('./sourcebooks.js');
  const guard: Guard = await import('../utils/extractionGuard.js');
  const errors: Errors = await import('../../shared/errors.js');
  const { MarkdownExtractor } = await import('../services/markdown/MarkdownExtractor.js');
  const { VectorizationService } = await import('../services/rag/VectorizationService.js');

  const services = {
    db,
    chromadb: {
      deleteCollection: vi.fn().mockResolvedValue(undefined),
      isHealthy: vi.fn().mockResolvedValue(true),
    },
    vectorService: {
      removeDocument: vi.fn().mockResolvedValue(undefined),
      // #273 (R2): rebuildDocument replaces vectors by document_id before re-chunking
      removeVectorsByDocumentId: vi.fn().mockResolvedValue(undefined),
      syncGameData: vi.fn().mockResolvedValue(undefined),
      vectorizeDocument: vi.fn().mockResolvedValue(undefined),
    } as Record<string, unknown>,
    gameDataExtractor: { extract: vi.fn().mockResolvedValue(undefined) },
    ragSearch: { detectExpectedCategories: vi.fn().mockResolvedValue(new Set()) },
    gameDataService: { reloadGameData: vi.fn() },
    markdownExtractor: { processUpload: vi.fn(), reindexFromMarkdown: vi.fn() } as Record<string, unknown>,
    pdfExtractor: {
      getDocument: vi.fn(async (id: string) => rowOf(id) ?? null),
      getChunks: vi.fn().mockResolvedValue([]),
    },
    // #359: real store on the same SQLite DB (DELETE removes the corrections of a fully gone name)
    correctionStore: new CorrectionStoreService(db),
  };

  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => { (req as unknown as { services: unknown }).services = services; next(); });
  app.use('/api/sourcebooks', mod.default);
  if (opts.rag) {
    const rag = await import('./rag.js');
    app.use('/api/rag', rag.default);
  }
  app.use((err: { statusCode?: number; message?: string }, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
    res.status(typeof err.statusCode === 'number' ? err.statusCode : 500).json({ error: err.message || 'Internal server error' });
  });
  return { app, services, mod, guard, errors, MarkdownExtractor, VectorizationService };
}

beforeEach(() => {
  for (const d of [EXPANSIONS, STAGING_DIR, CACHE_DIR, UPLOAD_DIR]) fs.mkdirSync(d, { recursive: true });
  dbFile = path.join(DATA_DIR, `issue289-${process.pid}-${++dbCounter}.sqlite`);
  db = new DatabaseService(dbFile);
});

afterEach(() => {
  vi.unstubAllEnvs();
  db.close();
  for (const f of [dbFile, `${dbFile}-wal`, `${dbFile}-shm`]) fs.rmSync(f, { force: true });
  for (const d of [EXPANSIONS, CACHE_DIR, UPLOAD_DIR]) fs.rmSync(d, { recursive: true, force: true });
});

describe('DELETE /api/sourcebooks/:id on a real SQLite DB (#289)', () => {
  it('deleting the real book while a NULL-hash placeholder shares its source_name runs the full cleanup', async () => {
    insertRow(realRow());
    insertRow(placeholderRow());
    writeAllFiles();
    const { app, services } = await setup();

    const res = await request(app).delete(`/api/sourcebooks/${REAL}`);
    expect(res.status).toBe(204);
    expect(services.chromadb.deleteCollection).toHaveBeenCalledTimes(1);
    expect(services.chromadb.deleteCollection).toHaveBeenCalledWith('global_dup-book_chunks');
    for (const f of [JSON_FILE, DISABLED_FILE, STAGING, CACHE_FILE]) expect(fs.existsSync(f)).toBe(false);
    expect(rowOf(REAL)).toBeUndefined();
    expect(rowOf(PLACEHOLDER)).toBeDefined();
    expect(services.gameDataExtractor.extract).not.toHaveBeenCalled();
    expect(services.gameDataService.reloadGameData).toHaveBeenCalledTimes(1);
  });

  it('deleting the NULL-hash placeholder keeps the shared data and starts no survivor run', async () => {
    insertRow(realRow());
    insertRow(placeholderRow());
    writeAllFiles();
    const { app, services } = await setup();

    const res = await request(app).delete(`/api/sourcebooks/${PLACEHOLDER}`);
    expect(res.status).toBe(204);
    expect(services.chromadb.deleteCollection).not.toHaveBeenCalled();
    expect(services.vectorService.removeDocument).toHaveBeenCalledWith({ scope: 'global', sourceName: 'dup-book' }, PLACEHOLDER);
    for (const f of [JSON_FILE, DISABLED_FILE, STAGING, CACHE_FILE]) expect(fs.existsSync(f)).toBe(true);
    expect(services.gameDataExtractor.extract).not.toHaveBeenCalled();
    expect(rowOf(REAL)?.game_data_status).toBe('extraction_complete');
  });

  it('full cleanup re-check: a same-name row that turns busy during deleteCollection keeps every shared file', async () => {
    insertRow(realRow());
    insertRow(placeholderRow());
    writeAllFiles();
    const { app, services, guard } = await setup();
    services.chromadb.deleteCollection.mockImplementationOnce(async () => {
      insertRow({ id: IMPORTING, status: 'uploaded', game_data_status: 'pending', enabled: 1 });
      // a live import holds an ingest claim for its name (final epic review L4: the DB status alone no longer blocks)
      guard.beginIngest(IMPORTING, 'dup-book');
    });

    const res = await request(app).delete(`/api/sourcebooks/${REAL}`);
    expect(res.status).toBe(204);
    expect(rowOf(REAL)).toBeUndefined();
    expect(rowOf(IMPORTING)?.status).toBe('uploaded');
    expect(services.chromadb.deleteCollection).toHaveBeenCalledTimes(1);
    expect(services.chromadb.deleteCollection).toHaveBeenCalledWith('global_dup-book_chunks');
    expectAllFilesIntact(REAL_MD);
    expect(services.gameDataService.reloadGameData).toHaveBeenCalledTimes(1);
    expect(services.gameDataExtractor.extract).not.toHaveBeenCalled();
    guard.endIngest(IMPORTING);
  });
});

describe('survivor re-extract after a shared source_name delete (#289 decision 2)', () => {
  // Common: rows REAL (older) + SURVIVOR (newer); files expansions/dup-book.json (fixture bytes), STAGING, sourcebook-md/dup-book.md;
  // NO dup-book.json.disabled unless stated. DELETE /REAL in every test.

  const STAGING_ABS = path.resolve(STAGING);
  const never = () => new Promise<void>(() => {});
  const setStatus = (id: string, gds: string) =>
    db.getDatabase().prepare('UPDATE documents SET game_data_status = ? WHERE id = ?').run(gds, id);

  function survivorFixture(staging: string | Buffer | null, opts: { json?: boolean; disabled?: boolean } = {}): void {
    insertRow(realRow());
    insertRow(survivorRow());
    if (opts.json !== false) fs.writeFileSync(JSON_FILE, JSON_BYTES);
    if (opts.disabled) fs.writeFileSync(DISABLED_FILE, DISABLED_BYTES);
    if (staging !== null) fs.writeFileSync(STAGING, staging);
    fs.writeFileSync(CACHE_FILE, CACHE_BYTES);
  }

  async function realExtractor() {
    const { GameDataExtractor } = await import('../services/GameDataExtractor.js');
    const llm = { complete: vi.fn() };
    return { extractor: new GameDataExtractor(db, llm as never), llm };
  }

  it('deleting a data-owning row re-extracts the surviving sibling when staging holds the survivor markdown', async () => {
    survivorFixture(SURVIVOR_MD);
    const { app, services } = await setup();
    services.gameDataExtractor.extract.mockImplementation(never);

    const res = await request(app).delete(`/api/sourcebooks/${REAL}`);
    expect(res.status).toBe(204);
    expect(rowOf(REAL)).toBeUndefined();
    expect(rowOf(SURVIVOR)?.game_data_status).toBe('extracting');
    await vi.waitFor(() => expect(services.gameDataExtractor.extract).toHaveBeenCalledTimes(1));
    expect(services.gameDataExtractor.extract).toHaveBeenCalledWith(SURVIVOR, STAGING_ABS, undefined, new Set(), { maxItemsPerCategory: undefined });
    expect(services.chromadb.deleteCollection).not.toHaveBeenCalled();
    expect(services.vectorService.removeDocument).toHaveBeenCalledWith({ scope: 'global', sourceName: 'dup-book' }, REAL);
    expect(fs.existsSync(JSON_FILE)).toBe(true);
    expect(fs.existsSync(STAGING)).toBe(true);
  });

  it('a successful survivor run reloads the catalog after the extractor writes its status', async () => {
    survivorFixture(SURVIVOR_MD);
    const { app, services } = await setup();
    services.gameDataExtractor.extract.mockImplementation(async (id: string) => { setStatus(id, 'extraction_complete'); });

    const res = await request(app).delete(`/api/sourcebooks/${REAL}`);
    expect(res.status).toBe(204);
    await vi.waitFor(() => {
      expect(services.gameDataService.reloadGameData).toHaveBeenCalledTimes(2);
      expect(services.vectorService.syncGameData).toHaveBeenCalledTimes(2);
    });
    expect(rowOf(SURVIVOR)?.game_data_status).toBe('extraction_complete');
  });

  it('a failed survivor run (mocked extract rejects) ends in status error with no raw error text persisted', async () => {
    survivorFixture(SURVIVOR_MD);
    const { app, services } = await setup();
    services.gameDataExtractor.extract.mockRejectedValue(new Error("ENOENT: no such file or directory, open '/tmp/dm 289 x/dup-book.md'"));

    const res = await request(app).delete(`/api/sourcebooks/${REAL}`);
    expect(res.status).toBe(204);
    await vi.waitFor(() => {
      expect(rowOf(SURVIVOR)?.game_data_status).toBe('error');
      expect(services.gameDataService.reloadGameData).toHaveBeenCalledTimes(2);
    });
    const row = rowOf(SURVIVOR)!;
    expect(row.error_message).toBeNull();
    for (const v of Object.values(row)) expect(String(v)).not.toContain('dm 289 x');
    expect(fs.readFileSync(JSON_FILE, 'utf-8')).toBe(JSON_BYTES);
  });

  it('a failed survivor run with the REAL GameDataExtractor ends in error from the extractor finally, before any LLM call', async () => {
    survivorFixture(SURVIVOR_MD);
    const { app, services } = await setup();
    const { extractor, llm } = await realExtractor();
    (services as Record<string, unknown>).gameDataExtractor = extractor;
    services.ragSearch.detectExpectedCategories.mockImplementation(async () => { fs.unlinkSync(STAGING); return new Set(); });

    const res = await request(app).delete(`/api/sourcebooks/${REAL}`);
    expect(res.status).toBe(204);
    await vi.waitFor(() => {
      expect(rowOf(SURVIVOR)?.game_data_status).toBe('error');
      expect(services.gameDataService.reloadGameData).toHaveBeenCalledTimes(2);
    });
    expect(rowOf(SURVIVOR)?.error_message).toBeNull();
    expect(llm.complete).not.toHaveBeenCalled();
    expect(fs.readFileSync(JSON_FILE, 'utf-8')).toBe(JSON_BYTES);
  });

  it('with 3 data-owning rows the survivor run goes to the sibling whose hash matches staging, not the newest one', async () => {
    survivorFixture(SURVIVOR_MD);
    insertRow({ id: THIRD, status: 'ready', file_hash: THIRD_HASH, game_data_status: 'extraction_complete',
      uploaded_at: '2026-03-01T00:00:00.000Z', enabled: 1 });
    const { app, services } = await setup();
    services.gameDataExtractor.extract.mockImplementation(never);

    const res = await request(app).delete(`/api/sourcebooks/${REAL}`);
    expect(res.status).toBe(204);
    await vi.waitFor(() => expect(services.gameDataExtractor.extract).toHaveBeenCalledTimes(1));
    expect(services.gameDataExtractor.extract.mock.calls[0][0]).toBe(SURVIVOR);
    expect(rowOf(SURVIVOR)?.game_data_status).toBe('extracting');
    expect(rowOf(THIRD)?.game_data_status).toBe('extraction_complete');
    expect(fs.existsSync(JSON_FILE)).toBe(true);
    expect(fs.existsSync(STAGING)).toBe(true);
  });

  it('a reload that throws after the survivor CAS still starts the run, so the survivor never stays extracting', async () => {
    survivorFixture(SURVIVOR_MD);
    const { app, services } = await setup();
    services.gameDataService.reloadGameData.mockImplementationOnce(() => { throw new Error('reload failed'); });
    services.gameDataExtractor.extract.mockImplementation(async (id: string) => { setStatus(id, 'extraction_complete'); });

    const res = await request(app).delete(`/api/sourcebooks/${REAL}`);
    expect(res.status).toBe(500);
    expect(rowOf(REAL)).toBeUndefined();
    await vi.waitFor(() => {
      expect(rowOf(SURVIVOR)?.game_data_status).toBe('extraction_complete');
      expect(services.gameDataService.reloadGameData).toHaveBeenCalledTimes(2);
    });
    expect(services.gameDataExtractor.extract).toHaveBeenCalledTimes(1);
    expect(services.gameDataExtractor.extract.mock.calls[0][0]).toBe(SURVIVOR);
  });

  it('staging that holds the DELETED book markdown starts no run, marks the survivor error and removes the deleted book data', async () => {
    survivorFixture(REAL_MD, { disabled: true });
    const { app, services } = await setup();

    const res = await request(app).delete(`/api/sourcebooks/${REAL}`);
    expect(res.status).toBe(204);
    expect(services.gameDataExtractor.extract).not.toHaveBeenCalled();
    expect(services.ragSearch.detectExpectedCategories).not.toHaveBeenCalled();
    expect(rowOf(SURVIVOR)?.game_data_status).toBe('error');
    expect(rowOf(SURVIVOR)?.error_message).toBeNull();
    for (const f of [JSON_FILE, DISABLED_FILE, STAGING]) expect(fs.existsSync(f)).toBe(false);
    expect(fs.existsSync(CACHE_FILE)).toBe(true);
    expect(services.chromadb.deleteCollection).not.toHaveBeenCalled();
    expect(services.vectorService.removeDocument).toHaveBeenCalledWith({ scope: 'global', sourceName: 'dup-book' }, REAL);
    expect(rowOf(REAL)).toBeUndefined();
    expect(services.gameDataService.reloadGameData).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['third book', FOREIGN_MD],
    ['not UTF-8', INVALID_MD],
  ] as const)('staging that holds a third book (or is not UTF-8) is removed; the unattributable expansion file is kept (%s)', async (_label, staging) => {
    survivorFixture(staging, { disabled: true });
    const { app, services } = await setup();

    const res = await request(app).delete(`/api/sourcebooks/${REAL}`);
    expect(res.status).toBe(204);
    expect(services.gameDataExtractor.extract).not.toHaveBeenCalled();
    expect(rowOf(SURVIVOR)?.game_data_status).toBe('error');
    expect(rowOf(SURVIVOR)?.error_message).toBeNull();
    expect(fs.existsSync(STAGING)).toBe(false);
    expect(fs.readFileSync(JSON_FILE, 'utf-8')).toBe(JSON_BYTES);
    expect(fs.readFileSync(DISABLED_FILE, 'utf-8')).toBe(DISABLED_BYTES);
    expect(fs.existsSync(CACHE_FILE)).toBe(true);
    expect(services.gameDataService.reloadGameData).toHaveBeenCalledTimes(1);

    const { extractor, llm } = await realExtractor();
    (services as Record<string, unknown>).gameDataExtractor = extractor;
    // #359 (decision 5): while <name>.json.disabled exists the book counts as disabled and re-extract is refused
    const refused = await request(app).post(`/api/sourcebooks/${SURVIVOR}/re-extract`).send({});
    expect(refused.status).toBe(409);
    expect(refused.body).toEqual({ error: 'This sourcebook is disabled. Enable it before re-extracting.' });
    expect(rowOf(SURVIVOR)?.game_data_status).toBe('error');
    fs.rmSync(DISABLED_FILE);
    const again = await request(app).post(`/api/sourcebooks/${SURVIVOR}/re-extract`).send({});
    expect(again.status).toBe(202);
    await vi.waitFor(() => {
      expect(rowOf(SURVIVOR)?.game_data_status).toBe('error');
      expect(services.gameDataService.reloadGameData).toHaveBeenCalledTimes(2);
    });
    expect(llm.complete).not.toHaveBeenCalled();
  });

  it('a staging file larger than the import text cap is not read: handled as unreadable (staging removed, json kept)', async () => {
    // Cap 1 MiB (real MarkdownExtractor, maxExtractedTextMB 1) = 1048576 bytes; staging is extended (sparse, zero-filled)
    // to 1048577. The survivor's file_hash is the sha256 of exactly those bytes, so a staging file that WAS read would
    // match the survivor and start a run; the cap must turn it into error-foreign instead.
    survivorFixture('survivor book markdown\n', { disabled: true });
    fs.truncateSync(STAGING, 1048577);
    expect(fs.statSync(STAGING).size).toBe(1048577);
    const paddedHash = createHash('sha256').update(fs.readFileSync(STAGING)).digest('hex');
    db.getDatabase().prepare('UPDATE documents SET file_hash = ? WHERE id = ?').run(paddedHash, SURVIVOR);
    const { app, services, MarkdownExtractor } = await setup();
    services.markdownExtractor = new MarkdownExtractor(db, { maxExtractedTextMB: 1 }) as unknown as Record<string, unknown>;

    const res = await request(app).delete(`/api/sourcebooks/${REAL}`);
    expect(res.status).toBe(204);
    expect(services.gameDataExtractor.extract).not.toHaveBeenCalled();
    expect(rowOf(REAL)).toBeUndefined();
    expect(rowOf(SURVIVOR)?.game_data_status).toBe('error');
    expect(rowOf(SURVIVOR)?.error_message).toBeNull();
    expect(fs.existsSync(STAGING)).toBe(false);
    expect(fs.readFileSync(JSON_FILE, 'utf-8')).toBe(JSON_BYTES);
    expect(fs.readFileSync(DISABLED_FILE, 'utf-8')).toBe(DISABLED_BYTES);
    expect(fs.existsSync(CACHE_FILE)).toBe(true);
    expect(services.chromadb.deleteCollection).not.toHaveBeenCalled();
    expect(services.gameDataService.reloadGameData).toHaveBeenCalledTimes(1);
  });

  it('a missing staging file starts no run, marks the survivor error and keeps the expansion file', async () => {
    survivorFixture(null, { disabled: true });
    const { app, services } = await setup();

    const res = await request(app).delete(`/api/sourcebooks/${REAL}`);
    expect(res.status).toBe(204);
    expect(services.gameDataExtractor.extract).not.toHaveBeenCalled();
    expect(rowOf(SURVIVOR)?.game_data_status).toBe('error');
    expect(rowOf(SURVIVOR)?.error_message).toBeNull();
    expect(fs.readFileSync(JSON_FILE, 'utf-8')).toBe(JSON_BYTES);
    expect(fs.readFileSync(DISABLED_FILE, 'utf-8')).toBe(DISABLED_BYTES);
    expect(fs.existsSync(CACHE_FILE)).toBe(true);
    expect(services.gameDataService.reloadGameData).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['a', 0],
    ['b', 1],
  ] as const)('a disabled survivor is not re-extracted and keeps its status and file (case %s, enabled %i)', async (_label, enabled) => {
    survivorFixture(SURVIVOR_MD, { json: false, disabled: true });
    db.getDatabase().prepare('UPDATE documents SET enabled = ? WHERE id = ?').run(enabled, SURVIVOR);
    const { app, services } = await setup();

    const res = await request(app).delete(`/api/sourcebooks/${REAL}`);
    expect(res.status).toBe(204);
    expect(services.gameDataExtractor.extract).not.toHaveBeenCalled();
    expect(rowOf(SURVIVOR)?.game_data_status).toBe('extraction_complete');
    expect(fs.readFileSync(DISABLED_FILE, 'utf-8')).toBe(DISABLED_BYTES);
    expect(fs.existsSync(JSON_FILE)).toBe(false);
    expect(fs.readFileSync(STAGING, 'utf-8')).toBe(SURVIVOR_MD);
  });

  it('a survivor with enabled=0 and NO .json.disabled file is not re-extracted and keeps its status and staging', async () => {
    survivorFixture(SURVIVOR_MD);
    db.getDatabase().prepare('UPDATE documents SET enabled = 0 WHERE id = ?').run(SURVIVOR);
    expect(fs.existsSync(DISABLED_FILE)).toBe(false);
    const { app, services } = await setup();

    const res = await request(app).delete(`/api/sourcebooks/${REAL}`);
    expect(res.status).toBe(204);
    expect(rowOf(REAL)).toBeUndefined();
    expect(services.gameDataExtractor.extract).not.toHaveBeenCalled();
    expect(rowOf(SURVIVOR)?.game_data_status).toBe('extraction_complete');
    expect(fs.readFileSync(STAGING, 'utf-8')).toBe(SURVIVOR_MD);
  });

  it.each([
    ['run path', SURVIVOR_MD],
    ['error-deleted path', REAL_MD],
  ] as const)('a same-name import that becomes visible during the DELETE awaits wins: no run, no unlink, no status change (%s)', async (_label, staging) => {
    survivorFixture(staging);
    const { app, services, guard } = await setup();
    (services.vectorService.removeDocument as ReturnType<typeof vi.fn>).mockImplementationOnce(async () => {
      insertRow({ id: IMPORTING, status: 'uploaded', game_data_status: 'pending', enabled: 1 });
      // a live import holds an ingest claim for its name (final epic review L4: the DB status alone no longer blocks)
      guard.beginIngest(IMPORTING, 'dup-book');
    });

    const res = await request(app).delete(`/api/sourcebooks/${REAL}`);
    expect(res.status).toBe(204);
    expect(services.gameDataExtractor.extract).not.toHaveBeenCalled();
    expect(rowOf(SURVIVOR)?.game_data_status).toBe('extraction_complete');
    expect(rowOf(IMPORTING)).toBeDefined();
    expect(rowOf(REAL)).toBeUndefined();
    expect(fs.readFileSync(JSON_FILE, 'utf-8')).toBe(JSON_BYTES);
    expect(fs.readFileSync(STAGING, 'utf-8')).toBe(staging);
    guard.endIngest(IMPORTING);
  });
});

describe('DELETE vs re-extract/enable/import by source_name (#289 decision 1 and review)', () => {
  it('name race: re-extract, PATCH enabled and DELETE on the placeholder get 409 while the real book DELETE awaits ChromaDB', async () => {
    insertRow(realRow());
    insertRow(placeholderRow());
    writeAllFiles();
    const { app, services, guard } = await setup();
    const block = blocker();
    services.chromadb.deleteCollection.mockReturnValueOnce(block.promise);

    const first = request(app).delete(`/api/sourcebooks/${REAL}`).then(r => r);
    await vi.waitFor(() => expect(services.chromadb.deleteCollection).toHaveBeenCalled());

    const reextract = await request(app).post(`/api/sourcebooks/${PLACEHOLDER}/re-extract`).send({});
    expect(reextract.status).toBe(409);
    expect(reextract.body).toEqual({ error: DELETING_TEXT });
    expect(rowOf(PLACEHOLDER)?.game_data_status).toBe('pending');
    expect(services.gameDataExtractor.extract).not.toHaveBeenCalled();

    const patched = await request(app).patch(`/api/sourcebooks/${PLACEHOLDER}/enabled`).send({ enabled: false });
    expect(patched.status).toBe(409);
    expect(patched.body).toEqual({ error: 'Sourcebook is being deleted.' });
    expect(fs.existsSync(JSON_FILE)).toBe(true);

    const second = await request(app).delete(`/api/sourcebooks/${PLACEHOLDER}`);
    expect(second.status).toBe(409);
    expect(second.body).toEqual({ error: 'Sourcebook is being deleted.' });

    block.release();
    expect((await first).status).toBe(204);
    expect(guard.isDeletingName('dup-book')).toBe(false);
  });

  it('import answers 409 while a DELETE holds the name and does no import work', async () => {
    insertRow(realRow());
    insertRow(placeholderRow());
    writeAllFiles();
    const { app, services } = await setup();
    const processUpload = vi.fn().mockRejectedValue(new Error('processUpload stub'));
    services.markdownExtractor.processUpload = processUpload;
    const block = blocker();
    services.chromadb.deleteCollection.mockReturnValueOnce(block.promise);

    const first = request(app).delete(`/api/sourcebooks/${REAL}`).then(r => r);
    await vi.waitFor(() => expect(services.chromadb.deleteCollection).toHaveBeenCalled());

    const imported = await request(app).post('/api/sourcebooks/import')
      .field('source_name', 'dup-book')
      .attach('file', Buffer.from('# Test'), { filename: 'test.md', contentType: 'text/markdown' });
    expect(imported.status).toBe(409);
    expect(imported.body).toEqual({ error: DELETING_TEXT });
    expect(processUpload).not.toHaveBeenCalled();
    expect(countDupBook()).toBe(2);
    expect(fs.readFileSync(STAGING, 'utf-8')).toBe(REAL_MD);

    const other = await request(app).post('/api/sourcebooks/import')
      .field('source_name', 'other-book')
      .attach('file', Buffer.from('# Test'), { filename: 'test.md', contentType: 'text/markdown' });
    expect(other.status).not.toBe(409);
    expect(other.status).toBe(202);
    await vi.waitFor(() => expect(processUpload).toHaveBeenCalledTimes(1));

    block.release();
    expect((await first).status).toBe(204);
  });

  it.each([
    ['uploaded', 'pending'],
    ['chunking', 'pending'],
    ['vectorizing', 'pending'],
    ['ready', 'staged'],
  ])('import in progress: DELETE of the real book answers 409 while another same-name row is importing or re-indexing (status %s, game_data_status %s)', async (status, gds) => {
    insertRow(realRow());
    insertRow({ id: IMPORTING, status, game_data_status: gds, file_hash: null, enabled: 1 });
    writeAllFiles();
    const { app, services, guard } = await setup();
    // CHANGED (final epic review L4): a live import holds an ingest claim for its name; the DB status alone no longer blocks
    guard.beginIngest(IMPORTING, 'dup-book');

    const res = await request(app).delete(`/api/sourcebooks/${REAL}`);
    expect(res.status).toBe(409);
    expect(res.body).toEqual({ error: IMPORTING_TEXT });
    expect(services.chromadb.deleteCollection).not.toHaveBeenCalled();
    expect(services.vectorService.removeDocument).not.toHaveBeenCalled();
    expectAllFilesIntact(REAL_MD);
    expect(rowOf(REAL)).toBeDefined();
    expect(guard.isDeletingName('dup-book')).toBe(false);

    db.getDatabase().prepare("UPDATE documents SET status = 'error', game_data_status = 'pending' WHERE id = ?").run(IMPORTING);
    guard.endIngest(IMPORTING);
    const retry = await request(app).delete(`/api/sourcebooks/${REAL}`);
    expect(retry.status).toBe(204);
  });

  // Final epic review (L4): after a restart the ingest registry is empty and nothing runs, so a sibling stranded in an
  // import status by a crash must not block the DELETE forever.
  it.each([
    ['uploaded', 'pending'],
    ['chunking', 'pending'],
    ['vectorizing', 'pending'],
    ['ready', 'staged'],
  ])('a crash-stranded same-name row (status %s, game_data_status %s, no live ingest) does not block DELETE', async (status, gds) => {
    insertRow(realRow());
    insertRow({ id: IMPORTING, status, game_data_status: gds, file_hash: null, enabled: 1 });
    writeAllFiles();
    const { app, guard } = await setup();
    expect(guard.isIngestingName('dup-book')).toBe(false);

    const res = await request(app).delete(`/api/sourcebooks/${REAL}`);
    expect(res.status).toBe(204);
    expect(rowOf(REAL)).toBeUndefined();
    expect(rowOf(IMPORTING)).toBeDefined();
  });

  it('re-extract while another same-name row is extracting answers 409 and changes nothing', async () => {
    insertRow(survivorRow({ game_data_status: 'extracting' }));
    insertRow(placeholderRow());
    const { app, services } = await setup();

    const res = await request(app).post(`/api/sourcebooks/${PLACEHOLDER}/re-extract`).send({});
    expect(res.status).toBe(409);
    expect(res.body).toEqual({ error: EXTRACTING_TEXT });
    expect(rowOf(PLACEHOLDER)?.game_data_status).toBe('pending');
    expect(services.gameDataExtractor.extract).not.toHaveBeenCalled();
  });

  it('row insert re-check: an import whose name is claimed after the route check leaves no row (real MarkdownExtractor)', async () => {
    const { app, services, guard, errors, MarkdownExtractor } = await setup();
    const realExtractor = new MarkdownExtractor(db);
    const rejections: unknown[] = [];
    let claimNext = true;
    const processUpload = vi.fn((...a: Parameters<typeof realExtractor.processUpload>) => {
      if (claimNext) {
        claimNext = false;
        guard.beginDelete(CLAIM, 'dup-book');
      }
      const p = realExtractor.processUpload(...a);
      p.catch((e: unknown) => { rejections.push(e); });
      return p;
    });
    services.markdownExtractor.processUpload = processUpload;

    const res = await request(app).post('/api/sourcebooks/import')
      .field('source_name', 'dup-book')
      .attach('file', Buffer.from('# Test\n'), { filename: 'test.md', contentType: 'text/markdown' });
    expect(res.status).toBe(202);

    await vi.waitFor(() => expect(rejections).toHaveLength(1));
    expect(rejections[0]).toBeInstanceOf(errors.ConflictError);
    expect((rejections[0] as Error).message).toBe(DELETING_TEXT);
    expect(countDupBook()).toBe(0);
    expect(db.getDatabase().prepare('SELECT COUNT(*) AS n FROM documents WHERE error_message = ?')
      .get('This sourcebook has already been imported.')).toEqual({ n: 0 });
    const status = await request(app).get(`/api/sourcebooks/${res.body.id}/status`);
    expect(status.status).toBe(404);
    expect(fs.existsSync(STAGING)).toBe(false);
    expect(services.vectorService.vectorizeDocument).not.toHaveBeenCalled();

    guard.endDelete(CLAIM, 'dup-book');
    const again = await request(app).post('/api/sourcebooks/import')
      .field('source_name', 'dup-book')
      .attach('file', Buffer.from('# Test\n'), { filename: 'test.md', contentType: 'text/markdown' });
    expect(again.status).toBe(202);
    await vi.waitFor(() => expect(services.gameDataExtractor.extract).toHaveBeenCalledTimes(1));
    expect(countDupBook()).toBe(1);
  });

  it('placeholder insert re-check: insertImportPlaceholder refuses a name being deleted', async () => {
    const { mod, guard, errors } = await setup();
    const ID = '77777777-7777-4777-8777-777777777777';
    guard.beginDelete(CLAIM, 'dup-book');

    let caught: unknown;
    try { mod.insertImportPlaceholder(db, ID, 'dup-book', 'x.md', 10); } catch (e) { caught = e; }
    expect(caught).toBeInstanceOf(errors.ConflictError);
    expect((caught as InstanceType<Errors['ConflictError']>).statusCode).toBe(409);
    expect((caught as Error).message).toBe(DELETING_TEXT);
    expect(db.getDatabase().prepare('SELECT COUNT(*) AS n FROM documents WHERE id = ?').get(ID)).toEqual({ n: 0 });

    guard.endDelete(CLAIM, 'dup-book');
    mod.insertImportPlaceholder(db, ID, 'dup-book', 'x.md', 10);
    const row = rowOf(ID);
    expect(row?.status).toBe('uploaded');
    expect(row?.file_hash).toBeNull();
  });

  it.each(['a', 'b'] as const)('re-index answers 409 while a DELETE holds the row or its name (case %s)', async (variant) => {
    insertRow(realRow());
    if (variant === 'b') insertRow(survivorRow({ md_cache_path: 'dup-book.md' }));
    fs.writeFileSync(CACHE_FILE, CACHE_BYTES);
    const { app, services } = await setup();
    const block = blocker();
    const blocked = variant === 'a' ? services.chromadb.deleteCollection : services.vectorService.removeDocument as ReturnType<typeof vi.fn>;
    blocked.mockReturnValueOnce(block.promise);
    const target = variant === 'a' ? REAL : SURVIVOR;

    const first = request(app).delete(`/api/sourcebooks/${REAL}`).then(r => r);
    await vi.waitFor(() => expect(blocked).toHaveBeenCalled());

    const res = await request(app).post(`/api/sourcebooks/${target}/re-index`).send({});
    expect(res.status).toBe(409);
    expect(res.body).toEqual({ error: DELETING_TEXT });
    expect(rowOf(target)?.status).toBe('ready');
    expect(services.markdownExtractor.reindexFromMarkdown).not.toHaveBeenCalled();

    block.release();
    expect((await first).status).toBe(204);
  });

  it.each(['a', 'b'] as const)('vectorize 409 while a DELETE holds the row/name (case %s)', async (variant) => {
    insertRow(realRow());
    if (variant === 'b') insertRow(survivorRow());
    const { app, services, guard } = await setup({ rag: true });
    const block = blocker();
    const blocked = variant === 'a' ? services.chromadb.deleteCollection : services.vectorService.removeDocument as ReturnType<typeof vi.fn>;
    blocked.mockReturnValueOnce(block.promise);
    const target = variant === 'a' ? REAL : SURVIVOR;

    const first = request(app).delete(`/api/sourcebooks/${REAL}`).then(r => r);
    await vi.waitFor(() => expect(blocked).toHaveBeenCalled());

    const res = await request(app).post(`/api/rag/documents/${target}/vectorize`).send({});
    expect(res.status).toBe(409);
    expect(res.body).toEqual({ error: DELETING_TEXT });
    expect(services.vectorService.vectorizeDocument).not.toHaveBeenCalled();
    expect(rowOf(target)?.status).toBe('ready');
    expect(guard.isIngesting(target)).toBe(false);

    block.release();
    expect((await first).status).toBe(204);
  });

  describe('DELETE 409 while the row itself is ingesting (import, re-index, vectorize)', () => {
    it('case (a) import', async () => {
      const { app, services, guard, MarkdownExtractor } = await setup();
      const realExtractor = new MarkdownExtractor(db);
      services.markdownExtractor = realExtractor as unknown as Record<string, unknown>;
      const block = blocker();
      services.gameDataExtractor.extract.mockReturnValueOnce(block.promise);

      const res = await request(app).post('/api/sourcebooks/import')
        .field('source_name', 'dup-book')
        .attach('file', Buffer.from('# Test\n'), { filename: 'test.md', contentType: 'text/markdown' });
      expect(res.status).toBe(202);
      const NEW = res.body.id as string;
      await vi.waitFor(() => expect(services.gameDataExtractor.extract).toHaveBeenCalledWith(NEW, expect.anything(), undefined, expect.anything()));
      expect(rowOf(NEW)?.game_data_status).toBe('staged');

      const refused = await request(app).delete(`/api/sourcebooks/${NEW}`);
      expect(refused.status).toBe(409);
      expect(refused.body).toEqual({ error: IMPORTING_TEXT });
      expect(services.chromadb.deleteCollection).not.toHaveBeenCalled();
      expect(services.vectorService.removeDocument).not.toHaveBeenCalled();
      expect(rowOf(NEW)).toBeDefined();
      expect(guard.isDeletingName('dup-book')).toBe(false);

      block.release();
      await vi.waitFor(async () => {
        const ok = await request(app).delete(`/api/sourcebooks/${NEW}`);
        expect(ok.status).toBe(204);
      });
      expect(rowOf(NEW)).toBeUndefined();
    });

    it('case (b) re-index', async () => {
      insertRow(realRow());
      fs.writeFileSync(CACHE_FILE, CACHE_BYTES);
      const { app, services, guard } = await setup();
      const block = blocker<unknown[]>();
      const reindex = vi.fn().mockReturnValueOnce(block.promise);
      services.markdownExtractor.reindexFromMarkdown = reindex;

      const started = await request(app).post(`/api/sourcebooks/${REAL}/re-index`).send({});
      expect(started.status).toBe(202);
      await vi.waitFor(() => expect(reindex).toHaveBeenCalled());
      expect(rowOf(REAL)?.status).toBe('chunking');

      const refused = await request(app).delete(`/api/sourcebooks/${REAL}`);
      expect(refused.status).toBe(409);
      expect(refused.body).toEqual({ error: IMPORTING_TEXT });
      expect(services.chromadb.deleteCollection).not.toHaveBeenCalled();
      // #273 (R2): the rebuild removes the row's vectors by document_id (removeDocument is no longer used by re-index)
      expect(services.vectorService.removeVectorsByDocumentId).toHaveBeenCalledTimes(1); // the re-index run's own stale-vector removal
      expect(rowOf(REAL)).toBeDefined();
      expect(guard.isDeletingName('dup-book')).toBe(false);

      block.release([]);
      await vi.waitFor(async () => {
        const ok = await request(app).delete(`/api/sourcebooks/${REAL}`);
        expect(ok.status).toBe(204);
      });
    });

    it('case (c) vectorize', async () => {
      insertRow(realRow());
      insertRow(survivorRow());
      const { app, services, guard, VectorizationService } = await setup({ rag: true });
      const health = blocker<boolean>();
      services.chromadb.isHealthy.mockReturnValueOnce(health.promise);
      const vs = new VectorizationService(services.chromadb as never, db);
      const removeDocument = vi.fn().mockResolvedValue(undefined);
      Object.assign(vs, { removeDocument, syncGameData: vi.fn().mockResolvedValue(undefined) });
      services.vectorService = vs as unknown as Record<string, unknown>;

      const vectorize = request(app).post(`/api/rag/documents/${REAL}/vectorize`).send({}).then(r => r);
      await vi.waitFor(() => expect(services.chromadb.isHealthy).toHaveBeenCalled());
      expect(rowOf(REAL)?.status).toBe('vectorizing');

      const own = await request(app).delete(`/api/sourcebooks/${REAL}`);
      expect(own.status).toBe(409);
      expect(own.body).toEqual({ error: IMPORTING_TEXT });
      const sibling = await request(app).delete(`/api/sourcebooks/${SURVIVOR}`);
      expect(sibling.status).toBe(409);
      expect(sibling.body).toEqual({ error: IMPORTING_TEXT });
      expect(services.chromadb.deleteCollection).not.toHaveBeenCalled();
      expect(removeDocument).not.toHaveBeenCalled();
      expect(rowOf(REAL)).toBeDefined();
      expect(rowOf(SURVIVOR)).toBeDefined();
      expect(guard.isDeletingName('dup-book')).toBe(false);

      health.release(false);
      const vres = await vectorize;
      expect(vres.status).toBe(503);
      expect(vres.body).toEqual({ error: 'ChromaDB is not available' });
      // Final epic review (L3): the unhealthy path puts the row's previous status back ('ready', untouched
      // error_message) instead of ending a searchable book 'error'.
      expect(rowOf(REAL)?.status).toBe('ready');
      expect(rowOf(REAL)?.error_message).toBeNull();
      expect(guard.isIngesting(REAL)).toBe(false);

      const ok = await request(app).delete(`/api/sourcebooks/${SURVIVOR}`);
      expect(ok.status).toBe(204);
    });

    it('a same-name sibling DELETE answers 409 while another row\'s import is live but its row is ready/pending', async () => {
      // The window between vectorizeDocument setting status 'ready' and the import setting game_data_status 'staged':
      // the importing row matches no import status, so only the name-aware ingest claim can refuse the DELETE.
      insertRow(realRow());
      writeAllFiles();
      // #273 (R10): a fresh import stages game data only when the row is enabled and no <name>.json.disabled exists;
      // this fixture is about the DELETE window, so the stray disabled file goes.
      fs.unlinkSync(DISABLED_FILE);
      const { app, services, guard, MarkdownExtractor } = await setup();
      services.markdownExtractor = new MarkdownExtractor(db) as unknown as Record<string, unknown>;
      const block = blocker();
      let importId = '';
      services.vectorService.vectorizeDocument = vi.fn(async (_t: unknown, id: string) => {
        importId = id;
        db.getDatabase().prepare("UPDATE documents SET status = 'ready' WHERE id = ?").run(id);
        await block.promise;
      });
      services.gameDataExtractor.extract.mockImplementation(async (id: string) => {
        db.getDatabase().prepare("UPDATE documents SET game_data_status = 'extraction_complete' WHERE id = ?").run(id);
      });

      const started = await request(app).post('/api/sourcebooks/import')
        .field('source_name', 'dup-book')
        .attach('file', Buffer.from('# Sibling\n'), { filename: 'sibling.md', contentType: 'text/markdown' });
      expect(started.status).toBe(202);
      await vi.waitFor(() => expect(services.vectorService.vectorizeDocument).toHaveBeenCalled());
      expect(importId).toBe(started.body.id);
      expect(rowOf(importId)?.status).toBe('ready');
      expect(rowOf(importId)?.game_data_status).toBe('pending');
      expect(guard.isIngesting(REAL)).toBe(false);

      const refused = await request(app).delete(`/api/sourcebooks/${REAL}`);
      expect(refused.status).toBe(409);
      expect(refused.body).toEqual({ error: IMPORTING_TEXT });
      expect(guard.SOURCEBOOK_IMPORT_IN_PROGRESS_ERROR).toBe(IMPORTING_TEXT);
      expect(services.chromadb.deleteCollection).not.toHaveBeenCalled();
      expect(services.vectorService.removeDocument).not.toHaveBeenCalled();
      expect(rowOf(REAL)).toBeDefined();
      expect(fs.readFileSync(JSON_FILE, 'utf-8')).toBe(JSON_BYTES);
      expect(fs.readFileSync(STAGING, 'utf-8')).toBe(REAL_MD);
      expect(fs.readFileSync(CACHE_FILE, 'utf-8')).toBe(CACHE_BYTES);
      expect(guard.isDeletingName('dup-book')).toBe(false);

      block.release();
      await vi.waitFor(() => expect(guard.isIngesting(importId)).toBe(false));
      expect(services.gameDataExtractor.extract).toHaveBeenCalledWith(importId, path.resolve(STAGING), undefined, expect.anything());
      const ok = await request(app).delete(`/api/sourcebooks/${REAL}`);
      expect(ok.status).toBe(204);
      expect(rowOf(REAL)).toBeUndefined();
    });
  });
});

// Final epic review (M1): the name registry used to be read only by DELETE. Re-extract now refuses while an import or
// re-index of the row or name is live, and the import pipeline never overwrites staging/<name>.md or starts a second
// extractor while a same-name row is 'extracting'.
describe('re-extract and import vs live same-name work (final epic review M1)', () => {
  it('re-extract answers 409 with the fixed import text while a same-name import claim is held, and runs after release', async () => {
    insertRow(realRow());
    // #359: an enabled book has no <name>.json.disabled (its presence now refuses re-extract with the disabled text)
    writeAllFiles();
    fs.rmSync(DISABLED_FILE);
    const { app, services, guard } = await setup();
    guard.beginIngest(IMPORTING, 'dup-book');

    const res = await request(app).post(`/api/sourcebooks/${REAL}/re-extract`).send({});
    expect(res.status).toBe(409);
    expect(res.body).toEqual({ error: IMPORTING_TEXT });
    expect(rowOf(REAL)?.game_data_status).toBe('extraction_complete');
    expect(services.gameDataExtractor.extract).not.toHaveBeenCalled();
    expect(fs.readFileSync(JSON_FILE, 'utf-8')).toBe(JSON_BYTES);
    expect(fs.existsSync(DISABLED_FILE)).toBe(false);
    expect(fs.readFileSync(STAGING, 'utf-8')).toBe(REAL_MD);
    expect(fs.readFileSync(CACHE_FILE, 'utf-8')).toBe(CACHE_BYTES);

    guard.endIngest(IMPORTING);
    const ok = await request(app).post(`/api/sourcebooks/${REAL}/re-extract`).send({});
    expect(ok.status).toBe(202);
    await vi.waitFor(() => expect(services.gameDataExtractor.extract).toHaveBeenCalledTimes(1));
    expect(services.gameDataExtractor.extract.mock.calls[0][0]).toBe(REAL);
  });

  it('re-extract answers 409 while the row\'s own ingest claim is held', async () => {
    insertRow(realRow());
    const { app, services, guard } = await setup();
    guard.beginIngest(REAL, 'dup-book');

    const res = await request(app).post(`/api/sourcebooks/${REAL}/re-extract`).send({});
    expect(res.status).toBe(409);
    expect(res.body).toEqual({ error: IMPORTING_TEXT });
    expect(rowOf(REAL)?.game_data_status).toBe('extraction_complete');
    expect(services.gameDataExtractor.extract).not.toHaveBeenCalled();
    guard.endIngest(REAL);
  });

  it('an import while a same-name row is extracting keeps the staging bytes, starts no extractor and ends its row error (fixed text); it runs after release', async () => {
    insertRow(survivorRow({ game_data_status: 'extracting' }));
    fs.writeFileSync(STAGING, SURVIVOR_MD);
    const { app, services, guard, MarkdownExtractor } = await setup();
    services.markdownExtractor = new MarkdownExtractor(db) as unknown as Record<string, unknown>;
    services.gameDataExtractor.extract.mockImplementation(async (id: string) => {
      db.getDatabase().prepare("UPDATE documents SET game_data_status = 'extraction_complete' WHERE id = ?").run(id);
    });

    const started = await request(app).post('/api/sourcebooks/import')
      .field('source_name', 'dup-book')
      .attach('file', Buffer.from('# First import\n'), { filename: 'first.md', contentType: 'text/markdown' });
    expect(started.status).toBe(202);
    const importId = started.body.id as string;
    await vi.waitFor(() => expect(guard.isIngesting(importId)).toBe(false));

    expect(fs.readFileSync(STAGING, 'utf-8')).toBe(SURVIVOR_MD);
    expect(services.gameDataExtractor.extract).not.toHaveBeenCalled();
    expect(rowOf(importId)?.game_data_status).toBe('error');
    expect(rowOf(importId)?.error_message).toBe(EXTRACTING_TEXT);
    expect(rowOf(SURVIVOR)?.game_data_status).toBe('extracting');
    expect(guard.isIngestingName('dup-book')).toBe(false);

    // the other extractor finishes: a new import writes staging and extracts
    db.getDatabase().prepare("UPDATE documents SET game_data_status = 'extraction_complete' WHERE id = ?").run(SURVIVOR);
    const again = await request(app).post('/api/sourcebooks/import')
      .field('source_name', 'dup-book')
      .attach('file', Buffer.from('# Second import\n'), { filename: 'second.md', contentType: 'text/markdown' });
    expect(again.status).toBe(202);
    const againId = again.body.id as string;
    await vi.waitFor(() => expect(guard.isIngesting(againId)).toBe(false));
    expect(fs.readFileSync(STAGING, 'utf-8')).toBe('# Second import\n');
    expect(services.gameDataExtractor.extract).toHaveBeenCalledTimes(1);
    expect(services.gameDataExtractor.extract).toHaveBeenCalledWith(againId, path.resolve(STAGING), undefined, expect.anything());
    expect(rowOf(againId)?.game_data_status).toBe('extraction_complete');
  });

  it('an import whose same-name sibling starts extracting after the staging write does not start a second extractor', async () => {
    insertRow(survivorRow());
    const { app, services, guard, MarkdownExtractor } = await setup();
    services.markdownExtractor = new MarkdownExtractor(db) as unknown as Record<string, unknown>;
    services.ragSearch.detectExpectedCategories.mockImplementationOnce(async () => {
      db.getDatabase().prepare("UPDATE documents SET game_data_status = 'extracting' WHERE id = ?").run(SURVIVOR);
      return new Set();
    });

    const started = await request(app).post('/api/sourcebooks/import')
      .field('source_name', 'dup-book')
      .attach('file', Buffer.from('# Late import\n'), { filename: 'late.md', contentType: 'text/markdown' });
    expect(started.status).toBe(202);
    const importId = started.body.id as string;
    await vi.waitFor(() => expect(guard.isIngesting(importId)).toBe(false));

    expect(services.gameDataExtractor.extract).not.toHaveBeenCalled();
    expect(rowOf(importId)?.game_data_status).toBe('error');
    expect(rowOf(importId)?.error_message).toBe(EXTRACTING_TEXT);
    expect(rowOf(SURVIVOR)?.game_data_status).toBe('extracting');
  });
});

// Second fix pass (verifier M): the unhealthy-ChromaDB status restore is opt-in (manual vectorize only). Import and
// re-index end the row 'error' with the fixed text, as before #289.
describe('ChromaDB unhealthy: import and re-index end the row error (second fix pass)', () => {
  async function unhealthySetup() {
    const ctx = await setup();
    ctx.services.chromadb.isHealthy.mockResolvedValue(false);
    const vs = new ctx.VectorizationService(ctx.services.chromadb as never, db);
    Object.assign(vs, { removeDocument: vi.fn().mockResolvedValue(undefined), syncGameData: vi.fn().mockResolvedValue(undefined) });
    ctx.services.vectorService = vs as unknown as Record<string, unknown>;
    ctx.services.markdownExtractor = new ctx.MarkdownExtractor(db) as unknown as Record<string, unknown>;
    return ctx;
  }

  it('an import while ChromaDB is unhealthy ends its row status error with the fixed text (not ready)', async () => {
    const { app, services, guard } = await unhealthySetup();

    const started = await request(app).post('/api/sourcebooks/import')
      .field('source_name', 'dup-book')
      .attach('file', Buffer.from('# Unhealthy import\n'), { filename: 'u.md', contentType: 'text/markdown' });
    expect(started.status).toBe(202);
    const importId = started.body.id as string;
    await vi.waitFor(() => expect(guard.isIngesting(importId)).toBe(false));

    expect(rowOf(importId)?.status).toBe('error');
    expect(rowOf(importId)?.error_message).toBe('ChromaDB is not available');
    expect(services.gameDataExtractor.extract).not.toHaveBeenCalled();
    expect(fs.existsSync(STAGING)).toBe(false);
  });

  it('a re-index while ChromaDB is unhealthy leaves the row ready and searchable (#273 H.3 step 1: chroma_unavailable, old chunks kept)', async () => {
    insertRow(realRow());
    fs.writeFileSync(CACHE_FILE, CACHE_BYTES);
    db.getDatabase().prepare("INSERT INTO text_chunks (id, document_id, chunk_index, content, page_start, page_end, token_count) VALUES ('old-chunk', ?, 0, 'old', 1, 1, 1)").run(REAL);
    const { app, guard } = await unhealthySetup();

    const started = await request(app).post(`/api/sourcebooks/${REAL}/re-index`).send({});
    expect(started.status).toBe(202);
    await vi.waitFor(() => expect(guard.isIngesting(REAL)).toBe(false));

    expect(rowOf(REAL)?.status).toBe('ready');
    expect(db.getDatabase().prepare('SELECT COUNT(*) AS n FROM text_chunks WHERE document_id = ?').get(REAL)).toEqual({ n: 1 });
  });
});

// Second fix pass (security L): the global-scope POST /api/rag/upload holds an ingest claim (key = the preassigned row id)
// for its name, so a same-name DELETE answers 409 until the upload settles.
describe('global /api/rag/upload holds an ingest claim (second fix pass)', () => {
  it('a same-name sibling DELETE answers 409 while the upload runs and 204 after it settles', async () => {
    insertRow(realRow());
    writeAllFiles();
    const { app, services, guard } = await setup({ rag: true });
    const block = blocker<unknown>();
    const processUpload = vi.fn(() => block.promise);
    services.markdownExtractor.processUpload = processUpload;

    const upload = request(app).post('/api/rag/upload')
      .field('scope', 'global')
      .field('source_name', 'dup-book')
      .attach('document', Buffer.from('# Global upload\n'), { filename: 'g.md', contentType: 'text/markdown' })
      .then(r => r);
    await vi.waitFor(() => expect(processUpload).toHaveBeenCalledTimes(1));
    const calls = processUpload.mock.calls as unknown as unknown[][];
    const claimKey = calls[0][6] as string;
    expect(claimKey).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(calls[0].slice(0, 3)).toEqual(['global', null, 'dup-book']);
    expect(guard.isIngesting(claimKey)).toBe(true);
    expect(guard.isIngestingName('dup-book')).toBe(true);

    const refused = await request(app).delete(`/api/sourcebooks/${REAL}`);
    expect(refused.status).toBe(409);
    expect(refused.body).toEqual({ error: IMPORTING_TEXT });
    expect(services.chromadb.deleteCollection).not.toHaveBeenCalled();
    expect(rowOf(REAL)).toBeDefined();

    block.release({ document: { id: claimKey }, chunks: [] });
    const done = await upload;
    expect(done.status).toBe(201);
    expect(guard.isIngestingName('dup-book')).toBe(false);

    const ok = await request(app).delete(`/api/sourcebooks/${REAL}`);
    expect(ok.status).toBe(204);
  });

  it('a failing upload releases its claim', async () => {
    const { app, services, guard } = await setup({ rag: true });
    services.markdownExtractor.processUpload = vi.fn().mockRejectedValue(new Error('upload stub failure'));

    const res = await request(app).post('/api/rag/upload')
      .field('scope', 'global')
      .field('source_name', 'dup-book')
      .attach('document', Buffer.from('# Global upload\n'), { filename: 'g.md', contentType: 'text/markdown' });
    expect(res.status).toBe(500);
    expect(guard.isIngestingName('dup-book')).toBe(false);
  });

  it('an upload while a DELETE holds the name answers 409 and does no upload work', async () => {
    const { app, services, guard } = await setup({ rag: true });
    const processUpload = vi.fn();
    services.markdownExtractor.processUpload = processUpload;
    guard.beginDelete(CLAIM, 'dup-book');

    const res = await request(app).post('/api/rag/upload')
      .field('scope', 'global')
      .field('source_name', 'dup-book')
      .attach('document', Buffer.from('# Global upload\n'), { filename: 'g.md', contentType: 'text/markdown' });
    expect(res.status).toBe(409);
    expect(res.body).toEqual({ error: DELETING_TEXT });
    expect(processUpload).not.toHaveBeenCalled();
    expect(guard.isIngestingName('dup-book')).toBe(false);
    guard.endDelete(CLAIM, 'dup-book');
  });
});

// #359 Phase 2 (decision 2b): a DELETE that removes the name's files and leaves no row with the name deletes the name's
// corrections; a sibling or placeholder that keeps the name, a skipped cleanup and every PATCH enabled keep them.
describe('corrections lifecycle on DELETE and PATCH enabled (#359)', () => {
  function seedCorrections(): void {
    const store = new CorrectionStoreService(db);
    store.insert({ sourcebook_slug: 'dup-book', category: 'weapons', item_name: 'Gun', field: 'cost', old_value: '1', new_value: '2', source: 'manual', approved_at: '2026-01-01T00:00:00.000Z' });
    const stale = store.insert({ sourcebook_slug: 'dup-book', category: 'weapons', item_name: 'Gun', field: 'damage', old_value: '2d6', new_value: '3d6', source: 'manual', approved_at: '2026-01-02T00:00:00.000Z' });
    store.markStale(stale.id, 'value_changed');
    store.insertUpsert({ sourcebook_slug: 'dup-book', category: 'weapons', item_name: 'New Gun', item_json: '{}', source: 'manual' });
    store.insertRemove({ sourcebook_slug: 'dup-book', category: 'weapons', item_name: 'Old Gun', source: 'manual' });
    store.insert({ sourcebook_slug: 'other-book', category: 'weapons', item_name: 'Gun', field: 'cost', old_value: '1', new_value: '2', source: 'manual', approved_at: '2026-01-01T00:00:00.000Z' });
  }
  const countFor = (slug: string) => new CorrectionStoreService(db).list(slug).length;

  it('deleting the only row of the name removes every correction of the name (active, stale, all three types)', async () => {
    insertRow(realRow());
    writeAllFiles();
    seedCorrections();
    const { app } = await setup();

    const res = await request(app).delete(`/api/sourcebooks/${REAL}`);
    expect(res.status).toBe(204);
    expect(rowOf(REAL)).toBeUndefined();
    expect(countFor('dup-book')).toBe(0);
    expect(countFor('other-book')).toBe(1);
  });

  it('removes the name\'s .json.stray-<ms> files (Phase B moved them aside) and no other book\'s', async () => {
    insertRow(realRow());
    writeAllFiles();
    const dir = path.dirname(JSON_FILE);
    const own = path.join(dir, 'dup-book.json.stray-1700000000000');
    const other = path.join(dir, 'dup-book-2.json.stray-1700000000000');
    fs.writeFileSync(own, '{}');
    fs.writeFileSync(other, '{}');
    const { app } = await setup();

    expect((await request(app).delete(`/api/sourcebooks/${REAL}`)).status).toBe(204);
    expect(fs.existsSync(own)).toBe(false);
    expect(fs.existsSync(other)).toBe(true);
    fs.rmSync(other);
  });

  it('a disposable placeholder row does not keep the name: the corrections go with the files (security review)', async () => {
    insertRow(realRow());
    insertRow(placeholderRow());
    writeAllFiles();
    seedCorrections();
    const { app } = await setup();

    expect((await request(app).delete(`/api/sourcebooks/${REAL}`)).status).toBe(204);
    expect(fs.existsSync(JSON_FILE)).toBe(false);
    // a later fresh import deletes the placeholder; the deleted book's corrections must not carry over to it
    expect(countFor('dup-book')).toBe(0);
    expect(countFor('other-book')).toBe(1);
  });

  it('a non-placeholder row without file_hash (status ready) still keeps the name and its corrections', async () => {
    insertRow(realRow());
    insertRow({ ...placeholderRow(), status: 'ready' });
    writeAllFiles();
    seedCorrections();
    const { app } = await setup();

    expect((await request(app).delete(`/api/sourcebooks/${REAL}`)).status).toBe(204);
    expect(countFor('dup-book')).toBe(4);
  });

  it('a data-owning sibling keeps the corrections (sibling branch)', async () => {
    insertRow(realRow());
    insertRow(survivorRow());
    fs.writeFileSync(JSON_FILE, JSON_BYTES);
    fs.writeFileSync(STAGING, SURVIVOR_MD);
    seedCorrections();
    const { app, services } = await setup();
    services.gameDataExtractor.extract.mockImplementation(() => new Promise<void>(() => {}));

    expect((await request(app).delete(`/api/sourcebooks/${REAL}`)).status).toBe(204);
    expect(countFor('dup-book')).toBe(4);
  });

  it('a cleanup skipped by the #289 re-check keeps the corrections', async () => {
    insertRow(realRow());
    writeAllFiles();
    seedCorrections();
    const { app, services, guard } = await setup();
    services.chromadb.deleteCollection.mockImplementationOnce(async () => { guard.beginIngest(IMPORTING, 'dup-book'); });

    expect((await request(app).delete(`/api/sourcebooks/${REAL}`)).status).toBe(204);
    expectAllFilesIntact(REAL_MD);
    expect(countFor('dup-book')).toBe(4);
    guard.endIngest(IMPORTING);
  });

  it('PATCH enabled false then true never deletes corrections', async () => {
    insertRow(realRow());
    fs.writeFileSync(JSON_FILE, JSON_BYTES);
    seedCorrections();
    const { app } = await setup();

    expect((await request(app).patch(`/api/sourcebooks/${REAL}/enabled`).send({ enabled: false })).status).toBe(200);
    expect(countFor('dup-book')).toBe(4);
    expect((await request(app).patch(`/api/sourcebooks/${REAL}/enabled`).send({ enabled: true })).status).toBe(200);
    expect(countFor('dup-book')).toBe(4);
  });

  describe('resync retry wiring (decision 7)', () => {
    const retry = vi.fn();
    const plain = vi.fn();
    beforeEach(() => {
      retry.mockReset().mockResolvedValue(undefined);
      plain.mockReset().mockResolvedValue(undefined);
      vi.doMock('../services/rag/gameDataSync.js', async (importOriginal) => ({
        ...(await importOriginal<typeof import('../services/rag/gameDataSync.js')>()),
        reloadAndSync: plain,
        reloadAndSyncWithRetry: retry,
      }));
    });
    afterEach(() => { vi.doUnmock('../services/rag/gameDataSync.js'); });

    it('DELETE and PATCH enabled false use the retrying resync; PATCH enabled true keeps the plain one', async () => {
      insertRow(realRow());
      insertRow({ ...survivorRow(), id: SURVIVOR, source_name: 'other-book' });
      fs.writeFileSync(path.join(EXPANSIONS, 'other-book.json'), JSON_BYTES);
      const { app } = await setup();

      expect((await request(app).patch(`/api/sourcebooks/${SURVIVOR}/enabled`).send({ enabled: false })).status).toBe(200);
      expect(retry).toHaveBeenCalledTimes(1);
      expect(plain).not.toHaveBeenCalled();

      expect((await request(app).patch(`/api/sourcebooks/${SURVIVOR}/enabled`).send({ enabled: true })).status).toBe(200);
      expect(plain).toHaveBeenCalledTimes(1);
      expect(retry).toHaveBeenCalledTimes(1);

      expect((await request(app).delete(`/api/sourcebooks/${REAL}`)).status).toBe(204);
      expect(retry).toHaveBeenCalledTimes(2);
      expect(plain).toHaveBeenCalledTimes(1);
    });
  });
});

describe('#430 item 1: DELETE vs a committed swap_journal row (plan Phase 5, A3, A4)', () => {
  const GONE = '77777777-7777-4777-8777-777777777777'; // the previous edition's id: no documents row
  const SHA = 'b'.repeat(64);
  const TMPS = () => [
    path.join(CACHE_DIR, 'dup-book.md.tmp'), path.join(CACHE_DIR, 'dup-book.docling.md.tmp'),
    path.join(CACHE_DIR, 'dup-book.textlayer.json.gz.tmp'), path.join(CACHE_DIR, 'dup-book.regions.json.tmp'),
    path.join(STAGING_DIR, 'dup-book.md.tmp'),
  ];
  const plantTmps = () => { for (const f of TMPS()) fs.writeFileSync(f, '[EXAMPLE] tmp'); };
  const journalRows = () => db.getDatabase().prepare('SELECT * FROM swap_journal').all() as Array<Record<string, unknown>>;
  const committed = (oldId: string, newId: string) => db.getDatabase().prepare(
    "INSERT INTO swap_journal (name, old_id, new_id, new_pdf_sha, phase, updated_at) VALUES ('dup-book', ?, ?, ?, 'committed', '2026-02-01T00:00:00.000Z')",
  ).run(oldId, newId, SHA);

  it('no sibling: DELETE of the committed new edition -> 204, journal row dropped, the .tmp set unlinked', async () => {
    insertRow(realRow());
    committed(GONE, REAL);
    plantTmps();
    const { app } = await setup();
    const res = await request(app).delete(`/api/sourcebooks/${REAL}`);
    expect(res.status).toBe(204);
    expect(journalRows()).toEqual([]);
    for (const f of TMPS()) expect(fs.existsSync(f)).toBe(false);
  });

  it('sibling: the previous edition vectors are removed by document_id, journal dropped, .tmp unlinked', async () => {
    insertRow(realRow());
    insertRow(survivorRow());
    fs.writeFileSync(STAGING, SURVIVOR_MD);
    committed(GONE, REAL);
    plantTmps();
    const { app, services } = await setup();
    services.gameDataExtractor.extract.mockResolvedValue(undefined);
    const res = await request(app).delete(`/api/sourcebooks/${REAL}`);
    expect(res.status).toBe(204);
    expect(services.vectorService.removeVectorsByDocumentId).toHaveBeenCalledWith({ scope: 'global', sourceName: 'dup-book' }, GONE);
    expect(journalRows()).toEqual([]);
    for (const f of TMPS()) expect(fs.existsSync(f)).toBe(false);
  });

  it('sibling: an old_id that still has a documents row is never removed', async () => {
    insertRow(realRow());
    insertRow(survivorRow());
    fs.writeFileSync(STAGING, SURVIVOR_MD);
    committed(SURVIVOR, REAL);
    const { app, services } = await setup();
    services.gameDataExtractor.extract.mockResolvedValue(undefined);
    const res = await request(app).delete(`/api/sourcebooks/${REAL}`);
    expect(res.status).toBe(204);
    expect(services.vectorService.removeVectorsByDocumentId).not.toHaveBeenCalled();
    expect(journalRows()).toEqual([]);
  });

  it("extract variant: a same-name row turned 'extracting' during the Chroma await -> journal dropped, .tmp unlinked (an extraction writes no .tmp companions)", async () => {
    insertRow(realRow());
    insertRow(survivorRow());
    fs.writeFileSync(STAGING, SURVIVOR_MD);
    committed(GONE, REAL);
    plantTmps();
    const { app, services } = await setup();
    (services.vectorService.removeDocument as ReturnType<typeof vi.fn>).mockImplementationOnce(async () => {
      db.getDatabase().prepare("UPDATE documents SET game_data_status = 'extracting' WHERE id = ?").run(SURVIVOR);
    });
    const res = await request(app).delete(`/api/sourcebooks/${REAL}`);
    expect(res.status).toBe(204);
    expect(journalRows()).toEqual([]);
    for (const f of TMPS()) expect(fs.existsSync(f)).toBe(false);
  });

  it('import variant: a same-name import claimed during the Chroma await -> journal dropped, .tmp kept', async () => {
    insertRow(realRow());
    insertRow(placeholderRow());
    committed(GONE, REAL);
    plantTmps();
    const { app, services, guard } = await setup();
    services.chromadb.deleteCollection.mockImplementationOnce(async () => {
      guard.beginIngest(IMPORTING, 'dup-book');
    });
    try {
      const res = await request(app).delete(`/api/sourcebooks/${REAL}`);
      expect(res.status).toBe(204);
      expect(journalRows()).toEqual([]);
      for (const f of TMPS()) expect(fs.existsSync(f)).toBe(true);
    } finally {
      guard.endIngest(IMPORTING);
    }
  });

  it('old-id variant: a committed row whose old_id is the deleted row (new_id another row) is untouched, .tmp kept', async () => {
    insertRow(realRow());
    insertRow(survivorRow());
    fs.writeFileSync(STAGING, SURVIVOR_MD);
    committed(REAL, SURVIVOR);
    plantTmps();
    const { app, services } = await setup();
    services.gameDataExtractor.extract.mockResolvedValue(undefined);
    const res = await request(app).delete(`/api/sourcebooks/${REAL}`);
    expect(res.status).toBe(204);
    expect(journalRows()).toMatchObject([{ name: 'dup-book', old_id: REAL, new_id: SURVIVOR, phase: 'committed' }]);
    for (const f of TMPS()) expect(fs.existsSync(f)).toBe(true);
  });
});
