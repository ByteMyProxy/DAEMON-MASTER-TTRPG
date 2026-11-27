// #260 Phase 3: routes with the lifepath category. Harness mirrors newCategories.routes.test.ts (sync fs and
// fs/promises mocked). validateItem is the real GameDataExtractor one (T1-S1). Synthetic rows only.
import { describe, it, expect, vi, beforeEach } from 'vitest';
import request from 'supertest';
import express from 'express';

const { ADMIN_AUTH } = vi.hoisted(() => {
  const authValue = 'test-admin-auth-260';
  process.env.ADMIN_TOKEN = authValue;
  return { ADMIN_AUTH: authValue };
});

vi.mock('../services/pdf/index.js', () => ({
  createPdfConverter: vi.fn().mockResolvedValue({ convert: vi.fn() }),
}));

vi.mock('fs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('fs')>();
  return {
    ...actual,
    default: {
      ...actual,
      existsSync: vi.fn().mockReturnValue(true),
      statSync: vi.fn().mockReturnValue({ size: 1024 }),
      readFileSync: vi.fn(),
      writeFileSync: vi.fn(),
      renameSync: vi.fn(),
    },
  };
});

vi.mock('fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('fs/promises')>();
  const enoent = () => { throw Object.assign(new Error('ENOENT: no such file'), { code: 'ENOENT' }); };
  return {
    ...actual,
    default: {
      ...actual,
      stat: vi.fn().mockImplementation(enoent),
      readFile: vi.fn().mockImplementation(enoent),
      rename: vi.fn().mockResolvedValue(undefined),
      mkdir: vi.fn().mockResolvedValue(undefined),
      writeFile: vi.fn().mockResolvedValue(undefined),
      unlink: vi.fn().mockResolvedValue(undefined),
    },
  };
});

import adminRoutes from './admin.js';
import sourcebookRoutes from './sourcebooks.js';
import catalogRoutes from './catalog.js';
import fs from 'fs';
import fsp from 'fs/promises';
import { GameDataExtractor } from '../services/GameDataExtractor.js';

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(fs.existsSync).mockReturnValue(true);
  vi.mocked(fs.statSync).mockReturnValue({ size: 1024 } as never);
  vi.mocked(fs.writeFileSync).mockImplementation(() => undefined);
  vi.mocked(fs.renameSync).mockImplementation(() => undefined);
});

const SLUG = 'cyberpunk-red';
const DOC_ID = '12345678-1234-4234-8234-123456789012';
const AUTH = `Bearer ${ADMIN_AUTH}`;
const ROW = { table: 'personality', table_label: 'Personality', die: 10, roll_min: 3, roll_max: 3, result: 'Synthetic' };

function makeDb(opts: { doc?: unknown } = {}) {
  const run = vi.fn().mockReturnValue({ changes: 1 });
  const prepare = vi.fn((sql: string) => ({
    all: vi.fn().mockReturnValue([]),
    get: vi.fn().mockReturnValue(
      sql.includes("game_data_status = 'extracting'") && sql.includes('source_name = ?') ? undefined
        : sql.includes('id != ?') ? undefined : opts.doc,
    ),
    run,
  }));
  return { getDatabase: vi.fn().mockReturnValue({ prepare }) };
}

function createServices(overrides: Record<string, unknown> = {}) {
  const realExtractor = new GameDataExtractor({} as never, {} as never);
  return {
    db: makeDb(),
    gameDataService: {
      getAll: vi.fn().mockReturnValue({}),
      getCounts: vi.fn().mockReturnValue({}),
      reloadGameData: vi.fn(),
      getBaseCatalog: vi.fn().mockReturnValue([]),
      getCatalogVersion: vi.fn().mockReturnValue('1-1'),
      getCategoryJson: vi.fn().mockReturnValue(JSON.stringify([ROW])),
    },
    vectorService: { syncGameData: vi.fn().mockResolvedValue(undefined) },
    gameDataExtractor: {
      validateItem: vi.fn((c: never, i: never) => realExtractor.validateItem(c, i)),
      extract: vi.fn().mockResolvedValue(undefined),
    },
    correctionStore: { insert: vi.fn(), insertUpsert: vi.fn(), insertRemove: vi.fn(), list: vi.fn().mockReturnValue([]), delete: vi.fn() },
    ragSearch: { detectExpectedCategories: vi.fn().mockResolvedValue(new Set()) },
    ...overrides,
  };
}

function buildApp(services: ReturnType<typeof createServices>) {
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => { (req as unknown as { services: unknown }).services = services; next(); });
  app.use('/api/admin', adminRoutes);
  app.use('/api/sourcebooks', sourcebookRoutes);
  app.use('/api/catalog', catalogRoutes);
  app.use((err: { statusCode?: number; message?: string }, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
    res.status(typeof err.statusCode === 'number' ? err.statusCode : 500).json({ error: err.message || 'Internal server error' });
  });
  return app;
}

