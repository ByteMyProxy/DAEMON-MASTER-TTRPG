// Issue #250 Phase 2: catalog route + backend service migration.
// Expected values come from .omc/02_plans/resolved/issue-250.md (Phase 2 + Testing Strategy) and the
// ralplan milestone, not from running the code. Every GameDataService uses a temp expansionsDir under this file's
// DATA_DIR; the default one holds the synthetic Core catalog (#255). The server.ts app singleton cannot take
// an injected service, so the router is mounted on a minimal express app with a stub services object.
import { describe, it, expect, afterEach, vi } from 'vitest';
import express from 'express';
import request from 'supertest';
import fs from 'fs';
import path from 'path';
import catalogRoutes from './catalog.js';
import { AppError, ValidationError } from '../../shared/errors.js';
import { GameDataService } from '../services/GameDataService.js';
import { DatabaseService } from '../services/database/sqlite.js';
import { CampaignManager } from '../services/campaign/CampaignManager.js';
import { CombatService } from '../services/combat/CombatService.js';
import { npcAttacksPlayer } from '../services/combat/__fixtures__/encounter.js';
import { NetrunningService } from '../services/netrunning/NetrunningService.js';
import { VectorizationService } from '../services/rag/VectorizationService.js';
import { GameDataExtractor } from '../services/GameDataExtractor.js';
import { writeJsonAtomic } from '../utils/json.js';
import type { LLMClient } from '../services/llm/LLMClient.js';
import type { WorldState } from '../../shared/types/session.js';
import type { RngFn } from '../../shared/dice/index.js';
import { SYN_RANGE_TABLE, SYN_SITUATIONAL, writeSyntheticCore } from '../../shared/data/__fixtures__/syntheticCatalog.js';
import { CATEGORY_ERROR } from '../../shared/types/gamedata.js';

const ALL_KEYS = [
  'weapons', 'armor', 'cyberware', 'gear', 'fashion', 'programs', 'vehicles',
  'skills', 'critical-injuries', 'ammunition', 'weapon-attachments', 'lifepath', 'situational-modifiers', 'role-templates', 'net-architecture', 'item-repair', 'medical-services', 'range-table', 'special-moves', 'economy', 'hazards', 'npc-stat-blocks', 'encounters', 'role-abilities',
];
const VALID_UUID = '00000000-0000-4000-8000-0000000000aa';

// ── Temp-dir harness ─────────────────────────────────────────────────────────
const cleanups: Array<() => void> = [];
afterEach(() => {
  while (cleanups.length) cleanups.pop()!();
  vi.restoreAllMocks();
});

function tempRoot(): string {
  const root = fs.mkdtempSync(path.join(process.env.DATA_DIR!, 'catalog-route-'));
  cleanups.push(() => fs.rmSync(root, { recursive: true, force: true }));
  return root;
}

/**
 * GameDataService over a temp expansionsDir: the synthetic Core catalog by default; with `base` or `expansions`, an
 * injected temp base dir and/or those expansion files instead.
 */
function makeService(opts: { base?: Record<string, unknown>; expansions?: Record<string, unknown> } = {}) {
  const root = tempRoot();
  let baseDataDir: string | undefined;
  if (opts.base) {
    baseDataDir = path.join(root, 'base');
    fs.mkdirSync(baseDataDir);
    for (const [k, v] of Object.entries(opts.base)) fs.writeFileSync(path.join(baseDataDir, `${k}.json`), JSON.stringify(v));
  }
  const expansionsDir = path.join(root, 'expansions');
  fs.mkdirSync(expansionsDir);
  for (const [k, v] of Object.entries(opts.expansions ?? {})) fs.writeFileSync(path.join(expansionsDir, `${k}.json`), JSON.stringify(v));
  if (!opts.base && !opts.expansions) writeSyntheticCore(expansionsDir);
  const svc = new GameDataService(undefined, { baseDataDir, expansionsDir });
  svc.init();
  return { svc, root, expansionsDir };
}

function buildApp(gameDataService: GameDataService) {
  const app = express();
  app.use((req, _res, next) => {
    (req as unknown as { services: unknown }).services = { gameDataService };
    next();
  });
  app.use('/api/catalog', catalogRoutes);
  // Mirrors the class-based whitelist of the server.ts error handler
  app.use((err: Error, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
    if (err instanceof ValidationError) return res.status(400).json({ error: err.message });
    if (err instanceof AppError) return res.status(err.statusCode).json({ error: err.message });
    return res.status(500).json({ error: 'Internal server error' });
  });
  return app;
}

