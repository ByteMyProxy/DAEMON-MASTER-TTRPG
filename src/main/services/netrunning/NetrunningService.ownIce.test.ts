// #578: the runner's own Black ICE lies in wait outside combat, or is sent at an enemy in combat and then acts every Round on
// top of the queue (Core PDF p.206, FAQ p.9). Every stat and name here is invented [EXAMPLE] data.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { randomUUID } from 'crypto';
import fs from 'fs';
import path from 'path';
import { NetrunningService } from './NetrunningService.js';
import { freshDive, installKit } from './__fixtures__/dive.js';
import { CampaignManager } from '../campaign/CampaignManager.js';
import { EncounterService } from '../combat/EncounterService.js';
import { DatabaseService } from '../database/sqlite.js';
import { GameDataService } from '../GameDataService.js';
import type { LLMClient } from '../llm/LLMClient.js';
import { readJson, writeJsonAtomic } from '../../utils/json.js';
import { BLACK_ICE_DATA_MISSING_ERROR } from '../../../shared/data/iceStats.js';
import { NETRUN_ERRORS, iceQueue } from '../../../shared/netrunning/rules.js';
import {
  SYNTHETIC_CORE, SYN_ICE, SYN_PROGRAM_CYBERDECK, SYN_PROGRAM_DEFENDER, synIceNodeStats, writeSyntheticCore,
} from '../../../shared/data/__fixtures__/syntheticCatalog.js';
import type { RngFn } from '../../../shared/dice/index.js';
import type { ActiveProgram, DemonNode, ICENode, ICEType, NetFloor, NetrunState } from '../../../shared/types/netrun.js';
import type { WorldState } from '../../../shared/types/session.js';

const KILLER = SYN_ICE.killer; // Anti-Program, 2d6
const DRAGON = SYN_ICE.dragon; // Anti-Program, 3d10
const WISP = SYN_ICE.wisp; // Anti-Personnel
const GREMLIN = { name: '[EXAMPLE] Gremlin', type: 'demon', cost: 1000, availability: 'very_expensive', demon_stats: { rez: 12, interface: 5, net_actions: 2, combat_number: 11 } };

let dir: string;
let db: DatabaseService;
let campaigns: CampaignManager;
let encounters: EncounterService;
let gds: GameDataService;
let service: NetrunningService;
const llm = { complete: vi.fn(), parseJSON: JSON.parse, getProvider: () => 'cli' as const } as unknown as LLMClient;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(process.env.DATA_DIR!, 'net-own-ice-'));
  db = new DatabaseService(path.join(dir, 'test.sqlite'));
  campaigns = new CampaignManager(db, dir);
  encounters = new EncounterService(db);
  writeSyntheticCore(path.join(dir, 'expansions'), { programs: [...SYNTHETIC_CORE.programs, GREMLIN] as never });
  gds = new GameDataService(undefined, { expansionsDir: path.join(dir, 'expansions') });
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
const node = (type: ICEType, over: Partial<ICENode> = {}): ICENode => ({ name: SYN_ICE[type].name, type, status: 'active', ...synIceNodeStats(type), ...over });
const own = (id: string, row: { name: string; stats: { rez: number } } = KILLER, over: Partial<ActiveProgram> = {}): ActiveProgram =>
  ({ id, name: row.name, type: 'black_ice', active: false, status: 'ready', rez: { current: row.stats.rez, max: row.stats.rez }, slots: 2, ...over });
const wall = (id: string, over: Partial<ActiveProgram> = {}): ActiveProgram =>
  ({ id, name: SYN_PROGRAM_DEFENDER.name, type: 'defender', active: false, status: 'rezzed', rez: { current: 8, max: 8 }, slots: 1, ...over });
const copyOf = async (id: string, program = 'p1') => (await run(id)).programs.find((p) => p.id === program)!;
const ofIce = (s: NetrunState) => s.encounter_log.filter((l) => /^(YOUR ICE|TRAP)/.test(l));

