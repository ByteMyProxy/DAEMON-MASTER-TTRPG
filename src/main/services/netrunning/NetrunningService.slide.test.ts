// #572: Slide moves the runner in the same write, Scanner is one Meat Action; both are rolled here (Core PDF p.200-201, p.206).
// Real SQLite and world state; invented [EXAMPLE] data.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import fs from 'fs';
import path from 'path';
import { NetrunningService } from './NetrunningService.js';
import { freshDive, seesItComing } from './__fixtures__/dive.js';
import { CampaignManager } from '../campaign/CampaignManager.js';
import { CombatService } from '../combat/CombatService.js';
import { EncounterService } from '../combat/EncounterService.js';
import { DatabaseService } from '../database/sqlite.js';
import { GameDataService } from '../GameDataService.js';
import type { LLMClient } from '../llm/LLMClient.js';
import { readJson, writeJsonAtomic } from '../../utils/json.js';
import { SYN_ICE, synIceNodeStats, writeSyntheticCore } from '../../../shared/data/__fixtures__/syntheticCatalog.js';
import { NETRUN_ERRORS, slideFloors } from '../../../shared/netrunning/rules.js';
import type { RngFn } from '../../../shared/dice/index.js';
import type { ICENode, ICEType, NetrunState, NetStatusEffect } from '../../../shared/types/netrun.js';
import type { WorldState } from '../../../shared/types/session.js';

