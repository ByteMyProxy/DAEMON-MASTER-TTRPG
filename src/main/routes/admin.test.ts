import { describe, it, expect, vi, beforeEach } from 'vitest';
import request from 'supertest';
import express from 'express';

// Set ADMIN_TOKEN before admin module loads — vi.hoisted runs before static imports
const { ADMIN_AUTH } = vi.hoisted(() => {
  const authValue = 'test-admin-auth-xyz';
  process.env.ADMIN_TOKEN = authValue;
  return { ADMIN_AUTH: authValue };
});

// Mock sync fs used by admin.ts (existsSync, statSync, readFileSync, writeFileSync, renameSync)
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

import adminRoutes from './admin.js';
import fs from 'fs';

beforeEach(() => { vi.clearAllMocks(); });

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

const SLUG = 'test-book';

const makeExpansion = (weapons = [
  { name: 'Medium Pistol', damage: '2d6', cost: 50, description: 'Standard sidearm', availability: 'everyday', source: SLUG },
]) => JSON.stringify({ weapons, extraction_metadata: { weapons: { count: weapons.length } } });

// ---------------------------------------------------------------------------
// Test helpers
// ---------------------------------------------------------------------------

function createMockServices(overrides: Record<string, unknown> = {}) {
  return {
    gameDataService: {
      getCounts: vi.fn().mockReturnValue({}),
      reloadGameData: vi.fn(),
    },
    vectorService: {
      syncGameData: vi.fn().mockResolvedValue(undefined),
    },
    gameDataExtractor: {
      validateItem: vi.fn().mockReturnValue({ valid: true, errors: [] }),
    },
    correctionStore: {
      insert: vi.fn().mockReturnValue({ id: '00000000-0000-4000-8000-000000000001', stale: 0, applied_at: null }),
      list: vi.fn().mockReturnValue([]),
      delete: vi.fn().mockReturnValue(true),
    },
    ...overrides,
  };
}

function buildApp(services = createMockServices()) {
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    (req as any).services = services;
    next();
  });
  app.use('/api/admin', adminRoutes);
  app.use((err: any, _req: any, res: any, _next: any) => {
    const status = typeof err.statusCode === 'number' ? err.statusCode : 500;
    res.status(status).json({ error: err.message || 'Internal server error' });
  });
  return app;
}

const bearerHeader = () => `Bearer ${ADMIN_AUTH}`;

// ---------------------------------------------------------------------------
// apply-gamedata-correction
// ---------------------------------------------------------------------------