const SHEET = {
  name: '[EXAMPLE] V', role: 'Netrunner', role_ability_rank: 4, // 3 NET Actions
  stats: { INT: 8, REF: 7, DEX: 6, TECH: 5, COOL: 7, WILL: 8, LUCK: 5, MOVE: 6, BODY: 5, EMP: 6 },
  hp: { current: 40, max: 40 }, armor: { head_sp: { current: 0, max: 0 }, body_sp: { current: 0, max: 0 } },
  death_save: 5, critical_injuries: [],
};
async function campaign(floors: Partial<NetFloor>[]): Promise<string> {
  const c = await campaigns.create({ name: '[EXAMPLE] Own ICE', tone: 'gritty' });
  await writeJsonAtomic(wsPath(c.id), {
    character: SHEET, npcs: [], locations: [], facts: [], reputation: { base: 0, faction_modifiers: {} }, corpo_heat: { level: 0, decay: 0.1, sources: [] },
  }, dir);
  await service.saveArchitecture(c.id, 'net', floors.map((f, i) => ({ level: String(i), floor_type: 'empty' as const, ice: [], ...f })));
  return c.id;
}
const dive = async (floors: Partial<NetFloor>[], ...programs: ActiveProgram[]) => {
  const id = await campaign(floors);
  await freshDive(service, dir, id, 'net');
  await setRun(id, { programs });
  return id;
};
const enemy = async (id: string, floor = 0, at = 0) => (await run(id)).floors[floor].ice[at];

describe('out of combat it lies in wait', () => {
  it('on the current floor, for one NET Action, and does nothing by itself', async () => {
    const id = await dive([{}, {}], own('p1'));
    const { program, netrun } = await service.rezzProgram(id, { id: 'p1' });
    expect(program).toMatchObject({ status: 'rezzed', lies_on: '0', used_this_round: true });
    expect(program.sent).toBeUndefined();
    expect(netrun.net_actions_remaining).toBe(2);
    expect(ofIce(netrun)).toEqual(['YOUR ICE: Killer lies in wait on floor 0 (1 NET action used)']);
    expect(ofIce(await service.endTurn(id, seq()))).toHaveLength(1);
    expect(iceQueue((await run(id)).floors, null, (await run(id)).programs)).toEqual([]);
  });

  it('Anti-Personnel Black ICE can lie in wait too, but enemy Black ICE never springs it', async () => {
    const id = await dive([{}, { ice: [node('skunk')] }], own('p1', WISP));
    await service.rezzProgram(id, { id: 'p1' });
    await service.navigateToFloor(id, 1, seq(9, 2));
    expect(ofIce(await service.navigateToFloor(id, 0, seq()))).toHaveLength(1);
    expect((await copyOf(id)).lies_on).toBe('0');
  });

  it('switched off it lies nowhere, and that copy waits for the next Round', async () => {
    const id = await dive([{}], own('p1'));
    await service.rezzProgram(id, { id: 'p1' });
    const { program } = await service.deactivateProgram(id, { id: 'p1' });
    expect(program).toMatchObject({ status: 'ready' });
    expect(program.lies_on).toBeUndefined();
    await refused(service.rezzProgram(id, { id: 'p1' }), NETRUN_ERRORS.PROGRAM_USED);
  });

  it('a catalog row without its class, dice or stats: refused, nothing spent', async () => {
    const id = await dive([{}], own('p1'));
    for (const over of [{ class: 'Black ICE' }, { effect: '[EXAMPLE] Bites a Program.' }, { stats: { atk: 1 } }]) {
      const spy = vi.spyOn(gds, 'getProgramByName').mockReturnValue({ ...KILLER, ...over } as never);
      await refused(service.rezzProgram(id, { id: 'p1' }), BLACK_ICE_DATA_MISSING_ERROR);
      spy.mockRestore();
    }
    expect((await run(id)).net_actions_remaining).toBe(3);
  });
});

