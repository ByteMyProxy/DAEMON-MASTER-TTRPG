// #581: Defenses on Control Nodes: who runs them, when they act, how they are switched and countered (Core PDF p.200, p.213-217,
// FAQ p.4). Every name, layout and stat here is invented [EXAMPLE] data.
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
import { readJson, writeJsonAtomic } from '../../utils/json.js';
import { DECK_ERRORS } from '../../../shared/netrunning/deck.js';
import { DEFENSE_ERRORS } from '../../../shared/netrunning/defenses.js';
import { NETRUN_ERRORS } from '../../../shared/netrunning/rules.js';
import { SYNTHETIC_CORE, writeSyntheticCore } from '../../../shared/data/__fixtures__/syntheticCatalog.js';
import type { RngFn } from '../../../shared/dice/index.js';
import type { NetrunState } from '../../../shared/types/netrun.js';
import type { WorldState } from '../../../shared/types/session.js';

const demonRow = (name: string, rating: number) => ({ name, type: 'demon', cost: 1000, availability: 'very_expensive', demon_stats: { rez: 12, interface: rating, net_actions: 2, combat_number: 11 } });
const GREMLIN = demonRow('[EXAMPLE] Gremlin', 5);

let dir: string;
let db: DatabaseService;
let encounters: EncounterService;
let gds: GameDataService;
let service: NetrunningService;
let id: string;
const wsPath = () => path.join(dir, 'campaigns', id, 'world-state.json'); // nosemgrep: javascript.lang.security.audit.path-traversal.path-join-resolve-traversal.path-join-resolve-traversal -- test fixture ids
const world = () => readJson<WorldState>(wsPath(), {} as WorldState, dir);
const run = async () => (await world()).netrun_state!;
const setRun = async (over: Partial<NetrunState>) => { const ws = await world(); await writeJsonAtomic(wsPath(), { ...ws, netrun_state: { ...ws.netrun_state!, ...over } }, dir); };
const refused = (p: Promise<unknown>, message: string, statusCode = 409) => expect(p).rejects.toMatchObject({ statusCode, message });
const seq = (...values: number[]): RngFn => () => { const v = values.shift(); if (v === undefined) throw new Error('rng exhausted'); return v; };
const lines = async (start: string) => (await run()).encounter_log.filter((l) => l.startsWith(start));
const said = (defense: string, over: object = {}, rng?: RngFn) => service.setDefense(id, { architecture: 'lab', defense, ...over }, rng);
const seen = async (name: string) => (await service.getDefenses(id)).find((d) => d.name === name)!;

/** Floor 2 runs a turret, a drone and a trap; the Demon sits on floor 3. */
const TURRET = { name: '[EXAMPLE] Turret', kind: 'emplaced', counter_dv: 13 };
const DRONE = { name: '[EXAMPLE] Drone', kind: 'active', counter_dv: 15 };
const TRAP = { name: '[EXAMPLE] Slippery Floor', kind: 'environmental' };
const node = (defenses: object[] = [TURRET, DRONE, TRAP], dv = 9) => ({ type: 'control_node', name: '[EXAMPLE] Door', dv, defenses });
const DEMON = { type: 'demon', name: GREMLIN.name };
const lab = (...floors: object[]) => service.importArchitecture(id, 'lab', [{ type: 'empty' }, ...floors]);

beforeEach(async () => {
  dir = fs.mkdtempSync(path.join(process.env.DATA_DIR!, 'net-defenses-'));
  db = new DatabaseService(path.join(dir, 'test.sqlite'));
  const campaigns = new CampaignManager(db, dir);
  encounters = new EncounterService(db);
  writeSyntheticCore(path.join(dir, 'expansions'), { programs: [...SYNTHETIC_CORE.programs, GREMLIN, demonRow('[EXAMPLE] Ogre', 9)] as never });
  gds = new GameDataService(undefined, { expansionsDir: path.join(dir, 'expansions') });
  gds.init();
  service = new NetrunningService(db, campaigns, { complete: vi.fn(), parseJSON: JSON.parse, getProvider: () => 'cli' } as unknown as LLMClient, gds, dir);
  id = (await campaigns.create({ name: '[EXAMPLE] Lab', tone: 'gritty' })).id;
  await writeJsonAtomic(wsPath(), {
    character: {
      name: '[EXAMPLE] V', role: 'Netrunner', role_ability_rank: 4,
      stats: { INT: 8, REF: 7, DEX: 6, TECH: 5, COOL: 7, WILL: 8, LUCK: 5, MOVE: 6, BODY: 5, EMP: 6 }, skills: [{ name: 'Electronics/Security Tech', level: 4, category: 'Technique' }],
      hp: { current: 40, max: 40 }, armor: { head_sp: { current: 0, max: 0 }, body_sp: { current: 0, max: 0 } }, death_save: 5, critical_injuries: [],
    },
    npcs: [], locations: [], facts: [], reputation: { base: 0, faction_modifiers: {} }, corpo_heat: { level: 0, decay: 0.1, sources: [] },
  }, dir);
});
afterEach(() => { vi.restoreAllMocks(); db.close(); fs.rmSync(dir, { recursive: true, force: true }); });

