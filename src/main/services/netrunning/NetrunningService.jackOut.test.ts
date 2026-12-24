// #568: a Jack Out with a NET Action is always safe; every other way out is unsafe and each Black ICE met and not
// Derezzed applies its effect once (Core PDF p.199, p.207). Invented [EXAMPLE] data.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { randomUUID } from 'crypto';
import fs from 'fs';
import path from 'path';
import { NetrunningService } from './NetrunningService.js';
import { freshDive, installKit, strikes } from './__fixtures__/dive.js';
import { CampaignManager } from '../campaign/CampaignManager.js';
import { EncounterService } from '../combat/EncounterService.js';
import { DatabaseService } from '../database/sqlite.js';
import { GameDataService } from '../GameDataService.js';
import type { LLMClient } from '../llm/LLMClient.js';
import { readJson, writeJsonAtomic } from '../../utils/json.js';
import { NETRUN_ERRORS } from '../../../shared/netrunning/rules.js';
import { SYN_ICE, SYN_PROGRAM_ATTACKER_SIMPLE, SYN_PROGRAM_CYBERDECK, SYN_PROGRAM_DEFENDER, synIceNodeStats, writeSyntheticCore } from '../../../shared/data/__fixtures__/syntheticCatalog.js';
import type { RngFn } from '../../../shared/dice/index.js';
import type { ICENode, ICEType, NetrunState } from '../../../shared/types/netrun.js';
import type { WorldState } from '../../../shared/types/session.js';

