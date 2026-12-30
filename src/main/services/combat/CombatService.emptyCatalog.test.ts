// Issue #252: CombatService with an empty critical-injury catalog (stubCatalog([])) and with a real
// GameDataService over empty temp base and expansions dirs (#353: no runtime template fill, so no injury rows).
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { CombatService } from './CombatService.js';
import { SYN_RANGE_TABLE } from '../../../shared/data/__fixtures__/syntheticCatalog.js';
import { npcAttacksPlayer } from './__fixtures__/encounter.js';
import { CampaignManager } from '../campaign/CampaignManager.js';
import { DatabaseService } from '../database/sqlite.js';
import { GameDataService } from '../GameDataService.js';
import { writeJsonAtomic, readJson } from '../../utils/json.js';
import { ValidationError } from '../../../shared/errors.js';
import type { WorldState } from '../../../shared/types/session.js';
import type { CyberpunkCharacter, ActiveCriticalInjury } from '../../../shared/types/character.js';
import type { RngFn } from '../../../shared/dice/index.js';
import { helped } from './__fixtures__/helperNpc.js';

let dir: string;
let db: DatabaseService;
let campaignManager: CampaignManager;

function seq(values: number[]): RngFn {
  let i = 0;
  return () => {
    if (i >= values.length) throw new Error(`rng exhausted after ${values.length} rolls`);
    return values[i++];
  };
}

const wsPath = (id: string) => path.join(dir, 'campaigns', id, 'world-state.json'); // nosemgrep: javascript.lang.security.audit.path-traversal.path-join-resolve-traversal.path-join-resolve-traversal -- test fixture: ids and names are test-generated constants inside the per-file temp DATA_DIR, never user input

async function setup(overrides: Partial<CyberpunkCharacter> = {}): Promise<string> {
  const campaign = await campaignManager.create({ name: 'Crit', tone: 'gritty' });
  const state: WorldState = {
    character: {
      name: 'V',
      role: 'Solo',
      stats: { INT: 6, REF: 8, DEX: 7, TECH: 5, COOL: 6, WILL: 5, LUCK: 4, MOVE: 6, BODY: 7, EMP: 5 },
      hp: { current: 40, max: 40 },
      armor: { head_sp: { current: 0, max: 0 }, body_sp: { current: 0, max: 0 } },
      death_save: 7,
      critical_injuries: [],
      ...overrides,
    },
    npcs: [], locations: [], facts: [],
    reputation: { base: 0, faction_modifiers: {} },
    corpo_heat: { level: 0, decay: 0.1, sources: [] },
  };
  await writeJsonAtomic(wsPath(campaign.id), state, dir);
  return campaign.id;
}

async function storedInjuries(id: string): Promise<ActiveCriticalInjury[]> {
  const state = await readJson<WorldState>(wsPath(id), {} as WorldState, dir);
  return state.character?.critical_injuries ?? [];
}

function stubCatalog(rows: unknown[]): GameDataService {
  return { getAll: () => ({ 'critical-injuries': rows }), getRangeTables: () => SYN_RANGE_TABLE } as unknown as GameDataService;
}

function emptyDirCatalog(): GameDataService {
  const base = path.join(dir, 'base');
  const expansions = path.join(dir, 'expansions');
  fs.mkdirSync(base);
  fs.mkdirSync(expansions);
  fs.writeFileSync(path.join(base, 'range-table.json'), JSON.stringify(SYN_RANGE_TABLE)); // #519: a ranged attack needs its DV
  const gd = new GameDataService(undefined, { baseDataDir: base, expansionsDir: expansions });
  gd.init();
  return gd;
}

const brokenRibs = (extra: Partial<ActiveCriticalInjury> = {}): ActiveCriticalInjury =>
  ({ name: 'Broken Ribs', effect: 'e', body_part: 'body', treated: false, ...extra });

const paramedicQuickFix = { injuryName: 'Broken Ribs', bodyPart: 'body' as const, kind: 'quick_fix' as const, skill: 'Paramedic' as const, skillLevel: 4, actorTech: 6 };

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'combat-empty-'));
  db = new DatabaseService(path.join(dir, 'test.sqlite'));
  campaignManager = new CampaignManager(db, dir);
});

afterEach(() => {
  db.close();
  fs.rmSync(dir, { recursive: true, force: true });
  vi.restoreAllMocks();
});

