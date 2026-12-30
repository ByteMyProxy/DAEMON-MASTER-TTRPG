// #569: when an in-NET Black ICE effect starts, what it covers and what ends it (Core PDF p.207-208), and a cyberdeck
// fire that outlives the run. Invented [EXAMPLE] data.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { randomUUID } from 'crypto';
import fs from 'fs';
import path from 'path';
import { NetrunningService } from './NetrunningService.js';
import { freshDive, strikes, zapDown } from './__fixtures__/dive.js';
import { CampaignManager } from '../campaign/CampaignManager.js';
import { CombatService } from '../combat/CombatService.js';
import { EncounterService } from '../combat/EncounterService.js';
import { DatabaseService } from '../database/sqlite.js';
import { GameDataService } from '../GameDataService.js';
import type { LLMClient } from '../llm/LLMClient.js';
import { readJson, writeJsonAtomic } from '../../utils/json.js';
import { GRAPPLE_ERRORS } from '../../../shared/combat/grapple.js';
import { NETRUN_ERRORS } from '../../../shared/netrunning/rules.js';
import { DECK_ERRORS } from '../../../shared/netrunning/deck.js';
import { SYN_ICE, synIceNodeStats, writeSyntheticCore } from '../../../shared/data/__fixtures__/syntheticCatalog.js';
import type { RngFn } from '../../../shared/dice/index.js';
import type { ActiveProgram, ICENode, ICEType, NetrunState, NetStatusEffect } from '../../../shared/types/netrun.js';
import type { WorldState } from '../../../shared/types/session.js';

let dir: string;
let db: DatabaseService;
let campaigns: CampaignManager;
let encounters: EncounterService;
let combat: CombatService;
let service: NetrunningService;
const llm = { complete: vi.fn(), parseJSON: JSON.parse, getProvider: () => 'cli' as const } as unknown as LLMClient;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(process.env.DATA_DIR!, 'net-timing-'));
  db = new DatabaseService(path.join(dir, 'test.sqlite'));
  campaigns = new CampaignManager(db, dir);
  encounters = new EncounterService(db);
  writeSyntheticCore(path.join(dir, 'expansions'));
  const gds = new GameDataService(undefined, { expansionsDir: path.join(dir, 'expansions') });
  gds.init();
  combat = new CombatService(db, campaigns, gds, dir);
  service = new NetrunningService(db, campaigns, llm, gds, dir, combat, encounters);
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
const refused = (p: Promise<unknown>, message: string) => expect(p).rejects.toMatchObject({ statusCode: 409, message });
const types = (s: NetrunState) => s.status_effects.map((e) => e.type);
/** The runner's d10 beats every Black ICE; each d6 is 1. */
const safe = (): RngFn => { let i = 0; return (_min, max) => (max === 10 ? (i++ % 2 === 0 ? 9 : 2) : max === 6 ? 1 : 0); };
const d10s = (...values: number[]): RngFn => () => values.shift()!;
const FIRE: NetStatusEffect = { type: 'cyberdeck_fire', value: 2, source: 'ice-0-0' };