// ── Route ────────────────────────────────────────────────────────────────────

describe('GET /api/catalog (#250 phase 2)', () => {
  it('returns { catalogVersion: string, categories } with every category key', async () => {
    const { svc } = makeService();
    const res = await request(buildApp(svc)).get('/api/catalog');
    expect(res.status).toBe(200);
    expect(Object.keys(res.body).sort()).toEqual(['catalogVersion', 'categories']);
    expect(Object.keys(res.body.categories).sort()).toEqual([...ALL_KEYS].sort());
    expect(typeof res.body.catalogVersion).toBe('string');
    for (const k of ALL_KEYS) expect(Array.isArray(res.body.categories[k])).toBe(true);
    expect(res.body.categories.weapons.length).toBeGreaterThan(0);
    expect(res.body.categories).toEqual(JSON.parse(JSON.stringify(svc.getAll())));
  });

  it('?category=weapons returns only the weapons category plus catalogVersion', async () => {
    const { svc } = makeService();
    const res = await request(buildApp(svc)).get('/api/catalog?category=weapons');
    expect(res.status).toBe(200);
    expect(Object.keys(res.body.categories)).toEqual(['weapons']);
    expect(res.body.catalogVersion).toBe(svc.getCatalogVersion());
  });

  it('#468: ?category=situational-modifiers returns the synthetic rows; CATEGORY_ERROR lists all 14 keys', async () => {
    const { svc } = makeService();
    const res = await request(buildApp(svc)).get('/api/catalog?category=situational-modifiers');
    expect(res.status).toBe(200);
    expect(Object.keys(res.body.categories)).toEqual(['situational-modifiers']);
    expect(res.body.categories['situational-modifiers']).toEqual(
      SYN_SITUATIONAL.map(r => ({ ...r, source: 'cyberpunk-red' })),
    );
    expect(CATEGORY_ERROR.split(': ')[1].split(', ')).toEqual(ALL_KEYS);
  });

  it('?category=weapons,skills returns exactly those two categories', async () => {
    const { svc } = makeService();
    const res = await request(buildApp(svc)).get('/api/catalog?category=weapons,skills');
    expect(res.status).toBe(200);
    expect(Object.keys(res.body.categories).sort()).toEqual(['skills', 'weapons']);
  });

  it.each([
    ['__proto__', 'category=__proto__'],
    ['constructor', 'category=constructor'],
    ['toString', 'category=toString'],
    ['unknown key', 'category=nope'],
    ['empty segment', 'category=weapons,,armor'],
    ['empty value', 'category='],
    ['key repeated in the CSV', 'category=weapons,weapons'],
    ['repeated category params', 'category=weapons&category=armor'],
    ['qs object', 'category[a]=b'],
  ])('%s (?%s) is rejected with 400 without echoing the input', async (_label, query) => {
    const { svc } = makeService();
    const res = await request(buildApp(svc)).get(`/api/catalog?${query}`);
    expect(res.status).toBe(400);
    expect(res.body).toEqual({ error: 'Invalid category filter' });
    for (const token of ['__proto__', 'constructor', 'toString', 'nope', 'weapons', 'armor']) {
      expect(res.text).not.toContain(token);
    }
  });

  it('weapons,armor and armor,weapons return the same ETag', async () => {
    const { svc } = makeService();
    const app = buildApp(svc);
    const a = await request(app).get('/api/catalog?category=weapons,armor');
    const b = await request(app).get('/api/catalog?category=armor,weapons');
    expect(a.status).toBe(200);
    expect(a.headers.etag).toBe(`"${svc.getCatalogVersion()}:armor,weapons"`);
    expect(b.headers.etag).toBe(a.headers.etag);
    const all = await request(app).get('/api/catalog');
    expect(all.headers.etag).toBe(`"${svc.getCatalogVersion()}:all"`);
    expect(all.headers['cache-control']).toBe('no-cache');
  });

  it('GET /api/catalog/version returns { catalogVersion } equal to the catalog payload version, with Cache-Control: no-store', async () => {
    const { svc } = makeService();
    const app = buildApp(svc);
    const cat = await request(app).get('/api/catalog');
    const ver = await request(app).get('/api/catalog/version');
    expect(ver.status).toBe(200);
    expect(ver.body).toEqual({ catalogVersion: cat.body.catalogVersion });
    expect(typeof ver.body.catalogVersion).toBe('string');
    expect(ver.headers['cache-control']).toBe('no-store');
  });

  it('both endpoints respond application/json', async () => {
    const { svc } = makeService();
    const app = buildApp(svc);
    const cat = await request(app).get('/api/catalog?category=weapons');
    const ver = await request(app).get('/api/catalog/version');
    expect(cat.headers['content-type']).toMatch(/^application\/json; charset=utf-8/);
    expect(ver.headers['content-type']).toMatch(/^application\/json/);
  });

  it('If-None-Match with the current ETag returns 304; after reloadGameData() returns 200 with a new ETag', async () => {
    const { svc } = makeService();
    const app = buildApp(svc);
    const first = await request(app).get('/api/catalog');
    const etag = first.headers.etag;
    expect(etag).toBeTruthy();
    const second = await request(app).get('/api/catalog').set('If-None-Match', etag);
    expect(second.status).toBe(304);
    svc.reloadGameData();
    const third = await request(app).get('/api/catalog').set('If-None-Match', etag);
    expect(third.status).toBe(200);
    expect(third.headers.etag).not.toBe(etag);
    expect(Object.keys(third.body.categories)).toHaveLength(ALL_KEYS.length);
  });
});