let dir: string;
let db: DatabaseService;
let campaigns: CampaignManager;
let encounters: EncounterService;
let service: NetrunningService;
const llm = { complete: vi.fn(), parseJSON: JSON.parse, getProvider: () => 'cli' as const } as unknown as LLMClient;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(process.env.DATA_DIR!, 'net-out-'));
  db = new DatabaseService(path.join(dir, 'test.sqlite'));
  campaigns = new CampaignManager(db, dir);
  encounters = new EncounterService(db);
  writeSyntheticCore(path.join(dir, 'expansions'));
  const gds = new GameDataService(undefined, { expansionsDir: path.join(dir, 'expansions') });
  gds.init();
  service = new NetrunningService(db, campaigns, llm, gds, dir);
});
afterEach(() => {
  db.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

const wsPath = (id: string) => path.join(dir, 'campaigns', id, 'world-state.json'); // nosemgrep: javascript.lang.security.audit.path-traversal.path-join-resolve-traversal.path-join-resolve-traversal -- test fixture ids
const world = (id: string) => readJson<WorldState>(wsPath(id), {} as WorldState, dir);
const run = async (id: string) => (await world(id)).netrun_state!;
const hp = async (id: string) => (await world(id)).character!.hp!.current;
const setRun = async (id: string, over: Partial<NetrunState>) => {
  const ws = await world(id);
  await writeJsonAtomic(wsPath(id), { ...ws, netrun_state: { ...ws.netrun_state!, ...over } }, dir);
};
const node = (type: ICEType): ICENode => ({ name: SYN_ICE[type].name, type, status: 'active', ...synIceNodeStats(type) });
const logs = async (id: string) => (await service.loadArchitectureFile(id, 'net'))!.dive_logs;
const exits = (s: NetrunState) => s.encounter_log.filter((l) => l.startsWith('UNSAFE JACK OUT: ')).map((l) => l.slice(17));
/** Every d6 is 3, a random pick is the first; an ambush or an attack is an error. */
const onlyD6: RngFn = (_min, max) => { if (max === 10) throw new Error('no d10 on the way out'); return max === 6 ? 3 : 0; };
const wins: RngFn = (() => { let i = 0; return () => (i++ % 2 === 0 ? 9 : 2); })();

const SHEET = {
  name: '[EXAMPLE] V', role: 'Netrunner', role_ability_rank: 4,
  stats: { INT: 8, REF: 7, DEX: 6, TECH: 5, COOL: 7, WILL: 8, LUCK: 5, MOVE: 6, BODY: 5, EMP: 6 },
  hp: { current: 40, max: 40 }, armor: { head_sp: { current: 0, max: 0 }, body_sp: { current: 0, max: 0 } },
  death_save: 5, critical_injuries: [],
};
async function campaign(...floors: ICENode[][]): Promise<string> {
  const c = await campaigns.create({ name: '[EXAMPLE] Exit', tone: 'gritty' });
  await writeJsonAtomic(wsPath(c.id), {
    character: SHEET, npcs: [], locations: [], facts: [], reputation: { base: 0, faction_modifiers: {} }, corpo_heat: { level: 0, decay: 0.1, sources: [] },
  }, dir);
  await service.saveArchitecture(c.id, 'net', floors.map((ice, i) => ({ level: String(i), floor_type: ice.length ? 'black_ice' as const : 'empty' as const, ice })));
  return c.id;
}
const dive = async (...floors: ICENode[][]) => {
  const id = await campaign(...floors);
  await freshDive(service, dir, id, 'net');
  return id;
};
function fight(id: string): void {
  encounters.start(id, '[EXAMPLE] V');
  encounters.addNpc(id, { name: '[EXAMPLE] Ganger', stats: { REF: 6 }, hp_max: 20 });
  encounters.rollInitiative(id, { playerRef: 6, playerTerms: [], playerArmorPenalty: 0 }, wins);
}
const nextTurn = (id: string) => () => {
  const v = encounters.getActive(id)!;
  return encounters.nextTurn(id, { activeId: v.active_combatant_id, version: v.turn_version });
};

describe('safe Jack Out', () => {
  it('works with active Black ICE on the floor and one in pursuit; nothing hits', async () => {
    const id = await dive([node('wisp')], [node('hellhound')]);
    await service.moveFloor(id, 'up', wins);
    const s = await service.jackOutSafe(id);
    expect(s).toMatchObject({ active: false, net_actions_remaining: 2, status_effects: [] });
    expect(await hp(id)).toBe(40);
    expect(await logs(id)).toMatchObject([{ outcome: 'safe', brain_damage_taken: 0 }]);
  });

  it('needs a NET Action; without one only the unsafe way is open', async () => {
    const id = await dive([node('wisp')]);
    await setRun(id, { net_actions_remaining: 0 });
    await expect(service.jackOutSafe(id)).rejects.toMatchObject({ statusCode: 409, message: NETRUN_ERRORS.NO_NET_ACTIONS });
    expect(await logs(id)).toEqual([]);
    expect((await service.jackOutUnsafe(id, onlyD6)).active).toBe(false);
  });
});

describe('unsafe Jack Out', () => {
  it('each Black ICE met applies its effect once, the last one met first; unmet and Derezzed ones do not', async () => {
    const id = await dive([node('wisp'), node('hellhound'), node('raven')], [node('kraken')]);
    const floors = (await run(id)).floors;
    floors[0].ice[2] = { ...floors[0].ice[2], status: 'derezzed' };
    await setRun(id, { floors });
    const s = await service.jackOutUnsafe(id, onlyD6);
    expect(exits(s).map((l) => l.split(' ')[0])).toEqual(['Hellhound', 'Wisp']);
    expect(await hp(id)).toBe(40 - 6 - 3);
    expect(s.brain_damage).toBe(9);
    expect(await logs(id)).toMatchObject([{ outcome: 'unsafe', brain_damage_taken: 9 }]);
    await expect(service.jackOutUnsafe(id)).rejects.toThrow('No active netrun session');
    expect(await logs(id)).toHaveLength(1);
  });

  it('one slid past still counts, in its place in the queue, also after other actions', async () => {
    const id = await dive([node('wisp'), node('skunk')], []);
    expect((await service.slidePastICE(id, 60, () => 1)).success).toBe(true); // the Wisp
    await service.moveFloor(id, 'up', wins);
    const s = await service.jackOutUnsafe(id, onlyD6);
    expect(exits(s).map((l) => l.split(' ')[0])).toEqual(['Skunk', 'Wisp']);
  });

  it('the dive log counts this run only', async () => {
    const id = await dive([node('wisp')]);
    await service.jackOutUnsafe(id, onlyD6);
    await freshDive(service, dir, id, 'net');
    const s = await service.jackOutUnsafe(id, onlyD6);
    expect(s.brain_damage).toBe(6);
    expect((await logs(id)).map((l) => l.brain_damage_taken)).toEqual([3, 3]);
  });

  it('an Asp met destroys a program for good', async () => {
    const id = await campaign([node('asp')]);
    const character = randomUUID();
    db.getDatabase().prepare('INSERT INTO characters (id, name, role, campaign_id, data, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run(character, SHEET.name, SHEET.role, id, JSON.stringify(SHEET), '2026-01-01', '2026-01-01');
    installKit(db, character);
    const add = (name: string, deck?: string) => {
      const row = randomUUID();
      db.getDatabase().prepare(`
        INSERT INTO character_inventory (id, character_id, item_key, item_name, item_category, item_data, quantity, purchase_price, acquired_at, equipped, slot)
        VALUES (?, ?, ?, ?, 'programs', ?, 1, 100, '2026-01-02T00:00:00.000Z', 1, NULL)
      `).run(row, character, `programs:${name}`, name, JSON.stringify(deck ? { installed_on: deck } : {}));
      return row;
    };
    const program = add(SYN_PROGRAM_DEFENDER.name, add(SYN_PROGRAM_CYBERDECK.name));
    await freshDive(service, dir, id, 'net');
    await service.jackOutUnsafe(id, onlyD6);
    expect(db.getDatabase().prepare('SELECT id FROM character_inventory WHERE id = ?').get(program)).toBeUndefined();
  });

  it('a full list of effects never keeps the runner in, and a new fire is kept', async () => {
    const id = await dive([node('hellhound')]);
    await setRun(id, { status_effects: Array.from({ length: 20 }, (_, i) => ({ type: 'slide_penalty' as const, value: 2, source: `seed-${i}` })) });
    await service.jackOutUnsafe(id, onlyD6);
    const effects = (await run(id)).status_effects;
    expect(effects).toHaveLength(20);
    expect(effects[0].type).toBe('cyberdeck_fire');
  });
});

describe('a Giant throws the runner out (Core PDF p.207)', () => {
  const giantOnce = (s: NetrunState) => expect(s.encounter_log.filter((l) => l.includes('Giant EFFECT'))).toHaveLength(1);

  it('by its attack: its own effect once, then every other one met; a second Giant only hurts', async () => {
    const id = await dive([node('wisp'), node('giant'), node('giant')]);
    const s = await service.endTurn(id, strikes());
    expect(s.active).toBe(false);
    expect(s.encounter_log.filter((l) => l.startsWith('ICE ATTACK'))).toHaveLength(1);
    expect(exits(s).map((l) => l.split(' ')[0])).toEqual(['Giant', 'Wisp']);
    expect(await hp(id)).toBe(40 - 9 - 9 - 3);
    expect(s.encounter_log.at(-1)).not.toContain('--- Turn');
    expect(await logs(id)).toMatchObject([{ outcome: 'unsafe', brain_damage_taken: 21 }]);
  });

  it('by an ambush on the way in: what waited behind it was not met', async () => {
    const id = await dive([node('wisp')], [node('giant'), node('hellhound')]);
    const s = await service.moveFloor(id, 'up', strikes());
    giantOnce(s);
    expect(exits(s).map((l) => l.split(' ')[0])).toEqual(['Wisp']);
    expect(await logs(id)).toHaveLength(1);
  });

  it('by an ambush: one slid past earlier on that floor was met', async () => {
    const id = await dive([node('giant'), node('wisp')], []);
    const wisp = (await run(id)).floors[0].ice[1].id;
    const floors = (await run(id)).floors.map((f, i) => (i === 0
      ? { ...f, ice: f.ice.map((ic) => ({ ...ic, status: 'bypassed' as const })) } : f));
    await setRun(id, { floors, current_floor: 1, visited_floors: [0, 1] });
    const s = await service.moveFloor(id, 'down', strikes());
    giantOnce(s);
    expect(s.floors[0].ice[1].id).toBe(wisp);
    expect(exits(s).map((l) => l.split(' ')[0])).toEqual(['Wisp']);
  });

  it('at the door: jacking in ends at once and is logged', async () => {
    const id = await campaign([node('giant')]);
    expect((await service.jackIn(id, 'net', undefined, strikes())).active).toBe(false);
    expect(await logs(id)).toMatchObject([{ outcome: 'unsafe', brain_damage_taken: 9 }]);
  });

  it('through the Initiative queue: logged once, and the copies are fresh for the new Round', async () => {
    const id = await campaign([node('giant')]);
    await writeJsonAtomic(wsPath(id), { ...await world(id), cyberdeck_loadout: [{ deck: '[EXAMPLE] Deck', programs: [SYN_PROGRAM_ATTACKER_SIMPLE.name] }] }, dir);
    fight(id);
    await service.jackIn(id, 'net', undefined, wins);
    await setRun(id, { programs: (await run(id)).programs.map((p) => ({ ...p, status: 'spent' as const, used_this_round: true })) });
    await service.withTurn(id, nextTurn(id));
    await service.withTurn(id, nextTurn(id), strikes()); // Round 2: the Giant acts first
    expect((await run(id)).active).toBe(false);
    expect((await service.jackIn(id, 'net', undefined, wins)).programs.map((p) => p.status)).toEqual(['ready']);
    await service.jackOutSafe(id);
    await service.withTurn(id, nextTurn(id));
    await service.withTurn(id, nextTurn(id));
    expect((await logs(id)).map((l) => l.outcome)).toEqual(['unsafe', 'safe']);
  });
});

it('one slid past goes back on top of the queue when it is met again', async () => {
  const id = await dive([node('wisp'), node('skunk')], []);
  await service.slidePastICE(id, 60, () => 1);
  await service.moveFloor(id, 'up', wins);
  const s = await service.moveFloor(id, 'down', wins);
  const [wisp, skunk] = s.floors[0].ice;
  expect(wisp.status).toBe('active');
  expect(wisp.met!).toBeGreaterThan(skunk.met!);
});

it('the GM prompt says a safe Jack Out does not depend on Black ICE', () => {
  const prompt = fs.readFileSync(path.join(process.cwd(), '.claude/agents/netrunning-narrator.md'), 'utf8');
  expect(prompt).toContain('With a NET Action left, a Jack Out is safe');
  expect(prompt).not.toContain('Pursuing ICE present');
});
