// #259 Phase 4: sourcebooks + admin routes with the 4 new categories (skills, critical-injuries, ammunition,
// weapon-attachments). Harnesses mirror admin.test.ts (sync fs mock) and sourcebooks.test.ts (fs/promises mock).
// Fixtures are synthetic rows; no rulebook prose.
import { describe, it, expect, vi, beforeEach } from 'vitest';
import request from 'supertest';
import express from 'express';

// admin.ts reads ADMIN_TOKEN at module load; importAuthMiddleware (sourcebooks) reads it per call.
const { ADMIN_AUTH } = vi.hoisted(() => {
  const authValue = 'test-admin-auth-259';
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
import fs from 'fs';
import fsp from 'fs/promises';
import { CATEGORY_ERROR } from '../../shared/types/gamedata.js';
import { EXTRACTION_IN_PROGRESS_ERROR } from '../utils/extractionGuard.js';

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(fs.existsSync).mockReturnValue(true);
  vi.mocked(fs.statSync).mockReturnValue({ size: 1024 } as never);
  vi.mocked(fs.writeFileSync).mockImplementation(() => undefined);
  vi.mocked(fs.renameSync).mockImplementation(() => undefined);
});

const SLUG = 'test-book';
const DOC_ID = '12345678-1234-4234-8234-123456789012';
const AUTH = `Bearer ${ADMIN_AUTH}`;

const injury = (location: 'body' | 'head', roll: number, name: string, effect: string) => ({
  name, location, roll, effect, quick_fix: 'First Aid or Paramedic DV13', treatment: 'Paramedic or Surgery DV13', death_save_penalty: 1,
});

/**
 * DB mock that answers by SQL: the extraction guard query gets `extractingRow`, every other `get` gets `doc`.
 */
function makeDb(opts: { doc?: unknown; extracting?: boolean } = {}) {
  const run = vi.fn().mockReturnValue({ changes: 1 });
  const prepare = vi.fn((sql: string) => ({
    all: vi.fn().mockReturnValue([]),
    get: vi.fn().mockReturnValue(
      sql.includes("game_data_status = 'extracting'") && sql.includes('source_name = ?')
        ? (opts.extracting ? { 1: 1 } : undefined)
        : sql.includes('id != ?') ? undefined /* #283 sibling lookup: no other row shares the source_name */ : opts.doc,
    ),
    run,
  }));
  return { db: { getDatabase: vi.fn().mockReturnValue({ prepare }) }, prepare, run };
}

