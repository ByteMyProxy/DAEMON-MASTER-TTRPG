// Issue #252: NetrunningService with a catalog that lacks Black ICE rows (spy getBlackICEByType).
// Refusal = ConflictError, statusCode 409, message BLACK_ICE_DATA_MISSING_ERROR
// ('Black ICE data is missing from the catalog. Import or re-extract the Core Rulebook in Sourcebooks to run this architecture.').
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { NetrunningService } from './NetrunningService.js';
import { CampaignManager } from '../campaign/CampaignManager.js';
import { DatabaseService } from '../database/sqlite.js';
import { GameDataService } from '../GameDataService.js';
import { LLMClient } from '../llm/LLMClient.js';
import { readJson, writeJsonAtomic } from '../../utils/json.js';
import { ConflictError, ValidationError } from '../../../shared/errors.js';
import type { WorldState } from '../../../shared/types/session.js';

const BLACK_ICE_DATA_MISSING_ERROR = 'Black ICE data is missing from the catalog. Import or re-extract the Core Rulebook in Sourcebooks to run this architecture.';
// Kraken (Core Rulebook PDF p.208): PER 6, SPD 2, ATK 8, DEF 4, REZ 30
const KRAKEN_STATS = { per: 6, spd: 2, atk: 8, def: 4, rez: { current: 30, max: 30 } };
// Asp (Core Rulebook PDF p.371): PER 4, SPD 6, ATK 2, DEF 2, REZ 15
const ASP_STATS = { per: 4, spd: 6, atk: 2, def: 2, rez: { current: 15, max: 15 } };
// Skunk (base programs.json / Core Rulebook): PER 2, SPD 4, ATK 4, DEF 2, REZ 10
const SKUNK_STATS = { per: 2, spd: 4, atk: 4, def: 2, rez: { current: 10, max: 10 } };

let dir: string;
let db: DatabaseService;
let campaignManager: CampaignManager;
let gameData: GameDataService;
let service: NetrunningService;

const llm = {
  complete: vi.fn(),
  parseJSON: (text: string) => JSON.parse(text),
  getProvider: () => 'cli' as const,
};

async function createCampaign(): Promise<string> {
  const campaign = await campaignManager.create({ name: 'Test', tone: 'gritty' });
  const state: WorldState = {
    character: null,
    npcs: [],
    locations: [],
    facts: [],
    reputation: { base: 0, faction_modifiers: {} },
    corpo_heat: { level: 0, decay: 0.1, sources: [] },
  };
  await writeJsonAtomic(wsPath(campaign.id), state, dir);
  return campaign.id;
}

const wsPath = (id: string) => path.join(dir, 'campaigns', id, 'world-state.json'); // nosemgrep: javascript.lang.security.audit.path-traversal.path-join-resolve-traversal.path-join-resolve-traversal -- test fixture: ids and names are test-generated constants inside the per-file temp DATA_DIR, never user input
const archPath = (id: string, name: string) => path.join(dir, 'campaigns', id, 'net-architectures', `${name}.json`); // nosemgrep: javascript.lang.security.audit.path-traversal.path-join-resolve-traversal.path-join-resolve-traversal -- test fixture: ids and names are test-generated constants inside the per-file temp DATA_DIR, never user input

async function writeArch(id: string, name: string, ice: Record<string, unknown>[]): Promise<void> {
  await writeJsonAtomic(archPath(id, name), {
    floors: [{ level: '0', floor_type: 'black_ice', ice, files: [], controls: [] }],
    dive_logs: [],
    player_notes: '',
  }, dir);
}

function stats(n: Record<string, unknown>) {
  return { per: n.per, spd: n.spd, atk: n.atk, def: n.def, rez: n.rez };
}

async function expectRefusal(p: Promise<unknown>): Promise<void> {
  const err = await p.then(() => null, (e: unknown) => e);
  expect(err).toBeInstanceOf(ConflictError);
  expect((err as ConflictError).statusCode).toBe(409);
  expect((err as ConflictError).message).toBe(BLACK_ICE_DATA_MISSING_ERROR);
}

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'netrun-catalog-'));
  db = new DatabaseService(path.join(dir, 'test.sqlite'));
  campaignManager = new CampaignManager(db, dir);
  gameData = new GameDataService(undefined, { expansionsDir: path.join(dir, 'expansions') });
  gameData.init();
  service = new NetrunningService(db, campaignManager, llm as unknown as LLMClient, gameData, dir);
});

afterEach(() => {
  db.close();
  fs.rmSync(dir, { recursive: true, force: true });
  vi.restoreAllMocks();
  llm.complete.mockReset();
});

