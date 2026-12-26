// #562: meeting Black ICE is a server-rolled ambush, and one Turn is one kind of Action in the Initiative queue
// (Core PDF p.129, p.148, p.198, p.206; FAQ p.9). Every stat and name here is invented [EXAMPLE] data.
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
import { NETRUN_ERRORS } from '../../../shared/netrunning/rules.js';
import { SYNTHETIC_CORE, SYN_ICE, SYN_PROGRAM_BOOSTER, synIceNodeStats, writeSyntheticCore } from '../../../shared/data/__fixtures__/syntheticCatalog.js';
import type { RngFn } from '../../../shared/dice/index.js';
import type { ICENode, ICEType, NetrunState } from '../../../shared/types/netrun.js';
import type { WorldState } from '../../../shared/types/session.js';

const RANK = 4; // 3 NET Actions
const SPRINT = { ...SYN_PROGRAM_BOOSTER, name: '[EXAMPLE] Sprint', effect: 'Increases Speed by +3 while it runs.' };
const WISP = SYN_ICE.wisp.stats;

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
  writeSyntheticCore(path.join(dir, 'expansions'), { programs: [...SYNTHETIC_CORE.programs, SPRINT] });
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
const hp = async (id: string) => (await world(id)).character!.hp!.current;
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

describe('meeting Black ICE (Core PDF p.206)', () => {
  it('the ICE beats the runner: its effect applies at once, on the way in', async () => {
    const id = await dive([], [node('wisp')]);
    const state = await service.navigateToFloor(id, 1, seq(2, 9, 5));
    expect(state.encounter_log).toContain(`AMBUSH: You ${RANK + 2} vs Wisp SPD ${WISP.spd + 9} — IT STRIKES FIRST`);
    expect(state.brain_damage).toBe(5);
    expect(await hp(id)).toBe(35);
    expect(state.status_effects.map((e) => e.type)).toEqual(['net_actions_penalty']);
  });

  it('a tie goes to the runner, and the ICE is in the queue all the same', async () => {
    const id = await dive([], [node('skunk')]);
    const spd = SYN_ICE.skunk.stats.spd;
    const state = await service.moveFloor(id, 'up', seq(4, RANK + 4 - spd)); // nothing left to roll: no hit
    expect(state.encounter_log.at(-1)).toContain('YOU SEE IT COMING');
    expect(state.brain_damage).toBe(0);
    expect(state.floors[1].ice[0].met).toBe(1);
  });

  it('jacking in onto ICE is an ambush too; a second look at the same ICE is not', async () => {
    const id = await campaign([node('wisp')], []);
    const state = await service.jackIn(id, 'net', undefined, seq(9, 2));
    expect(state.floors[0].ice[0].met).toBe(1);
    await service.navigateToFloor(id, 1, seq());
    await service.navigateToFloor(id, 0, seq());
  });

  it('a rezzed Speed Booster raises the runner in the ambush, two copies twice (#564)', async () => {
    const id = await dive([], [node('wisp')]);
    const sprint = { name: SPRINT.name, type: 'booster' as const, active: false, status: 'rezzed' as const, rez: { current: 7, max: 7 } };
    await setRun(id, { programs: [sprint, sprint] });
    const state = await service.navigateToFloor(id, 1, seq(2, 3));
    expect(state.encounter_log.at(-1)).toContain(`You ${RANK + 2 + 6} vs`);
  });

  it('the runner\'s wounds lower the check', async () => {
    const id = await dive([], [node('wisp')]);
    const ws = await world(id);
    ws.character!.hp!.current = 10;
    await writeJsonAtomic(wsPath(id), ws, dir);
    expect((await service.navigateToFloor(id, 1, seq(9, 2))).encounter_log.at(-1)).toContain(`You ${RANK + 9 - 2} vs`);
  });

  it('two on one floor: the last one met is on top; derezzed ICE is no ambush', async () => {
    const id = await dive([], [node('skunk'), node('skunk'), { ...node('wisp'), status: 'derezzed' }]);
    const state = await service.navigateToFloor(id, 1, seq(9, 2, 9, 2));
    expect(state.floors[1].ice.map((i) => i.met)).toEqual([1, 2, undefined]);
  });

  it('a Giant that strikes first throws the runner out; nothing else on the floor acts', async () => {
    const id = await dive([], [node('giant'), node('wisp')]);
    const state = await service.navigateToFloor(id, 1, seq(2, 9, 1, 1, 1));
    expect(state.active).toBe(false);
    expect(state.floors[1].ice[1].met).toBeUndefined();
  });

  it('ICE slid past lies in wait again: coming back is a new ambush', async () => {
    const id = await dive([node('skunk')], []);
    expect((await service.slidePastICE(id, {}, seq(9, 2))).success).toBe(true);
    expect(await run(id)).toMatchObject({ current_floor: 1, floors: [{ ice: [{ status: 'bypassed', met: 1 }] }, {}] }); // met all the same (#568)
    const back = await service.navigateToFloor(id, 0, seq(9, 2));
    expect(back.encounter_log.filter((l) => l.startsWith('AMBUSH'))).toHaveLength(2);
    expect(back.floors[0].ice[0]).toMatchObject({ status: 'active', met: 2 });
  });
});

