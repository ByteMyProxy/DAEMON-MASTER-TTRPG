// #289 N-3 (plan: .omc/02_plans/resolved/issue-289.md, Phase 2; milestone note 8): the core-rulebook bootstrap ingest
// takes a delete guard and an own-row ingest claim. Real DatabaseService under getDataDir() (never ./data), real
// MarkdownExtractor and VectorizationService; ChromaDB is the substituted port. The bootstrap source file
// (.omc/cache/core-rulebook.md, a cwd-relative constant) is served by a partial fs/promises mock: only access/copyFile
// on that exact path are substituted, every other call goes to the real fs.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import request from 'supertest';
import express from 'express';
import fs from 'fs';
import path from 'path';
import { getDataDir } from '../utils/dataDir.js';
import { DatabaseService } from './database/sqlite.js';

const CORE_SOURCE = '.omc/cache/core-rulebook.md';
const CORE_MD = '# Core Rules\n\nCombat starts with initiative.\n';

vi.mock('fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('fs/promises')>();
  const access = vi.fn((p: Parameters<typeof actual.access>[0], mode?: number) =>
    p === CORE_SOURCE ? Promise.resolve() : actual.access(p, mode));
  const copyFile = vi.fn((src: Parameters<typeof actual.copyFile>[0], dest: Parameters<typeof actual.copyFile>[1], mode?: number) =>
    src === CORE_SOURCE ? actual.writeFile(dest, CORE_MD) : actual.copyFile(src, dest, mode));
  return { ...actual, access, copyFile, default: { ...actual, access, copyFile } };
});

vi.mock('./pdf/index.js', () => ({ createPdfConverter: vi.fn() }));

const IMPORTING_TEXT = 'A sourcebook with this name is being imported or re-indexed. Try again when it finishes.';
const CLAIM = '66666666-6666-4666-8666-666666666666';
const DATA_DIR = getDataDir();
const UPLOAD_DIR = path.join(DATA_DIR, 'issue289-bootstrap-uploads');

let db: DatabaseService;
let dbFile: string;
let counter = 0;

function blocker<T>(): { promise: Promise<T>; release: (v: T) => void } {
  let release!: (v: T) => void;
  const promise = new Promise<T>(r => { release = r; });
  return { promise, release };
}

function coreRows(): Array<{ id: string; status: string }> {
  return db.getDatabase().prepare("SELECT id, status FROM documents WHERE source_name = 'core-rulebook'").all() as Array<{ id: string; status: string }>;
}

async function setup() {
  vi.stubEnv('ADMIN_TOKEN', '');
  vi.stubEnv('UPLOAD_TEMP_DIR', UPLOAD_DIR);
  vi.resetModules();
  const { runBootstrap } = await import('./SourcebookBootstrap.js');
  const guard = await import('../utils/extractionGuard.js');
  const { MarkdownExtractor } = await import('./markdown/MarkdownExtractor.js');
  const { VectorizationService } = await import('./rag/VectorizationService.js');
  const sourcebooks = await import('../routes/sourcebooks.js');
  const fsp = (await import('fs/promises')).default;
  vi.mocked(fsp.copyFile).mockClear();
  vi.mocked(fsp.access).mockClear();

  const chromadb = {
    isHealthy: vi.fn().mockResolvedValue(true),
    generateEmbeddings: vi.fn(async (texts: string[]) => texts.map(() => [0.1, 0.2])),
    addDocuments: vi.fn().mockResolvedValue(undefined),
    deleteCollection: vi.fn().mockResolvedValue(undefined),
  };
  const markdownExtractor = new MarkdownExtractor(db);
  const vectorService = new VectorizationService(chromadb as never, db);
  Object.assign(vectorService, {
    removeDocument: vi.fn().mockResolvedValue(undefined),
    syncGameData: vi.fn().mockResolvedValue(undefined),
  });
  const services = {
    db, chromadb, markdownExtractor, vectorService,
    gameDataService: { reloadGameData: vi.fn() },
  };
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => { (req as unknown as { services: unknown }).services = services; next(); });
  app.use('/api/sourcebooks', sourcebooks.default);
  app.use((err: { statusCode?: number; message?: string }, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
    res.status(typeof err.statusCode === 'number' ? err.statusCode : 500).json({ error: err.message || 'Internal server error' });
  });
  const boot = () => runBootstrap({
    db, markdownExtractor, vectorService, chromadb: chromadb as never,
  });
  return { app, chromadb, markdownExtractor, guard, boot, fsp };
}