describe('NetrunningService on a catalog without Black ICE (getBlackICEByType -> undefined)', () => {
  beforeEach(() => {
    vi.spyOn(gameData, 'getBlackICEByType').mockReturnValue(undefined);
  });

  it('loadArchitecture: saved stored-Asp node', async () => {
    const id = await createCampaign();
    await writeArch(id, 'asp_arch', [{ type: 'asp', name: 'Asp', status: 'active', ...ASP_STATS }]);
    const floors = await service.loadArchitecture(id, 'asp_arch');
    expect(stats(floors![0].ice[0] as unknown as Record<string, unknown>)).toEqual(ASP_STATS);
  });

  it('loadArchitecture: saved node {type:"kraken", rez:{current:0,max:0}} with no stats', async () => {
    const id = await createCampaign();
    await writeArch(id, 'kraken_arch', [{ type: 'kraken', name: 'Kraken', status: 'active', rez: { current: 0, max: 0 } }]);
    const floors = await service.loadArchitecture(id, 'kraken_arch');
    const node = floors![0].ice[0];
    for (const f of ['per', 'spd', 'atk', 'def', 'rez']) expect(node).not.toHaveProperty(f);
  });

  it('jackIn on the stat-less Kraken architecture', async () => {
    const id = await createCampaign();
    await writeArch(id, 'kraken_arch', [{ type: 'kraken', name: 'Kraken', status: 'active', rez: { current: 0, max: 0 } }]);
    await expectRefusal(service.jackIn(id, 'kraken_arch', 4));
    const ws = await readJson<WorldState>(wsPath(id), null as unknown as WorldState, dir);
    expect(ws.netrun_state?.active ?? false).toBe(false);
  });

  it('initiateDive on the stat-less Kraken architecture', async () => {
    const id = await createCampaign();
    await writeArch(id, 'kraken_arch', [{ type: 'kraken', name: 'Kraken', status: 'active', rez: { current: 0, max: 0 } }]);
    await expectRefusal(service.initiateDive(id, 'kraken_arch'));
    const ws = await readJson<WorldState>(wsPath(id), null as unknown as WorldState, dir);
    expect(ws.netrun_state?.active ?? false).toBe(false);
  });

  it('jackIn on the stored-Asp architecture', async () => {
    const id = await createCampaign();
    await writeArch(id, 'asp_arch', [{ type: 'asp', name: 'Asp', status: 'active', ...ASP_STATS }]);
    const state = await service.jackIn(id, 'asp_arch', 4);
    expect(state.active).toBe(true);
    expect(stats(state.floors[0].ice[0] as unknown as Record<string, unknown>)).toEqual(ASP_STATS);
  });

  it("generateArchitecture(campaign, 3, 'arch')", async () => {
    const id = await createCampaign();
    await expectRefusal(service.generateArchitecture(id, 3, 'arch'));
    expect(llm.complete).not.toHaveBeenCalled();
    expect(fs.existsSync(archPath(id, 'arch'))).toBe(false);
  });

  it("importArchitecture(campaign, 'GM_Arch', [{type:'ice', name:'Kraken'}])", async () => {
    const id = await createCampaign();
    await expectRefusal(service.importArchitecture(id, 'GM_Arch', [{ type: 'ice', name: 'Kraken' }]));
    expect(fs.existsSync(archPath(id, 'GM_Arch'))).toBe(false);
  });

  it("importArchitecture with [{type:'ice', name:'unknown_ice'}]", async () => {
    const id = await createCampaign();
    await expect(service.importArchitecture(id, 'GM_Arch', [{ type: 'ice', name: 'unknown_ice' }]))
      .rejects.toBeInstanceOf(ValidationError);
  });
});

describe('NetrunningService on a partial catalog (only Kraken complete)', () => {
  beforeEach(() => {
    const real = gameData.getBlackICEByType.bind(gameData);
    vi.spyOn(gameData, 'getBlackICEByType').mockImplementation(t => (t.toLowerCase() === 'kraken' ? real(t) : undefined));
  });

  const answer = (ice: Record<string, unknown>[]) =>
    ({ text: JSON.stringify([{ level: '0', floor_type: 'black_ice', description: 'd', ice }]) });

  it('generateArchitecture prompt type list', async () => {
    const id = await createCampaign();
    llm.complete.mockResolvedValue(answer([{ type: 'kraken', name: 'Kraken', status: 'active' }]));
    await service.generateArchitecture(id, 3);
    const systemPrompt = llm.complete.mock.calls[0][0] as string;
    const lines = systemPrompt.split('\n');
    const header = lines.findIndex(l => l.startsWith('ICE nodes MUST use ONLY'));
    expect(lines[header + 1]).toBe('  kraken');
  });

  it('mocked LLM answer with a Kraken node {per:1,spd:1,atk:1,def:1,rez:{current:3,max:3}}', async () => {
    const id = await createCampaign();
    llm.complete.mockResolvedValue(answer([{ type: 'kraken', name: 'Kraken', status: 'active', per: 1, spd: 1, atk: 1, def: 1, rez: { current: 3, max: 3 } }]));
    const floors = await service.generateArchitecture(id, 3);
    expect(stats(floors[0].ice[0] as unknown as Record<string, unknown>)).toEqual(KRAKEN_STATS);
  });

  it('mocked LLM answer with a Skunk node (valid type, unusable)', async () => {
    const id = await createCampaign();
    llm.complete.mockResolvedValue(answer([{ type: 'skunk', name: 'Skunk', status: 'active' }]));
    await expectRefusal(service.generateArchitecture(id, 3, 'arch'));
    expect(fs.existsSync(archPath(id, 'arch'))).toBe(false);
  });

  it("mocked LLM answer with type 'basilisk' (not in VALID_ICE_TYPES)", async () => {
    const id = await createCampaign();
    llm.complete.mockResolvedValue(answer([{ type: 'basilisk', name: 'Basilisk', status: 'active' }]));
    await service.generateArchitecture(id, 3, 'arch');
    const saved = await service.loadArchitecture(id, 'arch');
    expect(saved![0].ice[0].type).toBe('kraken');
    expect(stats(saved![0].ice[0] as unknown as Record<string, unknown>)).toEqual(KRAKEN_STATS);
  });

  it('LLM rejects => template fallback', async () => {
    const id = await createCampaign();
    llm.complete.mockRejectedValue(new Error('down'));
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const floors = await service.generateArchitecture(id, 3);
    expect(floors[2].floor_type).toBe('black_ice');
    expect(floors[2].ice).toHaveLength(2);
    for (const n of floors[2].ice) {
      expect(n.type).toBe('kraken');
      expect(stats(n as unknown as Record<string, unknown>)).toEqual(KRAKEN_STATS);
    }
  });

  it("importArchitecture [{type:'ice', name:'Kraken'}]", async () => {
    const id = await createCampaign();
    await service.importArchitecture(id, 'GM_Arch', [{ type: 'ice', name: 'Kraken' }]);
    const saved = await service.loadArchitecture(id, 'GM_Arch');
    expect(stats(saved![0].ice[0] as unknown as Record<string, unknown>)).toEqual(KRAKEN_STATS);
  });

  it("importArchitecture [{type:'ice', name:'Skunk'}]", async () => {
    const id = await createCampaign();
    await expectRefusal(service.importArchitecture(id, 'GM_Arch', [{ type: 'ice', name: 'Skunk' }]));
    expect(fs.existsSync(archPath(id, 'GM_Arch'))).toBe(false);
  });
});