/** You 16, Guard 11 in Round 1; a row for the turret with HP and no REF. */
function fight() {
  const you = encounters.start(id, 'V').encounter.combatants[0].id;
  const guard = encounters.addNpc(id, { name: 'Guard', stats: { REF: 5 }, hp_max: 20 }).id;
  const turret = encounters.addNpc(id, { name: 'Turret row', hp_max: 25 }).id;
  return { you, guard, turret };
}
const roll = (rng = seq(8, 6)) => service.withTurn(id, () => encounters.rollInitiative(id, { playerRef: 8, playerTerms: [] }, rng), seq());
const order = () => { const v = encounters.getActive(id)!; return v.order.map((x) => v.combatants.find((c) => c.id === x)!.name); };
const active = () => { const v = encounters.getActive(id)!; return v.combatants.find((c) => c.id === v.active_combatant_id)?.name; };
const next = async (rng?: RngFn) => {
  await service.withTurn(id, () => { const v = encounters.getActive(id)!; return encounters.nextTurn(id, { activeId: v.active_combatant_id, version: v.turn_version }); }, rng);
  return active();
};

describe('written on a Control Node', () => {
  it('each gets an id, and what else the node runs stays a control', async () => {
    await lab(node());
    const floor = (await service.loadArchitecture(id, 'lab'))![1];
    expect(floor.defenses).toEqual([{ id: 'def-1-0', ...TURRET }, { id: 'def-1-1', ...DRONE }, { id: 'def-1-2', ...TRAP }]);
    expect(floor.controls).toEqual(['[EXAMPLE] Door']);
  });

  it('anything else is refused before it is written', async () => {
    for (const bad of [[], 'x', [{ name: 'x' }], [{ name: '', kind: 'active' }], [{ name: 'x', kind: 'turret' }], [{ name: 'x', kind: 'active', counter_dv: 31 }], Array(6).fill(TURRET)]) {
      await expect(lab({ type: 'control_node', defenses: bad })).rejects.toMatchObject({ statusCode: 400 });
    }
    await expect(lab({ type: 'file', name: 'x', defenses: [TURRET] })).rejects.toMatchObject({ statusCode: 400 });
    expect(await service.loadArchitecture(id, 'lab')).toBeNull();
  });
});

