// #472 Phase 3 (plan .omc/02_plans/resolved/issue-472.md): Black ICE brain damage and cyberdeck fire lower the saved
// HP in the same world-state write as the dive's brain_damage tally, by exactly the tally increase. Every stat and
// number here is invented [EXAMPLE] data (synthetic catalog ICE, RTG policy); rolls come from a strict `seq` rng.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import fs from 'fs';
import path from 'path';
import { NetrunningService, NO_CHARACTER_HP_LOG } from './NetrunningService.js';
import { CombatService } from '../combat/CombatService.js';
import { freshDive } from './__fixtures__/dive.js';
import { CampaignManager } from '../campaign/CampaignManager.js';
import { DatabaseService } from '../database/sqlite.js';
import { GameDataService } from '../GameDataService.js';
import { LLMClient } from '../llm/LLMClient.js';
import { writeJsonAtomic } from '../../utils/json.js';
import { ValidationError } from '../../../shared/errors.js';
import { isValidUUID } from '../../../shared/utils/uuid.js';
import { SYN_PROGRAM_DEFENDER, synIceNodeStats, writeSyntheticCore } from '../../../shared/data/__fixtures__/syntheticCatalog.js';
import type { RngFn } from '../../../shared/dice/index.js';
import type { WorldState } from '../../../shared/types/session.js';
import type { CyberpunkCharacter } from '../../../shared/types/character.js';
import type { ActiveProgram, ICENode, ICEType, NetStatusEffect } from '../../../shared/types/netrun.js';

let dir: string;
let db: DatabaseService;
let campaignManager: CampaignManager;
let gameData: GameDataService;
let service: NetrunningService;

const mockLLMClient = {
  complete: vi.fn(),
  parseJSON: (text: string) => JSON.parse(text),
  getProvider: () => 'cli' as const,
} as unknown as LLMClient;

function seq(values: number[]): RngFn {
  let i = 0;
  return () => {
    if (i >= values.length) throw new Error(`rng exhausted after ${values.length} rolls`);
    return values[i++];
  };
}

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(process.env.DATA_DIR!, 'netrunning-hp-'));
  db = new DatabaseService(path.join(dir, 'test.sqlite'));
  campaignManager = new CampaignManager(db, dir);
  writeSyntheticCore(path.join(dir, 'expansions'));
  gameData = new GameDataService(undefined, { expansionsDir: path.join(dir, 'expansions') });
  gameData.init();
  service = new NetrunningService(db, campaignManager, mockLLMClient, gameData, dir);
});

