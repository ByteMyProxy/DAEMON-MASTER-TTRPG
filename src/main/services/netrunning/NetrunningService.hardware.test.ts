// #571: cyberdeck hardware in a run: Backup Drive, DNA Lock, Insulated Wiring, KRASH Barrier (Core PDF p.209, p.350, p.369).
// Real SQLite, inventory and world state; invented [EXAMPLE] pieces.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { randomUUID } from 'crypto';
import fs from 'fs';
import path from 'path';
import { NetrunningService } from './NetrunningService.js';
import { freshDive, installKit, strikes } from './__fixtures__/dive.js';
import { CampaignManager } from '../campaign/CampaignManager.js';
import { CombatService } from '../combat/CombatService.js';
import { EncounterService } from '../combat/EncounterService.js';
import { DatabaseService } from '../database/sqlite.js';
import { GameDataService } from '../GameDataService.js';
import type { LLMClient } from '../llm/LLMClient.js';
import { readJson, writeJsonAtomic } from '../../utils/json.js';
import {
  SYNTHETIC_CORE, SYN_HARDWARE, SYN_ICE, SYN_PROGRAM_BOOSTER, SYN_PROGRAM_CYBERDECK, SYN_PROGRAM_DEFENDER, synIceNodeStats, writeSyntheticCore,
} from '../../../shared/data/__fixtures__/syntheticCatalog.js';
import { DECK_ERRORS } from '../../../shared/netrunning/deck.js';
import { NETRUN_ERRORS } from '../../../shared/netrunning/rules.js';
import type { ICENode, ICEType, NetrunState } from '../../../shared/types/netrun.js';
import type { WorldState } from '../../../shared/types/session.js';

type Piece = keyof typeof SYN_HARDWARE;
const WALL = SYN_PROGRAM_DEFENDER.name; // REZ 8
const SCAN = SYN_PROGRAM_BOOSTER.name;
const SUIT = 'Bodyweight Suit';
const HOUND = SYN_ICE.raven.name;
const LOCK_DV = 14;
const LOCK_SKILL = 'Electronics/Security Tech';

let dir: string;
let db: DatabaseService;
let campaigns: CampaignManager;
let combat: CombatService;
let encounters: EncounterService;
let service: NetrunningService;
const llm = { complete: vi.fn(), parseJSON: JSON.parse, getProvider: () => 'cli' as const } as unknown as LLMClient;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(process.env.DATA_DIR!, 'net-hardware-'));
  db = new DatabaseService(path.join(dir, 'test.sqlite'));
  campaigns = new CampaignManager(db, dir);
  writeSyntheticCore(path.join(dir, 'expansions'), { programs: [...SYNTHETIC_CORE.programs, ...Object.values(SYN_HARDWARE)] });
  const gds = new GameDataService(undefined, { expansionsDir: path.join(dir, 'expansions') });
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

const wsPath = (id: string) => path.join(dir, 'campaigns', id, 'world-state.json'); // nosemgrep: javascript.lang.security.audit.path-traversal.path-join-resolve-traversal.path-join-resolve-traversal -- test fixture ids
const world = (id: string) => readJson<WorldState>(wsPath(id), {} as WorldState, dir);
const run = async (id: string) => (await world(id)).netrun_state!;
const setWorld = async (id: string, over: Partial<WorldState>) => writeJsonAtomic(wsPath(id), { ...await world(id), ...over }, dir);
const setRun = async (id: string, over: Partial<NetrunState>) => setWorld(id, { netrun_state: { ...await run(id), ...over } });
const node = (type: ICEType): ICENode => ({ name: SYN_ICE[type].name, type, status: 'active', ...synIceNodeStats(type) });
const refused = (p: Promise<unknown>, message: string) => expect(p).rejects.toMatchObject({ statusCode: 409, message });
const names = (list?: { name: string }[]) => (list ?? []).map((p) => p.name);
const log = (s: NetrunState) => s.encounter_log.join('\n');