describe('POST /api/admin/apply-gamedata-correction', () => {
  beforeEach(() => {
    vi.mocked(fs.existsSync).mockReturnValue(true);
    vi.mocked(fs.statSync).mockReturnValue({ size: 1024 } as any);
    vi.mocked(fs.readFileSync).mockReturnValue(makeExpansion());
    vi.mocked(fs.writeFileSync).mockImplementation(() => undefined);
    vi.mocked(fs.renameSync).mockImplementation(() => undefined);
  });

  it('applies correction and returns corrected: true', async () => {
    const services = createMockServices();
    const app = buildApp(services);

    const res = await request(app)
      .post('/api/admin/apply-gamedata-correction')
      .set('Authorization', bearerHeader())
      .send({ slug: SLUG, category: 'weapons', item_name: 'Medium Pistol', field: 'description', value: 'Updated description' });

    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ corrected: true, slug: SLUG, category: 'weapons', item_name: 'Medium Pistol', field: 'description' });
    expect(services.correctionStore.insert).toHaveBeenCalledOnce();
    expect(fs.writeFileSync).not.toHaveBeenCalled();
    expect(fs.renameSync).not.toHaveBeenCalled();
  });

  it('returns 404 when item not found (no-op — file not written)', async () => {
    const app = buildApp();

    const res = await request(app)
      .post('/api/admin/apply-gamedata-correction')
      .set('Authorization', bearerHeader())
      .send({ slug: SLUG, category: 'weapons', item_name: 'NonExistentGun', field: 'description', value: 'x' });

    expect(res.status).toBe(404);
    expect(res.body.error).toMatch(/not found/i);
    expect(fs.writeFileSync).not.toHaveBeenCalled();
  });

  it('returns 500 when correctionStore.insert throws', async () => {
    const services = createMockServices({
      correctionStore: {
        insert: vi.fn().mockImplementation(() => { throw new Error('DB write failed'); }),
        list: vi.fn().mockReturnValue([]),
        delete: vi.fn().mockReturnValue(true),
      },
    });
    const app = buildApp(services);

    const res = await request(app)
      .post('/api/admin/apply-gamedata-correction')
      .set('Authorization', bearerHeader())
      .send({ slug: SLUG, category: 'weapons', item_name: 'Medium Pistol', field: 'description', value: 'x' });

    expect(res.status).toBe(500);
    expect(fs.writeFileSync).not.toHaveBeenCalled();
    expect(fs.renameSync).not.toHaveBeenCalled();
  });

  it('returns 400 for invalid slug', async () => {
    const app = buildApp();

    const res = await request(app)
      .post('/api/admin/apply-gamedata-correction')
      .set('Authorization', bearerHeader())
      .send({ slug: '../../../etc/passwd', category: 'weapons', item_name: 'x', field: 'description', value: 'x' });

    expect(res.status).toBe(400);
  });

  it('returns 400 for invalid category', async () => {
    const app = buildApp();

    const res = await request(app)
      .post('/api/admin/apply-gamedata-correction')
      .set('Authorization', bearerHeader())
      .send({ slug: SLUG, category: 'invalid_cat', item_name: 'x', field: 'description', value: 'x' });

    expect(res.status).toBe(400);
  });

  it('returns 400 when value exceeds 5000 chars', async () => {
    const app = buildApp();

    const res = await request(app)
      .post('/api/admin/apply-gamedata-correction')
      .set('Authorization', bearerHeader())
      .send({ slug: SLUG, category: 'weapons', item_name: 'Medium Pistol', field: 'description', value: 'x'.repeat(5001) });

    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/maximum length/i);
  });

  it('calls reloadGameData and syncGameData on success', async () => {
    const services = createMockServices();
    const app = buildApp(services);

    await request(app)
      .post('/api/admin/apply-gamedata-correction')
      .set('Authorization', bearerHeader())
      .send({ slug: SLUG, category: 'weapons', item_name: 'Medium Pistol', field: 'description', value: 'Fixed' });

    expect(services.gameDataService.reloadGameData).toHaveBeenCalledOnce();
    expect(services.vectorService.syncGameData).toHaveBeenCalledWith('weapons');
  });
});

// ---------------------------------------------------------------------------
// replace-gamedata-item
// ---------------------------------------------------------------------------

