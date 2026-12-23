// #563: every installed copy of a program is its own program; activating and deactivating are NET Actions, once per Round
// and copy, and a Derezzed program comes back at full REZ after both (Core PDF p.202). Invented [EXAMPLE] data.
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
import { __queueSize, readJson, writeJsonAtomic } from '../../utils/json.js';
import { NETRUN_ERRORS } from '../../../shared/netrunning/rules.js';
import { SYN_ICE, SYN_PROGRAM_ATTACKER_SIMPLE, SYN_PROGRAM_BOOSTER, SYN_PROGRAM_DEFENDER, synIceNodeStats, writeSyntheticCore } from '../../../shared/data/__fixtures__/syntheticCatalog.js';
import type { RngFn } from '../../../shared/dice/index.js';
import type { ActiveProgram, ICENode, ICEType, NetrunState } from '../../../shared/types/netrun.js';
import type { WorldState } from '../../../shared/types/session.js';

const RANK = 4; // 3 NET Actions
const BOOST = SYN_PROGRAM_BOOSTER.name;
const ATTACKER = SYN_PROGRAM_ATTACKER_SIMPLE.name;

let dir: string;
let db: DatabaseService;
let campaigns: CampaignManager;
let encounters: EncounterService;
let service: NetrunningService;
const llm = { complete: vi.fn(), parseJSON: JSON.parse, getProvider: () => 'cli' as const } as unknown as LLMClient;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(process.env.DATA_DIR!, 'net-turns-'));
  db = new DatabaseService(path.join(dir, 'test.sqlite'));
  campaigns = new CampaignManager(db, dir);
  encounters = new EncounterService(db);
  writeSyntheticCore(path.join(dir, 'expansions'));
  const gds = new GameDataService(undefined, { expansionsDir: path.join(dir, 'expansions') });
  gds.init();
  service = new NetrunningService(db, campaigns, llm, gds, dir);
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
const setRun = async (id: string, over: Partial<NetrunState>) => {
  const ws = await world(id);
  await writeJsonAtomic(wsPath(id), { ...ws, netrun_state: { ...ws.netrun_state!, ...over } }, dir);
};
const refused = (p: Promise<unknown>, message: string) => expect(p).rejects.toMatchObject({ statusCode: 409, message });
const node = (type: ICEType): ICENode => ({ name: SYN_ICE[type].name, type, status: 'active', ...synIceNodeStats(type) });