const RANK = 4;
let dir: string;
let db: DatabaseService;
let campaigns: CampaignManager;
let encounters: EncounterService;
let service: NetrunningService;
const llm = { complete: vi.fn(), parseJSON: JSON.parse, getProvider: () => 'cli' as const } as unknown as LLMClient;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(process.env.DATA_DIR!, 'net-slide-'));
  db = new DatabaseService(path.join(dir, 'test.sqlite'));
  campaigns = new CampaignManager(db, dir);
  encounters = new EncounterService(db);
  writeSyntheticCore(path.join(dir, 'expansions'));
  const gds = new GameDataService(undefined, { expansionsDir: path.join(dir, 'expansions') });
  gds.init();
  service = new NetrunningService(db, campaigns, llm, gds, dir, new CombatService(db, campaigns, gds, dir), encounters);
});
afterEach(() => {
  db.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

const wsPath = (id: string) => path.join(dir, 'campaigns', id, 'world-state.json'); // nosemgrep: javascript.lang.security.audit.path-traversal.path-join-resolve-traversal.path-join-resolve-traversal -- test fixture ids
const world = (id: string) => readJson<WorldState>(wsPath(id), {} as WorldState, dir);
const run = async (id: string) => (await world(id)).netrun_state!;
const setWorld = async (id: string, over: Partial<WorldState>) => writeJsonAtomic(wsPath(id), { ...await world(id), ...over }, dir);
const setRun = async (id: string, over: Partial<NetrunState>) => setWorld(id, { netrun_state: { ...await run(id), ...over } });
const node = (type: ICEType): ICENode => ({ name: SYN_ICE[type].name, type, status: 'active', ...synIceNodeStats(type) });
const refused = (p: Promise<unknown>, message: string) => expect(p).rejects.toMatchObject({ statusCode: 409, message });
const seq = (...values: number[]): RngFn => () => {
  if (values.length === 0) throw new Error('rng exhausted');
  return values.shift()!;
};
const HELD: NetStatusEffect = { type: 'movement_locked', value: 1, source: 'ice-9-9', expires_turn: 9 };

const SHEET = {
  name: '[EXAMPLE] V', role: 'Netrunner', role_ability_rank: RANK,
  stats: { INT: 8, REF: 7, DEX: 6, TECH: 5, COOL: 7, WILL: 8, LUCK: 5, MOVE: 6, BODY: 5, EMP: 6 },
  hp: { current: 60, max: 60 }, armor: { head_sp: { current: 0, max: 0 }, body_sp: { current: 0, max: 0 } },
  death_save: 5, critical_injuries: [],
};
type Floor = [level: string, ...ice: ICENode[]];
async function campaign(...floors: Floor[]): Promise<string> {
  const { id } = await campaigns.create({ name: '[EXAMPLE] Slide', tone: 'gritty' });
  await writeJsonAtomic(wsPath(id), {
    character: SHEET, npcs: [], locations: [], facts: [], reputation: { base: 0, faction_modifiers: {} }, corpo_heat: { level: 0, decay: 0.1, sources: [] },
  }, dir);
  if (floors.length > 0) {
    await service.saveArchitecture(id, 'net', floors.map(([level, ...ice]) => ({ level, floor_type: ice.length ? 'black_ice' as const : 'empty' as const, ice })),
      { arch_meta: { node_name: '[EXAMPLE] Tower', location: '[EXAMPLE] roof' } } as never);
  }
  return id;
}
async function dive(...floors: Floor[]): Promise<string> {
  const id = await campaign(...floors);
  await freshDive(service, dir, id, 'net');
  return id;
}
/** A fight in which the character acts first. */
function fight(id: string): void {
  encounters.start(id, SHEET.name);
  encounters.addNpc(id, { name: '[EXAMPLE] Ganger', stats: { REF: 6 }, hp_max: 20 });
  let i = 0;
  encounters.rollInitiative(id, { playerRef: 6, playerTerms: [], playerArmorPenalty: 0 }, () => (i++ === 0 ? 9 : 2));
}
const passTurn = (id: string) => service.withTurn(id, () => {
  const v = encounters.getActive(id)!;
  return encounters.nextTurn(id, { activeId: v.active_combatant_id, version: v.turn_version });
});

describe('slideFloors', () => {
  const at = (levels: string[], current: number, over: Partial<NetrunState> = {}) => slideFloors({
    floors: levels.map((level) => ({ level, floor_type: 'empty', ice: [] })), current_floor: current, visited_floors: [current], status_effects: [], turn_number: 1, ...over,
  } as never);

  it('the floors next door, the way up first', () => {
    expect(at(['1', '2', '3'], 1)).toEqual([0, 2]);
    expect(at(['1', '2', '3'], 0)).toEqual([1]);
    expect(at(['1', '2', '3'], 2)).toEqual([1]);
    expect(at(['1'], 0)).toEqual([]);
    expect(at(['Lobby', 'Core'], 0)).toEqual([1]);
  });

  it('the default goes back the way the runner came, on a branch too', () => {
    const levels = ['1', '2', '3a', '3b', '4'];
    expect(at(levels, 1)).toEqual([0, 2, 3]);
    expect(at(levels, 4, { visited_floors: [0, 1, 3, 4] })).toEqual([3, 2]);
  });

  it('a Kraken leaves only the way up', () => {
    expect(at(['1', '2', '3'], 1, { status_effects: [HELD] })).toEqual([0]);
    expect(at(['1', '2', '3'], 0, { status_effects: [HELD] })).toEqual([]);
  });
});

describe('Slide', () => {
  it('moves the runner; the ICE slid past waits where it was, another one on the floor follows', async () => {
    const id = await dive(['1', node('skunk'), node('wisp')], ['2']);
    const before = (await run(id)).encounter_log.length;
    const r = await service.slidePastICE(id, { iceId: 'ice-0-1' }, seq(9, 2));
    const wisp = SYN_ICE.wisp;
    expect(r).toMatchObject({ success: true, playerTotal: RANK + 9, iceRoll: wisp.stats.per + 2, roll: { total: RANK + 9, applied_modifiers: [] } });
    expect(r.netrun).toMatchObject({ current_floor: 1, net_actions_remaining: 2, visited_floors: [0, 1], pursuing_ice: [SYN_ICE.skunk.name] });
    expect(r.netrun.floors[0].ice.map((i) => [i.status, i.pursuing === true])).toEqual([['active', true], ['bypassed', false]]);
    expect(r.netrun.encounter_log.slice(before)).toEqual([
      `SLIDE: You ${RANK + 9} vs ${wisp.name} PER ${wisp.stats.per + 2} — ESCAPED to floor 2`,
      'Moved down to floor 2',
      `PURSUIT: ${SYN_ICE.skunk.name} follows you to floor 2`,
    ]);
  });

  it('a pursuer slid past waits on the floor the runner leaves, not on its own', async () => {
    const id = await dive(['1', node('wisp')], ['2'], ['3']);
    await service.navigateToFloor(id, 1);
    const { netrun } = await service.slidePastICE(id, { floor: 2 }, seq(9, 2));
    expect(netrun.current_floor).toBe(2);
    expect(netrun.floors.map((f) => f.ice.map((i) => i.status))).toEqual([[], ['bypassed'], []]);
    expect(netrun.pursuing_ice).toEqual([]);
  });

  it('what waits on the next floor ambushes the runner, in the same write', async () => {
    const id = await dive(['1', node('skunk')], ['2', node('wisp')]);
    const { netrun } = await service.slidePastICE(id, {}, seq(9, 2, 2, 9, 5));
    expect(netrun.encounter_log.join('\n')).toMatch(/ESCAPED to floor 2\nMoved down to floor 2\nAMBUSH: .* — IT STRIKES FIRST/);
    expect((await world(id)).character!.hp!.current).toBe(55);
  });

  it('a Giant there ends the run and the dive is logged', async () => {
    const id = await dive(['1', node('skunk')], ['2', node('giant')]);
    let d10 = 0;
    const { netrun } = await service.slidePastICE(id, {}, (_min, max) => (max === 10 ? [9, 2, 2, 9][d10++] : max === 6 ? 1 : 0));
    expect(netrun.active).toBe(false);
    expect((await service.loadArchitectureFile(id, 'net'))!.dive_logs).toMatchObject([{ outcome: 'unsafe' }]);
  });

  it('caught: nobody moves, the Action and the try are gone', async () => {
    const id = await dive(['1', node('skunk')], ['2']);
    const { success, netrun } = await service.slidePastICE(id, {}, seq(2, 9));
    expect(success).toBe(false);
    expect(netrun).toMatchObject({ current_floor: 0, net_actions_remaining: 2, slide_failed_this_turn: true });
    expect(netrun.floors[0].ice[0].status).toBe('active');
    expect(netrun.encounter_log.at(-1)).toContain('— CAUGHT');
  });

  it('one try per Turn also after a success, against another ICE; the next Turn has a new one', async () => {
    const id = await dive(['1', node('skunk'), node('wisp')], ['2']);
    await service.slidePastICE(id, {}, seq(9, 2));
    await refused(service.slidePastICE(id, {}, seq()), NETRUN_ERRORS.SLIDE_USED);
    await service.endTurn(id, seesItComing());
    expect((await service.slidePastICE(id, {}, seesItComing())).success).toBe(true); // back up, where the first one waits
  });

  it.each([
    ['a floor further away', { floor: 2 }, {}, NETRUN_ERRORS.SLIDE_FLOOR],
    ['the floor itself', { floor: 0 }, {}, NETRUN_ERRORS.SLIDE_FLOOR],
    ['no such floor', { floor: 99 }, {}, NETRUN_ERRORS.SLIDE_FLOOR],
    ['ICE out of reach', { iceId: 'ice-2-0' }, {}, NETRUN_ERRORS.NO_ICE],
    ['deeper while a Kraken holds the runner', { floor: 1 }, { status_effects: [HELD] }, NETRUN_ERRORS.LOCKED_DOWN],
    ['nowhere to go while a Kraken holds the runner', {}, { status_effects: [HELD] }, NETRUN_ERRORS.SLIDE_NOWHERE],
    ['after a Meat Action', {}, { turn_action: 'meat' as const }, NETRUN_ERRORS.MEAT_TAKEN],
  ])('%s: refused before any roll or cost', async (_name, options, over, message) => {
    const id = await dive(['1', node('skunk')], ['2'], ['3', node('wisp')]);
    await setRun(id, over);
    const before = await run(id);
    await refused(service.slidePastICE(id, options, seq()), message);
    expect(await run(id)).toEqual(before);
  });

  it('a Skunk\'s penalty and the wounds are named terms of the roll', async () => {
    const id = await dive(['1', node('skunk')], ['2']);
    await setRun(id, { status_effects: [{ type: 'slide_penalty', value: 2, source: 'ice-0-0' }] });
    await setWorld(id, { character: { ...SHEET, hp: { current: 10, max: 60 } } as never });
    const r = await service.slidePastICE(id, {}, seq(5, 9));
    expect(r.roll.applied_modifiers.map((t) => t.value)).toEqual([-2, -2]);
    expect(r.playerTotal).toBe(RANK + 5 - 4);
    expect(r.log).toContain('(Slide penalty -2)');
  });
});

it('a pursuer can be slid past on a floor that already holds ten Black ICE', async () => {
  const id = await dive(['1', node('hellhound')], ['2'], ['3']);
  const r = await run(id);
  const ten = Array.from({ length: 10 }, (_, i) => ({ ...node('raven'), id: `ice-1-${i}`, status: 'bypassed' as const }));
  await setRun(id, { current_floor: 1, floors: r.floors.map((f, i) => i === 1 ? { ...f, ice: ten } : i === 0 ? { ...f, ice: f.ice.map((n) => ({ ...n, status: 'active' as const, pursuing: true })) } : f) });
  expect((await service.slidePastICE(id, { iceId: 'ice-0-0', floor: 2 }, seq(9, 2))).success).toBe(true);
  expect((await run(id)).floors[1].ice).toHaveLength(11);
});

it('an Architecture with more than ten Black ICE on one floor cannot be entered', async () => {
  const id = await campaign(['1', ...Array.from({ length: 11 }, () => node('raven'))]);
  await expect(freshDive(service, dir, id, 'net')).rejects.toMatchObject({ statusCode: 400, message: 'A floor holds at most 10 Black ICE' });
});

describe('jacking out and in again on one Turn', () => {
  it('does not give a second Slide; the next Turn does', async () => {
    const id = await dive(['1', node('hellhound')], ['2']);
    fight(id);
    const w = await world(id);
    await setWorld(id, { character: { ...w.character!, role_ability_rank: 10 }, netrun_state: { ...w.netrun_state!, interface_rank: 10, net_actions_per_turn: 5, net_actions_remaining: 5, turn_key: undefined } });
    await passTurn(id); await passTurn(id);
    expect((await service.slidePastICE(id, {}, seq(2, 9, 9, 9))).success).toBe(false);
    await service.jackOutUnsafe(id, seesItComing());
    await service.jackIn(id, 'net');
    await setRun(id, { floors: (await run(id)).floors.map((f) => ({ ...f, ice: f.ice.map((n) => ({ ...n, status: 'active' as const })) })) });
    await refused(service.slidePastICE(id, {}, seq(9, 2)), NETRUN_ERRORS.SLIDE_USED);
    await passTurn(id); await passTurn(id);
    expect((await run(id)).slide_failed_this_turn).toBeFalsy();
  });
});

describe('Scanner', () => {
  it('outside a run: rank + 1d10, and what the GM has placed without its location; no run and no log appear', async () => {
    const id = await campaign(['1']);
    const r = await service.scan(id, seq(7));
    expect(r).toEqual({ rank: RANK, roll: expect.objectContaining({ total: RANK + 7, d10Roll: 7 }), architectures: [{ name: 'net', display: '[EXAMPLE] Tower' }] });
    expect(JSON.stringify(r)).not.toContain('roof');
    expect((await world(id)).netrun_state ?? null).toBeNull();
    expect((await service.scan(await campaign(), seq(7))).architectures).toEqual([]);
  });

  it('in a run it is the Turn\'s Meat Action, with a log line; not a second time, not after a NET Action, not blind', async () => {
    const id = await dive(['1']);
    const { netrun_state } = await service.scan(id, seq(7));
    expect(netrun_state).toMatchObject({ turn_action: 'meat', net_actions_remaining: 0 });
    expect(netrun_state!.encounter_log.at(-1)).toBe(`SCANNER: You ${RANK + 7} (Meat Action)`);
    await refused(service.scan(id, seq()), NETRUN_ERRORS.MEAT_USED);
    await setRun(id, { turn_action: 'net' });
    await refused(service.scan(id, seq()), NETRUN_ERRORS.NET_TAKEN);
    await setRun(id, { turn_action: undefined, blind_in_meatspace: true });
    await refused(service.scan(id, seq()), NETRUN_ERRORS.BLIND_MEAT);
  });

  it('in a fight outside the NET: once per Turn, on the character\'s own Turn, and then no jack-in', async () => {
    const id = await campaign(['1']);
    fight(id);
    const both = await Promise.allSettled([service.scan(id, seq(7)), service.scan(id, seq(7))]);
    expect(both.map((b) => b.status).sort()).toEqual(['fulfilled', 'rejected']); // either one may be first
    await refused(service.scan(id, seq()), NETRUN_ERRORS.MEAT_USED);
    await refused(service.jackIn(id, 'net'), NETRUN_ERRORS.MEAT_TAKEN);
    await passTurn(id);
    await refused(service.scan(id, seq()), NETRUN_ERRORS.NOT_YOUR_TURN);
    await passTurn(id);
    expect((await service.scan(id, seq(3))).roll.total).toBe(RANK + 3);
  });

  it('without Turns it can be repeated', async () => {
    const id = await campaign();
    await service.scan(id, seq(7));
    expect((await service.scan(id, seq(2))).roll.total).toBe(RANK + 2);
  });

  it('wounds count; nobody but a Netrunner scans', async () => {
    const id = await campaign();
    await setWorld(id, { character: { ...SHEET, hp: { current: 10, max: 60 } } as never });
    expect((await service.scan(id, seq(7))).roll).toMatchObject({ total: RANK + 7 - 2, modifier: -2 });
    await setWorld(id, { character: { ...SHEET, role: 'Solo' } as never });
    await refused(service.scan(id, seq()), NETRUN_ERRORS.NOT_NETRUNNER);
  });
});

it('the GM prompt: no roll request for a Slide or a Scanner check, and no move after a Slide', () => {
  const prompt = fs.readFileSync(path.join(process.cwd(), '.claude/agents/netrunning-narrator.md'), 'utf8');
  expect(prompt).not.toMatch(/"slide",\s*"player_roll"/);
  expect(prompt).not.toContain('SLIDE: Player');
  expect(prompt).toContain('"ability":"scanner"');
  expect(prompt).toContain('`SCANNER: You N (Meat Action)`');
});