describe('Anti-Program Black ICE (FAQ p.9)', () => {
  it.each(['spent', 'ready', 'derezzed'] as const)('a runner whose only program is %s is not attacked', async (status) => {
    const id = await dive([node('killer')]);
    await setRun(id, { programs: [{ name: '[EXAMPLE] Sword', type: 'attacker', active: false, status }] });
    await service.endTurn(id, seq(2, 9));
    const after = await run(id);
    expect(after.programs[0].status).toBe(status === 'spent' ? 'ready' : status);
    expect(after.brain_damage).toBe(0);
    expect(after.encounter_log.join('\n')).toContain('nothing to attack');
  });
});

describe('one Turn, one kind of Action (Core PDF p.198)', () => {
  it('after a NET Action there is no Meat Action, and the refused act never runs', async () => {
    const id = await dive([]);
    await service.useAbility(id, 'cloak');
    const act = vi.fn();
    await refused(service.meatAction(id, act), NETRUN_ERRORS.NET_TAKEN);
    await refused(service.takeMeatAction(id), NETRUN_ERRORS.NET_TAKEN);
    expect(act).not.toHaveBeenCalled();
  });

  it('a Meat Action ends the NET Actions of this Turn only; a second one writes nothing', async () => {
    const id = await dive([]);
    expect(await service.meatAction(id, () => 'shot')).toBe('shot');
    expect(await run(id)).toMatchObject({ turn_action: 'meat', net_actions_remaining: 0 });
    await refused(service.useAbility(id, 'cloak'), NETRUN_ERRORS.MEAT_TAKEN);
    await refused(service.jackOutSafe(id), NETRUN_ERRORS.MEAT_TAKEN);
    const lines = (await run(id)).encounter_log.length;
    await service.takeMeatAction(id);
    expect((await run(id)).encounter_log).toHaveLength(lines);
    const next = await service.endTurn(id);
    expect(next.turn_action).toBeUndefined();
    expect(next.net_actions_remaining).toBe(3);
  });

  it('a Meat Action the rules refuse costs nothing', async () => {
    const id = await dive([]);
    await expect(service.meatAction(id, () => { throw new Error('[EXAMPLE] no'); })).rejects.toThrow('[EXAMPLE] no');
    const after = await run(id);
    expect(after).toMatchObject({ net_actions_remaining: 3 });
    expect(after.turn_action).toBeUndefined();
    expect(after.encounter_log.join()).not.toContain('MEAT ACTION');
  });

  it('without goggles there is no Meat Action, fire included', async () => {
    const id = await dive([]);
    await setRun(id, { blind_in_meatspace: true, status_effects: [{ type: 'cyberdeck_fire', value: 2, source: 'x' }] });
    await refused(service.takeMeatAction(id), NETRUN_ERRORS.BLIND_MEAT);
    await refused(service.extinguishFire(id), NETRUN_ERRORS.BLIND_MEAT);
  });

  it('putting out the fire is the Meat Action', async () => {
    const id = await dive([]);
    await setRun(id, { status_effects: [{ type: 'cyberdeck_fire', value: 2, source: 'x' }] });
    expect(await service.extinguishFire(id)).toMatchObject({ turn_action: 'meat', net_actions_remaining: 0, status_effects: [] });
  });

  it('without a run a Meat Action just runs', async () => {
    const id = await campaign([]);
    expect(await service.meatAction(id, () => 1)).toBe(1);
  });
});