describe('replace-gamedata-item guards lifepath rows (T1-S1)', () => {
  const file = JSON.stringify({ lifepath: [ROW] });

  it.each([
    ['roll_max 11 on a d10 (Ajv)', { ...ROW, roll_min: 10, roll_max: 11 }],
    ['roll_max 8 on a d6 (shared guard only)', { ...ROW, die: 6, roll_min: 3, roll_max: 8 }],
  ])('%s => 422, file unchanged', async (_label, item) => {
    vi.mocked(fs.readFileSync).mockReturnValue(file);
    const res = await request(buildApp(createServices())).post('/api/admin/replace-gamedata-item').set('Authorization', AUTH)
      .send({ slug: SLUG, category: 'lifepath', item_name: 'personality:3', item });
    expect(res.status).toBe(422);
    expect(fs.writeFileSync).not.toHaveBeenCalled();
    expect(fs.renameSync).not.toHaveBeenCalled();
  });

  it('the guard-only failure reports fixed text', async () => {
    vi.mocked(fs.readFileSync).mockReturnValue(file);
    const res = await request(buildApp(createServices())).post('/api/admin/replace-gamedata-item').set('Authorization', AUTH)
      .send({ slug: SLUG, category: 'lifepath', item_name: 'personality:3', item: { ...ROW, die: 6, roll_max: 8 } });
    expect(res.body.validation_errors).toEqual(['/ roll range or field out of bounds']);
  });

  it('a valid row keyed table:roll_min is replaced', async () => {
    vi.mocked(fs.readFileSync).mockReturnValue(file);
    const res = await request(buildApp(createServices())).post('/api/admin/replace-gamedata-item').set('Authorization', AUTH)
      .send({ slug: SLUG, category: 'lifepath', item_name: 'personality:3', item: { ...ROW, result: 'Fixed' } });
    expect(res.status).toBe(200);
    expect(JSON.parse(String(vi.mocked(fs.writeFileSync).mock.calls[0][1])).lifepath[0].result).toBe('Fixed');
  });

  it('approve-reextracted-item rejects a guard-invalid lifepath row with 422', async () => {
    vi.mocked(fs.readFileSync).mockReturnValue(file);
    const res = await request(buildApp(createServices())).post('/api/admin/approve-reextracted-item').set('Authorization', AUTH)
      .send({ slug: SLUG, category: 'lifepath', item: { ...ROW, die: 6, roll_max: 8 } });
    expect(res.status).toBe(422);
    expect(fs.writeFileSync).not.toHaveBeenCalled();
  });
});

describe('lifepath through the catalog and sourcebook routes', () => {
  it('GET /api/catalog?category=lifepath => 200 with the lifepath rows', async () => {
    const res = await request(buildApp(createServices())).get('/api/catalog?category=lifepath');
    expect(res.status).toBe(200);
    expect(res.body.categories.lifepath).toEqual([ROW]);
  });

  it('re-extract accepts categories: [lifepath]', async () => {
    const services = createServices({ db: makeDb({ doc: { id: DOC_ID, source_name: SLUG, game_data_status: 'extraction_complete' } }) });
    const res = await request(buildApp(services)).post(`/api/sourcebooks/${DOC_ID}/re-extract`).set('Authorization', AUTH).send({ categories: ['lifepath'] });
    expect(res.status).toBe(202);
    await vi.waitFor(() => expect(services.gameDataExtractor.extract).toHaveBeenCalled());
    expect(services.gameDataExtractor.extract.mock.calls[0][2]).toEqual(['lifepath']);
  });

  it('extraction_metadata with a lifepath entry passes the metadata schema (items not blanked)', async () => {
    const ok = { count: 0, status: 'success' };
    const meta = {
      weapons: ok, cyberware: ok, gear: ok, armor: ok, fashion: ok,
      lifepath: { count: 1, status: 'suspicious', incomplete_reason: '1 of 19 Core Rulebook lifepath tables extracted' },
      extracted_at: '2026-11-28T00:00:00.000Z',
    };
    vi.mocked(fsp.stat).mockResolvedValue({ size: 1024 } as never);
    vi.mocked(fsp.readFile).mockResolvedValue(JSON.stringify({ weapons: [], lifepath: [ROW], extraction_metadata: meta }) as never);
    const services = createServices({ db: makeDb({ doc: { source_name: 'test-book', game_data_status: 'extraction_complete' } }) });
    const res = await request(buildApp(services)).get(`/api/sourcebooks/${DOC_ID}/items?category=lifepath`);
    expect(res.status).toBe(200);
    expect(res.body.lifepath).toEqual([ROW]);
  });
});