describe('a Demon and its Control Nodes', () => {
  it('holds from the jack-in on each one it can take; wresting it means beating its check', async () => {
    await lab(node(), DEMON);
    await freshDive(service, dir, id, 'lab');
    expect((await run()).floors[1].control).toEqual({ by: GREMLIN.name, check: 14, demon: 'demon-2' }); // Interface 5 + 9
    await setRun({ current_floor: 1 });
    expect((await service.useAbility(id, 'control', seq(9))).success).toBe(false); // 4 + 9 = 13
    await setRun({ net_actions_remaining: 3 });
    expect((await service.useAbility(id, 'control', seq(10, 3))).success).toBe(true);
    expect((await run()).floors[1].control).toEqual({ by: 'runner', check: 17 });
  });

  it('a Demon called like the word for the character does not hand its nodes over', async () => {
    writeSyntheticCore(path.join(dir, 'expansions'), { programs: [...SYNTHETIC_CORE.programs, demonRow('runner', 5)] as never });
    gds.reloadGameData();
    await lab(node(), { type: 'demon', name: 'runner' });
    await freshDive(service, dir, id, 'lab');
    expect((await run()).floors[1].control).toMatchObject({ by: 'Demon', demon: 'demon-2' });
  });

  it('its check is at least what the node takes, and one out of its league stays free', async () => {
    await lab(node([TURRET], 9), node([DRONE], 15), DEMON);
    await service.jackIn(id, 'lab', undefined, seq(2));
    const { floors } = await run();
    expect(floors[1].control).toMatchObject({ check: 10 });
    expect(floors[2].control).toBeUndefined();
  });

  it('lets go when it is Derezzed', async () => {
    await lab(node(), DEMON);
    await freshDive(service, dir, id, 'lab');
    await said(TURRET.name, { triggered: true });
    expect((await seen(TURRET.name)).controller).toBe('demon');
    await setRun({ floors: (await run()).floors.map((f) => (f.demon ? { ...f, demon: { ...f.demon, rez: { current: 1, max: 12 } } } : f)) });
    await service.attackICE(id, 'zap', 'demon-2', seq(9, 2, 3));
    expect((await run()).floors[1].control).toBeUndefined();
    expect((await seen(TURRET.name)).controller).toBe('nobody');
  });

  it('spends its NET Actions on what was triggered before it Zaps', async () => {
    await lab(node(), DEMON);
    await freshDive(service, dir, id, 'lab');
    await service.endTurn(id, seq(9, 2, 9, 2));
    expect((await lines('DEMON ZAP')).length).toBe(2);
    await said(TURRET.name, { triggered: true });
    await service.endTurn(id, seq(9, 2));
    expect(await lines('DEMON CONTROL')).toEqual([`DEMON CONTROL: ${GREMLIN.name} uses ${TURRET.name} on floor 2, Combat Number 11`]);
    expect((await lines('DEMON ZAP')).length).toBe(3);
    await said(TURRET.name, { triggered: false });
    await service.endTurn(id, seq(9, 2, 9, 2));
    expect((await lines('DEMON CONTROL')).length).toBe(1);
  });

  it('takes the node back from the runner first, and a try that fails costs its NET Action', async () => {
    await lab(node(), DEMON);
    await freshDive(service, dir, id, 'lab');
    await setRun({ floors: (await run()).floors.map((f) => (f.level === '2' ? { ...f, control: { by: 'runner', check: 12 } } : f)) });
    await service.endTurn(id, seq(9, 2, 9, 2)); // nothing triggered: the runner keeps it
    await said(TURRET.name, { triggered: true });
    await service.endTurn(id, seq(7, 9, 2)); // 5 + 7 = 12, a tie resists, then one Zap
    expect((await run()).floors[1].control!.by).toBe('runner');
    await service.endTurn(id, seq(8));
    expect((await run()).floors[1].control).toEqual({ by: GREMLIN.name, check: 13, demon: 'demon-2' });
    expect((await lines('DEMON CONTROL')).slice(-2)).toEqual([
      `DEMON CONTROL: ${GREMLIN.name} 13 on floor 2 — TAKEN`, `DEMON CONTROL: ${GREMLIN.name} uses ${TURRET.name} on floor 2, Combat Number 11`,
    ]);
  });

  it('switches one on again, holds a trap for nothing, and uses each node once per Turn', async () => {
    await lab(node(), DEMON);
    await freshDive(service, dir, id, 'lab');
    await said(TURRET.name, { triggered: true, off: true });
    await said(TRAP.name, { triggered: true });
    await service.endTurn(id, seq(9, 2));
    expect(await lines('DEMON CONTROL')).toEqual([
      `DEMON CONTROL: ${GREMLIN.name} holds ${TRAP.name} on floor 2: it acts by itself`, `DEMON CONTROL: ${GREMLIN.name} switches ${TURRET.name} on again on floor 2`,
    ]);
    expect((await seen(TURRET.name)).off).toBeUndefined();
    await said(DRONE.name, { triggered: true });
    await service.endTurn(id, seq(9, 2)); // two Defenses, one node: one use, one Zap
    expect((await lines('DEMON CONTROL')).filter((l) => l.includes('uses')).length).toBe(1);
  });

  it('one that waits for the runner answers a trigger, and does nothing else', async () => {
    await lab(node(), { type: 'empty' }, { ...DEMON, demon_waits_for: '4' });
    await freshDive(service, dir, id, 'lab');
    await service.endTurn(id, seq());
    await said(TURRET.name, { triggered: true });
    await service.endTurn(id, seq());
    expect((await lines('DEMON CONTROL')).length).toBe(1);
    expect(await lines('DEMON ZAP')).toEqual([]);
  });
});