describe('a trap springs', () => {
  /** Killer in wait on floor 0, the runner back on it with the enemy of floor 1 in pursuit. */
  const lured = async (rng: RngFn, type: ICEType = 'skunk', ...more: ActiveProgram[]) => {
    const id = await dive([{}, { ice: [node(type)] }], own('p1'), ...more);
    await service.rezzProgram(id, { id: 'p1' });
    await service.navigateToFloor(id, 1, seq(9, 2));
    return { id, s: await service.navigateToFloor(id, 0, rng) };
  };

  it('when enemy Black ICE follows the runner there: SPD against SPD, and the winner of the roll hits at once', async () => {
    const { id, s } = await lured(seq(5, 5, 1, 2));
    expect(ofIce(s).at(-1)).toBe('TRAP: Killer SPD 14 vs Skunk SPD 8 — HIT — 3 REZ, 6 left');
    expect(s.floors[1].ice[0].rez.current).toBe(6);
    expect(await copyOf(id)).toMatchObject({ status: 'rezzed', sent: { target: s.floors[1].ice[0].id, met: 2 } });
    expect((await copyOf(id)).lies_on).toBeUndefined();
  });

  it('a tie is no free hit, but it hunts from then on', async () => {
    const { id, s } = await lured(seq(1, 7));
    expect(ofIce(s).at(-1)).toBe('TRAP: Killer SPD 10 vs Skunk SPD 10 — NO FREE HIT');
    expect((await copyOf(id)).sent).toBeDefined();
    // Next Round it is on top of the queue: ATK 7 + 9 against DEF 3 + 1, 2d6, then the Skunk against the runner
    const round = await service.endTurn(id, seq(9, 1, 3, 4, 9, 1));
    expect(ofIce(round).at(-1)).toBe('YOUR ICE: Killer ATK 16 vs Skunk DEF 4 — HIT — 7 REZ, 2 left');
  });

  it('of several pursuers the last one met; an enemy that lives on another floor does not spring it', async () => {
    const id = await dive([{}, { ice: [node('skunk'), node('raven')] }], own('p1'));
    await service.rezzProgram(id, { id: 'p1' });
    await service.navigateToFloor(id, 1, seq(9, 2, 9, 2));
    expect(ofIce(await run(id))).toHaveLength(1);
    const s = await service.navigateToFloor(id, 0, seq(1, 9));
    expect(ofIce(s).at(-1)).toContain('vs Raven');
  });

  it('at the top of a Round too, when an enemy came in pursuit without the runner moving; it acts in that Round already', async () => {
    const id = await dive([{}, { ice: [node('skunk')] }], own('p1', KILLER, { status: 'rezzed', lies_on: '0' }));
    await setRun(id, { floors: (await run(id)).floors.map((f) => ({ ...f, ice: f.ice.map((i) => ({ ...i, pursuing: true, met: 1 })) })) });
    // The trap (a tie: no free hit), then its own Turn, then the Skunk's
    const s = await service.endTurn(id, seq(1, 7, 2, 9, 9, 2));
    expect(ofIce(s)).toEqual([expect.stringMatching(/^TRAP: .* NO FREE HIT$/), expect.stringMatching(/^YOUR ICE: .* MISS$/)]);
    expect((await copyOf(id)).sent).toBeDefined();
  });

  it('a row that is gone from the catalog: a line in the log, and the move goes on', async () => {
    const id = await dive([{}, { ice: [node('skunk')] }], own('p1'));
    await service.rezzProgram(id, { id: 'p1' });
    await service.navigateToFloor(id, 1, seq(9, 2));
    vi.spyOn(gds, 'getProgramByName').mockReturnValue(undefined);
    const s = await service.navigateToFloor(id, 0, seq());
    expect(s.current_floor).toBe(0);
    expect(ofIce(s).at(-1)).toMatch(/does nothing, its data is missing from the catalog$/);
  });
});