const SHEET = {
  name: '[EXAMPLE] V', role: 'Netrunner', role_ability_rank: 4,
  stats: { INT: 8, REF: 7, DEX: 6, TECH: 5, COOL: 7, WILL: 8, LUCK: 5, MOVE: 6, BODY: 5, EMP: 6 },
  hp: { current: 60, max: 60 }, armor: { head_sp: { current: 0, max: 0 }, body_sp: { current: 0, max: 0 } },
  death_save: 5, critical_injuries: [],
};
type Floor = [level: string, ...ice: ICENode[]];
async function dive(...floors: Floor[]): Promise<string> {
  const c = await campaigns.create({ name: '[EXAMPLE] Timing', tone: 'gritty' });
  await writeJsonAtomic(wsPath(c.id), {
    character: SHEET, npcs: [], locations: [], facts: [], reputation: { base: 0, faction_modifiers: {} }, corpo_heat: { level: 0, decay: 0.1, sources: [] },
  }, dir);
  await service.saveArchitecture(c.id, 'net', floors.map(([level, ...ice]) => ({ level, floor_type: ice.length ? 'black_ice' as const : 'empty' as const, ice })));
  await freshDive(service, dir, c.id, 'net');
  return c.id;
}
const START: Floor[] = [['1'], ['2'], ['3a'], ['3b'], ['4']];
/** On floor 3a of 1-2-3a/3b-4 with a Kraken that has just hit there: by an ambush, or at the top of a Round. */
async function held(by: 'ambush' | 'attack'): Promise<string> {
  const id = await dive(['1'], ['2'], ['3a', node('kraken')], ['3b'], ['4']);
  await service.navigateToFloor(id, 1);
  await service.navigateToFloor(id, 2, by === 'ambush' ? strikes(1) : safe());
  if (by === 'attack') await service.endTurn(id, strikes(1));
  expect(types(await run(id))).toEqual(['movement_locked']);
  return id;
}
/** A fight in which the character acts before one NPC, unless `last`. */
function fight(id: string, last = false): string {
  encounters.start(id, '[EXAMPLE] V');
  const npc = encounters.addNpc(id, { name: '[EXAMPLE] Ganger', stats: { REF: 6 }, hp_max: 20 });
  let i = 0;
  encounters.rollInitiative(id, { playerRef: 6, playerTerms: [], playerArmorPenalty: 0 }, () => ((i++ === 0) !== last ? 9 : 2));
  return npc.id;
}
const next = (id: string, rng?: RngFn) => service.withTurn(id, () => {
  const v = encounters.getActive(id)!;
  return encounters.nextTurn(id, { activeId: v.active_combatant_id, version: v.turn_version });
}, rng);

describe('Kraken: no deeper floor and no safe Jack Out until the end of the next Turn', () => {
  it.each(['ambush', 'attack'] as const)('after an %s: down, a side branch and the safe exit are refused and spend nothing', async (by) => {
    const id = await held(by);
    const before = await run(id);
    await refused(service.navigateToFloor(id, 4), NETRUN_ERRORS.LOCKED_DOWN);
    await refused(service.navigateToFloor(id, 3), NETRUN_ERRORS.LOCKED_DOWN);
    await refused(service.jackOutSafe(id), NETRUN_ERRORS.LOCKED_IN);
    expect(await run(id)).toEqual(before);
  });

  it('up works, and so does the unsafe exit', async () => {
    const up = await held('ambush');
    const s = await service.navigateToFloor(up, 1);
    expect(s).toMatchObject({ current_floor: 1 });
    expect(s.encounter_log).toContain('Moved up to floor 2');
    expect((await service.jackOutUnsafe(await held('ambush'), strikes(1))).active).toBe(false);
  });

  it('an ambush in Turn 1 holds through Turn 2; an attack at the top of Turn 2 holds through Turn 2', async () => {
    const ambushed = await held('ambush');
    expect((await service.endTurn(ambushed, safe())).turn_number).toBe(2);
    await refused(service.navigateToFloor(ambushed, 4), NETRUN_ERRORS.LOCKED_DOWN);
    const attacked = await held('attack');
    expect((await run(attacked)).turn_number).toBe(2);
    for (const id of [ambushed, attacked]) {
      const s = await service.endTurn(id, safe());
      expect(s).toMatchObject({ turn_number: 3, status_effects: [] });
      expect((await service.navigateToFloor(id, 4, safe())).encounter_log).toContain('Moved down to floor 4');
      expect((await service.jackOutSafe(id)).active).toBe(false);
    }
  });

  it('a Derez of the Kraken does not lift it', async () => {
    const id = await held('ambush');
    expect(types(await zapDown(service, dir, id))).toEqual(['movement_locked']);
    await refused(service.jackOutSafe(id), NETRUN_ERRORS.LOCKED_IN);
  });
});