function createServices(overrides: Record<string, unknown> = {}) {
  return {
    db: makeDb().db,
    gameDataService: {
      getAll: vi.fn().mockReturnValue({}),
      getCounts: vi.fn().mockReturnValue({}),
      reloadGameData: vi.fn(),
      getBaseCatalog: vi.fn().mockReturnValue([]),
      precedenceShadowed: vi.fn().mockReturnValue(false),
    },
    vectorService: { syncGameData: vi.fn().mockResolvedValue(undefined) },
    gameDataExtractor: {
      validateItem: vi.fn().mockReturnValue({ valid: true, errors: [] }),
      extract: vi.fn().mockResolvedValue(undefined),
    },
    correctionStore: {
      insert: vi.fn().mockReturnValue({ id: '00000000-0000-4000-8000-000000000001' }),
      insertUpsert: vi.fn(),
      insertRemove: vi.fn(),
      list: vi.fn().mockReturnValue([]),
      delete: vi.fn().mockReturnValue(true),
    },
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
  app.use((err: { statusCode?: number; message?: string }, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
    res.status(typeof err.statusCode === 'number' ? err.statusCode : 500).json({ error: err.message || 'Internal server error' });
  });
  return app;
}

const okMeta = (count: number, status = 'success') => ({ count, status });
const FULL_METADATA = {
  weapons: okMeta(0), cyberware: okMeta(0), gear: okMeta(0), armor: okMeta(0), fashion: okMeta(0),
  programs: okMeta(0), vehicles: okMeta(0),
  skills: { ...okMeta(1), incomplete_reason: 'core book yielded fewer than 66 skills' },
  'critical-injuries': okMeta(2),
  ammunition: { ...okMeta(1), derived_fields: ['cost_unit'] },
  'weapon-attachments': okMeta(1),
  extracted_at: '2026-11-06T00:00:00.000Z',
};
const FLAT_EXPANSION = {
  weapons: [], cyberware: [], gear: [], armor: [], fashion: [],
  skills: [{ name: 'Synthetic Skill', stat: 'INT', category: 'education', description: 'x', cost_multiplier: 1 }],
  'critical-injuries': [injury('body', 5, 'Test Wound', 'body effect'), injury('head', 5, 'Test Wound', 'head effect')],
  ammunition: [{ name: 'Test Round', cost: 10, cost_unit: 'per_10_units', availability: 'costly', compatible_ammo_types: ['bullet'], effect: 'x' }],
  'weapon-attachments': [{ name: 'Test Scope', cost: 100, availability: 'premium', slot_cost: 1, eligible_weapons: ['all_ranged'], prevents_concealment: false, effect: 'x' }],
  extraction_metadata: FULL_METADATA,
};

function itemsServices() {
  return createServices({ db: makeDb({ doc: { source_name: SLUG, game_data_status: 'extraction_complete' } }).db });
}

describe('DELETE /api/sourcebooks/:id during extraction (#259 security review)', () => {
  it('returns 409 and deletes nothing while the book is extracting', async () => {
    const chromadb = { deleteCollection: vi.fn() };
    const services = createServices({
      db: makeDb({ doc: { id: DOC_ID, source_name: SLUG, md_cache_path: null }, extracting: true }).db,
      chromadb,
    });
    const res = await request(buildApp(services)).delete(`/api/sourcebooks/${DOC_ID}`).set('Authorization', AUTH);
    expect(res.status).toBe(409);
    expect(res.body.error).toBe(EXTRACTION_IN_PROGRESS_ERROR);
    expect(chromadb.deleteCollection).not.toHaveBeenCalled();
    expect(vi.mocked(fsp.unlink)).not.toHaveBeenCalled();
  });

  it('deletes normally when no extraction is running', async () => {
    const chromadb = { deleteCollection: vi.fn().mockResolvedValue(undefined) };
    const services = createServices({
      db: makeDb({ doc: { id: DOC_ID, source_name: SLUG, md_cache_path: null } }).db,
      chromadb,
      vectorService: { syncGameData: vi.fn().mockResolvedValue(undefined), removeDocument: vi.fn() },
    });
    const res = await request(buildApp(services)).delete(`/api/sourcebooks/${DOC_ID}`).set('Authorization', AUTH);
    expect(res.status).not.toBe(409);
    expect(chromadb.deleteCollection).toHaveBeenCalledWith(`global_${SLUG}_chunks`);
  });
});

describe('sourcebooks routes with the 4 new categories', () => {
  it('extraction_metadata containing skills/critical-injuries/ammunition/weapon-attachments passes validation (items not blanked)', async () => {
    vi.mocked(fsp.stat).mockResolvedValue({ size: 1024 } as never);
    vi.mocked(fsp.readFile).mockResolvedValue(JSON.stringify(FLAT_EXPANSION) as never);
    const res = await request(buildApp(itemsServices())).get(`/api/sourcebooks/${DOC_ID}/items`);
    expect(res.status).toBe(200);
    expect(res.body.skills).toHaveLength(1);
    expect(res.body.ammunition).toHaveLength(1);
    expect(res.body['weapon-attachments']).toHaveLength(1);
  });

  it('a new-category metadata entry with the wrong derived_fields type blanks the response', async () => {
    vi.mocked(fsp.stat).mockResolvedValue({ size: 1024 } as never);
    const bad = { ...FLAT_EXPANSION, extraction_metadata: { ...FULL_METADATA, ammunition: { ...okMeta(1), derived_fields: 'cost_unit' } } };
    vi.mocked(fsp.readFile).mockResolvedValue(JSON.stringify(bad) as never);
    const res = await request(buildApp(itemsServices())).get(`/api/sourcebooks/${DOC_ID}/items`);
    expect(res.status).toBe(200);
    expect(res.body.ammunition).toEqual([]);
  });

  it('GET /:id/items?category=critical-injuries returns the flat injury array only', async () => {
    vi.mocked(fsp.stat).mockResolvedValue({ size: 1024 } as never);
    vi.mocked(fsp.readFile).mockResolvedValue(JSON.stringify(FLAT_EXPANSION) as never);
    const res = await request(buildApp(itemsServices())).get(`/api/sourcebooks/${DOC_ID}/items?category=critical-injuries`);
    expect(res.status).toBe(200);
    expect(Object.keys(res.body)).toEqual(['critical-injuries']);
    expect(res.body['critical-injuries'].map((i: { location: string }) => i.location)).toEqual(['body', 'head']);
  });

  it('GET /:id/items with an unknown category => 400 with CATEGORY_ERROR', async () => {
    const res = await request(buildApp(itemsServices())).get(`/api/sourcebooks/${DOC_ID}/items?category=bogus`);
    expect(res.status).toBe(400);
    expect(res.body.error).toBe(CATEGORY_ERROR);
  });

  it('GET /catalog?category=critical-injuries returns the catalog rows from getAll(), enabled sources only', async () => {
    const services = createServices();
    services.gameDataService.getAll.mockReturnValue({
      'critical-injuries': [injury('body', 5, 'Core Wound', 'x'), { ...injury('head', 6, 'Off Book', 'x'), source: 'disabled-book' }],
    });
    const res = await request(buildApp(services)).get('/api/sourcebooks/catalog?category=critical-injuries');
    expect(res.status).toBe(200);
    expect(res.body.category).toBe('critical-injuries');
    expect(res.body.items.map((i: { name: string }) => i.name)).toEqual(['Core Wound']);
  });

  it('GET /catalog with an unknown category => 400 with CATEGORY_ERROR', async () => {
    const res = await request(buildApp(createServices())).get('/api/sourcebooks/catalog?category=bogus');
    expect(res.status).toBe(400);
    expect(res.body.error).toBe(CATEGORY_ERROR);
  });

  it('re-extract accepts the new category names', async () => {
    const services = createServices({ db: makeDb({ doc: { id: DOC_ID, source_name: SLUG, game_data_status: 'extraction_complete' } }).db });
    const cats = ['skills', 'critical-injuries', 'ammunition', 'weapon-attachments'];
    const res = await request(buildApp(services)).post(`/api/sourcebooks/${DOC_ID}/re-extract`).set('Authorization', AUTH).send({ categories: cats });
    expect(res.status).toBe(202);
    await vi.waitFor(() => expect(services.gameDataExtractor.extract).toHaveBeenCalled());
    expect(services.gameDataExtractor.extract.mock.calls[0][2]).toEqual(cats);
  });

  it('re-extract still rejects unknown category names with 400', async () => {
    const res = await request(buildApp(createServices())).post(`/api/sourcebooks/${DOC_ID}/re-extract`).set('Authorization', AUTH)
      .send({ categories: ['skills', 'bogus'] });
    expect(res.status).toBe(400);
  });

  it.each([true, false])('PATCH /:id/enabled (enabled=%s) during extraction => 409, no rename, no DB update', async (enabled) => {
    const { db, run } = makeDb({ doc: { id: DOC_ID, source_name: SLUG, enabled: 1 }, extracting: true });
    const services = createServices({ db });
    const res = await request(buildApp(services)).patch(`/api/sourcebooks/${DOC_ID}/enabled`).set('Authorization', AUTH).send({ enabled });
    expect(res.status).toBe(409);
    expect(res.body.error).toBe(EXTRACTION_IN_PROGRESS_ERROR);
    expect(fsp.rename).not.toHaveBeenCalled();
    expect(run).not.toHaveBeenCalled();
    expect(services.gameDataService.reloadGameData).not.toHaveBeenCalled();
  });

  it('PATCH /:id/enabled when not extracting still toggles', async () => {
    const { db, run } = makeDb({ doc: { id: DOC_ID, source_name: SLUG, enabled: 1 } });
    const res = await request(buildApp(createServices({ db }))).patch(`/api/sourcebooks/${DOC_ID}/enabled`).set('Authorization', AUTH).send({ enabled: false });
    expect(res.status).toBe(200);
    expect(fsp.rename).toHaveBeenCalledOnce();
    expect(run).toHaveBeenCalledWith(0, DOC_ID);
  });
});

const injuryExpansion = (rows: unknown[]) => JSON.stringify({ 'critical-injuries': rows, extraction_metadata: {} });

async function correction(services: ReturnType<typeof createServices>, body: Record<string, unknown>) {
  return request(buildApp(services)).post('/api/admin/apply-gamedata-correction').set('Authorization', AUTH).send({ slug: SLUG, ...body });
}

describe('admin corrections with the 4 new categories', () => {
  it('apply-gamedata-correction on "body:Foreign Object" stores that key and reads the body record (round-trip key)', async () => {
    vi.mocked(fs.readFileSync).mockReturnValue(injuryExpansion([
      injury('head', 6, 'Foreign Object', 'head effect'),
      injury('body', 6, 'Foreign Object', 'body effect'),
    ]));
    const services = createServices();
    const res = await correction(services, { category: 'critical-injuries', item_name: 'body:Foreign Object', field: 'effect', value: 'fixed body effect' });
    expect(res.status).toBe(200);
    expect(res.body.old_value).toBe('body effect');
    expect(services.correctionStore.insert).toHaveBeenCalledWith(expect.objectContaining({
      category: 'critical-injuries', item_name: 'body:Foreign Object', field: 'effect', old_value: 'body effect', new_value: 'fixed body effect',
    }));
  });

  it('apply-gamedata-correction on a bare injury name (no location) => 404', async () => {
    vi.mocked(fs.readFileSync).mockReturnValue(injuryExpansion([injury('body', 6, 'Foreign Object', 'body effect')]));
    const res = await correction(createServices(), { category: 'critical-injuries', item_name: 'Foreign Object', field: 'effect', value: 'x' });
    expect(res.status).toBe(404);
  });

  it('#468: situational-modifiers value is patchable within -10..10; 50 -> fixed 400', async () => {
    const expansion = JSON.stringify({ 'situational-modifiers': [{ name: '[EXAMPLE] Synthetic Haze', value: -1 }], extraction_metadata: {} });
    vi.mocked(fs.readFileSync).mockReturnValue(expansion);
    const ok = await correction(createServices(), { category: 'situational-modifiers', item_name: '[EXAMPLE] Synthetic Haze', field: 'value', value: '-3' });
    expect(ok.status).toBe(200);
    vi.mocked(fs.readFileSync).mockReturnValue(expansion);
    const bad = await correction(createServices(), { category: 'situational-modifiers', item_name: '[EXAMPLE] Synthetic Haze', field: 'value', value: '50' });
    expect(bad.status).toBe(400);
    expect(bad.body.error).toBe('Corrected item failed catalog validation');
  });

  it('death_save_penalty is patchable on critical-injuries', async () => {
    vi.mocked(fs.readFileSync).mockReturnValue(injuryExpansion([injury('body', 6, 'Foreign Object', 'body effect')]));
    const res = await correction(createServices(), { category: 'critical-injuries', item_name: 'body:Foreign Object', field: 'death_save_penalty', value: 2 });
    expect(res.status).toBe(200);
  });

  it.each(['location', 'roll'])('critical-injuries field %s => 400', async (field) => {
    vi.mocked(fs.readFileSync).mockReturnValue(injuryExpansion([injury('body', 6, 'Foreign Object', 'body effect')]));
    const services = createServices();
    const res = await correction(services, { category: 'critical-injuries', item_name: 'body:Foreign Object', field, value: 'head' });
    expect(res.status).toBe(400);
    expect(services.correctionStore.insert).not.toHaveBeenCalled();
  });

  // #359 Phase 4: the corrected row must pass the catalog guard, so the fixtures are complete catalog rows and enum
  // fields get a valid enum value (any other allowlisted field keeps 'v').
  const VALID_VALUE: Record<string, string> = { stat: 'COOL', category: 'social', availability: 'cheap' };
  it.each([
    ['skills', { name: 'Synthetic Skill', stat: 'INT', category: 'education', description: 'x' }, ['name', 'stat', 'category', 'description'], ['cost_multiplier', 'source']],
    ['ammunition', { name: 'Test Round', effect: 'x', description: 'y', availability: 'costly', cost: 10, cost_unit: 'per_10_units', compatible_ammo_types: ['bullet'] }, ['name', 'effect', 'description', 'availability'], ['cost', 'cost_unit', 'compatible_ammo_types']],
    ['weapon-attachments', { name: 'Test Scope', effect: 'x', description: 'y', availability: 'premium', cost: 100, slot_cost: 1, eligible_weapons: ['all_ranged'], prevents_concealment: false }, ['name', 'effect', 'description', 'availability'], ['cost', 'slot_cost', 'eligible_weapons', 'prevents_concealment']],
  ] as const)('%s corrections honour the field allowlist', async (category, item, allowed, denied) => {
    vi.mocked(fs.readFileSync).mockReturnValue(JSON.stringify({ [category]: [item] }));
    for (const field of allowed) {
      const res = await correction(createServices(), { category, item_name: item.name, field, value: VALID_VALUE[field] ?? 'v' });
      expect(res.status, `${category}.${field}`).toBe(200);
    }
    for (const field of denied) {
      const res = await correction(createServices(), { category, item_name: item.name, field, value: '1' });
      expect(res.status, `${category}.${field}`).toBe(400);
    }
  });

  it('scan-legacy matches injuries by location and proposes item_name "location:name"', async () => {
    vi.mocked(fs.readFileSync).mockReturnValue(injuryExpansion([
      injury('head', 6, 'Foreign Object', 'head effect'),
      injury('body', 6, 'Foreign Object', 'changed body effect'),
    ]));
    const services = createServices();
    services.gameDataService.getBaseCatalog.mockImplementation((cat: string) => cat === 'critical-injuries'
      ? [injury('body', 6, 'Foreign Object', 'body effect'), injury('head', 6, 'Foreign Object', 'head effect')]
      : []);
    const res = await request(buildApp(services)).post('/api/admin/corrections/scan-legacy').set('Authorization', AUTH).send({ slug: SLUG });
    expect(res.status).toBe(200);
    expect(res.body.proposed).toEqual([{
      category: 'critical-injuries', item_name: 'body:Foreign Object', field: 'effect', base_value: 'body effect', expansion_value: 'changed body effect',
    }]);
  });

  it('approve-reextracted-item on an injury records the upsert under "location:name" and replaces only that location', async () => {
    vi.mocked(fs.readFileSync).mockReturnValue(injuryExpansion([
      injury('body', 6, 'Foreign Object', 'body effect'),
      injury('head', 6, 'Foreign Object', 'head effect'),
    ]));
    const services = createServices();
    const res = await request(buildApp(services)).post('/api/admin/approve-reextracted-item').set('Authorization', AUTH)
      .send({ slug: SLUG, category: 'critical-injuries', item: injury('head', 6, 'Foreign Object', 'new head effect') });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ item_name: 'head:Foreign Object', upserted: true });
    expect(services.correctionStore.insertUpsert).toHaveBeenCalledWith(expect.objectContaining({ item_name: 'head:Foreign Object' }));
    const written = JSON.parse(String(vi.mocked(fs.writeFileSync).mock.calls[0][1]));
    expect(written['critical-injuries'].map((i: { effect: string }) => i.effect)).toEqual(['body effect', 'new head effect']);
  });
});