describe('in combat it is sent at an enemy', () => {
  it('goes on top of the queue and attacks first each Round until the enemy is Destroyed', async () => {
    const id = await dive([{ ice: [node('raven')] }], own('p1'));
    const { program, netrun } = await service.rezzProgram(id, { id: 'p1' });
    const raven = netrun.floors[0].ice[0].id;
    expect(program).toMatchObject({ sent: { target: raven, met: 2 } });
    expect(program.lies_on).toBeUndefined();
    expect(ofIce(netrun)).toEqual(['YOUR ICE: Killer is sent at Raven (1 NET action used)']);
    expect(iceQueue(netrun.floors, 10, netrun.programs)).toEqual([
      { id: 'p1', name: 'Killer', initiative: 12, own: true }, { id: raven, name: 'Raven', initiative: 11 },
    ]);
    // Its hit takes the Raven (REZ 12) down before that acts: no more dice
    const s = await service.endTurn(id, seq(9, 1, 6, 6));
    expect(ofIce(s).at(-1)).toBe('YOUR ICE: Killer ATK 16 vs Raven DEF 4 — HIT — 12 REZ, DESTROYED');
    expect(s.floors[0].ice[0]).toMatchObject({ status: 'destroyed', rez: { current: 0 } });
    expect(s.encounter_log.some((l) => l.startsWith('ICE ATTACK'))).toBe(false);
    // Nothing left to hunt: it runs on, idle
    expect(ofIce(await service.endTurn(id, seq()))).toHaveLength(2);
    expect((await copyOf(id)).status).toBe('rezzed');
    expect(iceQueue(s.floors, 10, s.programs)).toEqual([]);
  });

  it('a tie misses', async () => {
    const id = await dive([{ ice: [node('raven')] }], own('p1'));
    await service.rezzProgram(id, { id: 'p1' });
    const s = await service.endTurn(id, seq(2, 6, 9, 1));
    expect(ofIce(s).at(-1)).toBe('YOUR ICE: Killer ATK 9 vs Raven DEF 9 — MISS');
  });

  it('at the picked enemy; an unknown one, Anti-Personnel ICE and a fight without a NET enemy are refused for free', async () => {
    const id = await dive([{ ice: [node('raven'), node('skunk')] }], own('p1'), own('p2', WISP));
    await refused(service.rezzProgram(id, { id: 'p1' }, 'ice-9-9'), NETRUN_ERRORS.NO_ICE);
    await refused(service.rezzProgram(id, { id: 'p2' }), NETRUN_ERRORS.ICE_PERSONNEL);
    const second = (await enemy(id, 0, 1)).id!;
    expect((await service.rezzProgram(id, { id: 'p1' }, second)).program.sent!.target).toBe(second);
    expect((await run(id)).net_actions_remaining).toBe(2);

    const other = await dive([{}], own('p1'));
    encounters.start(other, SHEET.name);
    encounters.addNpc(other, { name: '[EXAMPLE] Ganger', stats: { REF: 6 }, hp_max: 20 });
    encounters.rollInitiative(other, { playerRef: 6, playerTerms: [], playerArmorPenalty: 0 }, seq(9, 2));
    await refused(service.rezzProgram(other, { id: 'p1' }), NETRUN_ERRORS.ICE_NEEDS_TARGET);
    expect((await run(other)).net_actions_remaining).toBe(3);
  });

  it('while another copy hunts an enemy the runner slid away from it is still combat', async () => {
    const id = await dive([{ ice: [node('raven')] }, {}], own('p1'), own('p2', DRAGON));
    await service.rezzProgram(id, { id: 'p1' });
    await service.slidePastICE(id, { floor: 1 }, seq(9, 1));
    expect((await enemy(id)).status).toBe('bypassed');
    await refused(service.rezzProgram(id, { id: 'p2' }), NETRUN_ERRORS.ICE_NEEDS_TARGET);
    const s = await service.endTurn(id, seq(9, 1, 1, 1));
    expect(ofIce(s).at(-1)).toContain('vs Raven DEF 4 — HIT — 2 REZ, 10 left');
  });

  it('another enemy takes a Deactivate and an Activate, and a new Round', async () => {
    const id = await dive([{ ice: [node('raven'), node('skunk')] }], own('p1'));
    const [raven, skunk] = [(await enemy(id)).id!, (await enemy(id, 0, 1)).id!];
    await service.rezzProgram(id, { id: 'p1' }, raven);
    await refused(service.rezzProgram(id, { id: 'p1' }, skunk), NETRUN_ERRORS.PROGRAM_RUNNING);
    await service.endTurn(id, seq(2, 9, 9, 1, 9, 1));
    expect((await service.deactivateProgram(id, { id: 'p1' })).program.sent).toBeUndefined();
    const { program, netrun } = await service.rezzProgram(id, { id: 'p1' }, skunk);
    expect(program.sent!.target).toBe(skunk);
    expect(netrun.net_actions_remaining).toBe(1);
  });

  it('a Demon defends with its Interface and is Derezzed at 0', async () => {
    const id = await dive([{}, { floor_type: 'demon', demon: { name: GREMLIN.name } as DemonNode }], own('p1'));
    await service.rezzProgram(id, { id: 'p1' });
    const s = await service.endTurn(id, seq(9, 1, 6, 6));
    expect(ofIce(s).at(-1)).toBe(`YOUR ICE: Killer ATK 16 vs ${GREMLIN.name} Interface 6 — HIT — 12 REZ, DEREZZED`);
    expect(s.floors[1].demon).toMatchObject({ status: 'derezzed', rez: { current: 0 } });
    expect(s.brain_damage).toBe(0);
  });

  it('ends the pursuit and the Slide penalty of what it destroys', async () => {
    const id = await dive([{ ice: [node('skunk', { rez: { current: 1, max: 9 } })] }, {}], own('p1'));
    const skunk = (await enemy(id)).id!;
    await setRun(id, { status_effects: [{ type: 'slide_penalty', value: 2, source: skunk }] });
    await service.rezzProgram(id, { id: 'p1' });
    await service.navigateToFloor(id, 1, seq());
    expect((await run(id)).pursuing_ice).toEqual(['Skunk']);
    const s = await service.endTurn(id, seq(9, 1, 1, 1));
    expect([s.pursuing_ice, s.status_effects, s.floors[0].ice[0].status]).toEqual([[], [], 'destroyed']);
  });

  it('a row that is gone from the catalog: a line in the log, and the Round goes on', async () => {
    const id = await dive([{ ice: [node('raven')] }], own('p1'));
    await service.rezzProgram(id, { id: 'p1' });
    vi.spyOn(gds, 'getProgramByName').mockReturnValue(undefined);
    const s = await service.endTurn(id, seq(9, 1));
    expect(ofIce(s).at(-1)).toBe('YOUR ICE: Killer does nothing, its data is missing from the catalog');
    expect(s.turn_number).toBe(2);
  });
});