describe('POST /api/admin/replace-gamedata-item', () => {
  const replacementItem = { name: 'Medium Pistol', damage: '2d6+1', cost: 60, description: 'Improved sidearm', availability: 'everyday', source: SLUG };

  beforeEach(() => {
    vi.mocked(fs.existsSync).mockReturnValue(true);
    vi.mocked(fs.statSync).mockReturnValue({ size: 1024 } as any);
    vi.mocked(fs.readFileSync).mockReturnValue(makeExpansion());
    vi.mocked(fs.writeFileSync).mockImplementation(() => undefined);
    vi.mocked(fs.renameSync).mockImplementation(() => undefined);
  });

  it('replaces item and returns replaced: true', async () => {
    const app = buildApp();

    const res = await request(app)
      .post('/api/admin/replace-gamedata-item')
      .set('Authorization', bearerHeader())
      .send({ slug: SLUG, category: 'weapons', item_name: 'Medium Pistol', item: replacementItem });

    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ replaced: true, slug: SLUG, category: 'weapons' });
    expect(fs.writeFileSync).toHaveBeenCalledOnce();
  });

  it('returns 404 when item not found', async () => {
    const app = buildApp();

    const res = await request(app)
      .post('/api/admin/replace-gamedata-item')
      .set('Authorization', bearerHeader())
      .send({ slug: SLUG, category: 'weapons', item_name: 'Ghost Gun', item: replacementItem });

    expect(res.status).toBe(404);
    expect(fs.writeFileSync).not.toHaveBeenCalled();
  });

  it('returns 422 when item fails schema validation', async () => {
    const services = createMockServices({
      gameDataExtractor: {
        validateItem: vi.fn().mockReturnValue({ valid: false, errors: ['damage is required'] }),
      },
    });
    const app = buildApp(services);

    const res = await request(app)
      .post('/api/admin/replace-gamedata-item')
      .set('Authorization', bearerHeader())
      .send({ slug: SLUG, category: 'weapons', item_name: 'Medium Pistol', item: { name: 'Medium Pistol' } });

    expect(res.status).toBe(422);
    expect(fs.writeFileSync).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------
// remove-duplicates
// ---------------------------------------------------------------------------

describe('POST /api/admin/remove-duplicates', () => {
  const dupExpansion = makeExpansion([
    { name: 'Medium Pistol', damage: '2d6', cost: 50, description: 'Copy 1', availability: 'everyday', source: SLUG },
    { name: 'Medium Pistol', damage: '2d6', cost: 50, description: 'Copy 2', availability: 'everyday', source: SLUG },
    { name: 'Heavy Pistol',  damage: '3d6', cost: 100, description: 'Unique', availability: 'everyday', source: SLUG },
  ]);

  beforeEach(() => {
    vi.mocked(fs.existsSync).mockReturnValue(true);
    vi.mocked(fs.statSync).mockReturnValue({ size: 1024 } as any);
    vi.mocked(fs.writeFileSync).mockImplementation(() => undefined);
    vi.mocked(fs.renameSync).mockImplementation(() => undefined);
  });

  it('removes duplicate items and returns removed count', async () => {
    vi.mocked(fs.readFileSync).mockReturnValue(dupExpansion);
    const app = buildApp();

    const res = await request(app)
      .post('/api/admin/remove-duplicates')
      .set('Authorization', bearerHeader())
      .send({ slug: SLUG, category: 'weapons', item_name: 'Medium Pistol' });

    expect(res.status).toBe(200);
    expect(res.body.removed).toBe(1);
    expect(fs.writeFileSync).toHaveBeenCalledOnce();
  });

  it('returns removed: 0 and skips write when no duplicates found', async () => {
    vi.mocked(fs.readFileSync).mockReturnValue(makeExpansion());
    const app = buildApp();

    const res = await request(app)
      .post('/api/admin/remove-duplicates')
      .set('Authorization', bearerHeader())
      .send({ slug: SLUG, category: 'weapons', item_name: 'Medium Pistol' });

    expect(res.status).toBe(200);
    expect(res.body.removed).toBe(0);
    expect(fs.writeFileSync).not.toHaveBeenCalled();
  });

  it('force_remove removes a single instance (cross-category cleanup)', async () => {
    // Item appears once in weapons — force_remove should remove it even though count=1
    vi.mocked(fs.readFileSync).mockReturnValue(makeExpansion([
      { name: 'ChainRipp', damage: '3d6', cost: 500, description: 'Cross-cat item', availability: 'everyday', source: SLUG },
      { name: 'Heavy Pistol', damage: '3d6', cost: 100, description: 'Unique', availability: 'everyday', source: SLUG },
    ]));
    const app = buildApp();

    const res = await request(app)
      .post('/api/admin/remove-duplicates')
      .set('Authorization', bearerHeader())
      .send({ slug: SLUG, category: 'weapons', item_name: 'ChainRipp', force_remove: true });

    expect(res.status).toBe(200);
    expect(res.body.removed).toBe(1);
    expect(fs.writeFileSync).toHaveBeenCalledOnce();
  });

  it('returns 422 when keep_item fails schema validation', async () => {
    vi.mocked(fs.readFileSync).mockReturnValue(dupExpansion);
    const services = createMockServices({
      gameDataExtractor: {
        validateItem: vi.fn().mockReturnValue({ valid: false, errors: ['damage required'] }),
      },
    });
    const app = buildApp(services);

    const res = await request(app)
      .post('/api/admin/remove-duplicates')
      .set('Authorization', bearerHeader())
      .send({ slug: SLUG, category: 'weapons', item_name: 'Medium Pistol', keep_item: { name: 'Medium Pistol' } });

    expect(res.status).toBe(422);
    expect(fs.writeFileSync).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------
// Auth guard
// ---------------------------------------------------------------------------

describe('Admin auth guard', () => {
  it('returns 401 when Authorization header is missing', async () => {
    const app = buildApp();
    const res = await request(app).post('/api/admin/apply-gamedata-correction').send({});
    expect(res.status).toBe(401);
  });

  it('returns 401 when bearer value is wrong', async () => {
    const app = buildApp();
    const res = await request(app)
      .post('/api/admin/apply-gamedata-correction')
      .set('Authorization', 'Bearer wrong-value')
      .send({});
    expect(res.status).toBe(401);
  });
});