describe('NetrunningService with the real base catalog (GameDataService.init())', () => {
  it('ICE status: generate forces active; load keeps a known status and coerces an unknown one to active', async () => {
    const id = await createCampaign();
    llm.complete.mockResolvedValue({ text: JSON.stringify([{ level: '0', floor_type: 'black_ice', ice: [{ type: 'kraken', name: 'Kraken', status: 'derezzed' }] }]) });
    await service.generateArchitecture(id, 3, 'gen');
    expect((await service.loadArchitecture(id, 'gen'))![0].ice[0].status).toBe('active');

    await writeArch(id, 'stored', [
      { type: 'kraken', name: 'Kraken', status: 'bypassed', per: 6, spd: 2, atk: 8, def: 4, rez: { current: 30, max: 30 } },
      { type: 'kraken', name: 'Kraken 2', status: 'pwned', per: 6, spd: 2, atk: 8, def: 4, rez: { current: 30, max: 30 } },
    ]);
    const ice = (await service.loadArchitecture(id, 'stored'))![0].ice;
    expect(ice.map(n => n.status)).toEqual(['bypassed', 'active']);
  });

  it('loadArchitecture stamps the catalog row stats over stored ones', async () => {
    const id = await createCampaign();
    await writeArch(id, 'k', [{ type: 'kraken', name: 'Kraken', status: 'active', per: 1, spd: 1, atk: 1, def: 1, rez: { current: 1, max: 1 } }]);
    const floors = await service.loadArchitecture(id, 'k');
    const n = floors![0].ice[0];
    expect({ per: n.per, spd: n.spd, atk: n.atk, def: n.def }).toEqual({ per: 6, spd: 2, atk: 8, def: 4 });
  });

  it('LLM rejects => template fallback', async () => {
    const id = await createCampaign();
    llm.complete.mockRejectedValue(new Error('down'));
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const floors = await service.generateArchitecture(id, 3);
    expect(floors[2].floor_type).toBe('black_ice');
    expect(floors[2].ice).toHaveLength(2);
    for (const n of floors[2].ice) {
      expect(n.type).toBe('skunk');
      expect(stats(n as unknown as Record<string, unknown>)).toEqual(SKUNK_STATS);
    }
  });

  it("mocked LLM answer with type 'basilisk'", async () => {
    const id = await createCampaign();
    llm.complete.mockResolvedValue({ text: JSON.stringify([{ level: '0', floor_type: 'black_ice', ice: [{ type: 'basilisk', name: 'B', status: 'active' }] }]) });
    await service.generateArchitecture(id, 3, 'arch');
    const saved = await service.loadArchitecture(id, 'arch');
    expect(saved![0].ice[0].type).toBe('skunk');
    expect(stats(saved![0].ice[0] as unknown as Record<string, unknown>)).toEqual(SKUNK_STATS);
  });

  it("importArchitecture [{type:'ice', name:'Kraken'}]", async () => {
    const id = await createCampaign();
    await service.importArchitecture(id, 'GM_Arch', [{ type: 'ice', name: 'Kraken' }]);
    const saved = await service.loadArchitecture(id, 'GM_Arch');
    expect(stats(saved![0].ice[0] as unknown as Record<string, unknown>)).toEqual(KRAKEN_STATS);
  });
});