describe('Wisp: one NET Action less in the next Turn, at least 2', () => {
  it('hit at the top of a Round: that Turn already, and only that one', async () => {
    const id = await dive(['1', node('wisp')]);
    expect(await service.endTurn(id, strikes(1))).toMatchObject({ turn_number: 2, net_actions_remaining: 2 });
    expect(await service.endTurn(id, safe())).toMatchObject({ turn_number: 3, net_actions_remaining: 3, status_effects: [] });
  });

  it('ambushed in the own Turn: this Turn keeps its NET Actions, the next one pays', async () => {
    const id = await dive(['1'], ['2', node('wisp')]);
    expect(await service.navigateToFloor(id, 1, strikes(1))).toMatchObject({ net_actions_remaining: 3 });
    expect(await service.endTurn(id, safe())).toMatchObject({ net_actions_remaining: 2 });
    expect(await service.endTurn(id, safe())).toMatchObject({ net_actions_remaining: 3 });
  });

  it('two Wisps take two, but never below 2', async () => {
    const id = await dive(['1', node('wisp'), node('wisp')]);
    await setRun(id, { net_actions_per_turn: 5 });
    expect(await service.endTurn(id, strikes(1))).toMatchObject({ net_actions_remaining: 3 });
    await setRun(id, { net_actions_per_turn: 3 });
    expect(await service.endTurn(id, strikes(1))).toMatchObject({ net_actions_remaining: 2 });
  });

  it('a Derez of the Wisp does not give the NET Action back', async () => {
    const id = await dive(['1'], ['2', node('wisp')]);
    await service.navigateToFloor(id, 1, strikes(1));
    await zapDown(service, dir, id);
    expect(await service.endTurn(id)).toMatchObject({ net_actions_remaining: 2 });
  });

  it('with the character last in the queue the penalty is there when their Turn comes', async () => {
    const id = await dive(['1', node('wisp')]);
    fight(id, true);
    await next(id); // the NPC's Turn ends, the character's begins
    await next(id, strikes(1)); // Round 2: the Wisp hits first
    expect(await run(id)).toMatchObject({ net_actions_remaining: 2 });
    await next(id);
    expect(await run(id)).toMatchObject({ net_actions_remaining: 2 });
  });
});

describe('Raven and Skunk', () => {
  const defender = (id: string, status: ActiveProgram['status']): ActiveProgram =>
    ({ id, name: '[EXAMPLE] Wall', type: 'defender', active: true, status, rez: { current: 7, max: 7 } });

  it('Raven derezzes one running copy, never the other one of that name', async () => {
    const id = await dive(['1', node('raven')]);
    await setRun(id, { programs: [defender('p1', 'ready'), defender('p2', 'rezzed')] });
    const s = await service.endTurn(id, strikes(4));
    expect(s.programs.map((p) => [p.id, p.status, p.rez!.current])).toEqual([['p1', 'ready', 7], ['p2', 'derezzed', 0]]);
    expect(await hp(id)).toBe(56);
  });

  it('each Skunk takes 2 from a Slide until that Skunk is Derezzed', async () => {
    const id = await dive(['1', node('skunk'), node('skunk')], ['2']);
    await service.endTurn(id, strikes());
    expect((await service.slidePastICE(id, {}, d10s(2, 9))).playerTotal).toBe(4 + 2 - 4);
    await zapDown(service, dir, id, (await run(id)).floors[0].ice[0].id);
    await service.endTurn(id, safe());
    expect((await service.slidePastICE(id, {}, d10s(2, 9))).playerTotal).toBe(4 + 2 - 2);
  });
});