beforeEach(() => {
  fs.mkdirSync(UPLOAD_DIR, { recursive: true });
  dbFile = path.join(DATA_DIR, `issue289-bootstrap-${process.pid}-${++counter}.sqlite`);
  db = new DatabaseService(dbFile);
});

afterEach(() => {
  vi.unstubAllEnvs();
  db.close();
  for (const f of [dbFile, `${dbFile}-wal`, `${dbFile}-shm`]) fs.rmSync(f, { force: true });
  fs.rmSync(UPLOAD_DIR, { recursive: true, force: true });
});

describe('core-rulebook bootstrap vs sourcebook DELETE (#289 N-3)', () => {
  it('a DELETE during the blocked bootstrap vectorize answers 409 and the run ends with the collection intact', async () => {
    const { app, chromadb, guard, boot } = await setup();
    const health = blocker<boolean>();
    // 1st isHealthy = waitForChromaDB; 2nd = inside vectorizeDocument (blocks)
    chromadb.isHealthy.mockResolvedValueOnce(true).mockReturnValueOnce(health.promise);

    const run = boot();
    await vi.waitFor(() => expect(chromadb.isHealthy).toHaveBeenCalledTimes(2));
    const rows = coreRows();
    expect(rows).toHaveLength(1);
    expect(rows[0].status).toBe('vectorizing');
    const id = rows[0].id;
    expect(guard.isIngesting(id)).toBe(true);

    const res = await request(app).delete(`/api/sourcebooks/${id}`);
    expect(res.status).toBe(409);
    expect(res.body).toEqual({ error: IMPORTING_TEXT });
    expect(chromadb.deleteCollection).not.toHaveBeenCalled();

    health.release(true);
    await run;
    expect(coreRows()).toEqual([{ id, status: 'ready' }]);
    expect(chromadb.addDocuments).toHaveBeenCalled();
    expect(chromadb.addDocuments.mock.calls[0][0]).toBe('global_core-rulebook_chunks');
    expect(chromadb.deleteCollection).not.toHaveBeenCalled();
    expect(guard.isIngesting(id)).toBe(false);
  });

  it('a name claimed before the run: no temp copy, no row, no vectorize', async () => {
    const { chromadb, guard, boot, fsp } = await setup();
    guard.beginDelete(CLAIM, 'core-rulebook');
    try {
      await boot();
      expect(fsp.copyFile).not.toHaveBeenCalled();
      expect(coreRows()).toEqual([]);
      expect(chromadb.addDocuments).not.toHaveBeenCalled();
      expect(fs.readdirSync(UPLOAD_DIR)).toEqual([]);
    } finally {
      guard.endDelete(CLAIM, 'core-rulebook');
    }
  });

  it('a name claimed after processUpload: the re-check stops the run before vectorizeDocument', async () => {
    const { chromadb, markdownExtractor, guard, boot } = await setup();
    const realProcessUpload = markdownExtractor.processUpload.bind(markdownExtractor);
    let claimedId: string | undefined;
    markdownExtractor.processUpload = vi.fn(async (...a: Parameters<typeof realProcessUpload>) => {
      const result = await realProcessUpload(...a);
      claimedId = result.document.id;
      guard.beginDelete(CLAIM, 'core-rulebook');
      return result;
    });
    try {
      await boot();
      expect(claimedId).toBeDefined();
      expect(chromadb.isHealthy).toHaveBeenCalledTimes(1); // waitForChromaDB only; vectorizeDocument never ran
      expect(chromadb.addDocuments).not.toHaveBeenCalled();
      expect(coreRows().map(r => r.status)).not.toContain('vectorizing');
      expect(guard.isIngesting(claimedId!)).toBe(false);
    } finally {
      guard.endDelete(CLAIM, 'core-rulebook');
    }
  });
});