describe('admin duplicates with location-qualified keys', () => {
  async function findDups() {
    return request(buildApp(createServices())).get(`/api/admin/find-duplicates/${SLUG}`).set('Authorization', AUTH);
  }

  it('find-duplicates does not flag same-named injuries across body and head', async () => {
    vi.mocked(fs.readFileSync).mockReturnValue(injuryExpansion([
      injury('body', 6, 'Foreign Object', 'a'), injury('head', 6, 'Foreign Object', 'b'),
    ]));
    const res = await findDups();
    expect(res.status).toBe(200);
    expect(res.body.duplicates).toEqual([]);
  });

  it('two body "Foreign Object" rows form one group named "body:Foreign Object"', async () => {
    vi.mocked(fs.readFileSync).mockReturnValue(injuryExpansion([
      injury('body', 6, 'Foreign Object', 'a'), injury('body', 6, 'foreign  object', 'b'), injury('head', 6, 'Foreign Object', 'c'),
    ]));
    const res = await findDups();
    expect(res.body.duplicates).toHaveLength(1);
    expect(res.body.duplicates[0]).toMatchObject({ category: 'critical-injuries', name: 'body:Foreign Object', count: 2 });
  });

  it('remove-duplicates with the group name removes one body row and keeps the head row', async () => {
    vi.mocked(fs.readFileSync).mockReturnValue(injuryExpansion([
      injury('body', 6, 'Foreign Object', 'a'), injury('body', 6, 'foreign  object', 'b'), injury('head', 6, 'Foreign Object', 'c'),
    ]));
    const services = createServices();
    const res = await request(buildApp(services)).post('/api/admin/remove-duplicates').set('Authorization', AUTH)
      .send({ slug: SLUG, category: 'critical-injuries', item_name: 'body:Foreign Object' });
    expect(res.status).toBe(200);
    expect(res.body.removed).toBe(1);
    const written = JSON.parse(String(vi.mocked(fs.writeFileSync).mock.calls[0][1]));
    expect(written['critical-injuries'].map((i: { effect: string }) => i.effect)).toEqual(['b', 'c']);
    // a copy is kept, so an overlay keyed by its name would delete it on the next reload (#259 security review)
    expect(services.correctionStore.insertRemove).not.toHaveBeenCalled();
  });

  it('remove-duplicates with force_remove removes every copy and records one removal overlay per distinct key', async () => {
    vi.mocked(fs.readFileSync).mockReturnValue(injuryExpansion([
      injury('body', 6, 'Foreign Object', 'a'), injury('body', 6, 'foreign  object', 'b'), injury('head', 6, 'Foreign Object', 'c'),
    ]));
    const services = createServices();
    const res = await request(buildApp(services)).post('/api/admin/remove-duplicates').set('Authorization', AUTH)
      .send({ slug: SLUG, category: 'critical-injuries', item_name: 'body:Foreign Object', force_remove: true });
    expect(res.status).toBe(200);
    expect(res.body.removed).toBe(2);
    const written = JSON.parse(String(vi.mocked(fs.writeFileSync).mock.calls[0][1]));
    expect(written['critical-injuries'].map((i: { effect: string }) => i.effect)).toEqual(['c']);
    // the two removed copies have distinct raw keys ('Foreign Object' / 'foreign  object'): one overlay each, none for the kept head row
    expect(services.correctionStore.insertRemove).toHaveBeenCalledTimes(2);
    expect(services.correctionStore.insertRemove).toHaveBeenCalledWith(expect.objectContaining({ sourcebook_slug: SLUG, item_name: 'body:Foreign Object' }));
    expect(services.correctionStore.insertRemove).toHaveBeenCalledWith(expect.objectContaining({ sourcebook_slug: SLUG, item_name: 'body:foreign  object' }));
  });

  it('"Foo Bar" + "foobar" weapons => one group; remove-duplicates with its name removes one', async () => {
    const weapons = JSON.stringify({ weapons: [{ name: 'Foo Bar', d: 1 }, { name: 'foobar', d: 2 }] });
    vi.mocked(fs.readFileSync).mockReturnValue(weapons);
    const dup = await findDups();
    expect(dup.body.duplicates).toHaveLength(1);
    expect(dup.body.duplicates[0]).toMatchObject({ category: 'weapons', name: 'Foo Bar', count: 2 });
    const res = await request(buildApp(createServices())).post('/api/admin/remove-duplicates').set('Authorization', AUTH)
      .send({ slug: SLUG, category: 'weapons', item_name: dup.body.duplicates[0].name });
    expect(res.body.removed).toBe(1);
    expect(JSON.parse(String(vi.mocked(fs.writeFileSync).mock.calls[0][1])).weapons).toEqual([{ name: 'foobar', d: 2 }]);
  });
});

