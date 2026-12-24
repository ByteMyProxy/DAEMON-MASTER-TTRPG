// #579: an enemy Netrunner in the same Architecture: a combatant with NET Actions and running programs (Core PDF p.187, p.198-199,
// p.202, p.204, p.369). Every name and number here is invented [EXAMPLE] data; only the phrases the app looks for are real.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import fs from 'fs';
import path from 'path';
import { randomUUID } from 'crypto';
import { NetrunningService } from './NetrunningService.js';
import { freshDive } from './__fixtures__/dive.js';
import { CampaignManager } from '../campaign/CampaignManager.js';
import { CombatService } from '../combat/CombatService.js';
import { EncounterService } from '../combat/EncounterService.js';
import { DatabaseService } from '../database/sqlite.js';
import { GameDataService } from '../GameDataService.js';
import type { LLMClient } from '../llm/LLMClient.js';
import { readJson, writeJsonAtomic } from '../../utils/json.js';
import { NETRUN_ERRORS } from '../../../shared/netrunning/rules.js';
import { SYNTHETIC_CORE, SYN_HARDWARE, SYN_ICE, synIceNodeStats, writeSyntheticCore } from '../../../shared/data/__fixtures__/syntheticCatalog.js';
import type { RngFn } from '../../../shared/dice/index.js';
import type { ActiveProgram, ICENode, NetFloor, NetrunState } from '../../../shared/types/netrun.js';
import type { WorldState } from '../../../shared/types/session.js';

const row = (name: string, type: string, cls: string, effect: string, stats: object) =>
  ({ name: `[EXAMPLE] ${name}`, type, class: cls, effect, cost: 100, availability: 'premium', slot_cost: 1, stats });
const PERSONNEL = 'Anti-Personnel Attacker';
const hits = (name: string, effect: string) => row(name, 'attacker', PERSONNEL, effect, { atk: 2, def: 0, rez: 0 });
const ROWS = {
  bite: hits('Bite', 'Does 1d6 damage direct to an invented brain. Lowers the amount of NET Actions they have on their next turn by 1.'),
  blaze: hits('Blaze', 'Does 2d6 damage direct to an invented brain. Their deck will catch fire and it takes 2 damage to their HP whenever they end their turn.'),
  wither: hits('Wither', 'INT, REF, and DEX are each lowered by 1d6 for the next hour.'),
  wipe: hits('Wipe', 'Destroys a single Non-Black ICE Program installed on their deck.'),
  glue: hits('Glue', 'They cannot progress deeper or leave safely for 1d6 Rounds.'),
  boot: hits('Boot', 'They are forcibly and unsafely Jacked Out.'),
  riddle: hits('Riddle', 'Tells them a riddle.'),
  saw: row('Saw', 'attacker', 'Anti-Program Attacker', 'Does 2d6 REZ to a Non-Black ICE Program, or 1d6 REZ to a Black ICE Program.', { atk: 1, def: 0, rez: 0 }),
  armor: row('Plate', 'defender', 'Defender', 'Lowers all brain damage you would take by 4.', { atk: 0, def: 0, rez: 5 }),
  flak: row('Chaff', 'defender', 'Defender', 'Reduces the ATK of all Non-Black ICE Attacker Programs run against you to 0.', { atk: 0, def: 0, rez: 6 }),
  shield: row('Mirror', 'defender', 'Defender', 'Stops the first successful Non-Black ICE Program Effect from dealing brain damage. Each copy can be used once per Netrun.', { atk: 0, def: 3, rez: 7 }),
};
const N = Object.fromEntries(Object.entries(ROWS).map(([k, r]) => [k, r.name])) as Record<keyof typeof ROWS, string>;
const VEX = '[EXAMPLE] Vex';

