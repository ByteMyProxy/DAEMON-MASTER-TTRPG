// #576: a Demon lives on a floor of an Architecture, is in the Initiative Queue from the jack-in on, Zaps with its NET Actions
// and can be Derezzed (Core PDF p.202, p.213). Every stat and name here is invented [EXAMPLE] data.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import fs from 'fs';
import path from 'path';
import { NetrunningService } from './NetrunningService.js';
import { freshDive } from './__fixtures__/dive.js';
import { CampaignManager } from '../campaign/CampaignManager.js';
import { EncounterService } from '../combat/EncounterService.js';
import { DatabaseService } from '../database/sqlite.js';
import { GameDataService } from '../GameDataService.js';
import type { LLMClient } from '../llm/LLMClient.js';
import { __queueSize, readJson, updateJson, writeJsonAtomic } from '../../utils/json.js';
import { NETRUN_ERRORS, iceQueue } from '../../../shared/netrunning/rules.js';
import { DEMON_DATA_MISSING_ERROR } from '../../../shared/data/iceStats.js';
import { SYNTHETIC_CORE, SYN_ICE, SYN_PROGRAM_ATTACKER_DUAL, SYN_PROGRAM_DEFENDER, synIceNodeStats, writeSyntheticCore } from '../../../shared/data/__fixtures__/syntheticCatalog.js';
import type { RngFn } from '../../../shared/dice/index.js';
import type { DemonNode, ICENode, ICEType, NetFloor, NetrunState } from '../../../shared/types/netrun.js';
import type { WorldState } from '../../../shared/types/session.js';

const RANK = 4; // 3 NET Actions
const STATS = { rez: 12, interface: 5, net_actions: 2, combat_number: 11 };
const GREMLIN = { name: '[EXAMPLE] Gremlin', type: 'demon', cost: 1000, availability: 'very_expensive', demon_stats: STATS };
/** A row whose stat block was never extracted. */
const BLANK_DEMON = { name: '[EXAMPLE] Blank', type: 'demon', cost: 1000, availability: 'very_expensive' };

let dir: string;
let db: DatabaseService;
let campaigns: CampaignManager;
let encounters: EncounterService;
let service: NetrunningService;
const llm = { complete: vi.fn(), parseJSON: JSON.parse, getProvider: () => 'cli' as const } as unknown as LLMClient;