afterEach(() => {
  vi.restoreAllMocks();
  db.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

type Ws = WorldState & { netrun_state: NonNullable<WorldState['netrun_state']> };

const wsPath = (campaignId: string) => {
  if (!isValidUUID(campaignId)) throw new Error('campaign id must be a UUID');
  return path.join(dir, 'campaigns', campaignId, 'world-state.json'); // nosemgrep: javascript.lang.security.audit.path-traversal.path-join-resolve-traversal.path-join-resolve-traversal -- campaignId checked by isValidUUID on the line above
};
const read = (id: string): Ws => JSON.parse(fs.readFileSync(wsPath(id), 'utf-8')) as Ws;
const write = (id: string, ws: Ws) => fs.writeFileSync(wsPath(id), JSON.stringify(ws));

/** An [EXAMPLE] netrunner (HP 30/40, legacy body SP 11) diving an architecture whose floor 0 holds one active ICE. */
async function dive(type: ICEType, overrides: Partial<CyberpunkCharacter> = {}): Promise<string> {
  const campaign = await campaignManager.create({ name: '[EXAMPLE] Dive', tone: 'gritty' });
  const state: WorldState = {
    character: {
      name: 'V', role: 'Netrunner', role_ability_rank: 4,
      stats: { INT: 8, REF: 7, DEX: 6, TECH: 5, COOL: 7, WILL: 8, LUCK: 5, MOVE: 6, BODY: 5, EMP: 6 },
      hp: { current: 30, max: 40 },
      armor: { head_sp: { current: 0, max: 0 }, body_sp: { current: 11, max: 11 } },
      death_save: 5, critical_injuries: [],
      ...overrides,
    },
    npcs: [], locations: [], facts: [],
    reputation: { base: 0, faction_modifiers: {} },
    corpo_heat: { level: 0, decay: 0.1, sources: [] },
  };
  await writeJsonAtomic(wsPath(campaign.id), state, dir);
  const node: ICENode = { name: `[EXAMPLE] ${type}`, type, status: 'active', ...synIceNodeStats(type) };
  await service.saveArchitecture(campaign.id, 'test', [{ level: '0', floor_type: 'black_ice', ice: [node] }]);
  await freshDive(service, dir, campaign.id, 'test');
  return campaign.id;
}

/** A failed defend (player total 0) with the ICE's d10 first, then the hit's dice. */
const failDefend = (id: string, dice: number[]) => service.resolveICEEncounter(id, 'defend', undefined, 0, seq([1, ...dice]));

const hpOf = (ws: WorldState) => ws.character!.hp!.current;

describe('Black ICE brain damage is saved HP (#472)', () => {
  it('a failed defend vs Hellhound (2d6 = 7): HP 23 for a fresh instance and combat status; tally +7; SP 11', async () => {
    const id = await dive('hellhound');
    const res = await failDefend(id, [3, 4]);
    expect(res.damage).toBe(7);

    const fresh = new NetrunningService(db, campaignManager, mockLLMClient, gameData, dir);
    expect((await fresh.getNetrunStatus(id))?.brain_damage).toBe(7);
    const status = await new CombatService(db, campaignManager, gameData, dir).getStatus(id);
    expect(status.hp.current).toBe(23);
    expect(status.armor.body_sp.current).toBe(11);
    expect(read(id).character!.armor!.body_sp).toEqual({ current: 11, max: 11 });
  });

  it.each([
    ['raven', [5], 5], ['wisp', [4], 4], ['kraken', [2, 3, 4], 9], ['giant', [6, 6, 6], 18],
  ] as const)('%s lowers HP by exactly the tally increase', async (type, dice, expected) => {
    const id = await dive(type);
    const before = read(id);
    await failDefend(id, [...dice]);
    const after = read(id);
    expect(after.netrun_state.brain_damage - before.netrun_state.brain_damage).toBe(expected);
    expect(hpOf(before) - hpOf(after)).toBe(Math.min(expected, hpOf(before)));
  });

  it('a running program that lowers brain damage does so for HP and tally alike, found by its catalog text (#564)', async () => {
    const id = await dive('kraken');
    const ws = read(id);
    const armor: ActiveProgram = { name: SYN_PROGRAM_DEFENDER.name, type: 'defender', active: false, status: 'rezzed', rez: { current: 7, max: 7 } };
    ws.netrun_state.programs = [...ws.netrun_state.programs, armor];
    write(id, ws);
    await failDefend(id, [2, 3, 4]); // 9 - 2 = 7
    const after = read(id);
    expect(after.netrun_state.brain_damage).toBe(7);
    expect(hpOf(after)).toBe(23);
    expect(after.netrun_state.encounter_log.at(-1)).toBe(`${SYN_PROGRAM_DEFENDER.name} absorbs 2 brain damage (9 → 7)`);
  });

  it('brain damage on a Mortally Wounded netrunner: HP 0, no injury, penalty unchanged', async () => {
    const id = await dive('kraken', { hp: { current: 0, max: 40 }, death_save_penalty: 2 });
    await failDefend(id, [2, 3, 4]);
    const c = read(id).character!;
    expect(c.hp!.current).toBe(0);
    expect(c.critical_injuries).toEqual([]);
    expect(c.death_save_penalty).toBe(2);
  });

  it('a stabilized netrunner hit for 3 loses stabilized', async () => {
    const id = await dive('raven', { stabilized: true });
    await failDefend(id, [3]);
    const c = read(id).character!;
    expect(c.hp!.current).toBe(27);
    expect(c.stabilized).toBeUndefined();
  });

  it('a tally of 995 plus a 7 hit -> 1000, and the write passes the schema', async () => {
    const id = await dive('hellhound');
    const ws = read(id);
    ws.netrun_state.brain_damage = 995;
    write(id, ws);
    await failDefend(id, [3, 4]);
    const after = read(id);
    expect(after.netrun_state.brain_damage).toBe(1000);
    expect(hpOf(after)).toBe(23);
  });

  it('no world-state character: the dive proceeds, the tally counts, one fixed line per hit', async () => {
    const id = await dive('wisp');
    const ws = read(id);
    ws.character = null;
    write(id, ws);
    await failDefend(id, [4]);
    const after = read(id);
    expect(after.character).toBeNull();
    expect(after.netrun_state.brain_damage).toBe(4);
    expect(after.netrun_state.encounter_log.filter((l) => l.includes(NO_CHARACTER_HP_LOG))).toHaveLength(1);
  });

  it('atomicity: a failed write leaves HP and tally unchanged on disk', async () => {
    const id = await dive('hellhound');
    const before = fs.readFileSync(wsPath(id), 'utf-8');
    vi.spyOn(service as unknown as { validateAndWrite: (s: WorldState) => WorldState }, 'validateAndWrite')
      .mockImplementation(() => { throw new ValidationError('[EXAMPLE] injected'); });
    await expect(failDefend(id, [3, 4])).rejects.toThrow('[EXAMPLE] injected');
    expect(fs.readFileSync(wsPath(id), 'utf-8')).toBe(before);
  });
});

describe('cyberdeck fire and pursuers are saved HP (#472)', () => {
  const fire = (value: number, source = 'fire-src'): NetStatusEffect => ({ type: 'cyberdeck_fire', value, source });

  /** A dive whose floor-0 ICE is skunk (no brain damage) and set to the given effects. */
  async function burning(value: number): Promise<string> {
    const id = await dive('skunk');
    const ws = read(id);
    ws.netrun_state.floors[0].ice[0].status = 'derezzed';
    ws.netrun_state.status_effects = [fire(value)];
    write(id, ws);
    return id;
  }

  it('endTurn with fire and a pursuing Wisp: the HP drop equals the tally increase', async () => {
    const id = await dive('wisp');
    const ws = read(id);
    ws.netrun_state.floors[0].ice[0].pursuing = true;
    ws.netrun_state.status_effects = [fire(2)];
    write(id, ws);
    const before = read(id);
    await service.endTurn(id);
    const after = read(id);
    const tally = after.netrun_state.brain_damage - before.netrun_state.brain_damage;
    expect(tally).toBeGreaterThanOrEqual(3); // fire 2 + 1d6
    expect(hpOf(before) - hpOf(after)).toBe(tally);
  });

  it('jackOutUnsafe with fire 2: HP -2, tally +2', async () => {
    const id = await burning(2);
    await service.jackOutUnsafe(id);
    const after = read(id);
    expect(hpOf(after)).toBe(28);
    expect(after.netrun_state.brain_damage).toBe(2);
  });

  it('a saved fire value of 2.5 -> endTurn succeeds, HP -2, tally +2', async () => {
    const id = await burning(2.5);
    await service.endTurn(id);
    const after = read(id);
    expect(hpOf(after)).toBe(28);
    expect(after.netrun_state.brain_damage).toBe(2);
  });

  it('a saved fire value of 5000 -> endTurn and jackOutUnsafe succeed, HP 0, tally +1000 (capped)', async () => {
    let id = await burning(5000);
    await service.endTurn(id);
    let after = read(id);
    expect(hpOf(after)).toBe(0);
    expect(after.netrun_state.brain_damage).toBe(1000);

    id = await burning(5000);
    await service.jackOutUnsafe(id);
    after = read(id);
    expect(hpOf(after)).toBe(0);
    expect(after.netrun_state.brain_damage).toBe(1000);
  });
});

describe('Interface rolls made by the server (#652)', () => {
  /** A dive at Interface rank 6 with a different stale interface_skill, at the given HP. */
  async function ranked(current: number): Promise<string> {
    const id = await dive('hellhound', { hp: { current, max: 40 } });
    const ws = read(id);
    ws.netrun_state.interface_rank = 6;
    ws.netrun_state.interface_skill = 2;
    write(id, ws);
    return id;
  }

  it.each([['unwounded', 40, 11], ['Seriously Wounded', 10, 9], ['Mortally Wounded', 0, 7]])(
    'attack and slide without a client total, %s: rank 6 + d10 5 + wound', async (_name, hp, total) => {
      const attack = await service.resolveICEEncounter(await ranked(hp), 'attack', undefined, undefined, seq([1, 5]));
      expect(attack.playerTotal).toBe(total);
      const slide = await service.resolveICEEncounter(await ranked(hp), 'slide', undefined, undefined, seq([5, 1]));
      expect(slide.playerTotal).toBe(total);
    });

  it('no campaign character: no wound term', async () => {
    const id = await ranked(0);
    const ws = read(id);
    ws.character = null;
    write(id, ws);
    const r = await service.resolveICEEncounter(id, 'attack', undefined, undefined, seq([1, 5]));
    expect(r.playerTotal).toBe(11);
  });

  it('player damage is applied as reported, over 30 too', async () => {
    const id = await ranked(40);
    const rez = () => read(id).netrun_state.floors[0].ice[0].rez.current as number;
    const full = rez();
    await service.resolveICEEncounter(id, 'damage', undefined, full - 1);
    expect(rez()).toBe(1);
    const big = await service.resolveICEEncounter(id, 'damage', undefined, 45);
    expect(big).toMatchObject({ damage: 45, ice_status: 'derezzed' });
    expect(rez()).toBe(0);
  });

  it('a slide total below 0 is logged as rolled', async () => {
    const id = await ranked(40);
    const r = await service.resolveICEEncounter(id, 'slide', undefined, -3, seq([1]));
    expect(r.playerTotal).toBe(-3);
    expect(read(id).netrun_state.encounter_log.at(-1)).toContain('SLIDE: Rolled -3');
  });
});