describe('the runner at the Control Node', () => {
  const held = async () => {
    await lab(node());
    await freshDive(service, dir, id, 'lab');
    await setRun({ floors: (await run()).floors.map((f) => (f.level === '2' ? { ...f, control: { by: 'runner', check: 12 } } : f)) });
  };
  it('switches and uses a Defense, one activation per Turn', async () => {
    await held();
    await service.operateNode(id, '2', 'def-1-0', 'off');
    expect((await lines('CONTROL')).at(-1)).toBe(`CONTROL: You switch ${TURRET.name} off on floor 2`);
    expect(await seen(TURRET.name)).toMatchObject({ off: true, controller: 'runner' });
    await refused(service.operateNode(id, '2', DRONE.name, 'use'), NETRUN_ERRORS.NODE_USED);
    await service.endTurn(id);
    await refused(service.operateNode(id, '2', TURRET.name, 'use'), DEFENSE_ERRORS.OFF);
    await refused(service.operateNode(id, '2', TRAP.name, 'use'), DEFENSE_ERRORS.TRAP);
    await expect(service.operateNode(id, '2', TURRET.name)).rejects.toMatchObject({ statusCode: 400 });
    await expect(service.operateNode(id, '2', '[EXAMPLE] Door', 'off')).rejects.toMatchObject({ statusCode: 400 });
    expect((await run()).net_actions_remaining).toBe(3);
    await service.operateNode(id, '2', DRONE.name, 'use');
    expect((await lines('CONTROL')).at(-1)).toBe(`CONTROL: You use ${DRONE.name} with your own Skills on floor 2`);
  });

  it('what was switched off stays off after the Jack Out; the node is the building\'s again', async () => {
    await held();
    await service.operateNode(id, '2', TURRET.name, 'off');
    await service.jackOutUnsafe(id);
    expect(await seen(TURRET.name)).toMatchObject({ off: true, controller: 'nobody' });
    await service.jackIn(id, 'lab', undefined, seq());
    expect((await run()).floors[1].control).toBeUndefined();
    expect((await seen(TURRET.name)).off).toBe(true);
  });
});

describe('the GM', () => {
  it('names a Defense by id or name; the DV stays with the GM', async () => {
    await lab(node([TURRET, TURRET]), DEMON);
    await refused(said(TURRET.name), DEFENSE_ERRORS.NAMES);
    await refused(said('[EXAMPLE] Nothing'), 'Defense not found', 404);
    const { defenses } = await said('def-1-1', { triggered: true });
    expect(defenses).toEqual([{ architecture: 'lab', id: 'def-1-1', level: '2', name: TURRET.name, kind: 'emplaced', triggered: true, controller: 'demon', can_counter: false }]);
    expect(JSON.stringify(defenses)).not.toContain('counter_dv');
    expect((await service.getDefenses(id, true))[0]).toMatchObject({ counter_dv: 13, run_by: GREMLIN.name });
    expect((await service.listArchitecturesWithMeta(id))[0].defenses).toEqual([0, 1].map((n) => ({ id: `def-1-${n}`, level: '2', name: TURRET.name, kind: 'emplaced' })));
  });

  it('Defenses of floors built anew or deleted are gone', async () => {
    await lab(node());
    await said(TURRET.name);
    await lab(node());
    expect(await service.getDefenses(id)).toEqual([]);
    await said(TURRET.name);
    await service.deleteArchitecture(id, 'lab');
    expect(await service.getDefenses(id)).toEqual([]);
  });

  it('a 41st in play takes the place of one nothing happened to, else it is refused', async () => {
    await lab(node());
    await said(TURRET.name);
    const ws = await world();
    await writeJsonAtomic(wsPath(), { ...ws, defenses: Array.from({ length: 40 }, (_, i) => ({ ...ws.defenses![0], architecture: `a${i}`, ...(i === 7 ? {} : { off: true as const }) })) }, dir);
    await said(TURRET.name, { off: true });
    expect((await world()).defenses!.map((d) => d.architecture)).toEqual([...Array.from({ length: 40 }, (_, i) => `a${i}`).filter((a) => a !== 'a7'), 'lab']);
    await refused(said(DRONE.name), DEFENSE_ERRORS.FULL);
  });
});

