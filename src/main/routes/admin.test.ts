import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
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
import { beginDelete, endDelete } from '../utils/extractionGuard.js';
import { GameDataExtractor } from '../services/GameDataExtractor.js';

beforeEach(() => { vi.clearAllMocks(); });

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

const SLUG = 'test-book';

// #359 Phase 4: type/rof make the default row pass the catalog guard (apply-gamedata-correction validates the
// patched row with it)
const makeExpansion = (weapons: Array<Record<string, unknown>> = [
  { name: 'Medium Pistol', type: 'ranged', damage: '2d6', rof: 2, cost: 50, description: 'Standard sidearm', availability: 'everyday', source: SLUG },
]) => JSON.stringify({ weapons, extraction_metadata: { weapons: { count: weapons.length } } });

// ---------------------------------------------------------------------------
// Test helpers
// ---------------------------------------------------------------------------

function createMockServices(overrides: Record<string, unknown> = {}) {
  return {
    // #259: expansion rewrites call rejectIfExtracting; undefined row = not extracting
    db: {
      getDatabase: vi.fn().mockReturnValue({
        prepare: vi.fn().mockReturnValue({ get: vi.fn().mockReturnValue(undefined) }),
      }),
    },
    gameDataService: {
      getCounts: vi.fn().mockReturnValue({}),
      reloadGameData: vi.fn(),
      getBaseCatalog: vi.fn().mockReturnValue([]),
      precedenceShadowed: vi.fn().mockReturnValue(false),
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

// ── #258 admin template handling (plan: .omc/02_plans/resolved/issue-258.md, Phase A3) ──
describe('#258 admin template handling', () => {
  // `...overrides` replaces the whole gameDataService / vectorService object, so each test passes a complete one.
  const baseGameData = () => ({
    getCounts: vi.fn().mockReturnValue({}),
    reloadGameData: vi.fn(),
    getBaseCatalog: vi.fn().mockReturnValue([]),
  });

  beforeEach(() => {
    vi.mocked(fs.existsSync).mockReturnValue(true);
    vi.mocked(fs.statSync).mockReturnValue({ size: 1024 } as any);
    vi.mocked(fs.readFileSync).mockReturnValue(makeExpansion());
  });

  it('POST /corrections/scan-legacy returns no proposals when getBaseCatalog returns []', async () => {
    const services = createMockServices({ gameDataService: baseGameData() });
    const res = await request(buildApp(services))
      .post('/api/admin/corrections/scan-legacy')
      .set('Authorization', bearerHeader())
      .send({ slug: SLUG });
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ slug: SLUG, proposed: [], total: 0 });
    expect(services.gameDataService.getBaseCatalog).toHaveBeenCalledWith('weapons');
  });

  it('POST /corrections/scan-legacy proposes a correction when base and expansion differ on an allowlisted field', async () => {
    // NOTE: the plan's stub said 'cost', but cost is not in CORRECTION_FIELD_ALLOWLIST.weapons
    // (name, damage, description, notes, availability); 'damage' is allowlisted.
    vi.mocked(fs.readFileSync).mockReturnValue(makeExpansion([
      { name: 'Medium Pistol', damage: '3d6', cost: 50, description: 'Standard sidearm', availability: 'everyday', source: SLUG },
    ]));
    const gameDataService = {
      ...baseGameData(),
      getBaseCatalog: vi.fn((cat: string) => cat === 'weapons'
        ? [{ name: 'Medium Pistol', damage: '2d6', cost: 50, description: 'Standard sidearm', availability: 'everyday' }]
        : []),
    };
    const res = await request(buildApp(createMockServices({ gameDataService })))
      .post('/api/admin/corrections/scan-legacy')
      .set('Authorization', bearerHeader())
      .send({ slug: SLUG });
    expect(res.status).toBe(200);
    expect(res.body.total).toBe(1);
    expect(res.body.proposed[0]).toMatchObject({ category: 'weapons', item_name: 'Medium Pistol', field: 'damage', base_value: '2d6', expansion_value: '3d6' });
  });

  it('POST /audit-gamedata skips template items', async () => {
    const longText = 'A long placeholder description that is well over ten characters.';
    const gameDataService = {
      ...baseGameData(),
      getAll: vi.fn().mockReturnValue({
        weapons: [{ name: '[EXAMPLE] Sample Pistol', source: 'template', description: longText }],
        armor: [{ name: '[EXAMPLE] Sample Jacket', source: 'template', description: longText }],
      }),
    };
    const vectorService = { syncGameData: vi.fn(), healthCheck: vi.fn().mockResolvedValue({ healthy: true }) };
    const res = await request(buildApp(createMockServices({ gameDataService, vectorService })))
      .post('/api/admin/audit-gamedata')
      .set('Authorization', bearerHeader())
      .send({});
    expect(res.status).toBe(200);
    expect(res.body.total_items).toBe(0);
    expect(res.body.items_checked).toBe(0);
  });

  it('POST /reextract-dropped-item never uses template items as LLM schema examples', async () => {
    // examples are in the USER message (admin.ts schemaExample -> userMsg), not the system prompt
    const gameDataService = {
      ...baseGameData(),
      // #259: schema examples come from getAll()[category]
      getAll: vi.fn().mockReturnValue({ weapons: [
        { name: '[EXAMPLE] Sample Pistol', source: 'template', type: 'ranged', damage: '2d6', rof: 1, cost: 100, availability: 'everyday' },
        { name: 'Real Pistol', source: 'real-book', type: 'ranged', damage: '2d6', rof: 1, cost: 100, availability: 'everyday' },
      ] }),
    };
    const extractionLlmClient = {
      complete: vi.fn().mockResolvedValue({ text: '{"name":"Dropped Gun"}' }),
      parseJSON: vi.fn().mockReturnValue({ name: 'Dropped Gun' }),
    };
    const res = await request(buildApp(createMockServices({ gameDataService, extractionLlmClient })))
      .post('/api/admin/reextract-dropped-item')
      .set('Authorization', bearerHeader())
      .send({ slug: SLUG, category: 'weapons', item_name: 'Dropped Gun' });
    expect(res.status).toBe(200);
    const [systemPrompt, userMsg] = extractionLlmClient.complete.mock.calls[0] as [string, string];
    expect(userMsg).toContain('Real Pistol');
    expect(userMsg).not.toContain('[EXAMPLE]');
    expect(systemPrompt).not.toContain('[EXAMPLE]');
  });
});

// ---------------------------------------------------------------------------
// DELETE /api/admin/corrections/:id
// ---------------------------------------------------------------------------

describe('DELETE /api/admin/corrections/:id', () => {
  const CID = '11111111-1111-4111-8111-111111111111';

  it('reloads game data after deleting so the removed correction stops applying', async () => {
    const services = createMockServices();
    const res = await request(buildApp(services))
      .delete(`/api/admin/corrections/${CID}`)
      .set('Authorization', bearerHeader());

    expect(res.status).toBe(200);
    expect(res.body).toEqual({ deleted: true });
    expect(services.correctionStore.delete).toHaveBeenCalledWith(CID);
    expect(services.gameDataService.reloadGameData).toHaveBeenCalledOnce();
  });

  it('does not reload when the correction does not exist', async () => {
    const services = createMockServices({
      correctionStore: { insert: vi.fn(), list: vi.fn(), delete: vi.fn().mockReturnValue(false) },
    });
    const res = await request(buildApp(services))
      .delete(`/api/admin/corrections/${CID}`)
      .set('Authorization', bearerHeader());

    expect(res.status).toBe(404);
    expect(services.gameDataService.reloadGameData).not.toHaveBeenCalled();
  });
});

// #289 (plan: .omc/02_plans/resolved/issue-289.md, Phase 2): admin rewrites refuse while a DELETE holds the slug.
describe('expansion rewrites during a sourcebook DELETE (#289)', () => {
  const DELETE_CLAIM_ID = '66666666-6666-4666-8666-666666666666';
  const replacementItem = { name: 'Medium Pistol', damage: '2d6+1', cost: 60, description: 'Improved sidearm', availability: 'everyday', source: SLUG };

  beforeEach(() => {
    vi.mocked(fs.existsSync).mockReturnValue(true);
    vi.mocked(fs.statSync).mockReturnValue({ size: 1024 } as any);
    vi.mocked(fs.readFileSync).mockReturnValue(makeExpansion());
    vi.mocked(fs.writeFileSync).mockImplementation(() => undefined);
    vi.mocked(fs.renameSync).mockImplementation(() => undefined);
    beginDelete(DELETE_CLAIM_ID, SLUG);
  });

  afterEach(() => {
    endDelete(DELETE_CLAIM_ID, SLUG);
  });

  it('replace-gamedata-item answers 409 and writes nothing while a DELETE holds the slug', async () => {
    const services = createMockServices();
    const res = await request(buildApp(services))
      .post('/api/admin/replace-gamedata-item')
      .set('Authorization', bearerHeader())
      .send({ slug: SLUG, category: 'weapons', item_name: 'Medium Pistol', item: replacementItem });

    expect(res.status).toBe(409);
    expect(res.body).toEqual({ error: 'Sourcebook is being deleted.' });
    expect(fs.writeFileSync).not.toHaveBeenCalled();
    expect(fs.renameSync).not.toHaveBeenCalled();
    expect(services.gameDataService.reloadGameData).not.toHaveBeenCalled();
  });
});

// #253 (plan: .omc/02_plans/resolved/issue-253.md, Phase 3): re-sync triggers and the honest sync-gamedata route.
describe('game-data index re-sync (#253)', () => {
  const CID = '11111111-1111-4111-8111-111111111111';
  const CATS = [
    'weapons', 'armor', 'cyberware', 'gear', 'fashion', 'programs', 'vehicles',
    'skills', 'critical-injuries', 'ammunition', 'weapon-attachments',
  ];
  const sync = (report: unknown) => createMockServices({ vectorService: { syncGameData: vi.fn().mockResolvedValue(report) } });

  it('POST /reload-game-data reloads and schedules a sync', async () => {
    const services = createMockServices();
    services.gameDataService.getCounts.mockReturnValueOnce({ weapons: 1 }).mockReturnValueOnce({ weapons: 2 });
    const res = await request(buildApp(services))
      .post('/api/admin/reload-game-data')
      .set('Authorization', bearerHeader());
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ reloaded: true, counts: { weapons: 2 }, previous_counts: { weapons: 1 }, index_sync: 'scheduled' });
    expect(services.gameDataService.reloadGameData).toHaveBeenCalledOnce();
    expect(services.vectorService.syncGameData).toHaveBeenCalledOnce();
    expect(services.vectorService.syncGameData).toHaveBeenCalledWith(undefined);
  });

  it('DELETE /corrections/:id reloads and schedules a sync; a missing correction does neither', async () => {
    const services = createMockServices();
    const res = await request(buildApp(services))
      .delete(`/api/admin/corrections/${CID}`)
      .set('Authorization', bearerHeader());
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ deleted: true });
    expect(services.gameDataService.reloadGameData).toHaveBeenCalledOnce();
    expect(services.vectorService.syncGameData).toHaveBeenCalledOnce();
    expect(services.vectorService.syncGameData).toHaveBeenCalledWith(undefined);

    const missing = createMockServices({
      correctionStore: { insert: vi.fn(), list: vi.fn(), delete: vi.fn().mockReturnValue(false) },
    });
    const res404 = await request(buildApp(missing))
      .delete(`/api/admin/corrections/${CID}`)
      .set('Authorization', bearerHeader());
    expect(res404.status).toBe(404);
    expect(missing.gameDataService.reloadGameData).not.toHaveBeenCalled();
    expect(missing.vectorService.syncGameData).not.toHaveBeenCalled();
  });

  it('POST /sync-gamedata answers 200 only when every requested category synced', async () => {
    const services = sync({ status: 'synced', synced: ['weapons'], failed: [] });
    const res = await request(buildApp(services))
      .post('/api/admin/sync-gamedata')
      .set('Authorization', bearerHeader())
      .send({ category: 'weapons' });
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ synced: true, category: 'weapons' });
    expect(services.vectorService.syncGameData).toHaveBeenCalledWith('weapons');
  });

  it('POST /sync-gamedata answers 503 with fixed text on a partial run', async () => {
    const services = sync({ status: 'partial', synced: CATS.filter(c => c !== 'armor'), failed: ['armor'] });
    const res = await request(buildApp(services))
      .post('/api/admin/sync-gamedata')
      .set('Authorization', bearerHeader());
    expect(res.status).toBe(503);
    expect(res.body).toEqual({
      synced: false, category: 'all', failed_categories: ['armor'], error: 'Game data index sync incomplete',
    });
  });

  it('POST /sync-gamedata answers 503 with fixed text when ChromaDB is unavailable', async () => {
    const services = sync({ status: 'failed', reason: 'chroma_unavailable', synced: [], failed: CATS });
    const res = await request(buildApp(services))
      .post('/api/admin/sync-gamedata')
      .set('Authorization', bearerHeader());
    expect(res.status).toBe(503);
    expect(res.body).toEqual({
      synced: false, category: 'all', failed_categories: CATS, error: 'Game data index sync incomplete',
    });
    expect(res.text).not.toContain('chroma_unavailable');
    expect(res.text).not.toContain('stack');
  });

  it('POST /sync-gamedata answers 503 when the report is undefined (T1-4)', async () => {
    const services = sync(undefined);
    const res = await request(buildApp(services))
      .post('/api/admin/sync-gamedata')
      .set('Authorization', bearerHeader())
      .send({ category: 'armor' });
    expect(res.status).toBe(503);
    expect(res.body).toEqual({
      synced: false, category: 'armor', failed_categories: ['armor'], error: 'Game data index sync incomplete',
    });
  });

  it('POST /sync-gamedata still requires the admin token', async () => {
    const services = sync({ status: 'synced', synced: CATS, failed: [] });
    const res = await request(buildApp(services)).post('/api/admin/sync-gamedata');
    expect(res.status).toBe(401);
    expect(services.vectorService.syncGameData).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------
// #261 T1 #1: the real extractor validator rejects a combat program without slot_cost
// ---------------------------------------------------------------------------

describe('#261 admin replace/approve of a combat program without slot_cost', () => {
  const realExtractor = new GameDataExtractor({} as any, {} as any);
  const STATLESS_SLOT = { name: 'Synthetic Sword', type: 'attacker', class: 'Anti-Program Attacker', cost: 100, availability: 'premium', stats: { atk: 1, def: 0, rez: 0 } };
  const programsExpansion = JSON.stringify({ programs: [{ ...STATLESS_SLOT, slot_cost: 1 }], extraction_metadata: { programs: { count: 1 } } });

  beforeEach(() => {
    vi.mocked(fs.existsSync).mockReturnValue(true);
    vi.mocked(fs.statSync).mockReturnValue({ size: 1024 } as any);
    vi.mocked(fs.readFileSync).mockReturnValue(programsExpansion);
    vi.mocked(fs.writeFileSync).mockImplementation(() => undefined);
    vi.mocked(fs.renameSync).mockImplementation(() => undefined);
  });

  const services = () => createMockServices({
    gameDataExtractor: { validateItem: realExtractor.validateItem.bind(realExtractor) },
  });

  it('replace-gamedata-item answers 422 and writes nothing', async () => {
    const res = await request(buildApp(services()))
      .post('/api/admin/replace-gamedata-item')
      .set('Authorization', bearerHeader())
      .send({ slug: SLUG, category: 'programs', item_name: 'Synthetic Sword', item: STATLESS_SLOT });
    expect(res.status).toBe(422);
    expect(fs.writeFileSync).not.toHaveBeenCalled();
  });

  it('approve-reextracted-item answers 422 and writes nothing', async () => {
    const res = await request(buildApp(services()))
      .post('/api/admin/approve-reextracted-item')
      .set('Authorization', bearerHeader())
      .send({ slug: SLUG, category: 'programs', item: STATLESS_SLOT });
    expect(res.status).toBe(422);
    expect(fs.writeFileSync).not.toHaveBeenCalled();
  });

  it('the same program with slot_cost passes validation (replace answers 200)', async () => {
    const res = await request(buildApp(services()))
      .post('/api/admin/replace-gamedata-item')
      .set('Authorization', bearerHeader())
      .send({ slug: SLUG, category: 'programs', item_name: 'Synthetic Sword', item: { ...STATLESS_SLOT, slot_cost: 1 } });
    expect(res.status).toBe(200);
  });
});

// #359 Phase 2 (S2): approve-reextracted-item and remove-duplicates record their correction right after the expansion
// write, before awaiting the resync. A sourcebook DELETE landing during that await (here: deleteBySlug while the sync is
// held open) then removes the correction; the route never re-creates it afterwards.
describe('correction insert before the resync await (#359 S2)', () => {
  function memoryStore() {
    const rows: Array<{ sourcebook_slug: string; correction_type: string; item_name: string }> = [];
    return {
      rows,
      insertUpsert: vi.fn((c: { sourcebook_slug: string; item_name: string }) => { rows.push({ ...c, correction_type: 'item_upsert' }); return c; }),
      insertRemove: vi.fn((c: { sourcebook_slug: string; item_name: string }) => { rows.push({ ...c, correction_type: 'item_remove' }); return c; }),
      deleteBySlug: (slug: string) => {
        const before = rows.length;
        for (let i = rows.length - 1; i >= 0; i--) if (rows[i].sourcebook_slug === slug) rows.splice(i, 1);
        return before - rows.length;
      },
      list: vi.fn(() => rows),
    };
  }
  function held() {
    let release!: () => void;
    const gate = new Promise<void>(r => { release = r; });
    const syncGameData = vi.fn(() => gate.then(() => undefined));
    return { syncGameData, release };
  }

  beforeEach(() => {
    vi.mocked(fs.existsSync).mockReturnValue(true);
    vi.mocked(fs.statSync).mockReturnValue({ size: 1024 } as any);
    vi.mocked(fs.writeFileSync).mockImplementation(() => undefined);
    vi.mocked(fs.renameSync).mockImplementation(() => undefined);
  });

  it('approve-reextracted-item: a DELETE during the held resync leaves no correction of the slug', async () => {
    vi.mocked(fs.readFileSync).mockReturnValue(makeExpansion());
    const store = memoryStore();
    const { syncGameData, release } = held();
    const services = createMockServices({ correctionStore: store, vectorService: { syncGameData } });

    const pending = request(buildApp(services))
      .post('/api/admin/approve-reextracted-item')
      .set('Authorization', bearerHeader())
      .send({ slug: SLUG, category: 'weapons', item: { name: 'New Pistol', damage: '2d6', cost: 60, availability: 'everyday' } })
      .then(r => r);
    await vi.waitFor(() => expect(syncGameData).toHaveBeenCalled());
    expect(store.insertUpsert).toHaveBeenCalledTimes(1);
    expect(store.deleteBySlug(SLUG)).toBe(1);
    release();
    expect((await pending).status).toBe(200);
    expect(store.rows.filter(r => r.sourcebook_slug === SLUG)).toHaveLength(0);
  });

  it('remove-duplicates force_remove: a DELETE during the held resync leaves no correction of the slug', async () => {
    vi.mocked(fs.readFileSync).mockReturnValue(makeExpansion([
      { name: 'ChainRipp', damage: '3d6', cost: 500, description: 'Cross-cat item', availability: 'everyday', source: SLUG },
    ]));
    const store = memoryStore();
    const { syncGameData, release } = held();
    const services = createMockServices({ correctionStore: store, vectorService: { syncGameData } });

    const pending = request(buildApp(services))
      .post('/api/admin/remove-duplicates')
      .set('Authorization', bearerHeader())
      .send({ slug: SLUG, category: 'weapons', item_name: 'ChainRipp', force_remove: true })
      .then(r => r);
    await vi.waitFor(() => expect(syncGameData).toHaveBeenCalled());
    expect(store.insertRemove).toHaveBeenCalledTimes(1);
    expect(store.deleteBySlug(SLUG)).toBe(1);
    release();
    expect((await pending).status).toBe(200);
    expect(store.rows.filter(r => r.sourcebook_slug === SLUG)).toHaveLength(0);
  });
});

// #359 Phase 4 (decision 8): apply-gamedata-correction validates the patched row with the catalog guard (the same
// coercion as the overlay) and answers a fixed 400 that never echoes the value; nothing is inserted.
describe('apply-gamedata-correction validates the corrected row (#359)', () => {
  const INVALID = 'Corrected item failed catalog validation';
  const LIFEPATH_ROW = { table: 'cultural_origins', table_label: 'Cultural Origins', die: 10, roll_min: 1, roll_max: 1, result: 'North America' };
  const INJURY_ROW = { name: 'Broken Arm', location: 'body', roll: 4, effect: 'e', quick_fix: 'Paramedic DV13', treatment: 'Surgery DV13', death_save_penalty: 0 };

  beforeEach(() => {
    vi.mocked(fs.existsSync).mockReturnValue(true);
    vi.mocked(fs.statSync).mockReturnValue({ size: 1024 } as any);
  });

  const apply = (services: ReturnType<typeof createMockServices>, body: Record<string, unknown>) =>
    request(buildApp(services)).post('/api/admin/apply-gamedata-correction').set('Authorization', bearerHeader()).send({ slug: SLUG, ...body });

  it('lifepath result of 501 chars -> 400 fixed text, nothing inserted; 500 chars -> 200', async () => {
    vi.mocked(fs.readFileSync).mockReturnValue(JSON.stringify({ lifepath: [LIFEPATH_ROW] }));
    const services = createMockServices();
    const tooLong = await apply(services, { category: 'lifepath', item_name: 'cultural_origins:1', field: 'result', value: 'x'.repeat(501) });
    expect(tooLong.status).toBe(400);
    expect(tooLong.body).toEqual({ error: INVALID });
    expect(services.correctionStore.insert).not.toHaveBeenCalled();

    const ok = await apply(services, { category: 'lifepath', item_name: 'cultural_origins:1', field: 'result', value: 'x'.repeat(500) });
    expect(ok.status).toBe(200);
    expect(services.correctionStore.insert).toHaveBeenCalledTimes(1);
  });

  it('death_save_penalty "11" -> 400, "3" -> 200 (numeric coercion as in the overlay)', async () => {
    vi.mocked(fs.readFileSync).mockReturnValue(JSON.stringify({ 'critical-injuries': [INJURY_ROW] }));
    const services = createMockServices();
    const bad = await apply(services, { category: 'critical-injuries', item_name: 'body:Broken Arm', field: 'death_save_penalty', value: '11' });
    expect(bad.status).toBe(400);
    expect(bad.body).toEqual({ error: INVALID });
    expect(JSON.stringify(bad.body)).not.toContain('11');
    expect(services.correctionStore.insert).not.toHaveBeenCalled();

    const ok = await apply(services, { category: 'critical-injuries', item_name: 'body:Broken Arm', field: 'death_save_penalty', value: '3' });
    expect(ok.status).toBe(200);
    expect(services.correctionStore.insert).toHaveBeenCalledTimes(1);
  });

  it('a stored row that already fails the guard (weapon rof -1) refuses a valid description patch with the same 400', async () => {
    vi.mocked(fs.readFileSync).mockReturnValue(makeExpansion([
      { name: 'Medium Pistol', type: 'ranged', damage: '2d6', rof: -1, cost: 50, description: 'Standard sidearm', availability: 'everyday' },
    ]));
    const services = createMockServices();
    const res = await apply(services, { category: 'weapons', item_name: 'Medium Pistol', field: 'description', value: 'Fine text' });
    expect(res.status).toBe(400);
    // #374: target selection (first same-key row passing the guard) runs before the patched-row guard
    expect(res.body).toEqual({ error: 'Stored item failed catalog validation' });
    expect(services.correctionStore.insert).not.toHaveBeenCalled();
    expect(services.gameDataService.reloadGameData).not.toHaveBeenCalled();
  });

  // Epic #361 final review (S1): the loader drops a stored row that fails the guard, and the overlay then skips its
  // corrections forever (rawHeld), so a patch that would make the row valid is refused too (fixed text).
  it('a stored row that fails the guard (death_save_penalty 11) refuses a patch that would fix it, nothing inserted', async () => {
    vi.mocked(fs.readFileSync).mockReturnValue(JSON.stringify({ 'critical-injuries': [{ ...INJURY_ROW, death_save_penalty: 11 }] }));
    const services = createMockServices();
    const res = await apply(services, { category: 'critical-injuries', item_name: 'body:Broken Arm', field: 'death_save_penalty', value: '3' });
    expect(res.status).toBe(400);
    expect(res.body).toEqual({ error: 'Stored item failed catalog validation' });
    expect(services.correctionStore.insert).not.toHaveBeenCalled();
    expect(services.gameDataService.reloadGameData).not.toHaveBeenCalled();
  });
});
