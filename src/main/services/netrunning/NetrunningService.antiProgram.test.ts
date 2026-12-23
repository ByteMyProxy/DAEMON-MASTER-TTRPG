// #566: Anti-Program Black ICE attacks one Rezzed program against its DEF, and a Destroyed program leaves the deck and the
// inventory for good (Core PDF p.202, p.206-208, FAQ p.9). Invented [EXAMPLE] data.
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
import { BLACK_ICE_DATA_MISSING_ERROR } from '../../../shared/data/iceStats.js';
import {
  SYNTHETIC_CORE, SYN_ICE, SYN_PROGRAM_BOOSTER, SYN_PROGRAM_CYBERDECK, SYN_PROGRAM_DEFENDER, synIceNodeStats, writeSyntheticCore,
} from '../../../shared/data/__fixtures__/syntheticCatalog.js';
import type { RngFn } from '../../../shared/dice/index.js';
import type { ActiveProgram, ICENode, ICEType, NetrunState } from '../../../shared/types/netrun.js';
import type { CyberdeckLoadout, WorldState } from '../../../shared/types/session.js';

const RANK = 4;
const WALL = SYN_PROGRAM_DEFENDER.name;
const DECK = SYN_PROGRAM_CYBERDECK.name;
/** DEF 5. */
const TOUGH = { ...SYN_PROGRAM_BOOSTER, name: '[EXAMPLE] Bunker', stats: { atk: 0, def: 5, rez: 9 } };

let dir: string;
let db: DatabaseService;
let campaigns: CampaignManager;
let gds: GameDataService;
let service: NetrunningService;
const llm = { complete: vi.fn(), parseJSON: JSON.parse, getProvider: () => 'cli' as const } as unknown as LLMClient;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(process.env.DATA_DIR!, 'net-prey-'));
  db = new DatabaseService(path.join(dir, 'test.sqlite'));
  campaigns = new CampaignManager(db, dir);
  writeSyntheticCore(path.join(dir, 'expansions'), { programs: [...SYNTHETIC_CORE.programs, TOUGH] });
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
const setWorld = async (id: string, over: Partial<WorldState>) => writeJsonAtomic(wsPath(id), { ...await world(id), ...over }, dir);
const setRun = async (id: string, over: Partial<NetrunState>) => setWorld(id, { netrun_state: { ...await run(id), ...over } });
const node = (type: ICEType): ICENode => ({ name: SYN_ICE[type].name, type, status: 'active', ...synIceNodeStats(type) });
const copy = (id: string, name: string, over: Partial<ActiveProgram> = {}): ActiveProgram =>
  ({ id, name, type: 'defender', active: true, status: 'rezzed', rez: { current: 8, max: 8 }, slots: 1, ...over });
const states = async (id: string) => (await run(id)).programs.map((p) => [p.id, p.status, p.rez?.current]);
const lastAttack = (s: NetrunState) => s.encounter_log.filter((l) => l.startsWith('ICE ATTACK')).at(-1);

const SHEET = {
  name: '[EXAMPLE] V', role: 'Netrunner', role_ability_rank: RANK,
  stats: { INT: 8, REF: 7, DEX: 6, TECH: 5, COOL: 7, WILL: 8, LUCK: 5, MOVE: 6, BODY: 5, EMP: 6 },
  hp: { current: 40, max: 40 }, armor: { head_sp: { current: 0, max: 0 }, body_sp: { current: 0, max: 0 } },
  death_save: 5, critical_injuries: [],
};
async function campaign(...floors: ICENode[][]): Promise<string> {
  const c = await campaigns.create({ name: '[EXAMPLE] Prey', tone: 'gritty' });
  await writeJsonAtomic(wsPath(c.id), {
    character: SHEET, npcs: [], locations: [], facts: [], reputation: { base: 0, faction_modifiers: {} }, corpo_heat: { level: 0, decay: 0.1, sources: [] },
  }, dir);
  await service.saveArchitecture(c.id, 'net', floors.map((ice, i) => ({ level: String(i), floor_type: ice.length ? 'black_ice' as const : 'empty' as const, ice })));
  return c.id;
}
/** A dive on the floor of one Black ICE with the given programs. */
const dive = async (type: ICEType, ...programs: ActiveProgram[]) => {
  const id = await campaign([node(type)]);
  await freshDive(service, dir, id, 'net');
  await setRun(id, { programs });
  return id;
};