describe('in the Initiative queue (Core PDF p.129)', () => {
  it('NET Actions wait for the runner\'s Turn', async () => {
    const id = await dive([]);
    fight(id, true);
    const before = await run(id);
    await refused(service.useAbility(id, 'cloak'), NETRUN_ERRORS.NOT_YOUR_TURN);
    await refused(service.takeMeatAction(id), NETRUN_ERRORS.NOT_YOUR_TURN);
    await refused(service.endTurn(id), NETRUN_ERRORS.NOT_YOUR_TURN);
    expect(await run(id)).toEqual(before);
  });

  it('End Turn passes the queue on; the budget comes back with the next Round, not before', async () => {
    const id = await dive([]);
    const { npc } = fight(id);
    await service.useAbility(id, 'cloak');
    const ended = await service.endTurn(id);
    expect(encounters.getActive(id)).toMatchObject({ round: 1, active_combatant_id: npc });
    expect(ended).toMatchObject({ turn_number: 1, net_actions_remaining: 2 });
    await service.withTurn(id, nextTurn(id));
    expect(encounters.getActive(id)!.round).toBe(2);
    const fresh = await run(id);
    expect(fresh).toMatchObject({ turn_number: 2, net_actions_remaining: 3 });
    expect(fresh.turn_action).toBeUndefined();
  });

  it('pursuing ICE acts at the top of the Round, fire burns at the end of the runner\'s Turn', async () => {
    const id = await dive([node('wisp')], []);
    fight(id);
    await service.navigateToFloor(id, 1, seq());
    await setRun(id, { status_effects: [{ type: 'cyberdeck_fire', value: 2, source: 'x' }] });
    await service.endTurn(id, seq());
    expect(await hp(id)).toBe(38);
    await service.withTurn(id, nextTurn(id), seq(2, 9, 4));
    expect(await hp(id)).toBe(34);
    expect((await run(id)).encounter_log.join('\n')).toContain('ICE ATTACK: Wisp');
  });

  it.each([
    ['defeated', (id: string, npc: string) => encounters.patch(id, npc, { defeated: true })],
    ['removed', (id: string, npc: string) => encounters.remove(id, npc)],
  ])('the last other combatant is %s on its own Turn: that also starts a Round', async (_name, gone) => {
    const id = await dive([]);
    const { npc } = fight(id);
    await service.useAbility(id, 'cloak');
    await service.endTurn(id);
    await service.withTurn(id, () => gone(id, npc));
    expect(encounters.getActive(id)!.round).toBe(2);
    expect(await run(id)).toMatchObject({ turn_number: 2, net_actions_remaining: 3 });
  });

  it('a Turn that moves while a jack-in is being written still reaches the run', async () => {
    const id = await campaign([]);
    fight(id);
    encounters.nextTurn(id, { activeId: encounters.getActive(id)!.active_combatant_id, version: encounters.getActive(id)!.turn_version });
    nextTurn(id)(); // Round 2, the runner's Turn
    const jackIn = service.jackIn(id, 'net');
    while (__queueSize() === 0) await new Promise((r) => setImmediate(r)); // its write is pending
    await Promise.all([jackIn, service.withTurn(id, nextTurn(id)), service.withTurn(id, nextTurn(id))]);
    expect(encounters.getActive(id)!.round).toBe(3);
    expect(await run(id)).toMatchObject({ turn_number: 2, net_actions_remaining: 3 });
  });

  it.each([['in a run', true], ['out of the NET', false]])('%s: a refused Meat Action does not give back a Turn another one used', async (_name, inRun) => {
    const id = inRun ? await dive([]) : await campaign([]);
    fight(id);
    const no = service.meatAction(id, async () => { await new Promise((r) => setTimeout(r, 20)); throw new Error('[EXAMPLE] no'); });
    const hit = service.meatAction(id, () => 'hit');
    await expect(no).rejects.toThrow('[EXAMPLE] no');
    expect(await hit).toBe('hit');
    if (inRun) expect((await run(id)).turn_action).toBe('meat');
    else await refused(service.jackIn(id, 'net'), NETRUN_ERRORS.MEAT_TAKEN);
  });

  it('a NET Action cannot slip in while the Meat Action runs', async () => {
    const id = await dive([]);
    await service.meatAction(id, () => refused(service.useAbility(id, 'cloak'), NETRUN_ERRORS.MEAT_TAKEN));
    expect((await run(id)).turn_action).toBe('meat');
  });

  it('a full log drops its oldest lines instead of blocking the Turn', async () => {
    const id = await dive([]);
    await setRun(id, { encounter_log: Array.from({ length: 1000 }, (_, i) => `line ${i}`) });
    const log = (await service.endTurn(id)).encounter_log;
    expect(log.at(-1)).toContain('Turn 2');
    expect((await run(id)).encounter_log).toHaveLength(1000);
  });

  it('a queue change that is refused, or a run write that fails, leaves both as they were', async () => {
    const id = await dive([]);
    fight(id);
    await service.endTurn(id);
    const [view, before] = [encounters.getActive(id), await run(id)];
    await expect(service.withTurn(id, () => encounters.nextTurn(id, { activeId: null, version: 0 }))).rejects.toThrow();
    vi.spyOn(service as unknown as { validateAndWrite: (s: WorldState) => WorldState }, 'validateAndWrite').mockImplementation(() => { throw new Error('[EXAMPLE] write'); });
    await expect(service.withTurn(id, nextTurn(id))).rejects.toThrow('[EXAMPLE] write');
    expect(encounters.getActive(id)).toEqual(view);
    expect(await run(id)).toEqual(before);
  });

  it('a Meat Action waits for the runner\'s Turn too, so it cannot burn the coming one', async () => {
    const id = await dive([]);
    fight(id, true);
    const act = vi.fn();
    await refused(service.meatAction(id, act), NETRUN_ERRORS.NOT_YOUR_TURN);
    expect(act).not.toHaveBeenCalled();
  });

  it('shooting first and jacking in after is refused until the next Turn', async () => {
    const id = await campaign([]);
    fight(id);
    await expect(service.meatAction(id, () => { throw new Error('[EXAMPLE] no'); })).rejects.toThrow('[EXAMPLE] no');
    expect((await world(id)).meat_turn_key).toBeUndefined();
    await service.meatAction(id, () => 1);
    await refused(service.jackIn(id, 'net'), NETRUN_ERRORS.MEAT_TAKEN);
    nextTurn(id)();
    await refused(service.meatAction(id, () => 1), NETRUN_ERRORS.MEAT_USED); // #519: one Action a Round, also on somebody else's Turn
    nextTurn(id)();
    expect((await service.jackIn(id, 'net')).active).toBe(true);
  });

  it('jacking out and shooting after is refused in that Turn', async () => {
    const id = await dive([]);
    fight(id);
    await service.jackOutSafe(id);
    await refused(service.meatAction(id, () => 1), NETRUN_ERRORS.NET_TAKEN);
    nextTurn(id)();
    nextTurn(id)();
    expect(await service.meatAction(id, () => 1)).toBe(1);
  });

  it('#519: leaving the Net on somebody else\'s Turn does not give the Action of the Round back', async () => {
    const id = await dive([]);
    fight(id);
    await service.takeMeatAction(id);
    await service.endTurn(id);
    expect((await service.jackOutUnsafe(id)).active).toBe(false);
    await refused(service.meatAction(id, () => 1), NETRUN_ERRORS.MEAT_USED);
    await service.withTurn(id, nextTurn(id));
    expect(await service.meatAction(id, () => 1)).toBe(1); // a new Round
  });

  it('#519: an Action not used in the Net is still there after leaving it', async () => {
    const id = await dive([]);
    fight(id);
    await service.endTurn(id);
    await service.jackOutUnsafe(id);
    expect(await service.meatAction(id, () => 1)).toBe(1);
  });

  it('#519: nor does the fire that closes the Turn after a Jack Out', async () => {
    const id = await dive([]);
    fight(id);
    await setRun(id, { status_effects: [{ type: 'cyberdeck_fire', value: 1, source: 'x' }] as never });
    await service.jackOutSafe(id);
    await service.withTurn(id, nextTurn(id));
    expect(await hp(id)).toBeLessThan(40);
    await refused(service.meatAction(id, () => 1), NETRUN_ERRORS.MEAT_USED);
  });

  it('a fight that starts during a run starts Round 1 there: fresh budget, and pursuing ICE acts', async () => {
    const id = await dive([node('wisp')], []);
    await service.navigateToFloor(id, 1, seq());
    await service.takeMeatAction(id);
    encounters.start(id, '[EXAMPLE] V');
    await service.withTurn(id, () => encounters.rollInitiative(id, { playerRef: 6, playerTerms: [], playerArmorPenalty: 0 }, seq(5)), seq(2, 9, 4));
    const state = await run(id);
    expect(state).toMatchObject({ net_actions_remaining: 2, brain_damage: 4 }); // the Wisp hit before this Turn (#569)
    expect(state.turn_action).toBeUndefined();
  });

  it('out and back in on one Turn does not refill the NET Actions; the next Turn does', async () => {
    const id = await dive([]);
    fight(id);
    await service.jackOutSafe(id); // 2 left
    expect((await service.jackIn(id, 'net')).net_actions_remaining).toBe(1);
    await service.jackOutSafe(id); // 0 left
    await refused(service.jackIn(id, 'net'), NETRUN_ERRORS.NO_NET_ACTIONS);
    nextTurn(id)();
    await refused(service.jackIn(id, 'net'), NETRUN_ERRORS.NOT_YOUR_TURN);
    nextTurn(id)();
    expect((await service.jackIn(id, 'net')).net_actions_remaining).toBe(2);
  });

  it('#574: a Control Node operated this Turn stays used after jacking out and in again; the next Round frees it', async () => {
    const id = await dive([]);
    fight(id);
    await service.saveArchitecture(id, 'other', [{ level: '1', floor_type: 'empty', ice: [] }]);
    const file = path.join(dir, 'campaigns', id, 'world-state.json');
    const { level } = (await run(id)).floors[0];
    await updateJson<WorldState>(file, (s) => ({ ...s, netrun_state: { ...s.netrun_state!, turn_action: 'net' as const, nodes_used: [`net/${level}`] } }), {} as WorldState, dir);
    await service.jackOutUnsafe(id);
    expect((await service.jackIn(id, 'other')).floors[0].operated).toBeUndefined();
    await service.jackOutUnsafe(id); // a detour through another Architecture does not free it
    expect((await service.jackIn(id, 'net ')).floors[0].operated).toBe(true);
    nextTurn(id)();
    await service.withTurn(id, nextTurn(id));
    expect((await run(id)).floors[0].operated).toBeUndefined();
  });
});