function withPrograms(...more: object[]): NetrunningService {
  writeSyntheticCore(path.join(dir, 'expansions'), { programs: [...SYNTHETIC_CORE.programs, ...more] as never });
  const gds = new GameDataService(undefined, { expansionsDir: path.join(dir, 'expansions') });
  gds.init();
  return new NetrunningService(db, campaigns, llm, gds, dir);
}
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(process.env.DATA_DIR!, 'net-demons-'));
  db = new DatabaseService(path.join(dir, 'test.sqlite'));
  campaigns = new CampaignManager(db, dir);
  encounters = new EncounterService(db);
  service = withPrograms(GREMLIN, BLANK_DEMON);
});
afterEach(() => {
  vi.restoreAllMocks();
  db.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

function seq(...values: number[]): RngFn {
  let i = 0;
  return () => {
    if (i >= values.length) throw new Error(`rng exhausted after ${values.length} rolls`);
    return values[i++];
  };
}

const wsPath = (id: string) => path.join(dir, 'campaigns', id, 'world-state.json'); // nosemgrep: javascript.lang.security.audit.path-traversal.path-join-resolve-traversal.path-join-resolve-traversal -- test fixture ids
const world = (id: string) => readJson<WorldState>(wsPath(id), {} as WorldState, dir);
const run = async (id: string) => (await world(id)).netrun_state!;
const hp = async (id: string) => (await world(id)).character!.hp!.current;
const setRun = async (id: string, over: Partial<NetrunState>) => {
  const ws = await world(id);
  await writeJsonAtomic(wsPath(id), { ...ws, netrun_state: { ...ws.netrun_state!, ...over } }, dir);
};
const refused = (p: Promise<unknown>, message: string) => expect(p).rejects.toMatchObject({ statusCode: 409, message });
const node = (type: ICEType): ICENode => ({ name: SYN_ICE[type].name, type, status: 'active', ...synIceNodeStats(type) });

/** An [EXAMPLE] rank 4 Netrunner (HP 40) and an architecture with the given floors. */
async function campaign(...floors: Partial<NetFloor>[]): Promise<string> {
  const c = await campaigns.create({ name: '[EXAMPLE] Demons', tone: 'gritty' });
  await writeJsonAtomic(wsPath(c.id), {
    character: {
      name: '[EXAMPLE] V', role: 'Netrunner', role_ability_rank: RANK,
      stats: { INT: 8, REF: 7, DEX: 6, TECH: 5, COOL: 7, WILL: 8, LUCK: 5, MOVE: 6, BODY: 5, EMP: 6 },
      hp: { current: 40, max: 40 }, armor: { head_sp: { current: 0, max: 0 }, body_sp: { current: 0, max: 0 } },
      death_save: 5, critical_injuries: [],
    },
    npcs: [], locations: [], facts: [], reputation: { base: 0, faction_modifiers: {} }, corpo_heat: { level: 0, decay: 0.1, sources: [] },
  }, dir);
  await service.saveArchitecture(c.id, 'net', floors.map((f, i) => ({ level: String(i), floor_type: f.demon ? 'demon' as const : 'empty' as const, ice: [], ...f })));
  return c.id;
}
const dive = async (...floors: Partial<NetFloor>[]) => {
  const id = await campaign(...floors);
  await freshDive(service, dir, id, 'net');
  return id;
};

/** Starts an encounter with one NPC; the player acts first unless `npcFirst`. */
function fight(id: string, npcFirst = false): { player: string; npc: string } {
  encounters.start(id, '[EXAMPLE] V');
  const npc = encounters.addNpc(id, { name: '[EXAMPLE] Ganger', stats: { REF: 6 }, hp_max: 20 }).id;
  const view = encounters.rollInitiative(id, { playerRef: 6, playerTerms: [], playerArmorPenalty: 0 }, npcFirst ? seq(2, 9) : seq(9, 2));
  return { player: view.combatants.find((c) => c.kind === 'player')!.id, npc };
}
const gremlin = (over: Partial<DemonNode> = {}): Pick<NetFloor, 'demon'> => ({ demon: { name: GREMLIN.name, ...over } as DemonNode });
const demonOf = async (id: string, floor = 1) => (await run(id)).floors[floor].demon;
/** Runner d10, Demon d10, and the d6 of a hit, for each Zap. */
const HITS = (d6: number) => [2, 9, d6];
const MISSES = [9, 1];

describe('a Demon on a floor', () => {
  it('GM import: by name in any spelling, with the stats of its catalog row', async () => {
    const id = await campaign({});
    await service.importArchitecture(id, 'gm', [{ type: 'empty' }, { type: 'demon', name: '[example]  gremlin' }]);
    expect((await service.loadArchitecture(id, 'gm'))![1]).toEqual({
      level: '2', floor_type: 'demon', ice: [], files: [], controls: [],
      demon: { id: 'demon-1', name: GREMLIN.name, status: 'active', rez: { current: 12, max: 12 }, interface: 5, net_actions: 2, combat_number: 11 },
    });
  });

  it('an unknown Demon is a 400, one without printed stats a 409, and nothing is written', async () => {
    const id = await campaign({});
    const add = (name: string) => service.importArchitecture(id, 'gm', [{ type: 'demon', name }]);
    await expect(add('[EXAMPLE] Nobody')).rejects.toMatchObject({ statusCode: 400 });
    await refused(add(BLANK_DEMON.name), DEMON_DATA_MISSING_ERROR);
    service = withPrograms();
    await refused(add(GREMLIN.name), DEMON_DATA_MISSING_ERROR);
    expect(await service.loadArchitecture(id, 'gm')).toBeNull();
  });

  it('jack-in refuses a Demon without stats; an old `demon` floor with nothing on it is fine', async () => {
    await refused(service.jackIn(await campaign({}, { demon: { name: BLANK_DEMON.name } as DemonNode }), 'net'), DEMON_DATA_MISSING_ERROR);
    const id = await dive({}, { floor_type: 'demon' });
    expect((await run(id)).encounter_log.join()).not.toContain('DEMON');
  });

  it('it can sit beside a Control Node (Core PDF p.434)', async () => {
    const id = await dive({}, { floor_type: 'control_node', controls: ['[EXAMPLE] Turret'], ...gremlin() });
    expect((await run(id)).floors[1]).toMatchObject({ floor_type: 'control_node', controls: ['[EXAMPLE] Turret'], demon: { met: 1, status: 'active' } });
  });
});

describe('in the Initiative Queue', () => {
  it('from the jack-in on, without a roll or a free hit; Black ICE met at the door goes above it', async () => {
    const id = await campaign({ ice: [node('skunk')] }, gremlin());
    const state = await service.jackIn(id, 'net', undefined, seq(9, 1)); // the Skunk's ambush only
    expect(state.encounter_log).toContain(`DEMON: ${GREMLIN.name} knows you are here`);
    expect(state.encounter_log.join()).not.toMatch(/AMBUSH: .*Gremlin/);
    expect(iceQueue(state.floors, 10)).toEqual([{ id: 'ice-0-0', name: 'Skunk', initiative: 12 }, { id: 'demon-1', name: GREMLIN.name, initiative: 11 }]);
    expect(await hp(id)).toBe(40);
  });

  it('ICE that is made to chase the runner is above it too', async () => {
    const id = await dive({}, gremlin(), { ice: [node('skunk')] });
    const { floors } = await service.updatePursuit(id, 'Skunk', true);
    expect(iceQueue(floors, null).map((r) => r.name)).toEqual(['Skunk', GREMLIN.name]);
  });

  it('every Round it Zaps once per NET Action, from another floor and through a closed Password', async () => {
    const id = await dive({ floor_type: 'password' }, {}, gremlin());
    const state = await service.endTurn(id, seq(...HITS(4), ...MISSES));
    expect(state.encounter_log.slice(-3)).toEqual([
      `DEMON ZAP: ${GREMLIN.name} 14 vs You ${RANK + 2} — HIT: 4 brain damage`,
      `DEMON ZAP: ${GREMLIN.name} 6 vs You ${RANK + 9} — MISS`,
      '--- Turn 2 ---',
    ]);
    expect(state.brain_damage).toBe(4);
    expect(await hp(id)).toBe(36);
  });

  it('a tie goes to the runner', async () => {
    const id = await dive({}, gremlin());
    const state = await service.endTurn(id, seq(5, RANK, 5, RANK)); // 9 against 9
    expect(state.brain_damage).toBe(0);
  });

  it('a running Armor lowers each hit', async () => {
    const id = await dive({}, gremlin());
    await setRun(id, { programs: [{ id: 'p1', name: SYN_PROGRAM_DEFENDER.name, type: 'defender', active: true, status: 'rezzed', rez: { current: 9, max: 9 } }] });
    const state = await service.endTurn(id, seq(...HITS(6), ...MISSES));
    expect(state.brain_damage).toBe(4);
    expect(state.encounter_log.at(-3)).toContain('HIT: 4 brain damage | ');
  });

  it('acts after the Black ICE above it, and not at all when a Giant has thrown the runner out', async () => {
    const turn = [2, 9];
    const id = await dive({ ice: [node('giant')] }, gremlin());
    const state = await service.endTurn(id, (_min, max) => (max === 10 ? turn.shift() ?? 9 : 3));
    expect(state.active).toBe(false);
    expect(state.encounter_log.join()).not.toContain('DEMON ZAP');
  });

  it('goes on with the stats it had when its sourcebook is removed during the run', async () => {
    const id = await dive({}, gremlin());
    service = withPrograms();
    expect((await service.endTurn(id, seq(...MISSES, ...MISSES))).encounter_log.at(-2)).toContain('DEMON ZAP');
  });

  it('a Demon that lost its stats in the file is dropped and never blocks the run', async () => {
    const id = await dive(gremlin());
    await setRun(id, { floors: (await run(id)).floors.map((f) => ({ ...f, demon: { ...f.demon!, name: '[EXAMPLE] Nobody', interface: undefined as never } })) });
    await service.endTurn(id, seq());
    expect((await run(id)).floors[0].demon).toBeUndefined();
  });

  it('in a fight it is one Turn of the queue: it acts when the new Round begins', async () => {
    const id = await dive({}, gremlin());
    fight(id);
    await service.withTurn(id, () => encounters.nextTurn(id, { activeId: encounters.getActive(id)!.active_combatant_id, version: encounters.getActive(id)!.turn_version }), seq());
    const view = encounters.getActive(id)!;
    await service.withTurn(id, () => encounters.nextTurn(id, { activeId: view.active_combatant_id, version: view.turn_version }), seq(...HITS(2), ...MISSES));
    expect(await hp(id)).toBe(38);
  });
});

describe('fighting it', () => {
  it('Zap from any floor: it defends with Interface + 1d10; at 0 REZ it is Derezzed and does nothing more in this run', async () => {
    const id = await dive({}, gremlin({ rez: { current: 3, max: 12 } }));
    const tie = await service.attackICE(id, 'zap', 'demon-1', seq(3, 2)); // 7 against 7
    expect(tie).toMatchObject({ success: false, iceRoll: 7, log: `ZAP: You 7 vs ${GREMLIN.name} Interface 7 — MISS` });
    const hit = await service.attackICE(id, 'zap', undefined, seq(9, 2, 3)); // the only target
    expect(hit).toMatchObject({ success: true, damage: 3, ice_status: 'derezzed' });
    expect(await demonOf(id)).toMatchObject({ status: 'derezzed', rez: { current: 0, max: 12 } });
    expect(iceQueue(hit.netrun.floors, 10)).toEqual([]);
    expect((await service.endTurn(id, seq())).active).toBe(true);
    await refused(service.attackICE(id, 'zap', 'demon-1'), NETRUN_ERRORS.NO_ICE);
    // The Architecture resets when the runner leaves
    await service.jackOutSafe(id);
    await service.jackIn(id, 'net');
    expect(await demonOf(id)).toMatchObject({ status: 'active', met: 1 });
  });

  it('an Attacker uses its dice for Black ICE', async () => {
    const id = await dive({}, gremlin());
    await setRun(id, { programs: [{ id: 'p1', name: SYN_PROGRAM_ATTACKER_DUAL.name, type: 'attacker', active: false, status: 'ready' }] });
    const r = await service.attackICE(id, { id: 'p1' }, 'demon-1', seq(9, 1, 2, 2, 2, 2)); // 4d6
    expect(r).toMatchObject({ success: true, damage: 8, iceRoll: 6 });
    expect((await demonOf(id))!.rez.current).toBe(4);
  });

  it('without a name an attack goes to the Black ICE on the floor', async () => {
    const id = await dive({ ice: [node('skunk')] }, gremlin());
    expect((await service.attackICE(id, 'zap', undefined, seq(2, 9))).log).toContain('vs Skunk');
  });

  it('nobody slides away from it, and trying costs nothing', async () => {
    const id = await dive({}, gremlin());
    await refused(service.slidePastICE(id, { iceId: 'demon-1' }, seq()), NETRUN_ERRORS.DEMON_SLIDE);
    expect(await run(id)).toMatchObject({ net_actions_remaining: 3 });
  });

  it('an unsafe Jack Out: the book gives a Demon no effect of its own', async () => {
    const id = await dive({}, gremlin());
    expect((await service.jackOutUnsafe(id, seq())).active).toBe(false);
    expect(await hp(id)).toBe(40);
  });

  it('a Virus that switches its floor off Derezzes it at once and in later runs', async () => {
    const id = await dive({}, { floor_type: 'control_node', ...gremlin() });
    await service.navigateToFloor(id, 1, seq());
    await service.offerVirus(id, { changes: [{ text: '[EXAMPLE] it sleeps', off: ['1'] }], dv: 5, cost: 1 });
    const { netrun } = await service.workOnVirus(id, undefined, seq(9));
    expect(netrun.floors[1]).toMatchObject({ broken: true, demon: { status: 'derezzed', rez: { current: 0 } } });
    await service.jackOutSafe(id);
    const again = await service.jackIn(id, 'net');
    expect(again.floors[1].demon).toMatchObject({ status: 'derezzed' });
    expect(iceQueue(again.floors, 10)).toEqual([]);
  });
});