describe('countering', () => {
  it('beats the DV with TECH + Electronics/Security Tech; then an Agent runs it, a Meat Action each time', async () => {
    await lab(node());
    await refused(service.defenseAction(id, 'lab', 'def-1-0', 'counter'), DEFENSE_ERRORS.NOT_IN_PLAY);
    await said(TURRET.name, { triggered: true });
    await refused(service.defenseAction(id, 'lab', 'def-1-0', 'off'), DEFENSE_ERRORS.NOT_COUNTERED);
    expect((await service.defenseAction(id, 'lab', 'def-1-0', 'counter', seq(4))).countered).toBe(false); // 5 + 4 + 4 = 13: a tie fails
    const done = await service.defenseAction(id, 'lab', 'def-1-0', 'counter', seq(5));
    expect(done.countered).toBe(true);
    expect(done.defenses[0]).toMatchObject({ countered: true, controller: 'agent' });
    expect(done.defenses[0].triggered).toBeUndefined();
    await refused(service.defenseAction(id, 'lab', 'def-1-0', 'counter'), DEFENSE_ERRORS.COUNTERED);
    await service.defenseAction(id, 'lab', 'def-1-0', 'off');
    expect((await seen(TURRET.name)).off).toBe(true);
    await refused(service.defenseAction(id, 'lab', 'def-1-0', 'use'), DEFENSE_ERRORS.OFF);
    await freshDive(service, dir, id, 'lab');
    await service.defenseAction(id, 'lab', 'def-1-0', 'on');
    expect(await run()).toMatchObject({ turn_action: 'meat', net_actions_remaining: 0 });
    await refused(service.defenseAction(id, 'lab', 'def-1-0', 'use'), NETRUN_ERRORS.MEAT_USED);
  });

  it('is refused while somebody controls it, without a DV, in a run and in a fight', async () => {
    await lab(node(), DEMON);
    await said(TURRET.name);
    await refused(service.defenseAction(id, 'lab', 'def-1-0', 'counter'), DEFENSE_ERRORS.HELD);
    await lab(node());
    await said(TRAP.name);
    await refused(service.defenseAction(id, 'lab', 'def-1-2', 'counter'), DEFENSE_ERRORS.NO_DV);
    await said(TURRET.name);
    fight();
    await refused(service.defenseAction(id, 'lab', 'def-1-0', 'counter', seq(5)), DECK_ERRORS.TIME_IN_COMBAT);
    encounters.end(id);
    await freshDive(service, dir, id, 'lab');
    await refused(service.defenseAction(id, 'lab', 'def-1-0', 'counter', seq(5)), DECK_ERRORS.TIME_IN_RUN);
    expect((await seen(TURRET.name)).countered).toBeUndefined();
  });

  it('a Virus that puts the Demon to sleep opens the way, and removing it closes it again', async () => {
    await lab(node(), DEMON);
    await said(TURRET.name);
    await freshDive(service, dir, id, 'lab');
    await setRun({ current_floor: 2, virus: { changes: [{ text: '[EXAMPLE] The Demon sleeps', off: ['3'] }], dv: 5, cost: 1, spent: 0 } });
    await service.workOnVirus(id, undefined, seq(9));
    expect((await run()).floors[1].control).toBeUndefined();
    await service.jackOutUnsafe(id);
    expect(await seen(TURRET.name)).toMatchObject({ controller: 'nobody', can_counter: true });
    await service.removeVirus(id, (await service.loadArchitectureFile(id, 'lab'))!.viruses![0].id, 'lab');
    expect((await seen(TURRET.name)).controller).toBe('demon');
  });
});