describe('admin expansion rewrites: 409 during extraction, 413 over the cap', () => {
  const replaceBody = { slug: SLUG, category: 'weapons', item_name: 'Medium Pistol', item: { name: 'Medium Pistol', damage: '2d6' } };

  it('replace-gamedata-item during extraction => 409, file unchanged', async () => {
    vi.mocked(fs.readFileSync).mockReturnValue(JSON.stringify({ weapons: [{ name: 'Medium Pistol', damage: '2d6' }] }));
    const services = createServices({ db: makeDb({ extracting: true }).db });
    const res = await request(buildApp(services)).post('/api/admin/replace-gamedata-item').set('Authorization', AUTH).send(replaceBody);
    expect(res.status).toBe(409);
    expect(res.body.error).toBe(EXTRACTION_IN_PROGRESS_ERROR);
    expect(fs.writeFileSync).not.toHaveBeenCalled();
    expect(fs.renameSync).not.toHaveBeenCalled();
  });

  it('replace-gamedata-item whose rewrite exceeds 5 MB => 413, file unchanged', async () => {
    const filler = { name: 'Filler', description: 'x'.repeat(5 * 1024 * 1024) };
    vi.mocked(fs.readFileSync).mockReturnValue(JSON.stringify({ weapons: [{ name: 'Medium Pistol', damage: '2d6' }, filler] }));
    const res = await request(buildApp(createServices())).post('/api/admin/replace-gamedata-item').set('Authorization', AUTH).send(replaceBody);
    expect(res.status).toBe(413);
    expect(fs.writeFileSync).not.toHaveBeenCalled();
    expect(fs.renameSync).not.toHaveBeenCalled();
  });

  it('replace-gamedata-item writes compact JSON', async () => {
    vi.mocked(fs.readFileSync).mockReturnValue(JSON.stringify({ weapons: [{ name: 'Medium Pistol', damage: '2d6' }] }, null, 2));
    const res = await request(buildApp(createServices())).post('/api/admin/replace-gamedata-item').set('Authorization', AUTH).send(replaceBody);
    expect(res.status).toBe(200);
    const out = String(vi.mocked(fs.writeFileSync).mock.calls[0][1]);
    expect(out).toBe(JSON.stringify({ weapons: [{ name: 'Medium Pistol', damage: '2d6' }] }));
  });

  it.each([
    ['approve-reextracted-item', { slug: SLUG, category: 'weapons', item: { name: 'X' } }],
    ['resolve-normalization-warning', { slug: SLUG, rawLine: 'r' }],
    ['remove-duplicates', { slug: SLUG, category: 'weapons', item_name: 'Medium Pistol' }],
  ])('%s during extraction => 409, file unchanged', async (route, body) => {
    vi.mocked(fs.readFileSync).mockReturnValue(JSON.stringify({ weapons: [{ name: 'Medium Pistol' }, { name: 'Medium Pistol' }], extraction_metadata: {} }));
    const res = await request(buildApp(createServices({ db: makeDb({ extracting: true }).db }))).post(`/api/admin/${route}`).set('Authorization', AUTH).send(body);
    expect(res.status).toBe(409);
    expect(fs.writeFileSync).not.toHaveBeenCalled();
  });
});