describe('a fire after the run (Core PDF p.207)', () => {
  /** Out of the NET with a burning cyberdeck. */
  async function burnt(over: Partial<NetrunState> = {}): Promise<string> {
    const id = await dive(...START);
    await setRun(id, { status_effects: [FIRE, { type: 'slide_penalty', value: 2, source: 'ice-0-1' }], ...over });
    await service.jackOutUnsafe(id);
    return id;
  }
  const logCount = async (id: string) => (await service.loadArchitectureFile(id, 'net'))!.dive_logs.length;

  it('in combat it burns at the end of each own Turn, and only then; the dive log is not written again', async () => {
    const id = await dive(...START);
    fight(id);
    await setRun(id, { status_effects: [FIRE] });
    await service.jackOutUnsafe(id);
    expect([await hp(id), await logCount(id)]).toEqual([60, 1]);
    await next(id);
    expect(await hp(id)).toBe(58);
    await next(id);
    expect(await hp(id)).toBe(58);
    await next(id);
    expect([await hp(id), await logCount(id)]).toEqual([56, 1]);
    expect((await run(id)).active).toBe(false);
    expect((await combat.getStatus(id)).on_fire).toBe(true);
  });

  it('alone in the fight each Next Turn is the end of a Turn', async () => {
    const id = await burnt();
    encounters.start(id, '[EXAMPLE] V');
    await service.withTurn(id, () => encounters.rollInitiative(id, { playerRef: 6, playerTerms: [], playerArmorPenalty: 0 }, () => 5));
    expect(await hp(id)).toBe(60); // rolling Initiative ends no Turn
    await next(id);
    await next(id);
    expect(await hp(id)).toBe(56);
  });

  it('an Unconscious runner does not move either (#526)', async () => {
    const id = await dive(...START);
    fight(id);
    const me = encounters.getActive(id)!.combatants.find((c) => c.kind === 'player')!.id;
    const from = (await run(id)).current_floor;
    const to = from === 0 ? 1 : from - 1;
    encounters.setUnconscious(id, me, true);
    await refused(service.navigateToFloor(id, to), GRAPPLE_ERRORS.UNCONSCIOUS);
    expect((await run(id)).current_floor).toBe(from);
    encounters.setUnconscious(id, me, false);
    expect((await service.navigateToFloor(id, to)).current_floor).toBe(to);
  });

  it('in combat a Meat Action of the own Turn puts it out, once', async () => {
    const id = await burnt();
    fight(id);
    const me = encounters.getActive(id)!.combatants.find((c) => c.kind === 'player')!.id;
    encounters.setUnconscious(id, me, true);
    await refused(service.extinguishFire(id), GRAPPLE_ERRORS.UNCONSCIOUS); // #526
    encounters.setUnconscious(id, me, false);
    const s = await service.extinguishFire(id);
    expect(types(s)).toEqual(['slide_penalty']);
    expect((await world(id)).meat_turn_key).toBeDefined();
    await refused(service.extinguishFire(id), NETRUN_ERRORS.NO_FIRE);
    await refused(service.jackIn(id, 'net'), NETRUN_ERRORS.MEAT_TAKEN);
    await next(id);
    expect(await hp(id)).toBe(60);
    expect((await combat.getStatus(id)).on_fire).toBe(false);
  });

  it('refused after NET Actions of that Turn, after another Meat Action and outside the own Turn; the next Turn works', async () => {
    const id = await dive(...START);
    fight(id);
    await setRun(id, { status_effects: [FIRE], turn_action: 'net', net_actions_remaining: 1 });
    await service.jackOutUnsafe(id);
    await refused(service.extinguishFire(id), NETRUN_ERRORS.NET_TAKEN);
    await next(id);
    await refused(service.extinguishFire(id), NETRUN_ERRORS.NOT_YOUR_TURN);
    await next(id);
    await service.meatAction(id, () => 1);
    await refused(service.extinguishFire(id), NETRUN_ERRORS.MEAT_USED);
    await next(id);
    await next(id);
    expect(types(await service.extinguishFire(id))).toEqual([]);
    expect(await hp(id)).toBe(56);
  });

  it('during a run a Meat Action already taken does not put it out as well', async () => {
    const id = await dive(...START);
    await setRun(id, { status_effects: [FIRE] });
    await service.takeMeatAction(id);
    await refused(service.extinguishFire(id), NETRUN_ERRORS.MEAT_USED);
  });

  it('out of combat: the Turn that went to NET Actions burns once first; an unused one does not', async () => {
    const used = await burnt({ turn_action: 'net' });
    expect((await service.extinguishFire(used)).encounter_log.slice(-2).map((l) => l.split(':')[0])).toEqual(['CYBERDECK FIRE', 'EXTINGUISH']);
    expect(await hp(used)).toBe(58);
    const unused = await burnt();
    await service.extinguishFire(unused);
    expect(await hp(unused)).toBe(60);
  });

  it('a Turn is burned for once: ended by a fight that starts later, by the fight it was left in, or when that fight is over', async () => {
    const before = await burnt({ turn_action: 'net' });
    fight(before);
    await next(before);
    await next(before);
    expect(await hp(before)).toBe(58);
    await service.extinguishFire(before);
    expect(await hp(before)).toBe(58);

    const again = await burnt({ turn_action: 'net' });
    fight(again);
    await next(again);
    encounters.end(again);
    expect((await service.jackIn(again, 'net', undefined, safe())).status_effects).toEqual([FIRE]);
    expect(await hp(again)).toBe(58);

    const cut = await dive(...START);
    fight(cut);
    await setRun(cut, { status_effects: [FIRE], turn_action: 'net' });
    await service.jackOutUnsafe(cut);
    encounters.end(cut);
    await service.extinguishFire(cut);
    expect(await hp(cut)).toBe(58);

    const late = await dive(...START);
    fight(late);
    await setRun(late, { status_effects: [FIRE], turn_action: 'net' });
    await next(late);
    await service.jackOutUnsafe(late); // on the other's Turn: the own one has burned already
    encounters.end(late);
    await service.extinguishFire(late);
    expect(await hp(late)).toBe(58);
  });

  it('its damage ends a stabilization, and the run says so (#535)', async () => {
    const id = await dive(...START);
    const ws = await world(id);
    await writeJsonAtomic(wsPath(id), { ...ws, character: { ...ws.character!, stabilized: true } }, dir);
    await setRun(id, { status_effects: [FIRE], turn_action: 'net' });
    const s = await service.endTurn(id, safe());
    expect(s.encounter_log).toContain('You are no longer stabilized');
    expect((await world(id)).character!.stabilized).toBeUndefined();
  });

  it('without goggles the exit is what lets the runner put it out', async () => {
    const id = await burnt({ blind_in_meatspace: true });
    expect(types(await service.extinguishFire(id))).toEqual(['slide_penalty']);
  });

  it('a new run starts burning, without the other effects, and a second Hellhound adds no second fire', async () => {
    const id = await burnt({ turn_action: 'net' });
    await service.saveArchitecture(id, 'dogs', [{ level: '1', floor_type: 'black_ice', ice: [node('hellhound')] }]);
    const s = await service.jackIn(id, 'dogs', undefined, strikes(1));
    expect(s.status_effects).toEqual([FIRE]);
    expect(await hp(id)).toBe(60 - 2 - 2); // the owed Turn, then 2d6
    expect([s.brain_damage_before, s.brain_damage]).toEqual([2, 4]);
    expect(s.encounter_log[0]).toContain('CYBERDECK FIRE');
    await service.endTurn(id, safe());
    expect(await hp(id)).toBe(54);
  });

  it('no rest and no hour while it burns', async () => {
    const id = await burnt();
    await refused(combat.rest(id), DECK_ERRORS.TIME_ON_FIRE);
    await refused(combat.passTime(id, 1), DECK_ERRORS.TIME_ON_FIRE);
    await service.extinguishFire(id);
    expect((await combat.passTime(id, 1)).hours).toBe(1);
  });

  it('nothing burning: refused; a run of another character neither burns nor blocks', async () => {
    const id = await dive(...START);
    await refused(service.extinguishFire(id), NETRUN_ERRORS.NO_FIRE);
    const other = await burnt();
    await setRun(other, { runner_id: randomUUID() });
    expect((await combat.getStatus(other)).on_fire).toBe(false);
    await refused(service.extinguishFire(other), NETRUN_ERRORS.NO_FIRE);
    fight(other);
    await next(other);
    expect(await hp(other)).toBe(60);
    encounters.end(other);
    expect((await combat.passTime(other, 1)).hours).toBe(1);
  });

  it('a state without a run or with an old one without effects is left alone', async () => {
    const id = await burnt();
    const ws = await world(id);
    const { status_effects: _gone, ...old } = ws.netrun_state!;
    await writeJsonAtomic(wsPath(id), { ...ws, netrun_state: old }, dir);
    const before = fs.readFileSync(wsPath(id), 'utf-8');
    fight(id);
    await next(id);
    expect(JSON.parse(fs.readFileSync(wsPath(id), 'utf-8'))).toEqual(JSON.parse(before));
  });
});

it('a full effect list never blocks a Turn: the fire, the lock and the NET Action penalty stay', async () => {
  const id = await dive(['1', node('hellhound'), node('kraken'), node('wisp')]);
  await setRun(id, { status_effects: Array.from({ length: 20 }, (_, i) => ({ type: 'slide_penalty' as const, value: 1, source: `old-${i}` })) });
  const s = await service.endTurn(id, strikes(1));
  expect(s.status_effects).toHaveLength(20);
  expect(types(s).slice(0, 3)).toEqual(['cyberdeck_fire', 'movement_locked', 'net_actions_penalty']);
});