describe('the attack of Anti-Program Black ICE', () => {
  const KILLER = SYN_ICE.killer.stats;

  it('hits one Rezzed program at random: ATK + 1d10 against that program\'s DEF + 1d10', async () => {
    const id = await dive('killer', copy('p1', WALL, { status: 'derezzed' }), copy('p2', WALL), copy('p3', TOUGH.name));
    const s = await service.endTurn(id, seq(1, 2, 9, 1, 2)); // the second Rezzed one, its d10, the ICE's d10, 2d6
    expect(await states(id)).toEqual([['p1', 'derezzed', 8], ['p2', 'rezzed', 8], ['p3', 'rezzed', 5]]);
    expect(lastAttack(s)).toBe(`ICE ATTACK: Killer ATK ${KILLER.atk + 9} vs ${TOUGH.name} DEF ${5 + 2} — HIT: Killer EFFECT: 3 damage to ${TOUGH.name}`);
    expect(s.brain_damage).toBe(0);
  });

  it('a tie misses', async () => {
    const id = await dive('killer', copy('p1', TOUGH.name));
    const s = await service.endTurn(id, seq(0, 9, 5 + 9 - KILLER.atk));
    expect(lastAttack(s)).toMatch(/ — MISS$/);
    expect(await states(id)).toEqual([['p1', 'rezzed', 8]]);
  });

  it('with nothing Rezzed it rolls nothing and does nothing', async () => {
    const id = await dive('dragon', copy('p1', WALL, { status: 'ready' }), copy('p2', WALL, { status: 'derezzed' }));
    expect(lastAttack(await service.endTurn(id, seq()))).toBe('ICE ATTACK: Dragon finds no program running, nothing to attack');
  });

  it('what would Derezz it Destroys it, that copy only', async () => {
    const id = await dive('sabertooth', copy('p1', WALL), copy('p2', WALL));
    await service.endTurn(id, seq(1, 2, 9, 3, 3, 3));
    expect(await states(id)).toEqual([['p1', 'rezzed', 8], ['p2', 'destroyed', 0]]);
  });

  it('a won ambush strikes a Rezzed program at once', async () => {
    const id = await campaign([], [node('killer')]);
    await freshDive(service, dir, id, 'net');
    await setRun(id, { programs: [copy('p1', WALL)] });
    const s = await service.navigateToFloor(id, 1, seq(2, 9, 0, 1, 1));
    expect(s.programs[0].rez?.current).toBe(6);
  });
});

describe('Asp (Core PDF p.207)', () => {
  it('can destroy a Derezzed program, never hardware or one already gone', async () => {
    const id = await dive('asp', copy('p1', 'Box', { type: 'hardware' }), copy('p2', WALL, { status: 'destroyed' }), copy('p3', WALL, { status: 'derezzed' }));
    await service.endTurn(id, strikes());
    expect((await states(id)).map(([, status]) => status)).toEqual(['rezzed', 'destroyed', 'destroyed']);
  });
});

