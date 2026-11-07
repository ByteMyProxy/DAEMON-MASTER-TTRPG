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