/** An [EXAMPLE] rank 4 Netrunner (HP 40) and an architecture with the given ICE per floor. */
async function campaign(...floors: ICENode[][]): Promise<string> {
  const c = await campaigns.create({ name: '[EXAMPLE] Turns', tone: 'gritty' });
  await writeJsonAtomic(wsPath(c.id), {
    character: {
      name: '[EXAMPLE] V', role: 'Netrunner', role_ability_rank: RANK,
      stats: { INT: 8, REF: 7, DEX: 6, TECH: 5, COOL: 7, WILL: 8, LUCK: 5, MOVE: 6, BODY: 5, EMP: 6 },
      hp: { current: 40, max: 40 }, armor: { head_sp: { current: 0, max: 0 }, body_sp: { current: 0, max: 0 } },
      death_save: 5, critical_injuries: [],
    },
    npcs: [], locations: [], facts: [], reputation: { base: 0, faction_modifiers: {} }, corpo_heat: { level: 0, decay: 0.1, sources: [] },
  }, dir);
  await service.saveArchitecture(c.id, 'net', floors.map((ice, i) => ({ level: String(i), floor_type: ice.length ? 'black_ice' as const : 'empty' as const, ice })));
  return c.id;
}
const dive = async (...floors: ICENode[][]) => {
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
const nextTurn = (id: string) => () => {
  const v = encounters.getActive(id)!;
  return encounters.nextTurn(id, { activeId: v.active_combatant_id, version: v.turn_version });
};

const wall = (id: string, over: Partial<ActiveProgram> = {}): ActiveProgram =>
  ({ id, name: '[EXAMPLE] Wall', type: 'defender', active: false, status: 'ready', rez: { current: 7, max: 7 }, slots: 1, ...over });
const states = async (id: string) => (await run(id)).programs.map((p) => [p.id, p.status, p.rez?.current]);
/** Loads the deck of a campaign without a character row. */
const load = async (id: string, ...names: string[]) => {
  await writeJsonAtomic(wsPath(id), { ...await world(id), cyberdeck_loadout: [{ deck: '[EXAMPLE] Deck', programs: names }] }, dir);
};

describe('one copy at a time (Core PDF p.202)', () => {
  it('two copies get their own id at jack-in and are activated separately, one NET Action each', async () => {
    const id = await campaign([]);
    await load(id, BOOST, BOOST);
    await freshDive(service, dir, id, 'net');
    expect((await run(id)).programs.map((p) => p.id)).toEqual(['p1', 'p2']);
    const first = await service.rezzProgram(id, { id: 'p2' });
    expect(first.netrun.programs.map((p) => p.status)).toEqual(['ready', 'rezzed']);
    expect(first.netrun.net_actions_remaining).toBe(2);
    const second = await service.rezzProgram(id, { name: BOOST }); // the GM's fence: the copy that is still off
    expect(second.program.id).toBe('p1');
    expect(second.netrun.programs.map((p) => p.status)).toEqual(['rezzed', 'rezzed']);
    await refused(service.rezzProgram(id, { name: BOOST }), NETRUN_ERRORS.PROGRAM_RUNNING);
    expect((await run(id)).net_actions_remaining).toBe(1);
  });

  it('a run saved before the ids: each copy gets one by its place', async () => {
    const id = await dive([]);
    const { id: _id, ...old } = wall('');
    await setRun(id, { programs: [old, old] });
    expect((await service.getNetrunStatus(id))!.programs.map((p) => p.id)).toEqual(['p1', 'p2']);
    expect((await service.rezzProgram(id, { id: 'p2' })).netrun.programs.map((p) => p.status)).toEqual(['ready', 'rezzed']);
  });

  it.each([
    // the runner's d10, the ICE's d10, then what its effect rolls
    ['raven', seq(2, 9, 3, 1), [['p1', 'rezzed', 7], ['p2', 'derezzed', 0]]],
    ['asp', seq(2, 9, 1), [['p1', 'rezzed', 7], ['p2', 'destroyed', 7]]],
    ['killer', seq(2, 9, 1, 1, 1, 1, 1), [['p1', 'rezzed', 7], ['p2', 'rezzed', 3]]],
    ['sabertooth', seq(2, 9, 2, 2, 2, 2, 2, 2, 1), [['p1', 'rezzed', 7], ['p2', 'destroyed', 0]]],
  ] as const)('%s hits one copy', async (type, rng, after) => {
    const id = await dive([node(type)]);
    await setRun(id, { programs: [wall('p1', { status: 'rezzed' }), wall('p2', { status: 'rezzed' })] });
    await service.endTurn(id, rng);
    expect(await states(id)).toEqual(after);
  });
});

describe('Deactivate and restore (Core PDF p.202)', () => {
  it('a Derezzed program is deactivated, then activated at full REZ: two NET Actions', async () => {
    const id = await dive([]);
    await setRun(id, { programs: [wall('p1', { status: 'derezzed', rez: { current: 0, max: 7 } })] });
    await refused(service.rezzProgram(id, { id: 'p1' }), NETRUN_ERRORS.PROGRAM_RUNNING);
    expect((await service.deactivateProgram(id, { id: 'p1' })).program.status).toBe('ready');
    const { program, netrun } = await service.rezzProgram(id, { id: 'p1' });
    expect(program).toMatchObject({ status: 'rezzed', rez: { current: 7, max: 7 } });
    expect(netrun.net_actions_remaining).toBe(1);
  });

  it('a copy is activated once per Round; the next Round allows it again', async () => {
    const id = await dive([]);
    await setRun(id, { programs: [wall('p1')] });
    await service.rezzProgram(id, { id: 'p1' });
    await service.deactivateProgram(id, { id: 'p1' });
    await refused(service.rezzProgram(id, { id: 'p1' }), NETRUN_ERRORS.PROGRAM_USED);
    expect((await run(id)).net_actions_remaining).toBe(1); // the refusal is free
    await service.endTurn(id);
    expect((await service.rezzProgram(id, { id: 'p1' })).program.status).toBe('rezzed');
  });

  it('what is not running, Destroyed, an Attacker or not there is refused and costs nothing', async () => {
    const id = await dive([]);
    await setRun(id, { programs: [wall('p1'), wall('p2', { status: 'destroyed' }), wall('p3', { type: 'attacker' })] });
    await refused(service.deactivateProgram(id, { id: 'p1' }), NETRUN_ERRORS.PROGRAM_NOT_RUNNING);
    await refused(service.deactivateProgram(id, { id: 'p2' }), NETRUN_ERRORS.PROGRAM_DESTROYED);
    await refused(service.rezzProgram(id, { id: 'p2' }), NETRUN_ERRORS.PROGRAM_DESTROYED);
    await refused(service.rezzProgram(id, { id: 'p3' }), NETRUN_ERRORS.PROGRAM_KIND);
    await expect(service.rezzProgram(id, { id: 'p9' })).rejects.toMatchObject({ statusCode: 404 });
    expect((await run(id)).net_actions_remaining).toBe(3);
  });

  it('no NET Actions left: Deactivate is refused', async () => {
    const id = await dive([]);
    await setRun(id, { programs: [wall('p1', { status: 'rezzed' })], net_actions_remaining: 0 });
    await refused(service.deactivateProgram(id, { id: 'p1' }), NETRUN_ERRORS.NO_NET_ACTIONS);
    expect(await states(id)).toEqual([['p1', 'rezzed', 7]]);
  });
});

describe('once per Round and copy', () => {
  it('a named attacker uses a copy that has not attacked; none left is refused', async () => {
    const id = await dive([node('wisp')]);
    const attacker = (pid: string): ActiveProgram => ({ id: pid, name: ATTACKER, type: 'attacker', active: false, status: 'ready' });
    await setRun(id, { programs: [attacker('p1'), attacker('p2')] });
    await service.attackICE(id, { name: ATTACKER }, undefined, seq(2, 9));
    expect((await run(id)).programs.map((p) => p.status)).toEqual(['spent', 'ready']);
    await service.attackICE(id, { name: ATTACKER }, undefined, seq(2, 9));
    await refused(service.attackICE(id, { name: ATTACKER }), NETRUN_ERRORS.NO_ATTACKER);
    expect((await run(id)).net_actions_remaining).toBe(1);
  });

  it('jacking out and in again in one Round keeps the used copies used; the next Round frees them', async () => {
    const id = await campaign([]);
    await load(id, BOOST, BOOST, ATTACKER);
    fight(id);
    await service.jackIn(id, 'net');
    await setRun(id, { net_actions_remaining: 3 });
    await service.rezzProgram(id, { id: 'p1' });
    await setRun(id, { net_actions_remaining: 3 });
    await service.jackOutSafe(id);
    const again = await service.jackIn(id, 'net');
    expect(again.programs.map((p) => [p.status, p.used_this_round])).toEqual([['ready', true], ['ready', undefined], ['ready', undefined]]);
    await refused(service.rezzProgram(id, { id: 'p1' }), NETRUN_ERRORS.PROGRAM_USED);
    await service.withTurn(id, nextTurn(id));
    await service.withTurn(id, nextTurn(id));
    expect((await service.rezzProgram(id, { id: 'p1' })).program.status).toBe('rezzed');
  });

  it('an Attacker used and then destroyed is still used after jacking in again in the same Round', async () => {
    const id = await campaign([node('wisp')], [node('asp')]);
    await load(id, ATTACKER);
    fight(id);
    await service.jackIn(id, 'net', undefined, seq(9, 2));
    await service.attackICE(id, { name: ATTACKER }, undefined, seq(2, 9));
    await service.navigateToFloor(id, 1, seq(2, 9, 0)); // the Asp destroys it
    expect((await run(id)).programs[0].status).toBe('destroyed');
    await service.jackOutUnsafe(id);
    expect((await service.jackIn(id, 'net', undefined, seq(9, 2))).programs[0].status).toBe('spent');
  });

  it('another deck in the same Turn is refused: switching decks is a Meat Action (p.198)', async () => {
    const id = await campaign([]);
    await writeJsonAtomic(wsPath(id), { ...await world(id), cyberdeck_loadout: [{ deck: 'A', programs: [BOOST] }, { deck: 'B', programs: [BOOST] }] }, dir);
    fight(id);
    await service.jackIn(id, 'net', 'A');
    await service.jackOutSafe(id);
    await refused(service.jackIn(id, 'net', 'B'), NETRUN_ERRORS.DECK_SWITCH);
    expect((await service.jackIn(id, 'net', 'A')).deck).toBe('A');
  });

  it('editing the loadout between two jack-ins of one Turn changes nothing until the next Round (installing takes an hour)', async () => {
    const id = await campaign([]);
    await load(id, BOOST);
    fight(id);
    await service.jackIn(id, 'net');
    await service.rezzProgram(id, { name: BOOST });
    await service.jackOutUnsafe(id);
    await setRun(id, { net_actions_remaining: 3 });
    await load(id);
    expect((await service.jackIn(id, 'net')).programs).toMatchObject([{ name: BOOST, used_this_round: true }]);
    await service.jackOutUnsafe(id);
    await load(id, BOOST);
    await service.jackIn(id, 'net', '[EXAMPLE] Deck'); // the only loadout, now by name
    await refused(service.rezzProgram(id, { name: BOOST }), NETRUN_ERRORS.PROGRAM_USED);
  });

  it('repeated ids are given out again by place; an id with another program\'s name matches nothing; spelling is loose', async () => {
    const id = await dive([]);
    await setRun(id, { programs: [wall('p1'), wall('p1', { name: 'DNA Lock' })] });
    await expect(service.rezzProgram(id, { id: 'p2', name: '[EXAMPLE] Wall' })).rejects.toMatchObject({ statusCode: 404 });
    expect((await service.rezzProgram(id, { name: 'dnalock' })).program.id).toBe('p2');
  });
});

describe('Defenders (Core PDF p.204, #564)', () => {
  const DEF = SYN_PROGRAM_DEFENDER.name; // its catalog text: once per Netrun
  const jackedIn = async () => {
    const id = await campaign([]);
    await load(id, DEF, DEF);
    await freshDive(service, dir, id, 'net');
    return id;
  };

  it('a second running copy is refused, a Derezzed first copy included; after Deactivate the second one runs', async () => {
    const id = await jackedIn();
    await service.rezzProgram(id, { id: 'p1' });
    await refused(service.rezzProgram(id, { id: 'p2' }), NETRUN_ERRORS.DEFENDER_RUNNING);
    const { programs } = await run(id);
    await setRun(id, { programs: [{ ...programs[0], status: 'derezzed' }, programs[1]] });
    await refused(service.rezzProgram(id, { id: 'p2' }), NETRUN_ERRORS.DEFENDER_RUNNING);
    await service.deactivateProgram(id, { id: 'p1' });
    expect((await service.rezzProgram(id, { id: 'p2' })).program.status).toBe('rezzed');
  });

  it('a once-per-Netrun copy never comes back in this run, but does in the next one', async () => {
    const id = await jackedIn();
    expect((await service.rezzProgram(id, { id: 'p1' })).program.used_this_run).toBe(true);
    await service.deactivateProgram(id, { id: 'p1' });
    await service.endTurn(id);
    await refused(service.rezzProgram(id, { id: 'p1' }), NETRUN_ERRORS.PROGRAM_RUN_USED);
    await service.jackOutSafe(id);
    await freshDive(service, dir, id, 'net');
    expect((await service.rezzProgram(id, { id: 'p1' })).program.status).toBe('rezzed');
  });

  it('two copies of a Booster run at once', async () => {
    const id = await campaign([]);
    await load(id, BOOST, BOOST);
    await freshDive(service, dir, id, 'net');
    await service.rezzProgram(id, { id: 'p1' });
    expect((await service.rezzProgram(id, { id: 'p2' })).netrun.programs.map((p) => p.status)).toEqual(['rezzed', 'rezzed']);
  });
});