describe('enemy Anti-Program Black ICE', () => {
  it('can destroy it; higher in the queue, it falls before it acts', async () => {
    const id = await dive([{ ice: [node('killer')] }], own('p1', DRAGON, { rez: { current: 32, max: 32 } }));
    await service.rezzProgram(id, { id: 'p1' });
    const s0 = await run(id);
    const programs = s0.programs.map((p) => ({ ...p, rez: { current: 1, max: 32 }, sent: { ...p.sent!, met: 1 } }));
    await setRun(id, { programs, floors: s0.floors.map((f) => ({ ...f, ice: f.ice.map((i) => ({ ...i, met: 2 })) })) });
    const s = await service.endTurn(id, seq(0, 1, 9, 1, 1)); // the pick, its DEF d10, the Killer's d10, 2d6
    expect(s.encounter_log.at(-2)).toContain('2 damage to Dragon — DESTROYED');
    expect(ofIce(s)).toHaveLength(1);
    expect(s.programs[0].status).toBe('destroyed');
    expect(s.programs[0].sent).toBeUndefined();
  });

  it('takes the inventory row of a destroyed copy with it', async () => {
    const id = await campaign([{ ice: [node('killer')] }]);
    const [character, deck, ice] = [randomUUID(), randomUUID(), randomUUID()];
    db.getDatabase().prepare('INSERT INTO characters (id, name, role, campaign_id, data, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run(character, SHEET.name, SHEET.role, id, JSON.stringify(SHEET), '2026-01-01', '2026-01-01');
    installKit(db, character);
    const add = db.getDatabase().prepare(`
      INSERT INTO character_inventory (id, character_id, item_key, item_name, item_category, item_data, quantity, purchase_price, acquired_at, equipped, slot)
      VALUES (?, ?, ?, ?, 'programs', ?, 1, 100, '2026-01-01T00:00:00.000Z', 1, NULL)`);
    add.run(deck, character, `programs:${SYN_PROGRAM_CYBERDECK.name}`, SYN_PROGRAM_CYBERDECK.name, '{}');
    add.run(ice, character, `programs:${DRAGON.name}`, DRAGON.name, JSON.stringify({ installed_on: deck }));
    await freshDive(service, dir, id, 'net');
    const loaded = (await run(id)).programs;
    expect(loaded).toMatchObject([{ name: 'Dragon', type: 'black_ice', status: 'ready', item_id: ice }]);
    await setRun(id, { programs: [{ ...loaded[0], status: 'rezzed', rez: { current: 1, max: 32 } }] });
    await service.endTurn(id, seq(0, 1, 9, 1, 1));
    expect(db.getDatabase().prepare('SELECT 1 FROM character_inventory WHERE id = ?').get(ice)).toBeUndefined();
  });

  it('does not reach a copy lying in wait on another floor', async () => {
    const id = await dive([{ ice: [node('killer')] }, {}], own('p1', DRAGON, { status: 'rezzed', lies_on: '1' }));
    const s = await service.endTurn(id, seq());
    expect(s.encounter_log.at(-2)).toContain('finds no program running');
    await setRun(id, { programs: [own('p1', DRAGON, { status: 'rezzed', lies_on: '1' }), wall('p2')] });
    expect((await service.endTurn(id, seq(0, 1, 9, 1, 1))).programs[0].rez!.current).toBe(32);
  });
});

describe('loaded and older runs', () => {
  it('a run from before #578 held it as an Attacker', async () => {
    const id = await dive([{}], own('p1', KILLER, { type: 'attacker', status: 'spent' }), own('p2', KILLER, { type: 'attacker' }));
    const s = (await service.getNetrunStatus(id))!;
    expect(s.programs.map((p) => [p.type, p.status])).toEqual([['black_ice', 'ready'], ['black_ice', 'ready']]);
    expect((await service.rezzProgram(id, { id: 'p1' })).program.lies_on).toBe('0');
  });
});