describe('a Destroyed program is gone for good', () => {
  const addRow = (character: string, name: string, over: { quantity?: number; equipped?: number; key?: string; at?: string } = {}) => {
    const id = randomUUID();
    db.getDatabase().prepare(`
      INSERT INTO character_inventory (id, character_id, item_key, item_name, item_category, item_data, quantity, purchase_price, acquired_at, equipped, slot)
      VALUES (?, ?, ?, ?, 'programs', '{}', ?, 100, ?, ?, NULL)
    `).run(id, character, over.key ?? `programs:${name}`, name, over.quantity ?? 1, over.at ?? '2026-01-02T00:00:00.000Z', over.equipped ?? 0);
    return id;
  };
  const rows = (character: string) => db.getDatabase()
    .prepare("SELECT id, quantity, equipped FROM character_inventory WHERE character_id = ? AND item_category = 'programs' AND item_name = ? ORDER BY acquired_at")
    .all(character, WALL) as { id: string; quantity: number; equipped: number }[];
  /** A campaign with a character row, its kit and a deck, on the way to an Asp on floor 1. */
  async function owner(loadout?: CyberdeckLoadout[]): Promise<{ id: string; character: string }> {
    const id = await campaign([], [node('asp')]);
    const character = randomUUID();
    db.getDatabase().prepare('INSERT INTO characters (id, name, role, campaign_id, data, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run(character, SHEET.name, SHEET.role, id, JSON.stringify(SHEET), '2026-01-01', '2026-01-01');
    installKit(db, character);
    addRow(character, DECK, { equipped: 1 });
    if (loadout) await setWorld(id, { cyberdeck_loadout: loadout });
    return { id, character };
  }
  /** Jacks in, meets the Asp (it destroys the first program), jacks out and in again. */
  async function lose(id: string): Promise<string[]> {
    await freshDive(service, dir, id, 'net');
    await service.navigateToFloor(id, 1, strikes());
    expect((await run(id)).programs[0].status).toBe('destroyed');
    await service.jackOutUnsafe(id);
    return (await service.jackIn(id, 'net')).programs.map((p) => p.name);
  }

  it('leaves the loadout and the inventory; the equipped row goes, a spare stays and is not installed', async () => {
    const { id, character } = await owner([{ deck: DECK, programs: [WALL, TOUGH.name] }, { deck: 'Other', programs: [WALL] }]);
    const spare = addRow(character, WALL);
    addRow(character, WALL, { equipped: 1, at: '2026-01-03T00:00:00.000Z' });
    addRow(character, TOUGH.name, { equipped: 1 });
    expect(await lose(id)).toEqual([TOUGH.name]);
    expect(rows(character)).toEqual([{ id: spare, quantity: 1, equipped: 0 }]);
    expect((await world(id)).cyberdeck_loadout).toEqual([{ deck: DECK, programs: [TOUGH.name] }, { deck: 'Other', programs: [WALL] }]);
  });

  it('a stack without a loadout entry loses one and the rest is not installed', async () => {
    const { id, character } = await owner();
    const stack = addRow(character, WALL, { quantity: 2, equipped: 1 });
    expect(await lose(id)).toEqual([]);
    expect(rows(character)).toEqual([{ id: stack, quantity: 1, equipped: 0 }]);
  });

  it('an unpriced row of the same name is left alone, and a program sold during the run blocks nothing', async () => {
    const { id, character } = await owner([{ deck: DECK, programs: [WALL] }]);
    const owned = addRow(character, WALL, { equipped: 1 });
    const unpriced = addRow(character, WALL, { equipped: 1, key: `unpriced:programs:${WALL}` });
    await freshDive(service, dir, id, 'net');
    db.getDatabase().prepare('DELETE FROM character_inventory WHERE id = ?').run(owned);
    await service.navigateToFloor(id, 1, strikes());
    expect((await run(id)).programs[0].status).toBe('destroyed');
    expect(rows(character).map((r) => r.id)).toEqual([unpriced]);
  });

  it('an ambush at Jack In counts too', async () => {
    const { id, character } = await owner([{ deck: DECK, programs: [WALL] }]);
    addRow(character, WALL);
    await service.saveArchitecture(id, 'trap', [{ level: '0', floor_type: 'black_ice', ice: [node('asp')] }]);
    expect((await service.jackIn(id, 'trap', undefined, strikes())).programs[0].status).toBe('destroyed');
    expect(rows(character)).toEqual([]);
    expect((await world(id)).cyberdeck_loadout).toEqual([{ deck: DECK, programs: [] }]);
  });

  it('a program destroyed when the queue starts a new Round leaves the inventory too', async () => {
    const { id, character } = await owner([{ deck: DECK, programs: [WALL] }]);
    addRow(character, WALL, { equipped: 1 });
    await freshDive(service, dir, id, 'net');
    await setRun(id, { current_floor: 1 });
    const encounters = new EncounterService(db);
    await service.withTurn(id, () => {
      encounters.start(id, SHEET.name);
      return encounters.rollInitiative(id, { playerRef: 6, playerTerms: [], playerArmorPenalty: 0 }, seq(5));
    }, strikes());
    expect((await run(id)).programs[0].status).toBe('destroyed');
    expect(rows(character)).toEqual([]);
    expect((await world(id)).cyberdeck_loadout).toEqual([{ deck: DECK, programs: [] }]);
  });

  it('a program whose book is turned off during the run still leaves the inventory', async () => {
    const { id, character } = await owner([{ deck: DECK, programs: [WALL] }]);
    addRow(character, WALL);
    await freshDive(service, dir, id, 'net');
    vi.spyOn(gds, 'getItemByKey').mockReturnValue(undefined);
    await service.navigateToFloor(id, 1, strikes());
    expect(rows(character)).toEqual([]);
  });

  it('a run ends with its character: the next one is never hit by it', async () => {
    const { id, character } = await owner([{ deck: DECK, programs: [WALL] }]);
    addRow(character, WALL);
    await freshDive(service, dir, id, 'net');
    const start = await world(id);
    await campaigns.unassignCharacter(id);
    expect((await world(id)).netrun_state).toBeUndefined();
    await writeJsonAtomic(wsPath(id), { ...start, character: null }, dir); // a run left over from before
    await campaigns.assignCharacter(id, SHEET as never);
    await expect(service.navigateToFloor(id, 1, strikes())).rejects.toThrow();
    expect((await world(id)).netrun_state).toBeUndefined();
  });

  it('an old run brought back by a snapshot takes nothing from the character that is there now', async () => {
    const { id, character } = await owner([{ deck: DECK, programs: [WALL] }]);
    addRow(character, WALL);
    await freshDive(service, dir, id, 'net');
    expect((await run(id)).runner_id).toBe(character);
    await setRun(id, { runner_id: randomUUID() });
    await service.navigateToFloor(id, 1, strikes());
    expect((await run(id)).programs[0].status).toBe('destroyed');
    expect(rows(character)).toHaveLength(1);
    expect((await world(id)).cyberdeck_loadout).toEqual([{ deck: DECK, programs: [WALL] }]);
  });

  it('a run that cannot be saved keeps the program', async () => {
    const { id, character } = await owner([{ deck: DECK, programs: [WALL] }]);
    addRow(character, WALL);
    await freshDive(service, dir, id, 'net');
    await setRun(id, { turn_number: -1.5 });
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    await expect(service.navigateToFloor(id, 1, strikes())).rejects.toMatchObject({ statusCode: 400 });
    expect(rows(character)).toHaveLength(1);
    expect((await world(id)).cyberdeck_loadout).toEqual([{ deck: DECK, programs: [WALL] }]);
  });

  it('without a character row it leaves the sheet\'s gear and every deck that has more copies than are left', async () => {
    const id = await campaign([], [node('asp')]);
    await setWorld(id, {
      character: { ...SHEET, gear: [{}, { name: WALL }, 'Rope', { name: WALL }] } as unknown as WorldState['character'],
      cyberdeck_loadout: [{ deck: 'A', programs: [WALL, TOUGH.name] }, { deck: 'B', programs: [WALL, WALL] }],
    });
    await service.jackIn(id, 'net', 'A');
    await service.navigateToFloor(id, 1, strikes());
    const ws = await world(id);
    expect(ws.character!.gear).toEqual([{}, 'Rope', { name: WALL }]);
    expect(ws.cyberdeck_loadout).toEqual([{ deck: 'A', programs: [TOUGH.name] }, { deck: 'B', programs: [WALL] }]);
  });
});

describe('catalog data that is missing (#252)', () => {
  it('an unreadable class or dice: no jack-in and no import', async () => {
    const id = await campaign([node('killer')]);
    for (const over of [{ class: 'Black ICE' }, { effect: '[EXAMPLE] Bites a Program.' }]) {
      vi.spyOn(gds, 'getBlackICEByType').mockReturnValue({ ...SYN_ICE.killer, ...over });
      await expect(service.jackIn(id, 'net')).rejects.toMatchObject({ statusCode: 409, message: BLACK_ICE_DATA_MISSING_ERROR });
      await expect(service.importArchitecture(id, 'gm', [{ type: 'ice', name: 'Killer' }])).rejects.toMatchObject({ statusCode: 409 });
    }
  });

  it('an Anti-Personnel class on an ICE without an effect rule: said in the log, nothing made up', async () => {
    const id = await dive('killer', copy('p1', WALL));
    vi.spyOn(gds, 'getBlackICEByType').mockReturnValue({ ...SYN_ICE.killer, class: 'Anti-Personnel Black ICE' });
    const s = await service.endTurn(id, strikes());
    expect(lastAttack(s)).toContain('EFFECT: none, its effect has no rule');
    expect([s.brain_damage, s.programs[0].status]).toEqual([0, 'rezzed']);
  });

  it('a book removed during the run: the Turn goes on, the ICE does nothing', async () => {
    const id = await dive('killer', copy('p1', WALL));
    const encounters = new EncounterService(db);
    vi.spyOn(gds, 'getProgramByName').mockReturnValue(undefined);
    expect(lastAttack(await service.endTurn(id, seq(0)))).toBe(`ICE ATTACK: Killer does nothing, the data of ${WALL} is missing from the catalog`);
    vi.spyOn(gds, 'getBlackICEByType').mockReturnValue(undefined);
    expect(lastAttack(await service.endTurn(id, seq()))).toMatch(/does nothing, its data is missing from the catalog$/);
    expect(await states(id)).toEqual([['p1', 'rezzed', 8]]);
    await service.withTurn(id, () => {
      encounters.start(id, SHEET.name);
      return encounters.rollInitiative(id, { playerRef: 6, playerTerms: [], playerArmorPenalty: 0 }, seq(5));
    }, seq());
    expect(lastAttack(await run(id))).toContain('does nothing');
  });
});