describe('CombatService.treatInjury with an empty catalog', () => {
  // d10 4 + TECH 6 + Paramedic 4 = 14 > DV13 (Core Rulebook, Broken Ribs Quick Fix: Paramedic DV13)
  it("stored quick_fix 'Paramedic DV13', Paramedic 4, TECH 6, d10 4", async () => {
    const svc = new CombatService(db, campaignManager, stubCatalog([]), dir);
    const id = await setup({ critical_injuries: [brokenRibs({ quick_fix: 'Paramedic DV13' })] });
    const r = await svc.treatInjury(id, helped(db, id, paramedicQuickFix), seq([4]));
    expect(r).toMatchObject({ success: true, roll: 14, dv: 13, kind: 'quick_fix', skill_used: 'Paramedic' });
  });

  it('no stored text and no catalog row', async () => {
    const svc = new CombatService(db, campaignManager, stubCatalog([]), dir);
    const id = await setup({ critical_injuries: [brokenRibs()] });
    const err = await svc.treatInjury(id, helped(db, id, paramedicQuickFix), seq([4])).then(() => null, (e: unknown) => e);
    expect(err).toBeInstanceOf(ValidationError);
    expect((err as Error).message).toBe('Treatment text not machine-readable');
  });

  // A7: option pinned to kind quick_fix, skill Paramedic, DV from the catalog row (Broken Ribs Quick Fix: Paramedic DV13)
  it('populated catalog: the same injury without stored text', async () => {
    const row = { name: 'Broken Ribs', location: 'body', roll: 5, effect: 'e', quick_fix: 'Paramedic DV13', treatment: 'Paramedic DV15 or Surgery DV13', death_save_penalty: 0 };
    const svc = new CombatService(db, campaignManager, stubCatalog([row]), dir);
    const id = await setup({ critical_injuries: [brokenRibs()] });
    const r = await svc.treatInjury(id, helped(db, id, paramedicQuickFix), seq([4]));
    expect(r).toMatchObject({ kind: 'quick_fix', skill_used: 'Paramedic', dv: 13, roll: 14, success: true });
  });

  // #258 defence kept by #353: a row tagged source 'template' never drives mechanics (CombatService injuryRows).
  it("a catalog injury row tagged source 'template' is never recorded", async () => {
    const tpl = { name: '[EXAMPLE] Sample Body Injury', location: 'body', roll: 5, effect: 'e', quick_fix: 'Paramedic DV13', treatment: 'Paramedic DV15', death_save_penalty: 0, source: 'template' };
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const svc = new CombatService(db, campaignManager, stubCatalog([tpl]), dir);
    const id = await setup();
    const r = await npcAttacksPlayer(svc, id, { stat: 6, skill: 5 }, { weaponDamage: '3d6', dv: 15, location: 'body' }, seq([8, 6, 6, 2]));
    expect(r.critical_injuries).toBeUndefined();
    expect(await storedInjuries(id)).toEqual([]);
    expect(warn).toHaveBeenCalledWith('[CombatService] No unheld critical injury in catalog for body; skipping injury');
  });
});

describe('CombatService with a real GameDataService over empty dirs (#353)', () => {
  it('critical hit to the body records no example injury', async () => {
    const gd = emptyDirCatalog();
    expect(gd.getAll()['critical-injuries']).toEqual([]);

    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const svc = new CombatService(db, campaignManager, gd, dir);
    const id = await setup();
    const r = await npcAttacksPlayer(svc, id, { stat: 6, skill: 5 }, { weaponDamage: '3d6', dv: 15, location: 'body' }, seq([8, 6, 6, 2]));
    expect(r.critical_injuries).toBeUndefined();
    expect(r.hp_after).toBe(21);
    expect(await storedInjuries(id)).toEqual([]);
    expect(warn).toHaveBeenCalledWith('[CombatService] No unheld critical injury in catalog for body; skipping injury');
  });

  it("treat an injury named '[EXAMPLE] Sample Body Injury' with no stored text", async () => {
    const svc = new CombatService(db, campaignManager, emptyDirCatalog(), dir);
    const name = '[EXAMPLE] Sample Body Injury';
    const id = await setup({ critical_injuries: [{ name, effect: 'e', body_part: 'body', treated: false }] });
    const err = await svc.treatInjury(id, helped(db, id, { injuryName: name, bodyPart: 'body', kind: 'treatment', skill: 'Surgery', skillLevel: 4, actorTech: 6 }), seq([4]))
      .then(() => null, (e: unknown) => e);
    expect(err).toBeInstanceOf(ValidationError);
    expect((err as Error).message).toBe('Treatment text not machine-readable');
  });
});