const SHEET = {
  name: '[EXAMPLE] V', role: 'Netrunner', role_ability_rank: 4,
  stats: { INT: 8, REF: 7, DEX: 6, TECH: 5, COOL: 7, WILL: 8, LUCK: 5, MOVE: 6, BODY: 5, EMP: 6 }, skills: [{ name: LOCK_SKILL, level: 4, stat: 'TECH' }],
  hp: { current: 60, max: 60 }, armor: { head_sp: { current: 0, max: 0 }, body_sp: { current: 0, max: 0 } },
  death_save: 5, critical_injuries: [],
};

/** A campaign with a Netrunner, the kit and a deck; the first floor is empty, `ice` waits on the second. */
async function owner(ice: ICEType, ...pieces: Piece[]) {
  const { id } = await campaigns.create({ name: '[EXAMPLE] Hardware', tone: 'gritty' });
  await writeJsonAtomic(wsPath(id), {
    character: SHEET, npcs: [], locations: [], facts: [], reputation: { base: 0, faction_modifiers: {} }, corpo_heat: { level: 0, decay: 0.1, sources: [] },
  }, dir);
  await service.saveArchitecture(id, 'net', [{ level: '1', floor_type: 'empty', ice: [] }, { level: '2', floor_type: 'black_ice', ice: [node(ice)] }]);
  const who = randomUUID();
  db.getDatabase().prepare('INSERT INTO characters (id, name, role, campaign_id, data, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
    .run(who, SHEET.name, SHEET.role, id, JSON.stringify(SHEET), '2026-01-01', '2026-01-01');
  installKit(db, who);
  let n = 0;
  const add = (name: string, data: Record<string, unknown> = {}, category = 'programs'): string => {
    const row = randomUUID();
    db.getDatabase().prepare(`
      INSERT INTO character_inventory (id, character_id, item_key, item_name, item_category, item_data, quantity, purchase_price, acquired_at, equipped, slot)
      VALUES (?, ?, ?, ?, ?, ?, 1, 100, ?, ?, NULL)
    `).run(row, who, `${category}:${name}`, name, category, JSON.stringify(data), `2026-01-02T00:00:${String(n++).padStart(2, '0')}.000Z`, 'installed_on' in data || category === 'armor' ? 1 : 0);
    return row;
  };
  const deck = add(SYN_PROGRAM_CYBERDECK.name);
  const on = (name: string, data: Record<string, unknown> = {}) => add(name, { installed_on: deck, ...data });
  const hardware = pieces.map((p) => on(SYN_HARDWARE[p].name));
  return { id, who, deck, add, on, hardware };
}
const row = (id: string) => {
  const found = db.getDatabase().prepare('SELECT equipped, item_data FROM character_inventory WHERE id = ?').get(id) as { equipped: number; item_data: string } | undefined;
  return found && { equipped: found.equipped, ...(JSON.parse(found.item_data) as object) };
};
const meet = async (id: string, d6 = 3) => {
  await freshDive(service, dir, id, 'net');
  return service.navigateToFloor(id, 1, strikes(d6));
};
/** A new Turn: the runner may take a Meat Action again. */
const fresh = (id: string) => setRun(id, { turn_action: undefined, net_actions_remaining: 3 });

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

describe('what is on the deck at jack-in', () => {
  it('hardware is not a program, and the piece in a worn suit is marked', async () => {
    const { id, on, add } = await owner('skunk', 'range', 'barrier');
    on(WALL);
    add(SUIT, { is_set: true, covers: ['head', 'body'] }, 'armor');
    const s = await service.jackIn(id, 'net');
    expect(names(s.programs)).toEqual([WALL]);
    expect(s.hardware).toEqual([
      { name: SYN_HARDWARE.range.name, slots: 1, item_id: expect.any(String), in_suit: true },
      { name: SYN_HARDWARE.barrier.name, slots: 2, item_id: expect.any(String) },
    ]);
  });

  it('without a character row the sheet\'s hardware is loaded after the programs, within the slots', async () => {
    const { id, who } = await owner('skunk');
    db.getDatabase().prepare('UPDATE characters SET campaign_id = NULL WHERE id = ?').run(who);
    await setWorld(id, { cyberdeck_loadout: [{ deck: SYN_PROGRAM_CYBERDECK.name, programs: [WALL, SYN_HARDWARE.drive.name, SYN_HARDWARE.barrier.name, SCAN, SCAN] }] });
    const s = await service.jackIn(id, 'net', SYN_PROGRAM_CYBERDECK.name);
    expect([names(s.programs), names(s.hardware)]).toEqual([[WALL, SCAN, SCAN], [SYN_HARDWARE.drive.name]]);
  });
});

describe('Backup Drive', () => {
  it('without one an Asp takes the program for good; with one the program stays owned, off the deck, in the drive', async () => {
    const bare = await owner('asp');
    const lost = bare.on(WALL);
    expect((await meet(bare.id)).programs[0].status).toBe('destroyed');
    expect(row(lost)).toBeUndefined();

    const { id, on, hardware } = await owner('asp', 'drive');
    const wall = on(WALL);
    const s = await meet(id);
    expect([s.programs, names(s.saved_programs)]).toEqual([[], [WALL]]);
    expect(s.saved_programs![0]).toMatchObject({ item_id: wall, status: 'ready', rez: { current: 8, max: 8 } });
    expect(log(s)).toContain(`${WALL} is saved in the Backup Drive`);
    expect(row(wall)).toEqual({ equipped: 0, saved_on: hardware[0] });
  });

  it('Anti-Program Black ICE: saved as it was just before the hit, and put back like that', async () => {
    const { id, on, deck } = await owner('sabertooth', 'drive');
    const wall = on(WALL);
    await freshDive(service, dir, id, 'net');
    await setRun(id, { programs: (await run(id)).programs.map((p) => ({ ...p, active: true, status: 'rezzed' as const, rez: { current: 5, max: 8 } })) });
    const s = await service.navigateToFloor(id, 1, strikes(6));
    expect(s.saved_programs![0]).toMatchObject({ status: 'rezzed', rez: { current: 5, max: 8 } });
    await fresh(id);
    const back = await service.restorePrograms(id);
    expect(back.restored).toEqual([WALL]);
    expect(back.state).toMatchObject({ turn_action: 'meat', saved_programs: [], programs: [{ item_id: wall, status: 'rezzed', rez: { current: 5, max: 8 } }] });
    expect(row(wall)).toEqual({ equipped: 1, installed_on: deck });
    await refused(service.restorePrograms(id), NETRUN_ERRORS.MEAT_USED);
  });

  it('Black ICE on the deck is not saved', async () => {
    const { id, on } = await owner('asp', 'drive');
    const own = on(HOUND);
    const s = await meet(id);
    expect([s.programs[0].status, s.saved_programs ?? []]).toEqual(['destroyed', []]);
    expect(row(own)).toBeUndefined();
  });

  it('a drive no longer on the deck of the run saves nothing', async () => {
    const { id, on, hardware } = await owner('asp', 'drive');
    const wall = on(WALL);
    await freshDive(service, dir, id, 'net');
    db.getDatabase().prepare("UPDATE character_inventory SET equipped = 0, item_data = '{}' WHERE id = ?").run(hardware[0]);
    await service.navigateToFloor(id, 1, strikes());
    expect(row(wall)).toBeUndefined();
  });

  it('a run that cannot be saved leaves the program on the deck', async () => {
    const { id, on, deck } = await owner('asp', 'drive');
    const wall = on(WALL);
    await freshDive(service, dir, id, 'net');
    await setRun(id, { turn_number: -1.5 });
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    await expect(service.navigateToFloor(id, 1, strikes())).rejects.toMatchObject({ statusCode: 400 });
    expect(row(wall)).toEqual({ equipped: 1, installed_on: deck });
  });

  it('after the run it is put back without one, and a new run knows what the drive still holds', async () => {
    const { id, on, deck } = await owner('asp', 'drive');
    const wall = on(WALL);
    await meet(id);
    await service.jackOutSafe(id);
    const again = await service.jackIn(id, 'net');
    expect([names(again.programs), names(again.saved_programs)]).toEqual([[], [WALL]]);
    await service.jackOutSafe(id);
    expect((await service.restorePrograms(id)).restored).toEqual([WALL]);
    expect(row(wall)).toEqual({ equipped: 1, installed_on: deck });
    expect(names((await service.jackIn(id, 'net')).programs)).toEqual([WALL]);
    await refused(service.restorePrograms(id), NETRUN_ERRORS.NET_TAKEN);
  });

  it('nothing saved, and no room left on the deck', async () => {
    const { id, on, hardware } = await owner('asp', 'drive');
    await refused(service.restorePrograms(id), NETRUN_ERRORS.NOTHING_SAVED);
    for (let i = 0; i < 4; i++) on(SCAN);
    const wall = on(WALL);
    db.getDatabase().prepare('UPDATE character_inventory SET equipped = 0, item_data = ? WHERE id = ?').run(JSON.stringify({ saved_on: hardware[0] }), wall);
    await refused(service.restorePrograms(id), DECK_ERRORS.NO_ROOM);
    expect(row(wall)).toEqual({ equipped: 0, saved_on: hardware[0] });
  });

  it('#546: nothing goes back onto a deck in a Cyberarm that is off', async () => {
    const { id, on, deck, hardware } = await owner('asp', 'drive');
    const wall = on(WALL);
    db.getDatabase().prepare('UPDATE character_inventory SET equipped = 0, item_data = ? WHERE id = ?').run(JSON.stringify({ saved_on: hardware[0] }), wall);
    const link = (json: string | null) => db.getDatabase()
      .prepare(json === null ? "UPDATE character_inventory SET item_data = json_remove(item_data, '$.loose_arm') WHERE id = ?" : `UPDATE character_inventory SET item_data = json_set(item_data, '$.loose_arm', json('${json}')) WHERE id = ?`).run(deck);
    link('{"arm":"x","side":"left"}');
    await expect(service.restorePrograms(id)).rejects.toThrow();
    expect(row(wall)).toEqual({ equipped: 0, saved_on: hardware[0] });
    link(null);
    expect((await service.restorePrograms(id)).restored).toEqual([WALL]);
  });

  it('in a fight after the run it is the Meat Action of the character\'s own Turn', async () => {
    const { id, on } = await owner('asp', 'drive');
    on(WALL);
    on(SCAN);
    await meet(id);
    await service.jackOutSafe(id);
    fight(id);
    expect((await service.restorePrograms(id)).restored).toEqual([WALL]);
    await refused(service.restorePrograms(id), NETRUN_ERRORS.MEAT_USED);
    await passTurn(id);
    await refused(service.restorePrograms(id), NETRUN_ERRORS.NOT_YOUR_TURN);
  });

  it('a second Defender of the name comes back not running (Core PDF p.204)', async () => {
    const { id, on } = await owner('asp', 'drive');
    on(WALL);
    on(WALL);
    await freshDive(service, dir, id, 'net');
    const [first, second] = (await run(id)).programs;
    await setRun(id, { programs: [{ ...first, active: true, status: 'rezzed' }, second] });
    await service.navigateToFloor(id, 1, strikes());
    await fresh(id);
    await setRun(id, { programs: (await run(id)).programs.map((p) => ({ ...p, active: true, status: 'rezzed' as const })) });
    expect((await service.restorePrograms(id)).state!.programs.map((p) => p.status)).toEqual(['rezzed', 'ready']);
  });

  it('without a character row the run alone holds it, and it comes back at the next jack-in', async () => {
    const { id, who } = await owner('asp');
    db.getDatabase().prepare('UPDATE characters SET campaign_id = NULL WHERE id = ?').run(who);
    await setWorld(id, { cyberdeck_loadout: [{ deck: SYN_PROGRAM_CYBERDECK.name, programs: [WALL, SYN_HARDWARE.drive.name] }] });
    await service.jackIn(id, 'net', SYN_PROGRAM_CYBERDECK.name);
    await fresh(id);
    expect(names((await service.navigateToFloor(id, 1, strikes())).saved_programs)).toEqual([WALL]);
    expect((await world(id)).cyberdeck_loadout![0].programs).toContain(WALL);
    await fresh(id);
    // The list is full, but one of its copies is Destroyed
    const { programs, saved_programs } = await run(id);
    await setRun(id, { programs: Array.from({ length: 20 }, (_, i) => ({ ...saved_programs![0], id: `p${i + 30}`, slots: 0, status: i === 0 ? 'destroyed' as const : 'ready' as const })) });
    expect((await service.restorePrograms(id)).restored).toEqual([WALL]);
    await setRun(id, { programs, saved_programs });
    await fresh(id);
    expect(names((await service.restorePrograms(id)).state!.programs)).toEqual([WALL]);
  });
});

describe('Insulated Wiring', () => {
  const burns = (s: NetrunState) => s.status_effects.some((e) => e.type === 'cyberdeck_fire');

  it('a Hellhound does its damage but sets nothing on fire, on the way out neither', async () => {
    expect(burns(await meet((await owner('hellhound')).id))).toBe(true);
    const { id } = await owner('hellhound', 'insulated');
    const s = await meet(id);
    expect([burns(s), s.brain_damage]).toEqual([false, 6]);
    expect(log(s)).toContain(`${SYN_HARDWARE.insulated.name}: the cyberdeck does not catch fire`);
    expect(burns(await service.jackOutUnsafe(id, strikes()))).toBe(false);
  });
});

describe('KRASH Barrier', () => {
  it('a Giant does its damage but the runner stays', async () => {
    expect((await meet((await owner('giant')).id)).active).toBe(false);
    const { id } = await owner('giant', 'barrier');
    const s = await meet(id);
    expect([s.active, s.brain_damage]).toEqual([true, 9]);
    expect(log(s)).toContain(`${SYN_HARDWARE.barrier.name}: no forced Jack Out`);
    expect((await service.jackOutUnsafe(id, strikes())).active).toBe(false);
  });
});

describe('DNA Lock', () => {
  const locked = async () => {
    const own = await owner('skunk');
    const lock = own.on(SYN_HARDWARE.lock.name, { locked_to: randomUUID() });
    return { ...own, lock };
  };

  it('keeps out who it does not know: no jack-in, until a check against its DV', async () => {
    const { id, who, deck, lock } = await locked();
    await refused(service.jackIn(id, 'net'), DECK_ERRORS.DECK_LOCKED);
    // TECH 5 + skill 4 + 1d10 has to beat the DV
    expect(await service.unlockDeck(id, deck, () => LOCK_DV - 9)).toMatchObject({ unlocked: false, dv: LOCK_DV, roll: { total: LOCK_DV } });
    await refused(service.jackIn(id, 'net'), DECK_ERRORS.DECK_LOCKED);
    expect(await service.unlockDeck(id, deck, () => LOCK_DV - 8)).toMatchObject({ unlocked: true });
    expect(row(lock)).toEqual({ equipped: 1, installed_on: deck, locked_to: who });
    expect((await service.jackIn(id, 'net')).active).toBe(true);
    await refused(service.unlockDeck(id, deck), DECK_ERRORS.NOT_LOCKED);
  });

  it('in a fight one try is the Meat Action of the character\'s own Turn', async () => {
    const { id, who, deck, lock } = await locked();
    fight(id);
    expect((await service.unlockDeck(id, deck, () => 2)).unlocked).toBe(false);
    await refused(service.unlockDeck(id, deck, () => 9), NETRUN_ERRORS.MEAT_USED);
    await passTurn(id);
    await refused(service.unlockDeck(id, deck, () => 9), NETRUN_ERRORS.NOT_YOUR_TURN);
    expect(row(lock)).not.toMatchObject({ locked_to: who });
    await passTurn(id);
    expect((await service.unlockDeck(id, deck, () => 9)).unlocked).toBe(true);
  });

  it('a deck that is not owned, and a run on another deck', async () => {
    const { id, deck, add } = await locked();
    await expect(service.unlockDeck(id, randomUUID())).rejects.toMatchObject({ statusCode: 404 });
    await service.jackIn(id, 'net', add(SYN_PROGRAM_CYBERDECK.name));
    await refused(service.unlockDeck(id, deck), DECK_ERRORS.UNLOCK_IN_RUN);
  });
});

it('what a run uses is not for sale until Jack Out, hardware included', async () => {
  const { id, who, hardware } = await owner('skunk', 'range');
  await service.jackIn(id, 'net');
  await refused(combat.assertNotInRun(who, hardware[0]), DECK_ERRORS.SALE_IN_RUN);
  await service.jackOutSafe(id);
  await expect(combat.assertNotInRun(who, hardware[0])).resolves.toBeUndefined();
});