describe('reextract-dropped-item with the new categories', () => {
  it.each([
    ['skills', false], ['critical-injuries', false], ['ammunition', true], ['weapon-attachments', true],
  ] as const)('%s: availability hint in the system prompt = %s; examples come from getAll()', async (category, hasHint) => {
    const services = createServices({
      extractionLlmClient: {
        complete: vi.fn().mockResolvedValue({ text: '{"name":"X"}' }),
        parseJSON: vi.fn().mockReturnValue({ name: 'X' }),
      },
    });
    services.gameDataService.getAll.mockReturnValue({ [category]: [{ name: 'Catalog Example Row' }] });
    const res = await request(buildApp(services)).post('/api/admin/reextract-dropped-item').set('Authorization', AUTH)
      .send({ slug: SLUG, category, item_name: 'X' });
    expect(res.status).toBe(200);
    const llm = (services as unknown as { extractionLlmClient: { complete: ReturnType<typeof vi.fn> } }).extractionLlmClient;
    const [systemPrompt, userMsg] = llm.complete.mock.calls[0] as [string, string];
    expect(systemPrompt.includes('availability tiers')).toBe(hasHint);
    expect(userMsg).toContain('Catalog Example Row');
  });

  it('a services price-list drop (target none) has no category to go to: 400, no LLM call (#665)', async () => {
    const complete = vi.fn();
    const services = createServices({ extractionLlmClient: { complete, parseJSON: vi.fn() } });
    const res = await request(buildApp(services)).post('/api/admin/reextract-dropped-item').set('Authorization', AUTH)
      .send({ slug: SLUG, category: 'gear', item_name: '[EXAMPLE] Sky Taxi Ride', target: 'none' });
    expect(res.status).toBe(400);
    expect(res.body).toEqual({ error: 'This dropped row has no target category' });
    expect(complete).not.toHaveBeenCalled();
  });
});