// ── Backend services ─────────────────────────────────────────────────────────

const HELLHOUND = { name: 'Hellhound', type: 'black_ice', class: 'Anti-Personnel Black ICE', cost: 500, availability: 'expensive', slot_cost: 2, stats: { per: 9, spd: 9, atk: 9, def: 9, rez: 33 }, effect: 'fire' };
const TEST_BOOSTER = { name: 'Phase2 Booster', type: 'booster', class: 'Booster', cost: 100, availability: 'premium', slot_cost: 1, stats: { atk: 0, def: 0, rez: 7 }, effect: '+2' };
const INJURY_BODY = { name: 'Test Fracture', location: 'body', roll: 3, effect: 'test effect', quick_fix: 'N/A', treatment: 'Surgery DV17', death_save_penalty: 1 };
const INJURY_HEAD = { name: 'Test Concussion', location: 'head', roll: 2, effect: 'head effect', quick_fix: 'Paramedic DV15', treatment: 'Surgery DV13', death_save_penalty: 1 };

function seededRng(values: number[]): RngFn {
  let i = 0;
  return () => values[i++ % values.length];
}

async function combatHarness(gds: GameDataService) {
  const dataDir = tempRoot();
  const db = new DatabaseService(path.join(dataDir, 'test.sqlite'));
  cleanups.push(() => db.close());
  const campaignManager = new CampaignManager(db, dataDir);
  const service = new CombatService(db, campaignManager, gds, dataDir);
  const campaign = await campaignManager.create({ name: 'Test', tone: 'gritty' });
  const state: WorldState = {
    character: {
      name: 'V', role: 'Solo',
      stats: { INT: 6, REF: 8, DEX: 7, COOL: 6, WILL: 5, LUCK: 4, MOVE: 6, BODY: 7, EMP: 5 },
      hp: { current: 5, max: 40 },
      armor: { head_sp: { current: 0, max: 0 }, body_sp: { current: 0, max: 0 } },
      death_save: 0, critical_injuries: [],
    },
    npcs: [], locations: [], facts: [],
    reputation: { base: 0, faction_modifiers: {} },
    corpo_heat: { level: 0, decay: 0.1, sources: [] },
  };
  await writeJsonAtomic(path.join(dataDir, 'campaigns', campaign.id, 'world-state.json'), state, dataDir);
  return { service, campaignId: campaign.id };
}