describe('in the combat tracker (FAQ p.4)', () => {
  it('nobody runs it: it comes in after whoever has the Turn when its trigger goes off, and stays there', async () => {
    await lab(node());
    fight();
    await said(TURRET.name, { combatant: 'Turret row' });
    await roll();
    expect(order()).toEqual(['V', 'Guard']);
    expect(await next()).toBe('Guard');
    await said(TURRET.name, { triggered: true });
    expect(order()).toEqual(['V', 'Guard', 'Turret row']);
    expect([await next(), await next(), await next()]).toEqual(['Turret row', 'V', 'Guard']);
    await said(TURRET.name, { triggered: false });
    expect(order()).toEqual(['V', 'Guard']);
  });

  it('a trigger that starts the fight puts it on top', async () => {
    await lab(node());
    fight();
    await said(TURRET.name, { combatant: 'Turret row', triggered: true });
    await roll();
    expect([order()[0], active()]).toEqual(['Turret row', 'Turret row']);
  });

  it('a Demon runs it: on top outside a run, in the Demon\'s own Turn during one; the runner\'s has no Turn', async () => {
    await lab(node(), DEMON);
    fight();
    await said(TURRET.name, { combatant: 'Turret row', triggered: true });
    await roll();
    expect(await next(seq())).toBe('V');
    await service.jackIn(id, 'lab', undefined, seq(5));
    expect(order()).toEqual(['V', 'Guard']);
    await setRun({ floors: (await run()).floors.map((f) => (f.level === '2' ? { ...f, control: { by: 'runner', check: 12 } } : f)) });
    await said(TURRET.name);
    expect(order()).toEqual(['V', 'Guard']);
    await service.jackOutUnsafe(id);
    expect(order()).toEqual(['Turret row', 'V', 'Guard']);
  });

  it('its Turn during a run is said in the log', async () => {
    await lab(node());
    fight();
    await said(TURRET.name, { combatant: 'Turret row' });
    await roll();
    await freshDive(service, dir, id, 'lab');
    await said(TURRET.name, { triggered: true });
    expect(await next()).toBe('Turret row');
    expect(await lines('DEFENSE')).toEqual([`DEFENSE: ${TURRET.name} is triggered`, `DEFENSE: ${TURRET.name} acts`]);
  });

  it('losing its Turn while it has it passes the Turn on, a new Round of the run included', async () => {
    await lab(node());
    fight();
    await said(TURRET.name, { combatant: 'Turret row' });
    await roll();
    await freshDive(service, dir, id, 'lab');
    await next();
    await said(TURRET.name, { triggered: true });
    expect(await next()).toBe('Turret row');
    await said(TURRET.name, { off: true });
    expect([active(), encounters.getActive(id)!.round, (await run()).turn_number]).toEqual(['V', 2, 2]);
  });

  it('is destroyed at 0 HP or defeated, whole again when its row is, and free of it when the fight is over', async () => {
    await lab(node(), DEMON);
    const { turret } = fight();
    await said(TURRET.name, { combatant: 'Turret row', triggered: true });
    await roll();
    await service.withTurn(id, () => encounters.patch(id, turret, { hp_current: 0 }));
    expect((await seen(TURRET.name)).destroyed).toBe(true);
    expect(order()).toEqual(['V', 'Guard']);
    await refused(said(TURRET.name, { triggered: true }), DEFENSE_ERRORS.DESTROYED);
    await service.withTurn(id, () => encounters.patch(id, turret, { hp_current: 5 }));
    expect((await seen(TURRET.name)).destroyed).toBeUndefined();
    await service.withTurn(id, () => encounters.patch(id, turret, { defeated: true }));
    encounters.end(id);
    expect(await seen(TURRET.name)).toMatchObject({ destroyed: true });
    expect((await seen(TURRET.name)).combatant_id).toBeUndefined();
    await said(DRONE.name);
    expect((await world()).defenses![0]).toMatchObject({ destroyed: true });
    expect((await world()).defenses![0].combatant).toBeUndefined();
  });

  it('stays destroyed when its row is taken out right after the hit', async () => {
    await lab(node());
    const { turret } = fight();
    await said(TURRET.name, { combatant: turret, triggered: true });
    encounters.patch(id, turret, { hp_current: 0 }); // as an Attack does: no Turn moves
    await service.withTurn(id, () => encounters.remove(id, turret));
    expect(await seen(TURRET.name)).toMatchObject({ destroyed: true });
  });

  it('a row taken out of the tracker ends its trigger, and one no Defense has any more is an ordinary combatant', async () => {
    await lab(node());
    const { turret, guard } = fight();
    await said(TURRET.name, { combatant: turret, triggered: true });
    await said(TURRET.name, { combatant: guard });
    expect(encounters.getActive(id)!.combatants.map((c) => c.defense_spot)).toEqual([null, 'top', null]);
    await service.withTurn(id, () => encounters.remove(id, guard));
    expect((await seen(TURRET.name)).triggered).toBeUndefined();
  });

  it('is no player, no Netrunner and no other Defense; and its row is no Netrunner', async () => {
    await lab(node());
    const { you, turret } = fight();
    await refused(said(TURRET.name, { combatant: you }), DEFENSE_ERRORS.ROW);
    await refused(said(TURRET.name, { combatant: '[EXAMPLE] Nobody' }), 'Combatant not found', 404);
    await said(TURRET.name, { combatant: turret });
    await refused(said(DRONE.name, { combatant: turret }), DEFENSE_ERRORS.ROW);
    await freshDive(service, dir, id, 'lab');
    await refused(service.placeRunner(id, { name: 'Turret row', interface: 3 }), NETRUN_ERRORS.RUNNER_ROW);
    await service.placeRunner(id, { name: 'Guard', interface: 3 });
    await refused(said(DRONE.name, { combatant: 'Guard' }), DEFENSE_ERRORS.ROW);
  });
});
