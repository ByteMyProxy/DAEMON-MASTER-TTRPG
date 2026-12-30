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
import { NETRUN_ERRORS, iceQueue } from '../../../shared/netrunning/rules.js';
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

it('an injury costs their Action: no NET Actions in that Turn, all of them in the next (#533)', async () => {
  const id = await dive([], {}, [{}]);
  const vex = fight(id, 'player');
  await place(id, [], { hp: undefined, combatant: vex });
  db.getDatabase().prepare('UPDATE encounter_combatants SET conditions = ? WHERE id = ?').run(JSON.stringify({ no_action: 1 }), vex);
  const zaps = async () => said(await run(id)).filter((l) => l.includes('ZAP')).length;
  await next(id, seq()); // no die
  expect(await zaps()).toBe(0);
  await next(id, seq());
  await next(id, seq(9, 2, 9, 2));
  expect(await zaps()).toBe(2);
});

describe('a Death Save of an enemy Netrunner (#531)', () => {
  it('healed before it is rolled, they still have their Turn', async () => {
    const id = await dive([], {}, [{}]);
    encounters.start(id, SHEET.name);
    const vex = encounters.addNpc(id, { name: VEX, stats: { REF: 7, BODY: 6 }, skills: { Interface: 1 }, hp_max: 30 }).id;
    encounters.rollInitiative(id, { playerRef: 7, playerTerms: [], playerArmorPenalty: 0 }, seq(9, 2));
    await place(id, [], { hp: undefined, combatant: vex });
    encounters.patch(id, vex, { hp_current: 0 });
    await next(id, seq());
    const zaps = async () => said(await run(id)).filter((l) => l.includes('ZAP')).length;
    const heal = (hp: number, rng: RngFn) => service.withTurn(id, () => encounters.patch(id, vex, { hp_current: hp }), rng);
    await heal(20, seq(9, 2, 9, 2));
    expect(await zaps()).toBe(2);
    await heal(25, seq()); // and only once
    expect(await zaps()).toBe(2);
  });

  it('comes before their Turn, which they have when they live', async () => {
    const id = await dive([], {}, [{}]);
    encounters.start(id, SHEET.name);
    const vex = encounters.addNpc(id, { name: VEX, stats: { REF: 7, BODY: 6 }, skills: { Interface: 1 }, hp_max: 30 }).id;
    encounters.rollInitiative(id, { playerRef: 7, playerTerms: [], playerArmorPenalty: 0 }, seq(9, 2));
    await place(id, [], { hp: undefined, combatant: vex });
    encounters.patch(id, vex, { hp_current: 0 });
    await next(id, seq()); // no die: nothing is rolled before the save
    expect(encounters.getActive(id)!.combatants.find((c) => c.id === vex)).toMatchObject({ death_save_due: true });
    const zaps = async () => said(await run(id)).filter((l) => l.includes('ZAP')).length;
    expect(await zaps()).toBe(0);
    await service.deathSave(id, vex, seq(2, 9, 2, 9, 2)); // the save, then two Zaps that miss
    expect(await zaps()).toBe(2);
    await next(id, seq());
    await next(id, seq());
    expect(await service.deathSave(id, vex, seq(9))).toMatchObject({ survived: false });
    expect(await zaps()).toBe(2);
    expect((await enemy(id)).status).toBe('out');
  });
});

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

  it('Black ICE the GM sets on the runner comes in above an enemy Netrunner met before it', async () => {
    const id = await dive([], {}, [{}, { floor_type: 'black_ice', ice: [{ id: 'ice-1-0', name: SYN_ICE.killer.name, type: 'killer', status: 'active', ...synIceNodeStats('killer') }] }]);
    const met = (await place(id)).netrunners![0].met!;
    const s = await service.updatePursuit(id, SYN_ICE.killer.name, true);
    expect(s.floors[1].ice[0].met).toBeGreaterThan(met);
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

  it('somebody who holds them costs them 2 on every roll; Unconscious they do nothing, and are looked at once (#526)', async () => {
    const id = await dive();
    const vex = fight(id, 'player');
    await service.placeRunner(id, { name: VEX });
    const thug = encounters.addNpc(id, { name: '[EXAMPLE] Thug', stats: { BODY: 5 }, skills: {}, hp_max: 20 }).id;
    encounters.startGrapple(id, thug, vex);
    const before = await hpOf(id);
    // Two Zaps, each 4 + 2 = 6 against 1 + 6 - 2 = 5; without the Grapple they would hit
    await next(id, seq(2, 6, 2, 6));
    expect(await hpOf(id)).toBe(before);
    encounters.setUnconscious(id, vex, true);
    await next(id, seq()); // the player
    await next(id, seq()); // Vex again
    const s = await service.getNetrunStatus(id);
    expect(said(s!).at(-1)).toContain('is Unconscious and does nothing');
  });

  it('a Critical Injury costs them on every roll while it is untreated (#532)', async () => {
    const id = await dive();
    const vex = fight(id, 'player');
    await service.placeRunner(id, { name: VEX });
    const injury = { name: '[EXAMPLE] Bruise', effect: '-2 to all Actions.', treated: false, body_part: 'head', roll: 5, quick_fix: 'N/A', treatment: 'N/A', death_save_penalty: 0 } as const;
    encounters.setInjuries(id, vex, [injury]);
    const before = await hpOf(id);
    await next(id, seq(2, 6, 2, 6)); // the dice of the Grapple above
    expect(await hpOf(id)).toBe(before);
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

it.each([['player', 30, 36], ['npc', 25, 40]] as const)('a Facedown the %s lost costs them 2 on attacks in the NET, not on the defense (#626)', async (by, theirs, own) => {
  const id = await dive();
  await place(id);
  encounters.facedowns.write(id, { fears: [{ id: 'f', by, name: VEX, at: '2026-01-01' }] });
  // Zap 4 + 5 against 1 + 7: a hit by one, a miss at -2
  await service.attackICE(id, 'zap', undefined, seq(5, 7, 5));
  expect((await enemy(id)).hp.current).toBe(theirs);
  // Two Zaps 1 + 9 against 4 + 5
  await service.endTurn(id, by === 'npc' ? seq(5, 9, 5, 9) : seq(5, 9, 2, 5, 9, 2));
  expect(await hpOf(id)).toBe(own);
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

  it('an Anti-Program Attacker needs a program of theirs to hit', async () => {
    const id = await dive([mine('p1', N.saw, { status: 'ready' })]);
    await place(id, [N.shield]);
    await refused(service.attackICE(id, { id: 'p1' }, 'runner-1', seq()), NETRUN_ERRORS.RUNNER_NO_PROGRAM);
    expect((await run(id)).net_actions_remaining).toBe(3);
    await service.endTurn(id, seq(9, 2)); // they run it
    const { log, netrun } = await service.attackICE(id, { id: 'p1' }, 'runner-1', seq(9, 2, 4, 4));
    expect(log).toBe(`ATTACK: You 14 (${N.saw}) vs ${VEX}'s ${N.shield} DEF 5 — HIT — 2d6: 8 REZ — ${N.shield} DEREZZED`);
    expect(netrun.netrunners![0].programs[0]).toMatchObject({ status: 'derezzed', rez: { current: 0 } });
  });

  it('nobody slides away from them', async () => {
    const id = await dive();
    await place(id);
    await refused(service.slidePastICE(id, { iceId: 'runner-1' }, seq()), NETRUN_ERRORS.RUNNER_SLIDE);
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

// #580: the runner's Anti-Personnel Attackers and own Black ICE do to an enemy Netrunner what they do to the runner (Core PDF p.202-209)
const p1 = (name: string) => mine('p1', name, { status: 'ready' });
const strike = (id: string, ...dice: number[]) => service.attackICE(id, { id: 'p1' }, 'runner-1', seq(9, 2, ...dice));
/** Their programs, all running. */
const theyRun = async (id: string) =>
  setRun(id, { netrunners: (await run(id)).netrunners!.map((r) => ({ ...r, programs: r.programs.map((p) => ({ ...p, status: 'rezzed' as const })) })) });
/** Ready to attack again in the same Turn. */
const again = async (id: string) =>
  setRun(id, { net_actions_remaining: 3, programs: (await run(id)).programs.map((p) => ({ ...p, status: 'ready' as const, used_this_round: undefined })) });
const MISSES = [9, 2, 9, 2]; // two Zaps of rank 1

describe('Anti-Personnel Attackers against them (#580)', () => {
  it('brain damage, and a NET Action fewer on their next Turn only', async () => {
    const id = await dive([p1(N.bite)]);
    await place(id, [], { interface: 4 });
    const { log, success, damage, netrun } = await strike(id, 3);
    expect(log).toMatch(/^ATTACK: You 15 \(\[EXAMPLE\] Bite\) vs \[EXAMPLE\] Vex Interface 6 — HIT: 3 brain damage/);
    expect([success, damage, netrun.netrunners![0].hp.current, netrun.net_actions_remaining, netrun.programs[0].status]).toEqual([true, 3, 27, 2, 'spent']);
    const s = await service.endTurn(id, seq(...MISSES));
    expect(said(s)[1]).toBe(`NETRUNNER: ${VEX} has 1 NET Action fewer this Turn (min 2)`);
    expect(said(await service.endTurn(id, seq(...MISSES, 9, 2)), 'NETRUNNER ZAP')).toHaveLength(5);
  });

  it('a tie misses and still uses up the copy; an unreadable text is refused for free', async () => {
    const id = await dive([p1(N.bite), mine('p2', N.riddle, { status: 'ready' })]);
    await place(id, [], { interface: 4 });
    const { log, netrun } = await service.attackICE(id, { id: 'p1' }, 'runner-1', seq(2, 4));
    expect(log).toContain('vs [EXAMPLE] Vex Interface 8 — MISS');
    expect([netrun.net_actions_remaining, netrun.programs[0].status, netrun.netrunners![0].hp.current]).toEqual([2, 'spent', 30]);
    await refused(service.attackICE(id, { id: 'p2' }, 'runner-1', seq()), NETRUN_ERRORS.ATTACK_UNKNOWN);
    expect((await run(id)).net_actions_remaining).toBe(2);
  });

  it('a fire burns when their Turn ends, once however often it is lit, until they are hurt enough to put it out', async () => {
    const id = await dive([p1(N.blaze)]);
    await place(id);
    await strike(id, 2, 3);
    await again(id);
    expect((await strike(id, 1, 1)).netrun.netrunners![0]).toMatchObject({ hp: { current: 23 }, status_effects: [{ type: 'cyberdeck_fire', value: 2 }] });
    const s = await service.endTurn(id, seq(...MISSES));
    expect(said(s).at(-1)).toBe(`NETRUNNER: ${VEX} burns with their cyberdeck: 2 damage, 21 HP left`);
    await setRun(id, { netrunners: [{ ...(await enemy(id)), hp: { current: 9, max: 30 } }] });
    const out = await service.endTurn(id, seq());
    expect(said(out).at(-1)).toBe(`NETRUNNER: ${VEX} puts out their burning cyberdeck (Meat Action)`);
    expect(out.netrunners![0]).toMatchObject({ hp: { current: 9 }, status_effects: [] });
  });

  it('the GM is told when it burns on without the run, theirs or the runner\'s', async () => {
    const id = await dive([p1(N.blaze)]);
    await place(id);
    await strike(id, 2, 3);
    expect((await service.removeRunner(id, 'runner-1')).encounter_log.at(-1)).toContain(`${VEX}'s cyberdeck burns on: 2 HP`);
    await place(id);
    await again(id);
    await service.attackICE(id, { id: 'p1' }, 'runner-2', seq(9, 2, 2, 3));
    await setRun(id, { net_actions_remaining: 1 });
    expect((await service.jackOutSafe(id)).encounter_log.filter((l) => l.includes('burns on'))).toHaveLength(2);
  });

  it('lowered STATs are on their combatant: attack, dodge and Initiative of the fight use them', async () => {
    const id = await dive([p1(N.wither)]);
    const vex = fight(id, 'player');
    await service.placeRunner(id, { name: VEX });
    await strike(id, 1, 5, 2);
    const row = encounters.getActive(id)!.combatants.find((c) => c.id === vex)!;
    expect(row.timed_penalties.map((p) => [p.stat, p.value, p.label])).toEqual([['INT', 1, N.wither], ['REF', 5, N.wither], ['DEX', 2, N.wither]]);
    expect(row.stats.REF).toBe(7); // the sheet stays
    expect((await enemy(id)).timed_penalties).toHaveLength(3);
    await again(id);
    await strike(id, 2, 3, 2); // the same copy: the higher value stays
    expect((await enemy(id)).timed_penalties!.map((p) => p.value)).toEqual([2, 5, 2]);
  });

  it('lowered before they had a combatant: the row gets it when they are tied to it', async () => {
    const id = await dive([p1(N.wither)]);
    await place(id);
    await strike(id, 1, 4, 2);
    const vex = fight(id, 'player');
    await service.placeRunner(id, { name: VEX });
    expect(encounters.getActive(id)!.combatants.find((c) => c.id === vex)!.timed_penalties.map((p) => p.value)).toEqual([1, 4, 2]);
  });

  it('held they have no safe way out until it is over', async () => {
    const id = await dive([p1(N.glue)]);
    await place(id);
    await strike(id, 1);
    expect((await enemy(id)).status_effects).toMatchObject([{ type: 'movement_locked' }]);
    const ws = await world(id);
    expect((await service.removeRunner(id, 'runner-1')).encounter_log.at(-1)).toContain('unsafe Jack Out');
    await writeJsonAtomic(wsPath(id), ws, dir);
    for (let i = 0; i < 3; i++) await service.endTurn(id, seq(...MISSES));
    expect((await enemy(id)).status_effects).toEqual([]);
    expect((await service.removeRunner(id, 'runner-1')).encounter_log.at(-1)).toBe(`NETRUNNER: ${VEX} is out of the Architecture`);
  });

  it.each([['player', 1], ['vex', 2]] as const)('with the %s first the effects count from their next Turn, in Round %i', async (first, turn) => {
    const id = await dive([p1(N.glue), mine('p2', N.bite, { status: 'ready' })]);
    fight(id, first, { Interface: 4 });
    await service.placeRunner(id, { name: VEX });
    if (first === 'vex') await next(id, seq());
    await strike(id, 1); // for one Round
    await service.attackICE(id, { id: 'p2' }, 'runner-1', seq(9, 2, 3));
    expect((await enemy(id)).status_effects).toMatchObject([{ type: 'movement_locked', expires_turn: turn + 1 }, { type: 'net_actions_penalty' }]);
    await next(id, seq(...MISSES)); // two Zaps instead of three
    expect(await run(id)).toMatchObject({ turn_number: turn });
    expect((await enemy(id)).status_effects).toMatchObject([{ type: 'movement_locked' }]);
    await next(id, seq());
    if (first === 'vex') await next(id, seq(...MISSES, 9, 2));
    expect((await enemy(id)).status_effects).toEqual([]);
  });

  it('a destroyed program; their Backup Drive takes it away instead; with none installed the attack is refused for free', async () => {
    const id = await dive([p1(N.wipe)]);
    await place(id, [N.shield]);
    const { netrun, log } = await strike(id, 0);
    expect(log).toContain(`HIT: Destroyed ${N.shield}`);
    expect(netrun.netrunners![0].programs.map((p) => p.status)).toEqual(['destroyed']);
    await again(id);
    await refused(strike(id), NETRUN_ERRORS.RUNNER_NO_WIPE);
    expect((await run(id)).net_actions_remaining).toBe(3);
    await service.removeRunner(id, 'runner-1');
    await place(id, [N.shield], { hardware: [SYN_HARDWARE.drive.name] });
    const saved = await service.attackICE(id, { id: 'p1' }, 'runner-2', seq(9, 2, 0));
    expect(saved.log).toContain(`${N.shield} is saved in their ${SYN_HARDWARE.drive.name}`);
    expect(saved.netrun.netrunners!.at(-1)!.programs).toEqual([]);
  });

  it('thrown out they are out, their combatant stays; a KRASH Barrier holds them, insulation keeps the deck cold', async () => {
    const id = await dive([p1(N.boot)]);
    const vex = fight(id, 'player');
    await service.placeRunner(id, { name: VEX });
    expect((await strike(id)).netrun.netrunners![0]).toMatchObject({ status: 'out', hp: { current: 30 } });
    expect(await enemy(id)).toMatchObject({ status: 'out' });
    expect(encounters.getActive(id)!.combatants.find((c) => c.id === vex)).toMatchObject({ defeated: false });
    const other = await dive([p1(N.boot), mine('p2', N.blaze, { status: 'ready' })]);
    await place(other, [], { hardware: [SYN_HARDWARE.barrier.name, SYN_HARDWARE.insulated.name] });
    const held = await strike(other);
    expect(held.log).toContain(`${SYN_HARDWARE.barrier.name}: no forced Jack Out`);
    expect(held.netrun.netrunners![0].status).toBe('active');
    const cold = await service.attackICE(other, { id: 'p2' }, 'runner-1', seq(9, 2, 2, 3));
    expect(cold.log).toContain('does not catch fire');
    expect(cold.netrun.netrunners![0]).toMatchObject({ hp: { current: 25 } });
    expect(cold.netrun.netrunners![0].status_effects ?? []).toEqual([]);
  });

  it('their Flak, Shield and Armor count', async () => {
    const id = await dive([p1(N.bite)]);
    await place(id, [N.flak]);
    await theyRun(id);
    expect((await strike(id, 3)).log).toContain(`You 13 (${N.bite}, ATK 0: ${N.flak})`);
    const two = await dive([p1(N.bite)]);
    await place(two, [N.shield]);
    await theyRun(two);
    const stopped = await strike(two, 6);
    expect(stopped.log).toContain(`${N.shield} stops it and is Derezzed`);
    expect(stopped.netrun.netrunners![0]).toMatchObject({ hp: { current: 30 }, programs: [{ status: 'derezzed' }] });
    const three = await dive([p1(N.bite)]);
    await place(three, [N.armor]);
    await theyRun(three);
    expect((await strike(three, 6)).netrun.netrunners![0].hp.current).toBe(28);
  });

  it('hardware comes from the catalog', async () => {
    const id = await dive();
    await refused(place(id, [], { hardware: [N.bite] }), NETRUN_ERRORS.RUNNER_HARDWARE);
    await expect(place(id, [], { hardware: ['[EXAMPLE] Unknown'] })).rejects.toMatchObject({ statusCode: 404 });
    expect((await place(id, [], { hardware: [SYN_HARDWARE.drive.name] })).netrunners![0].hardware).toEqual([SYN_HARDWARE.drive.name]);
  });
});

describe('own Black ICE against them (#580, Core PDF p.206-208, FAQ p.9)', () => {
  const hound = (type: keyof typeof SYN_ICE, over: Partial<ActiveProgram> = {}) => mine('p1', SYN_ICE[type].name, { type: 'black_ice', status: 'ready', ...over });
  const ofIce = (s: NetrunState) => s.encounter_log.filter((l) => /^(YOUR ICE|TRAP|UNSAFE)/.test(l));
  /** Sent at them; at the top of the Round it hits, then they Zap and miss. */
  const sentAt = async (type: keyof typeof SYN_ICE, dice: number[], { programs = [] as string[], zaps = true } = {}) => {
    const id = await dive([hound(type)]);
    await place(id, programs);
    const { netrun } = await service.rezzProgram(id, { id: 'p1' });
    expect(netrun.programs[0].sent).toEqual({ target: 'runner-1', met: 2 });
    const rng = seq(9, 2, ...dice, ...(zaps ? MISSES : []));
    const s = await service.endTurn(id, rng);
    expect(rng.left()).toBe(0);
    return { id, s, them: s.netrunners![0], line: ofIce(s).at(-1)! };
  };

  it('Raven, Wisp, Hellhound: brain damage, fewer NET Actions, a fire in the same Round', async () => {
    const raven = await sentAt('raven', [3]);
    expect(raven.line).toMatch(new RegExp(`^YOUR ICE: Raven ATK 11 vs \\[EXAMPLE\\] Vex Interface 3 — HIT`));
    expect(raven.them.hp.current).toBe(27);
    const wisp = await sentAt('wisp', [4]);
    expect(wisp.them.hp.current).toBe(26);
    expect(said(wisp.s)).toContain(`NETRUNNER: ${VEX} has 1 NET Action fewer this Turn (min 2)`);
    expect((await sentAt('hellhound', [2, 2])).them).toMatchObject({ hp: { current: 24 }, status_effects: [{ type: 'cyberdeck_fire' }] });
  });

  it('Scorpion, Liche, Asp, Skunk: lowered STATs, a destroyed program, and nothing to slide from', async () => {
    expect((await sentAt('scorpion', [5])).them.timed_penalties).toMatchObject([{ stat: 'MOVE', value: 5 }]);
    expect((await sentAt('liche', [1, 2, 3])).them.timed_penalties).toMatchObject([{ stat: 'INT', value: 1 }, { stat: 'REF', value: 2 }, { stat: 'DEX', value: 3 }]);
    expect((await sentAt('asp', [0], { programs: [N.shield] })).them.programs).toMatchObject([{ status: 'destroyed' }]);
    expect((await sentAt('skunk', [])).them).toMatchObject({ hp: { current: 30 }, status: 'active' });
  });

  it('Kraken holds them for their Turn; Giant throws them out before it', async () => {
    const kraken = await sentAt('kraken', [1, 2, 3]);
    expect(kraken.them).toMatchObject({ hp: { current: 24 }, status_effects: [{ type: 'movement_locked' }] });
    const giant = await sentAt('giant', [1, 2, 3], { zaps: false });
    expect(giant.them).toMatchObject({ hp: { current: 24 }, status: 'out' });
    expect(iceQueue(giant.s, null)).toEqual([]);
  });

  it('Anti-Program Black ICE destroys a running program, and finds nothing when none runs', async () => {
    const idle = await dive([hound('killer')]);
    await place(idle);
    await service.rezzProgram(idle, { id: 'p1' });
    expect(ofIce(await service.endTurn(idle, seq(...MISSES))).at(-1)).toContain('finds no program of');
    const id = await dive([hound('killer')]);
    await place(id, [N.shield]);
    await theyRun(id);
    await service.rezzProgram(id, { id: 'p1' });
    const s = await service.endTurn(id, seq(0, 9, 2, 6, 6, ...MISSES));
    expect(ofIce(s).at(-1)).toContain(`vs ${VEX}'s ${N.shield} DEF 5 — HIT`);
    expect(s.netrunners![0].programs[0]).toMatchObject({ status: 'destroyed' });
  });

  it('a hunter of Netrunners finds them past Black ICE, and is not sent at Black ICE when asked to', async () => {
    const skunk: ICENode = { name: SYN_ICE.skunk.name, type: 'skunk', status: 'active', ...synIceNodeStats('skunk') };
    const id = await dive([hound('wisp')], {}, [{ ice: [skunk] }]);
    await refused(service.rezzProgram(id, { id: 'p1' }), NETRUN_ERRORS.ICE_PERSONNEL);
    await place(id);
    const near = (await run(id)).floors[0].ice[0].id!;
    await refused(service.rezzProgram(id, { id: 'p1' }, near), NETRUN_ERRORS.ICE_PERSONNEL);
    expect((await run(id)).net_actions_remaining).toBe(3);
    expect((await service.rezzProgram(id, { id: 'p1' })).program.sent!.target).toBe('runner-1');
  });

  it('in wait on the floor it springs on one who comes in, and hunts them from then on', async () => {
    const id = await dive([hound('wisp', { status: 'rezzed', lies_on: '0' })]);
    const s = await service.placeRunner(id, { name: VEX, interface: 1, hp: 30 }, seq(9, 2, 4));
    expect(ofIce(s)[0]).toMatch(/^TRAP: Wisp SPD 14 vs \[EXAMPLE\] Vex Interface 3 — HIT/);
    expect(s.netrunners![0].hp.current).toBe(26);
    expect(s.programs[0]).toMatchObject({ sent: { target: 'runner-1' } });
    expect(s.programs[0].lies_on).toBeUndefined();
    const other = await dive([hound('wisp', { status: 'rezzed', lies_on: '0' })]);
    const seen = await service.placeRunner(other, { name: VEX, interface: 3, hp: 30 }, seq(2, 4)); // 7 against 7
    expect(ofIce(seen)[0]).toContain('NO FREE HIT');
  });

  it('Anti-Program Black ICE in wait springs only once they run a program', async () => {
    const id = await dive([hound('killer', { status: 'rezzed', lies_on: '0' })]);
    await place(id, [N.shield]);
    expect(ofIce(await run(id))).toEqual([]);
    await service.endTurn(id, seq(9, 2)); // the Shield runs, one Zap
    const s = await service.endTurn(id, seq(9, 2, 0, 1, 1, 0, 2, 9, ...MISSES)); // the trap hits for 2, then its own Turn misses
    expect(ofIce(s)[0]).toMatch(/^TRAP: Killer SPD 18 .*HIT/);
    expect(s.netrunners![0].programs[0].rez!.current).toBe(5);
  });

  it('jacking out unsafely they take what hunts them once, at 0 HP too; safely nothing', async () => {
    const hunted = async (over: object = {}) => {
      const id = await dive([hound('wisp')]);
      await place(id, [], over);
      await service.rezzProgram(id, { id: 'p1' });
      return id;
    };
    const s = await service.removeRunner(await hunted(), 'runner-1', { safe: false }, seq(5));
    expect(ofIce(s).at(-1)).toMatch(/^UNSAFE JACK OUT: \[EXAMPLE\] Vex/);
    expect(s.netrunners![0]).toMatchObject({ status: 'out', hp: { current: 25 } });
    expect(ofIce(await service.removeRunner(await hunted(), 'runner-1', {}, seq()))).toHaveLength(1);
    const dying = await hunted(); // Mortally Wounded is alive: the book makes no exception
    await setRun(dying, { netrunners: [{ ...(await enemy(dying)), hp: { current: 0, max: 30 } }] });
    expect(ofIce(await service.removeRunner(dying, 'runner-1', { safe: false }, seq(5))).at(-1)).toMatch(/^UNSAFE JACK OUT/);
  });

  it('a stored fire with an unusable value never blocks a Turn, and ending the run says who still burns', async () => {
    const id = await dive([]);
    await place(id, [], { hp: 30 });
    const burning = async (value: number) => setRun(id, { netrunners: [{ ...(await enemy(id)), status_effects: [{ type: 'cyberdeck_fire', source: 's', value }] }] });
    await burning(2.5);
    const s = await service.endTurn(id, seq(...MISSES, ...MISSES, ...MISSES));
    expect(s.netrunners![0].hp.current).toBe(28);
    expect((await service.jackOutUnsafe(id, seq())).encounter_log.join('\n')).toContain('burns on');
  });

  it('a combatant takes it on their row, also when it throws them out', async () => {
    const id = await dive([hound('giant')]);
    const vex = fight(id, 'player');
    await service.placeRunner(id, { name: VEX });
    await service.rezzProgram(id, { id: 'p1' });
    expect(iceQueue(await run(id), 16)).toEqual([expect.objectContaining({ id: 'p1', initiative: 17, own: true })]);
    await next(id, seq(...MISSES));
    await next(id, seq(9, 2, 1, 2, 3)); // Round 2: the Giant acts first
    expect(encounters.getActive(id)!.combatants.find((c) => c.id === vex)!.hp.current).toBe(24);
    expect(await enemy(id)).toMatchObject({ status: 'out' });
    await next(id, seq()); // no Turn in the NET any more
  });

  it('a catalog row that goes missing during the run is a line in the log', async () => {
    const id = await dive([hound('wisp')]);
    await place(id);
    await service.rezzProgram(id, { id: 'p1' });
    vi.spyOn(gds, 'getProgramByName').mockReturnValue(undefined);
    expect(ofIce(await service.endTurn(id, seq(...MISSES))).at(-1)).toContain('data is missing');
  });
});