describe('backend services use GameDataService (#250 phase 2)', () => {
  it('CombatService does not throw and applies no critical injury when the injected catalog is empty', async () => {
    const { svc } = makeService({ base: { 'range-table': SYN_RANGE_TABLE } });
    const { service, campaignId } = await combatHarness(svc);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    // d10=8 (hit), damage 3d6=[6,6,6]=18 -> HP 0; two+ 6s => critical, but the empty catalog yields no record
    const result = await npcAttacksPlayer(service, campaignId, { stat: 6, skill: 5 }, { weaponDamage: '3d6', dv: 15, location: 'body' }, seededRng([8, 6, 6, 6, 1, 2]));
    expect(result.hp_after).toBe(0);
    expect(result.critical_injuries).toBeUndefined();
    expect(warn).toHaveBeenCalled();
  });

  it('CombatService applies the critical injury record from the injected GameDataService', async () => {
    const { svc } = makeService({ base: { 'critical-injuries': [INJURY_BODY, INJURY_HEAD], 'range-table': SYN_RANGE_TABLE } });
    const { service, campaignId } = await combatHarness(svc);
    // d10=8 (hit), damage 3d6=[6,6,6] => critical; injury 2d6=[1,2]=3 => body roll 3
    const result = await npcAttacksPlayer(service, campaignId, { stat: 6, skill: 5 }, { weaponDamage: '3d6', dv: 15, location: 'body' }, seededRng([8, 6, 6, 6, 1, 2]));
    expect(result.critical_injuries![0]).toEqual({
      name: 'Test Fracture', effect: 'test effect', body_part: 'body', treated: false,
      roll: 3, quick_fix: 'N/A', treatment: 'Surgery DV17', death_save_penalty: 1,
    });
  });

  it('NetrunningService resolves Black ICE and programs from the injected GameDataService', () => {
    const { svc } = makeService({ base: { programs: [HELLHOUND, TEST_BOOSTER] } });
    const dataDir = tempRoot();
    const db = new DatabaseService(path.join(dataDir, 'test.sqlite'));
    cleanups.push(() => db.close());
    const llm = { complete: vi.fn() } as unknown as LLMClient;
    const service = new NetrunningService(db, new CampaignManager(db, dataDir), llm, svc, dataDir);
    const internals = service as unknown as {
      normalizeFloors(raw: Array<Record<string, unknown>>): Array<{ ice: Array<Record<string, unknown>> }>;
      derivePrograms(gear: string[]): { programs: Array<{ name: string; type: string }> };
    };
    const floors = internals.normalizeFloors([{ level: '1', floor_type: 'black_ice', ice: [{ type: 'hellhound', name: 'Hellhound', rez: { current: 0, max: 0 } }] }]);
    const ice = floors[0].ice[0];
    expect(ice.atk).toBe(9);
    expect(ice.per).toBe(9);
    expect(ice.rez).toEqual({ max: 33, current: 33 });
    const { programs } = internals.derivePrograms(['Phase2 Booster', 'Not In Catalog']);
    expect(programs.map(p => p.name)).toEqual(['Phase2 Booster']);
    expect(programs[0].type).toBe('booster');
  });

  it('VectorizationService indexes critical injuries from the flat array with ids gamedata:critical-injuries:<location>-<slug>', async () => {
    const { svc } = makeService({ base: { 'critical-injuries': [INJURY_BODY, INJURY_HEAD] } });
    const dataDir = tempRoot();
    const db = new DatabaseService(path.join(dataDir, 'test.sqlite'));
    cleanups.push(() => db.close());
    const chromadb = {
      isHealthy: vi.fn().mockResolvedValue(true),
      deleteWhere: vi.fn().mockResolvedValue(undefined),
      upsertDocuments: vi.fn().mockResolvedValue(undefined),
      generateEmbeddings: vi.fn().mockImplementation(async (docs: string[]) => docs.map(() => [0.1])),
      getOrCreateCollection: vi.fn().mockResolvedValue({}),
    };
    const vector = new VectorizationService(chromadb as never, db, svc);
    await vector.syncGameData('critical-injuries');
    expect(chromadb.upsertDocuments).toHaveBeenCalledTimes(1);
    const [, documents, metadatas, ids] = chromadb.upsertDocuments.mock.calls[0];
    expect([...ids].sort()).toEqual([
      'gamedata:critical-injuries:body-test-fracture',
      'gamedata:critical-injuries:head-test-concussion',
    ]);
    expect((metadatas as Array<{ item_name: string }>).map(m => m.item_name).sort()).toEqual([
      'Test Concussion (head 2)',
      'Test Fracture (body 3)',
    ]);
    expect((documents as string[]).some(d => d.includes('test effect'))).toBe(true);
  });

  it('GameDataExtractor seeds catalog names from the injected GameDataService into the RAG query (capped at 200, core source only)', async () => {
    const seedWeapons = Array.from({ length: 250 }, (_, i) => ({ name: `Seedgun-${String(i).padStart(3, '0')}` }));
    const otherBookGun = { name: 'ExpOnlyGun', type: 'ranged', damage: '2d6', rof: 2, magazine: 12, cost: 50, skill: 'Handgun', concealable: true, availability: 'costly' };
    const { svc } = makeService({ base: { weapons: seedWeapons }, expansions: { 'other-book': { weapons: [otherBookGun] } } });
    expect(svc.getWeapons().map(w => (w as { name: string }).name)).toContain('ExpOnlyGun');
    const vectorService = { search: vi.fn().mockResolvedValue([]) };
    const extractor = new GameDataExtractor({} as never, {} as never, vectorService as never, svc);
    await (extractor as unknown as { buildRagAugmentedContext(c: string, n: string, id: string, s: string): Promise<string> })
      .buildRagAugmentedContext('weapons', 'narrowed', VALID_UUID, 'some-book');
    const query = vectorService.search.mock.calls[0][1] as string;
    expect(query.match(/Seedgun-\d{3}/g)).toHaveLength(200);
    expect(query).toContain('Seedgun-199');
    expect(query).not.toContain('Seedgun-200');
    expect(query).not.toContain('ExpOnlyGun');
  });

  it('GameDataExtractor without an injected GameDataService seeds no catalog names', async () => {
    const vectorService = { search: vi.fn().mockResolvedValue([]) };
    const extractor = new GameDataExtractor({} as never, {} as never, vectorService as never);
    await (extractor as unknown as { buildRagAugmentedContext(c: string, n: string, id: string, s: string): Promise<string> })
      .buildRagAugmentedContext('weapons', 'narrowed', VALID_UUID, 'some-book');
    const query = vectorService.search.mock.calls[0][1] as string;
    // 'Light Melee Weapon' was in the static base weapons.json (removed in #255); no catalog name may leak in via a module import
    expect(query).not.toContain('Light Melee Weapon');
  });

  it('server.ts passes gameDataService as the 4th GameDataExtractor argument', () => {
    const src = fs.readFileSync(path.resolve('./src/main/server.ts'), 'utf-8');
    expect(src).toMatch(/new GameDataExtractor\(\s*db\s*,\s*extractionLlmClient\s*,\s*vectorService\s*,\s*gameDataService\s*[,)]/);
    // #272: the 4th/5th args are passed so the 6th (the routes' EncounterService) can be; never a 7th (test-only options)
    expect(src).toMatch(/const encounterService = new EncounterService\(\s*db\s*\)/);
    expect(src).toMatch(/new CombatService\(\s*db\s*,\s*campaignManager\s*,\s*gameDataService\s*,\s*getDataDir\(\)\s*,\s*inventoryService\s*,\s*encounterService\s*\)/);
    expect(src).not.toMatch(/beforeUnit/);
    // #472: the 6th arg is the routes' CombatService (one player hit writer for HP); the 5th is passed explicitly; #562: the 7th is the routes' EncounterService
    expect(src).toMatch(/new NetrunningService\(\s*db\s*,\s*campaignManager\s*,\s*llmClient\s*,\s*gameDataService\s*,\s*getDataDir\(\)\s*,\s*combatService\s*,\s*encounterService\s*\)/);
    expect(src).toMatch(/app\.get\('\/api\/catalog\/version',\s*readRateLimit\)/);
  });

  it('no file under src/main imports GameDataLoader', () => {
    const offenders: string[] = [];
    const walk = (dir: string) => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name); // nosemgrep: javascript.lang.security.audit.path-traversal.path-join-resolve-traversal.path-join-resolve-traversal -- test walks the repository src/main tree; entry names come from readdirSync, never user input
        if (entry.isDirectory()) walk(full);
        else if (/\.tsx?$/.test(entry.name) && /from\s+['"][^'"]*GameDataLoader/.test(fs.readFileSync(full, 'utf-8'))) {
          offenders.push(full);
        }
      }
    };
    walk(path.resolve('./src/main'));
    expect(offenders).toEqual([]);
  });
});

// ── #258/#353: no runtime templates; an empty service serves empty categories ─────────
describe('GET /api/catalog with no imports (#258, #353)', () => {
  it('empty service (no base, no imports) returns every key as an empty array', async () => {
    const { svc } = makeService({ base: {} });
    const res = await request(buildApp(svc)).get('/api/catalog');
    expect(res.status).toBe(200);
    expect(Object.keys(res.body.categories).sort()).toEqual([...ALL_KEYS].sort());
    for (const k of ALL_KEYS) expect(res.body.categories[k]).toEqual([]);
  });
});