let dir: string;
let db: DatabaseService;
let campaigns: CampaignManager;
let encounters: EncounterService;
let gds: GameDataService;
let combat: CombatService;
let service: NetrunningService;
const llm = { complete: vi.fn(), parseJSON: JSON.parse, getProvider: () => 'cli' as const } as unknown as LLMClient;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(process.env.DATA_DIR!, 'net-enemy-'));
  db = new DatabaseService(path.join(dir, 'test.sqlite'));
  campaigns = new CampaignManager(db, dir);
  writeSyntheticCore(path.join(dir, 'expansions'), { programs: [...SYNTHETIC_CORE.programs, ...Object.values(SYN_HARDWARE), ...Object.values(ROWS)] as never });
  gds = new GameDataService(undefined, { expansionsDir: path.join(dir, 'expansions') });
  gds.init();
  combat = new CombatService(db, campaigns, gds, dir);
  encounters = new EncounterService(db);
  service = new NetrunningService(db, campaigns, llm, gds, dir, combat, encounters);
});
afterEach(() => {
  vi.restoreAllMocks();
  db.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

/** The dice in order; a d10 of 1 or 10 would take a second die. */
function seq(...values: number[]): RngFn & { left: () => number } {
  let i = 0;
  return Object.assign(() => {
    if (i >= values.length) throw new Error(`rng exhausted after ${values.length} rolls`);
    return values[i++];
  }, { left: () => values.length - i });
}

const wsPath = (id: string) => path.join(dir, 'campaigns', id, 'world-state.json'); // nosemgrep: javascript.lang.security.audit.path-traversal.path-join-resolve-traversal.path-join-resolve-traversal -- test fixture ids
const world = (id: string) => readJson<WorldState>(wsPath(id), {} as WorldState, dir);
const run = async (id: string) => (await world(id)).netrun_state!;
const setRun = async (id: string, over: Partial<NetrunState>) => {
  const ws = await world(id);
  await writeJsonAtomic(wsPath(id), { ...ws, netrun_state: { ...ws.netrun_state!, ...over } }, dir);
};
const refused = (p: Promise<unknown>, message: string) => expect(p).rejects.toMatchObject({ statusCode: 409, message });
const mine = (id: string, name: string, over: Partial<ActiveProgram> = {}): ActiveProgram => {
  const { type, stats } = gds.getProgramByName(name)!;
  return { id, name, type: type as ActiveProgram['type'], active: false, status: 'rezzed', ...(stats!.rez ? { rez: { current: stats!.rez, max: stats!.rez } } : {}), slots: 1, ...over };
};
const said = (s: NetrunState, prefix = 'NETRUNNER') => s.encounter_log.filter((l) => l.startsWith(prefix));
const hpOf = async (id: string) => (await world(id)).character!.hp.current;

const SHEET = {
  name: '[EXAMPLE] V', role: 'Netrunner', role_ability_rank: 4, // 3 NET Actions
  stats: { INT: 8, REF: 7, DEX: 6, TECH: 5, COOL: 7, WILL: 8, LUCK: 5, MOVE: 6, BODY: 5, EMP: 6 },
  hp: { current: 40, max: 40 }, armor: { head_sp: { current: 0, max: 0 }, body_sp: { current: 0, max: 0 } },
  death_save: 5, critical_injuries: [],
};
async function dive(programs: ActiveProgram[] = [], over: Partial<NetrunState> = {}, floors: Partial<NetFloor>[] = [{}, {}, {}]): Promise<string> {
  const { id } = await campaigns.create({ name: '[EXAMPLE] Rival', tone: 'gritty' });
  await writeJsonAtomic(wsPath(id), {
    character: SHEET, npcs: [], locations: [], facts: [], reputation: { base: 0, faction_modifiers: {} }, corpo_heat: { level: 0, decay: 0.1, sources: [] },
  }, dir);
  await service.saveArchitecture(id, 'net', floors.map((f, i) => ({ level: String(i), floor_type: 'empty' as const, ice: [], ...f })));
  await freshDive(service, dir, id, 'net');
  await setRun(id, { programs, ...over });
  return id;
}
/** An enemy of rank 1 (2 NET Actions) who is not in the tracker. */
const place = (id: string, programs: string[] = [], over: object = {}) => service.placeRunner(id, { name: VEX, interface: 1, hp: 30, programs, ...over });
const enemy = async (id: string, at = 0) => (await service.getNetrunStatus(id))!.netrunners![at];

/** A fight with rolled Initiative: the player against Vex, `first` acts first. Vex has Interface 1 as a skill. */
function fight(id: string, first: 'player' | 'vex', skills: Record<string, number> = { Interface: 1 }) {
  encounters.start(id, SHEET.name);
  const vex = encounters.addNpc(id, { name: VEX, stats: { REF: 7 }, skills, hp_max: 30 }).id;
  encounters.rollInitiative(id, { playerRef: 7, playerTerms: [], playerArmorPenalty: 0 }, seq(...(first === 'player' ? [9, 2] : [2, 9])));
  return vex;
}
const next = async (id: string, rng: RngFn) => {
  const view = encounters.getActive(id)!;
  return service.withTurn(id, () => encounters.nextTurn(id, { activeId: view.active_combatant_id, version: view.turn_version }), rng);
};

describe('the GM places an enemy Netrunner', () => {
  it('outside a fight: named, with rank, HP and programs from the catalog, met by the runner', async () => {
    const id = await dive();
    const s = await place(id, [N.bite, N.armor]);
    expect(s.netrunners).toEqual([expect.objectContaining({ id: 'runner-1', name: VEX, interface: 1, hp: { current: 30, max: 30 }, status: 'active', met: 1 })]);
    expect(s.netrunners![0].programs.map((p) => [p.name, p.type, p.status, p.rez?.max])).toEqual([[N.bite, 'attacker', 'ready', undefined], [N.armor, 'defender', 'ready', 5]]);
    expect(said(s)).toEqual([`NETRUNNER: ${VEX} is in the Architecture`]);
    expect((await run(id)).netrunners).toHaveLength(1);
  });

  it('needs a rank and HP, known programs that are no Black ICE, and a run', async () => {
    const id = await dive();
    await expect(place(id, [], { interface: undefined })).rejects.toMatchObject({ statusCode: 400 });
    await expect(place(id, [], { hp: undefined })).rejects.toMatchObject({ statusCode: 400 });
    await expect(place(id, [], { name: '\u200b' })).rejects.toMatchObject({ statusCode: 400 });
    await expect(place(id, ['[EXAMPLE] Unknown'])).rejects.toMatchObject({ statusCode: 404 });
    await refused(place(id, [SYN_ICE.killer.name]), NETRUN_ERRORS.RUNNER_PROGRAM);
    await refused(place(id, [N.riddle]), NETRUN_ERRORS.ATTACK_UNKNOWN); // a text the app cannot read
    expect((await run(id)).netrunners).toBeUndefined();
    await service.jackOutUnsafe(id);
    await expect(place(id)).rejects.toMatchObject({ statusCode: 400 });
  });

  it('once by name, at most three at a time; one who left frees the place', async () => {
    const id = await dive();
    await place(id);
    await refused(place(id, [], { name: VEX.toUpperCase() }), NETRUN_ERRORS.RUNNER_HERE);
    await place(id, [], { name: '[EXAMPLE] Two' });
    await place(id, [], { name: '[EXAMPLE] Three' });
    await refused(place(id, [], { name: '[EXAMPLE] Four' }), NETRUN_ERRORS.RUNNER_MANY);
    const s = await service.removeRunner(id, 'runner-1');
    expect(s.netrunners![0].status).toBe('out');
    await expect(service.removeRunner(id, 'runner-1')).rejects.toMatchObject({ statusCode: 404 });
    expect((await place(id)).netrunners!.at(-1)!.id).toBe('runner-4');
  });

  it('keeps ten at most, dropping those who are out', async () => {
    const id = await dive();
    let s = await place(id, [], { name: '[EXAMPLE] Stays' });
    for (let i = 0; i < 12; i++) {
      s = await place(id);
      if (i < 11) s = await service.removeRunner(id, s.netrunners!.at(-1)!.id);
    }
    expect(s.netrunners).toHaveLength(10);
    expect(s.netrunners!.map((r) => r.status === 'active' && r.name).filter(Boolean)).toEqual(['[EXAMPLE] Stays', VEX]);
  });

  it('in the tracker it is that combatant: their HP and Interface skill, found by name or id', async () => {
    const id = await dive();
    const vex = fight(id, 'player');
    const s = await service.placeRunner(id, { name: `  ${VEX.toLowerCase()} `, interface: 9 });
    expect(s.netrunners![0]).toMatchObject({ name: VEX, interface: 1, hp: { current: 30, max: 30 }, combatant: { id: vex } });
    await refused(service.placeRunner(id, { name: 'x', combatantId: vex }), NETRUN_ERRORS.RUNNER_HERE);
    await expect(service.placeRunner(id, { name: 'x', combatantId: randomUUID() })).rejects.toMatchObject({ statusCode: 404 });
  });

  it('not the player, not a defeated row, not one of two with that name', async () => {
    const id = await dive();
    const vex = fight(id, 'player');
    const player = encounters.getActive(id)!.combatants.find((c) => c.kind === 'player')!.id;
    await refused(service.placeRunner(id, { name: VEX, combatantId: player }), NETRUN_ERRORS.RUNNER_ROW);
    encounters.addNpc(id, { name: VEX, stats: { REF: 5 }, hp_max: 20 }, seq(5));
    await refused(service.placeRunner(id, { name: VEX, interface: 2 }), NETRUN_ERRORS.RUNNER_NAMES);
    encounters.patch(id, vex, { defeated: true });
    await refused(service.placeRunner(id, { name: VEX, combatantId: vex }), NETRUN_ERRORS.RUNNER_ROW);
    expect((await service.placeRunner(id, { name: VEX, interface: 2 })).netrunners![0].hp.max).toBe(20);
  });

  it('by name neither: a defeated combatant or the player never becomes a second person', async () => {
    const id = await dive();
    const vex = fight(id, 'player');
    encounters.patch(id, vex, { defeated: true });
    await refused(place(id), NETRUN_ERRORS.RUNNER_ROW);
    encounters.patch(id, encounters.addNpc(id, { name: 'Odd  <Name>', stats: { REF: 5 }, hp_max: 20 }, seq(5)).id, { defeated: true });
    await refused(place(id, [], { name: 'Odd  <Name>' }), NETRUN_ERRORS.RUNNER_ROW);
    await refused(place(id, [], { name: SHEET.name }), NETRUN_ERRORS.RUNNER_ROW);
    expect((await run(id)).netrunners).toBeUndefined();
  });

  it('one who was here before the fight is tied to their combatant by placing them again, and keeps their programs', async () => {
    const id = await dive();
    await place(id, [N.bite], { interface: 6 });
    const vex = fight(id, 'player', {});
    encounters.patch(id, vex, { hp_current: 11 });
    const s = await service.placeRunner(id, { name: VEX });
    expect(s.netrunners).toEqual([expect.objectContaining({ id: 'runner-1', interface: 6, hp: { current: 11, max: 30 }, combatant: expect.objectContaining({ id: vex }) })]);
    expect(s.netrunners![0].programs.map((p) => p.name)).toEqual([N.bite]);
    await refused(service.placeRunner(id, { name: VEX }), NETRUN_ERRORS.RUNNER_HERE);
    // Their own Turn now, and none at the top of the next Round
    await next(id, seq(9, 2, 9, 2, 9, 2, 9, 2));
    await next(id, seq());
    expect(said(await run(id), 'NETRUNNER ATTACK')).toHaveLength(1);
  });

  it('with Initiative rolled they need a place in the tracker first', async () => {
    const id = await dive();
    fight(id, 'player');
    await refused(place(id, [], { name: '[EXAMPLE] Stranger' }), NETRUN_ERRORS.RUNNER_TRACKER);
  });

  it('is gone when the runner jacks out', async () => {
    const id = await dive();
    await place(id);
    await service.jackOutUnsafe(id);
    expect((await freshDive(service, dir, id, 'net')).netrunners ?? []).toEqual([]);
  });
});

describe('their Turn', () => {
  it('spends every NET Action: a Defender, each Attacker once, then Zaps', async () => {
    const id = await dive();
    await place(id, [N.bite, N.armor], { interface: 4 }); // 3 NET Actions
    // The Bite: You 4+2, Vex 4+2+9, 1d6; the Zap: You 4+9, Vex 4+2
    const rng = seq(2, 9, 3, 9, 2);
    const s = await service.endTurn(id, rng);
    expect(said(s).slice(1)).toEqual([
      `NETRUNNER: ${VEX} runs ${N.armor}`,
      `NETRUNNER ATTACK: ${VEX} 15 (${N.bite}) vs You 6 — HIT: 3 brain damage | NET Actions reduced by 1 next turn`,
      `NETRUNNER ZAP: ${VEX} 6 vs You 13 — MISS`,
    ]);
    expect(rng.left()).toBe(0);
    expect(s.netrunners![0].programs.map((p) => p.status)).toEqual(['spent', 'rezzed']);
    expect([s.net_actions_remaining, s.brain_damage, await hpOf(id)]).toEqual([2, 3, 37]);
    // The Attacker is ready again next Round, the Defender keeps running; the penalty is over
    const s2 = await service.endTurn(id, seq(9, 2, 9, 2, 9, 2));
    expect(said(s2).slice(-3).map((l) => l.split(':')[0])).toEqual(['NETRUNNER ATTACK', 'NETRUNNER ZAP', 'NETRUNNER ZAP']);
    expect(s2.net_actions_remaining).toBe(3);
  });

  it('a tie goes to the defender', async () => {
    const id = await dive();
    await place(id, [], { interface: 3 });
    const s = await service.endTurn(id, seq(4, 5, 9, 2));
    expect(said(s)[1]).toBe(`NETRUNNER ZAP: ${VEX} 8 vs You 8 — MISS`);
  });

  it('in the tracker it is their own place in the queue, once per Round, and never at the top of the Round', async () => {
    const id = await dive();
    fight(id, 'player');
    await service.placeRunner(id, { name: VEX });
    const hers = await next(id, seq(9, 2, 9, 2));
    expect(encounters.getActive(id)!.combatants.find((c) => c.id === encounters.getActive(id)!.active_combatant_id)!.name).toBe(VEX);
    expect(said(await run(id))).toHaveLength(3);
    expect(hers).toBeDefined();
    await next(id, seq()); // Round 2: the player's Turn, no dice
    expect(said(await run(id))).toHaveLength(3);
    expect((await run(id)).turn_number).toBe(2);
  });

  it('acting first in Round 1 they can already cost the runner a NET Action of that Round', async () => {
    const id = await dive();
    const vex = fight(id, 'vex');
    await service.placeRunner(id, { name: VEX, programs: [N.bite] });
    await next(id, seq()); // the player's Turn
    const view = encounters.getActive(id)!;
    expect(view.active_combatant_id).not.toBe(vex);
    await next(id, seq(2, 9, 3, 9, 2)); // Round 2 begins with Vex: Bite hits, Zap misses
    expect(await run(id)).toMatchObject({ net_actions_remaining: 2, brain_damage: 3 });
    await next(id, seq());
    expect((await run(id)).net_actions_remaining).toBe(2); // still so on the runner's Turn
    await next(id, seq(9, 2, 9, 2));
    expect((await run(id)).net_actions_remaining).toBe(3);
  });

  it('acting after the runner, the penalty is for the next Round', async () => {
    const id = await dive();
    fight(id, 'player');
    await service.placeRunner(id, { name: VEX, programs: [N.bite] });
    await next(id, seq(2, 9, 3, 9, 2));
    await next(id, seq());
    expect((await run(id)).net_actions_remaining).toBe(2);
    await next(id, seq(9, 2, 9, 2));
    await next(id, seq());
    expect((await run(id)).net_actions_remaining).toBe(3);
  });

  it('a queue that comes back to them in the same Round gives no second Turn', async () => {
    const id = await dive();
    const vex = fight(id, 'player');
    await service.placeRunner(id, { name: VEX });
    await next(id, seq(9, 2, 9, 2));
    await setRun(id, {}); // the same Round, reached again
    await service.withTurn(id, () => encounters.patch(id, vex, { defeated: true }), seq());
    await service.withTurn(id, () => encounters.patch(id, vex, { defeated: false }), seq());
    expect(said(await run(id))).toHaveLength(3);
  });

  it('a defeated or deleted combatant is out: no Turn, no target; revived, they are back', async () => {
    const id = await dive();
    const vex = fight(id, 'player');
    await service.placeRunner(id, { name: VEX });
    await service.withTurn(id, () => encounters.patch(id, vex, { defeated: true }), seq());
    expect((await enemy(id)).status).toBe('out');
    await refused(service.attackICE(id, 'zap', undefined, seq()), NETRUN_ERRORS.NO_ICE);
    await next(id, seq()); // passes them, Round 2
    expect(said(await run(id))).toHaveLength(1);
    await service.withTurn(id, () => encounters.patch(id, vex, { defeated: false }), seq());
    expect((await enemy(id)).status).toBe('active');
    await service.withTurn(id, () => encounters.remove(id, vex), seq());
    expect(await enemy(id)).toMatchObject({ status: 'out' });
  });

  it('when the fight ends they go on with the HP they had, at the top of the Round', async () => {
    const id = await dive();
    const vex = fight(id, 'player');
    await service.placeRunner(id, { name: VEX });
    encounters.patch(id, vex, { hp_current: 12 });
    encounters.end(id);
    expect(await enemy(id)).toMatchObject({ hp: { current: 12, max: 30 }, status: 'active' });
    expect((await enemy(id)).combatant).toBeUndefined();
    const s = await service.endTurn(id, seq(9, 2, 9, 2));
    expect(said(s)).toHaveLength(3);
    // A new fight: they have no row in it, so they still act at the top of the Round
    fight(id, 'player', {});
    expect((await enemy(id)).combatant).toBeUndefined();
  });

  it('Mortally Wounded they act on at -4, with a reminder of the Death Save', async () => {
    const id = await dive();
    await place(id, [], { interface: 5, hp: 1 });
    const zap = await service.attackICE(id, 'zap', undefined, seq(9, 2, 6));
    expect(zap.log).toBe(`ZAP: You 13 vs ${VEX} Interface 7 — HIT — 1d6: 6 brain damage, 0 HP left — ${VEX} is Mortally Wounded`);
    expect(zap.ice_status).toBeUndefined();
    const s = await service.endTurn(id, seq(9, 2, 9, 2, 9, 2));
    expect(said(s)[1]).toContain('Death Save');
    expect(said(s)[2]).toBe(`NETRUNNER ZAP: ${VEX} 3 vs You 13 — MISS`);
  });
});

describe('what their Attackers do', () => {
  /** One Attack that hits (rank 1: Attack, then a Zap that misses); `dice` are the ones the effect takes. */
  const hitBy = async (name: string, dice: number[], programs: ActiveProgram[] = [], over: Partial<NetrunState> = {}, zap = true) => {
    const id = await dive(programs, over);
    await place(id, [name], { interface: 4 });
    const rng = seq(2, 9, ...dice, ...(zap ? [9, 2, 9, 2] : []));
    const s = await service.endTurn(id, rng);
    expect(rng.left()).toBe(0);
    return { id, s, line: said(s, 'NETRUNNER ATTACK')[0] };
  };

  it('brain damage and fire; insulation keeps the deck cold', async () => {
    const { s, line } = await hitBy(N.blaze, [2, 3]);
    expect(line).toContain('HIT: 5 brain damage | Cyberdeck on fire (2 HP/turn until extinguished)');
    expect(s.status_effects).toMatchObject([{ type: 'cyberdeck_fire', value: 2 }]);
    const cold = await hitBy(N.blaze, [2, 3], [], { hardware: [{ name: SYN_HARDWARE.insulated.name, slots: 1 }] as never });
    expect(cold.s.status_effects).toEqual([]);
    expect(cold.s.brain_damage).toBe(5);
  });

  it('lowered STATs stay on the character', async () => {
    const { id } = await hitBy(N.wither, [1, 2, 3]);
    expect((await world(id)).character!.timed_penalties).toEqual([
      { stat: 'INT', value: 1, source: 'net/runner-1/p1', label: N.wither }, { stat: 'REF', value: 2, source: 'net/runner-1/p1', label: N.wither },
      { stat: 'DEX', value: 3, source: 'net/runner-1/p1', label: N.wither },
    ]);
  });

  it('a hold: no deeper floor and no safe Jack Out until its Rounds are over', async () => {
    const { id, s } = await hitBy(N.glue, [2]);
    expect(s.status_effects).toMatchObject([{ type: 'movement_locked', expires_turn: 4 }]);
    await refused(service.navigateToFloor(id, 1, seq()), NETRUN_ERRORS.LOCKED_DOWN);
    await refused(service.jackOutSafe(id), NETRUN_ERRORS.LOCKED_IN);
    await service.removeRunner(id, 'runner-1');
    await service.endTurn(id, seq());
    await refused(service.navigateToFloor(id, 1, seq()), NETRUN_ERRORS.LOCKED_DOWN);
    await service.endTurn(id, seq());
    expect((await service.navigateToFloor(id, 1, seq())).current_floor).toBe(1);
  });

  it('a destroyed program, never Black ICE or a hardware piece; without one there is only a Zap', async () => {
    const { s, line } = await hitBy(N.wipe, [0], [mine('p1', SYN_ICE.killer.name, { type: 'black_ice' }), mine('p2', N.shield, { status: 'ready' })]);
    expect(line).toContain(`HIT: Destroyed ${N.shield}`);
    expect(s.programs.map((p) => p.status)).toEqual(['rezzed', 'destroyed']);
    const id = await dive();
    await place(id, [N.wipe]);
    expect(said(await service.endTurn(id, seq(9, 2, 9, 2)), 'NETRUNNER ZAP')).toHaveLength(2);
  });

  it('a forced unsafe Jack Out ends the run and their Turn; a KRASH Barrier holds', async () => {
    const { s, line } = await hitBy(N.boot, [], [], {}, false);
    expect(line).toContain('forced unsafe Jack Out');
    expect(s.active).toBe(false);
    const held = await hitBy(N.boot, [], [], { hardware: [{ name: SYN_HARDWARE.barrier.name, slots: 1 }] as never });
    expect(held.s.active).toBe(true);
  });

  it('Anti-Program: a running program loses REZ and is Derezzed, never Destroyed', async () => {
    const id = await dive([mine('p1', N.shield), mine('p2', N.armor, { status: 'ready' })]);
    await place(id, [N.saw]);
    // the pick, DEF 3 + 2, Vex 1 + 1 + 9, 2d6; then a Zap that misses
    const s = await service.endTurn(id, seq(0, 2, 9, 6, 6, 9, 2));
    expect(said(s, 'NETRUNNER ATTACK')).toEqual([`NETRUNNER ATTACK: ${VEX} 11 (${N.saw}) vs ${N.shield} DEF 5 — HIT: 12 REZ — ${N.shield} DEREZZED`]);
    expect(s.programs.map((p) => [p.status, p.rez!.current])).toEqual([['derezzed', 0], ['ready', 5]]);
  });

  it('a row that is gone from the catalog mid-run: a line in the log, a Zap instead', async () => {
    const id = await dive();
    await place(id, [N.bite]);
    vi.spyOn(gds, 'getProgramByName').mockReturnValue(undefined);
    const s = await service.endTurn(id, seq(9, 2, 9, 2));
    expect(said(s)[1]).toBe(`NETRUNNER: ${VEX} cannot run ${N.bite}: the data is missing from the catalog`);
    expect(said(s, 'NETRUNNER ZAP')).toHaveLength(2);
  });
});

describe('Defenders', () => {
  it('Flak takes the ATK away, on both sides', async () => {
    const id = await dive([mine('p1', N.flak), mine('p2', N.saw, { status: 'ready' })]);
    await place(id, [N.bite, N.shield], { interface: 4 });
    const s = await service.endTurn(id, seq(9, 9, 9, 2)); // their Defender first; Bite 4+0+9 ties 13
    expect(said(s, 'NETRUNNER ATTACK')[0]).toBe(`NETRUNNER ATTACK: ${VEX} 13 (${N.bite}, ATK 0: ${N.flak}) vs You 13 — MISS`);

    const other = await dive([mine('p1', N.saw, { status: 'ready' })]);
    await place(other, [N.flak]);
    await setRun(other, { netrunners: (await run(other)).netrunners!.map((r) => ({ ...r, programs: r.programs.map((p) => ({ ...p, status: 'rezzed' as const })) })) });
    const { log } = await service.attackICE(other, { id: 'p1' }, 'runner-1', seq(9, 2, 1, 1));
    expect(log).toBe(`ATTACK: You 13 (${N.saw}, ATK 0: ${N.flak}) vs ${VEX}'s ${N.flak} DEF 2 — HIT — 2d6: 2 REZ, 4 left`);
  });

  it('Shield stops the brain damage of the first Attacker only, not a Zap, and runs once per Netrun', async () => {
    const id = await dive([mine('p1', N.shield, { used_this_run: true })]);
    await place(id, [N.bite], { interface: 4 });
    const s = await service.endTurn(id, seq(2, 9, 6, 2, 9, 4, 9, 2)); // Bite 6 stopped, Zap 4 not
    expect(said(s, 'NETRUNNER ATTACK')[0]).toContain(`6 brain damage | ${N.shield} stops it and is Derezzed`);
    expect(s.programs[0]).toMatchObject({ status: 'derezzed', rez: { current: 0 } });
    expect(s.brain_damage).toBe(4);
    expect(s.net_actions_remaining).toBe(2); // the rest of the effect still counts
    await service.deactivateProgram(id, { id: 'p1' });
    await service.removeRunner(id, 'runner-1');
    await service.endTurn(id, seq());
    await refused(service.rezzProgram(id, { id: 'p1' }), NETRUN_ERRORS.PROGRAM_RUN_USED);
  });

  it('Armor lowers brain damage on both sides', async () => {
    const id = await dive([mine('p1', N.armor)]);
    await place(id, [N.armor], { interface: 4 });
    const s = await service.endTurn(id, seq(2, 9, 6, 9, 2)); // runs the Armor, Zap 6 - 4, Zap misses
    expect(s.brain_damage).toBe(2);
    const { log, netrun } = await service.attackICE(id, 'zap', undefined, seq(9, 2, 5));
    expect(log).toContain(`1 brain damage (${N.armor}: 5 → 1), 29 HP left`);
    expect(netrun.netrunners![0].hp.current).toBe(29);
  });
});

describe('the runner strikes back', () => {
  it('a Zap takes HP from the combatant, and their Armor may take it all', async () => {
    const id = await dive();
    const vex = fight(id, 'player');
    await service.placeRunner(id, { name: VEX });
    await service.attackICE(id, 'zap', undefined, seq(9, 2, 5));
    expect(encounters.getActive(id)!.combatants.find((c) => c.id === vex)!.hp).toEqual({ current: 25, max: 30 });
    expect((await enemy(id)).hp.current).toBe(25);
  });

  it('an Attacker needs a program of theirs to hit; Anti-Personnel is refused for free', async () => {
    const id = await dive([mine('p1', N.saw, { status: 'ready' }), mine('p2', N.bite, { status: 'ready' })]);
    await place(id, [N.shield]);
    await refused(service.attackICE(id, { id: 'p1' }, 'runner-1', seq()), NETRUN_ERRORS.RUNNER_NO_PROGRAM);
    await refused(service.attackICE(id, { id: 'p2' }, 'runner-1', seq()), NETRUN_ERRORS.RUNNER_PERSONNEL);
    expect((await run(id)).net_actions_remaining).toBe(3);
    await service.endTurn(id, seq(9, 2)); // they run it
    const { log, netrun } = await service.attackICE(id, { id: 'p1' }, 'runner-1', seq(9, 2, 4, 4));
    expect(log).toBe(`ATTACK: You 14 (${N.saw}) vs ${VEX}'s ${N.shield} DEF 5 — HIT — 2d6: 8 REZ — ${N.shield} DEREZZED`);
    expect(netrun.netrunners![0].programs[0]).toMatchObject({ status: 'derezzed', rez: { current: 0 } });
  });

  it('nobody slides away from them, and own Black ICE is not sent at them', async () => {
    const id = await dive([mine('p1', SYN_ICE.killer.name, { type: 'black_ice', status: 'ready' })]);
    await place(id);
    await refused(service.slidePastICE(id, { iceId: 'runner-1' }, seq()), NETRUN_ERRORS.RUNNER_SLIDE);
    await refused(service.rezzProgram(id, { id: 'p1' }), NETRUN_ERRORS.ICE_NEEDS_TARGET);
    expect((await run(id)).net_actions_remaining).toBe(3);
  });

  it('Black ICE on the floor is still the default target', async () => {
    const skunk: ICENode = { name: SYN_ICE.skunk.name, type: 'skunk', status: 'active', ...synIceNodeStats('skunk') };
    const id = await dive([], {}, [{ ice: [skunk] }]);
    await place(id);
    expect((await service.attackICE(id, 'zap', undefined, seq(9, 2, 1))).log).toContain('vs Skunk DEF');
    expect((await service.attackICE(id, 'zap', 'runner-1', seq(9, 2, 1))).log).toContain(`vs ${VEX} Interface`);
  });
});
