// #574: the Interface Abilities act (Core PDF p.200-201): Cloak, Pathfinder, Control, Eye-Dee and Virus.
// Real SQLite and world state; invented [EXAMPLE] data.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import fs from 'fs';
import path from 'path';
import { NetrunningService, DEVICE_ERROR, VIRUS_FLOOR_ERROR } from './NetrunningService.js';
import { freshDive } from './__fixtures__/dive.js';
import { CampaignManager } from '../campaign/CampaignManager.js';
import { CombatService } from '../combat/CombatService.js';
import { EncounterService } from '../combat/EncounterService.js';
import { DatabaseService } from '../database/sqlite.js';
import { GameDataService } from '../GameDataService.js';
import type { LLMClient } from '../llm/LLMClient.js';
import { readJson, writeJsonAtomic } from '../../utils/json.js';
import { SYN_ICE, SYN_PROGRAM_BOOSTER, writeSyntheticCore } from '../../../shared/data/__fixtures__/syntheticCatalog.js';
import { NETRUN_ERRORS } from '../../../shared/netrunning/rules.js';
import type { RngFn } from '../../../shared/dice/index.js';
import type { ActiveProgram, NetFloor, NetrunState } from '../../../shared/types/netrun.js';
import type { WorldState } from '../../../shared/types/session.js';

const RANK = 4;
let dir: string;
let db: DatabaseService;
let campaigns: CampaignManager;
let service: NetrunningService;
const complete = vi.fn();
const llm = { complete, parseJSON: JSON.parse, getProvider: () => 'cli' as const } as unknown as LLMClient;

/** `overrides` replace catalog categories (an empty table, a reworded Booster). */
function start(overrides: Parameters<typeof writeSyntheticCore>[1] = {}): void {
  dir = fs.mkdtempSync(path.join(process.env.DATA_DIR!, 'net-ability-'));
  db = new DatabaseService(path.join(dir, 'test.sqlite'));
  campaigns = new CampaignManager(db, dir);
  writeSyntheticCore(path.join(dir, 'expansions'), overrides);
  const gds = new GameDataService(undefined, { expansionsDir: path.join(dir, 'expansions') });
  gds.init();
  service = new NetrunningService(db, campaigns, llm, gds, dir, new CombatService(db, campaigns, gds, dir), new EncounterService(db));
}
function stop(): void {
  db.close();
  fs.rmSync(dir, { recursive: true, force: true });
}
const restart = (overrides: Parameters<typeof writeSyntheticCore>[1]) => { stop(); start(overrides); };
beforeEach(() => { complete.mockReset(); start(); });
afterEach(stop);

const wsPath = (id: string) => path.join(dir, 'campaigns', id, 'world-state.json'); // nosemgrep: javascript.lang.security.audit.path-traversal.path-join-resolve-traversal.path-join-resolve-traversal -- test fixture ids
const world = (id: string) => readJson<WorldState>(wsPath(id), {} as WorldState, dir);
const run = async (id: string) => (await world(id)).netrun_state!;
const setWorld = async (id: string, over: Partial<WorldState>) => writeJsonAtomic(wsPath(id), { ...await world(id), ...over }, dir);
const setRun = async (id: string, over: Partial<NetrunState>) => setWorld(id, { netrun_state: { ...await run(id), ...over } });
const refused = (p: Promise<unknown>, message: string, statusCode = 409) => expect(p).rejects.toMatchObject({ statusCode, message });
const d10 = (value: number): RngFn => () => value;

const SHEET = {
  name: '[EXAMPLE] V', role: 'Netrunner', role_ability_rank: RANK,
  stats: { INT: 8, REF: 7, DEX: 6, TECH: 5, COOL: 7, WILL: 8, LUCK: 5, MOVE: 6, BODY: 5, EMP: 6 },
  hp: { current: 60, max: 60 }, armor: { head_sp: { current: 0, max: 0 }, body_sp: { current: 0, max: 0 } },
  death_save: 5, critical_injuries: [],
};
const floor = (level: string, over: Partial<NetFloor> = {}): NetFloor => ({ level, floor_type: 'empty', ice: [], ...over });
const TURRET = '[EXAMPLE] Turret';
const FILE = floor('2', { floor_type: 'file', dv: 9, files: ['[EXAMPLE] Ledger'], data: '[EXAMPLE] names of buyers', value: 'fixer' });
const NODE = floor('3', { floor_type: 'control_node', dv: 9, controls: [TURRET, '[EXAMPLE] Door'] });
/** 1, a File on 2, a Control Node on 3, the lowest floor 4. */
const SITE = [floor('1'), FILE, NODE, floor('4')];

async function campaign(floors: NetFloor[] = SITE): Promise<string> {
  const { id } = await campaigns.create({ name: '[EXAMPLE] Site', tone: 'gritty' });
  await writeJsonAtomic(wsPath(id), {
    character: SHEET, npcs: [], locations: [], facts: [], reputation: { base: 0, faction_modifiers: {} }, corpo_heat: { level: 0, decay: 0.1, sources: [] },
  }, dir);
  await service.saveArchitecture(id, 'net', floors);
  return id;
}
/** Jacked in, at the start of a Turn, on the floor at `index`. */
async function standingOn(index: number, floors?: NetFloor[]): Promise<string> {
  const id = await campaign(floors);
  await freshDive(service, dir, id, 'net');
  for (let i = 0; i < index; i++) await service.moveFloor(id, 'up');
  return id;
}
/** The d10 that makes a check `total`. */
const total = (n: number) => d10(n - RANK);
const file = async (id: string) => (await service.loadArchitectureFile(id, 'net'))!;
const lastLog = async (id: string) => (await run(id)).encounter_log.at(-1);

describe('every ability', () => {
  it('is one check with its own Boosters and the wound term once, for one NET Action', async () => {
    stop(); start({ programs: [{ ...SYN_PROGRAM_BOOSTER, effect: 'Increases synthetic Cloak checks by +3.' }] });
    const id = await standingOn(2);
    const booster: ActiveProgram = { id: 'p1', name: SYN_PROGRAM_BOOSTER.name, type: 'booster', active: true, status: 'rezzed', rez: { current: 6, max: 6 }, slots: 1 };
    await setRun(id, { programs: [booster] });
    await setWorld(id, { character: { ...SHEET, hp: { current: 10, max: 60 } } as never });
    const cloak = await service.useAbility(id, 'cloak', d10(5));
    expect(cloak.roll.applied_modifiers.map((t) => [t.source, t.value])).toEqual([['program', 3], ['wound', -2]]);
    expect(cloak.roll.total).toBe(10);
    const control = await service.useAbility(id, 'control', d10(5));
    expect(control.roll.applied_modifiers.map((t) => t.source)).toEqual(['wound']);
    expect((await run(id)).net_actions_remaining).toBe(1);
  });

  it('refusals cost nothing and log nothing', async () => {
    const id = await standingOn(3);
    const before = await run(id);
    await refused(service.useAbility(id, 'pathfinder'), NETRUN_ERRORS.NOTHING_BELOW);
    await refused(service.useAbility(id, 'eye-dee'), NETRUN_ERRORS.NO_FILE);
    await refused(service.useAbility(id, 'control'), NETRUN_ERRORS.NO_NODE);
    await refused(service.operateNode(id, '3'), NETRUN_ERRORS.NODE_NOT_HELD);
    await refused(service.workOnVirus(id), NETRUN_ERRORS.NO_VIRUS);
    expect(await run(id)).toEqual(before);
    await setRun(id, { net_actions_remaining: 0 });
    await refused(service.useAbility(id, 'cloak'), NETRUN_ERRORS.NO_NET_ACTIONS);
    expect((await run(id)).cloak_dv).toBeUndefined();
  });
});

describe('Cloak', () => {
  it.each([[1], [9]])('d10 %i: its check is the DV to find the traces, in the run, the dive log, the history and the list', async (die) => {
    const id = await standingOn(0);
    if (die === 1) await setWorld(id, { character: { ...SHEET, hp: { current: 0, max: 60 } } as never });
    let first = true;
    const { roll } = await service.useAbility(id, 'cloak', () => (first ? (first = false, die) : 6)); // a natural 1 also subtracts a d10
    expect((await run(id)).cloak_dv).toBe(roll.total);
    if (die === 1) expect(roll.total).toBeLessThan(0);
    await service.jackOutUnsafe(id);
    await vi.waitFor(async () => expect((await file(id)).dive_logs[0]).toMatchObject({ active_cloak_dv: roll.total, key_actions: [{ type: 'cloak_roll' }] }));
    expect(await service.getDiveHistory(id, 'net')).toMatchObject({ active_cloak_dv: roll.total });
    expect((await service.listArchitecturesWithMeta(id))[0].cloak_dv).toBe(roll.total);
  });

  it('without one the traces are found: null, not a number', async () => {
    const id = await standingOn(0);
    await service.jackOutUnsafe(id);
    await vi.waitFor(async () => expect((await file(id)).dive_logs[0]).toMatchObject({ active_cloak_dv: null }));
    expect((await service.listArchitecturesWithMeta(id))[0].cloak_dv).toBeNull();
  });
});

describe('Pathfinder', () => {
  it('shows only the floors the check reaches, and the answer never says a DV', async () => {
    const id = await standingOn(0, [floor('1'), floor('2'), floor('3', { floor_type: 'password', dv: 17 }), floor('4')]);
    const { log } = await service.useAbility(id, 'pathfinder', total(9));
    expect(log).toBe('PATHFINDER: You 9 — you see floors 2, 3');
    expect((await run(id)).scouted_floors).toEqual(expect.arrayContaining(['2', '3']));
    expect((await run(id)).scouted_floors).not.toContain('4');
    expect(JSON.stringify((await run(id)).encounter_log)).not.toContain('17');
  });
});

describe('Control', () => {
  it('a tie resists; taken, the node is operated from any floor, once per Turn, a NET Action each time', async () => {
    const id = await standingOn(2);
    expect(await service.useAbility(id, 'control', total(9))).toMatchObject({ success: false, log: 'CONTROL: You 9 on floor 3 — IT RESISTS' });
    await refused(service.operateNode(id, '3', TURRET), NETRUN_ERRORS.NODE_NOT_HELD);
    expect(await service.useAbility(id, 'control', total(10))).toMatchObject({ success: true });
    await refused(service.useAbility(id, 'control', total(12)), NETRUN_ERRORS.NODE_HELD);
    await service.moveFloor(id, 'down');
    await refused(service.operateNode(id, '3', '[EXAMPLE] Fridge'), DEVICE_ERROR, 400);
    const used = await service.operateNode(id, '3', TURRET);
    expect(used).toMatchObject({ net_actions_remaining: 0, floors: [{}, {}, { operated: true, control: { by: 'runner', check: 10 } }, {}] });
    expect(used.nodes_used).toEqual(['net/3']);
    expect(used.encounter_log.at(-1)).toBe(`CONTROL: You operate ${TURRET} on floor 3`);
    await refused(service.operateNode(id, '3'), NETRUN_ERRORS.NODE_USED);
    await service.endTurn(id);
    expect((await service.operateNode(id, '3')).net_actions_remaining).toBe(2);
  });

  it('a node somebody else holds is taken by beating their check, not its DV', async () => {
    const id = await standingOn(2);
    await setRun(id, { floors: (await run(id)).floors.map((f) => (f.level === '3' ? { ...f, control: { by: '[EXAMPLE] Rival', check: 12 } } : f)) });
    expect((await service.useAbility(id, 'control', total(12))).success).toBe(false);
    expect((await run(id)).floors[2].control!.by).toBe('[EXAMPLE] Rival');
    expect((await service.useAbility(id, 'control', total(13))).success).toBe(true);
    expect((await run(id)).floors[2].control).toEqual({ by: 'runner', check: 13 });
  });

  it('jacking out loses it; the file never carries it', async () => {
    const id = await standingOn(2);
    await service.useAbility(id, 'control', total(12));
    await service.jackOutUnsafe(id);
    const again = await freshDive(service, dir, id, 'net');
    expect(again.floors[2].control).toBeUndefined();
    expect(JSON.stringify((await file(id)).floors)).not.toContain('control"');
  });
});

describe('Eye-Dee', () => {
  it('a tie stays a mystery; a success names the File and keeps it in the loot once', async () => {
    const id = await standingOn(1);
    expect((await service.useAbility(id, 'eye-dee', total(9))).success).toBe(false);
    expect((await run(id)).current_loot_log ?? []).toEqual([]);
    expect(await service.useAbility(id, 'eye-dee', total(10))).toMatchObject({ success: true, log: 'EYE-DEE: You 10 on floor 2 — IDENTIFIED' });
    expect((await run(id)).floors[1].identified).toBe(true);
    expect((await run(id)).current_loot_log).toEqual([
      { turn: 1, floor: '2', type: 'data_file', target: '[EXAMPLE] Ledger', summary: '[EXAMPLE] names of buyers', value_tier: 'fixer', hot: false },
    ]);
    await refused(service.useAbility(id, 'eye-dee'), NETRUN_ERRORS.FILE_KNOWN);
    await service.jackOutUnsafe(id);
    await vi.waitFor(async () => expect((await file(id)).dive_logs[0].loot_log).toHaveLength(1));
    // Identified again in the next run: known already
    await freshDive(service, dir, id, 'net');
    await service.moveFloor(id, 'up');
    await service.useAbility(id, 'eye-dee', total(10));
    await service.jackOutUnsafe(id);
    await vi.waitFor(async () => expect((await file(id)).dive_logs).toHaveLength(2));
    expect(db.getDatabase().prepare('SELECT description, source_ref FROM campaign_intel WHERE campaign_id = ?').all(id))
      .toEqual([{ description: '[EXAMPLE] names of buyers', source_ref: 'net — [EXAMPLE] Ledger' }]);
  });

  it.each([['a worthless one', { value: 'none' as const }], ['one nobody described', { data: undefined }]])('%s is identified and is no loot', async (_n, over) => {
    const id = await standingOn(1, [floor('1'), { ...FILE, ...over }, floor('3')]);
    expect((await service.useAbility(id, 'eye-dee', total(12))).success).toBe(true);
    expect((await run(id)).current_loot_log ?? []).toEqual([]);
  });

  it('the model may write what a File holds, never that it is known or held', async () => {
    complete.mockResolvedValue({ text: JSON.stringify([
      { level: '1', file: 'a<!--b-->', identified: true, data: 'a<b>\n c', value: 'gold' },
      { level: '2', controls: ['[EXAMPLE] <b>gate', 7], file: 'x', data: 'x', value: 'corpo', control: { by: 'runner', check: 9 }, operated: true, broken: true },
    ]) });
    const id = await campaign();
    const faces = [1, 3]; // Lobby: File, Control Node
    const floors = await service.generateArchitecture(id, 'standard', undefined, undefined, 2, (min) => faces.shift() ?? min);
    expect(floors[0]).toMatchObject({ floor_type: 'file', data: 'ab c', files: ['a!--b--'] });
    expect(floors[1]).toEqual({ level: '2', floor_type: 'control_node', dv: 3, ice: [], files: [], controls: ['[EXAMPLE] bgate'] });
    for (const key of ['identified', 'value']) expect(floors[0]).not.toHaveProperty(key);
  });
});

it('an Architecture with more names than a run can hold is cut, and the jack-in works', async () => {
  const names = Array.from({ length: 30 }, (_, i) => `[EXAMPLE] ${i}`);
  const id = await standingOn(0, [floor('1'), { ...FILE, files: names }, { ...NODE, controls: names }]);
  expect((await run(id)).floors.map((f) => [f.files!.length, f.controls!.length])).toEqual([[0, 0], [20, 0], [0, 10]]);
});

describe('Virus', () => {
  const OFFER = { changes: [{ text: '[EXAMPLE] the ICE sleeps', off: ['1'] }, { text: '[EXAMPLE] the turret jams', off: ['3'] }], dv: 12, cost: 5 };
  const ICE_SITE = [floor('1', { floor_type: 'black_ice', ice: [{ id: 'ice-0-0', name: SYN_ICE.raven.name, type: 'raven', status: 'active', per: 1, spd: 1, atk: 1, def: 1, rez: { current: 9, max: 9 } } as never] }), FILE, NODE, floor('4')];

  it('is offered on the lowest floor only, for floors that exist, and not over one in work', async () => {
    const id = await standingOn(2);
    await refused(service.offerVirus(id, OFFER), NETRUN_ERRORS.NOT_LOWEST);
    await service.moveFloor(id, 'up');
    await refused(service.offerVirus(id, { ...OFFER, changes: [{ text: 'x', off: ['9'] }] }), VIRUS_FLOOR_ERROR, 400);
    await service.offerVirus(id, OFFER);
    expect((await service.offerVirus(id, { ...OFFER, cost: 4 })).virus).toMatchObject({ cost: 4, spent: 0 }); // the GM may think again
    expect(await lastLog(id)).toBe('VIRUS: It takes 4 NET Actions, then your check');
    await service.workOnVirus(id, 1);
    await refused(service.offerVirus(id, OFFER), NETRUN_ERRORS.VIRUS_IN_WORK);
    expect((await service.dropVirus(id)).virus).toBeUndefined();
    await refused(service.dropVirus(id), NETRUN_ERRORS.NO_VIRUS);
  });

  it('takes its NET Actions over the Turns, only down there; a tie fails and everything is paid again', async () => {
    const id = await standingOn(3);
    await service.offerVirus(id, OFFER);
    const first = await service.workOnVirus(id);
    expect(first).toMatchObject({ log: 'VIRUS: 3 of 5 NET Actions done', netrun: { net_actions_remaining: 0, virus: { spent: 3 } } });
    expect(first.roll).toBeUndefined();
    await refused(service.workOnVirus(id), NETRUN_ERRORS.NO_NET_ACTIONS);
    await service.endTurn(id);
    await service.moveFloor(id, 'down');
    await refused(service.workOnVirus(id), NETRUN_ERRORS.NOT_LOWEST);
    await service.moveFloor(id, 'up');
    const failed = await service.workOnVirus(id, undefined, total(12));
    expect(failed).toMatchObject({ success: false, log: 'VIRUS: You 12 — IT DOES NOT TAKE', netrun: { net_actions_remaining: 1, virus: { spent: 0, cost: 5 } } });
    expect((await file(id)).viruses ?? []).toEqual([]);
  });

  it('planted: what it names is off at once and in every later run, its check is the DV against it, until it is destroyed', async () => {
    const id = await standingOn(3, ICE_SITE);
    await service.offerVirus(id, { ...OFFER, cost: 1 });
    const { success, netrun } = await service.workOnVirus(id, undefined, total(13));
    expect(success).toBe(true);
    expect(netrun).toMatchObject({ viruses: [{ dv: 13, changes: OFFER.changes }], floors: [{ ice: [{ status: 'derezzed' }] }, {}, { broken: true }, {}] });
    expect(netrun.virus).toBeUndefined();
    const [stored] = (await file(id)).viruses!;
    expect(netrun.viruses).toEqual([stored]); // written, so no longer marked `unsaved`
    expect((await service.listArchitecturesWithMeta(id))[0].viruses).toEqual([{ id: stored.id, dv: 13, changes: OFFER.changes.map((c) => c.text), cloak_dv: null }]);
    await service.jackOutUnsafe(id);
    await vi.waitFor(async () => expect((await file(id)).dive_logs).toHaveLength(1));
    expect((await file(id)).viruses).toHaveLength(1); // written once, not twice

    const again = await freshDive(service, dir, id, 'net');
    expect(again).toMatchObject({ floors: [{ ice: [{ status: 'derezzed' }] }, {}, { broken: true }, {}] });
    await refused(service.operateNode(id, '3'), NETRUN_ERRORS.NODE_BROKEN);
    await service.jackOutUnsafe(id);

    await expect(service.removeVirus(id, 'nope', 'net')).rejects.toMatchObject({ statusCode: 404 });
    expect((await service.removeVirus(id, stored.id, 'net')).architecture).toBe('net');
    const healed = await freshDive(service, dir, id, 'net');
    expect(healed.floors[0].ice[0].status).toBe('active');
    expect(healed.floors[2].broken).toBeUndefined();
  });

  it('a write to the Architecture that fails is made good at Jack Out', async () => {
    const id = await standingOn(3);
    await service.offerVirus(id, { ...OFFER, cost: 1 });
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const edit = vi.spyOn(service as never, 'editArchitecture' as never).mockRejectedValueOnce(new Error('disk') as never);
    expect((await service.workOnVirus(id, undefined, total(13))).success).toBe(true);
    edit.mockRestore();
    expect(error.mock.calls).toEqual([['[netrunning] a Virus was not written to its Architecture yet']]);
    error.mockRestore();
    expect((await file(id)).viruses ?? []).toEqual([]);
    await service.jackOutUnsafe(id);
    await vi.waitFor(async () => expect((await file(id)).viruses).toHaveLength(1));
    expect((await file(id)).viruses![0]).not.toHaveProperty('unsaved');
  });

  it('destroyed during the run it stays gone after the Jack Out', async () => {
    const id = await standingOn(3);
    await service.offerVirus(id, { ...OFFER, cost: 1 });
    const { netrun } = await service.workOnVirus(id, undefined, total(13));
    const { state } = await service.removeVirus(id, netrun.viruses![0].id);
    expect(state!.viruses).toEqual([]);
    expect(state!.encounter_log.at(-1)).toBe('VIRUS: One of yours is destroyed');
    await service.jackOutUnsafe(id);
    await vi.waitFor(async () => expect((await file(id)).dive_logs).toHaveLength(1));
    expect((await file(id)).viruses).toEqual([]);
  });

  it.each([['after', true], ['during', false]])('an Architecture built anew %s the run has none', async (_n, outFirst) => {
    const id = await standingOn(3);
    await service.offerVirus(id, { ...OFFER, cost: 1 });
    await service.workOnVirus(id, undefined, total(13));
    if (outFirst) await service.jackOutUnsafe(id);
    await service.saveArchitecture(id, 'net', SITE);
    if (!outFirst) await service.jackOutUnsafe(id);
    await vi.waitFor(async () => expect((await file(id)).dive_logs).toHaveLength(1));
    expect((await file(id)).viruses ?? []).toEqual([]);
  });

  it('keeps the Cloak of the run that left it, whatever a later run does', async () => {
    const id = await standingOn(3);
    await service.offerVirus(id, { ...OFFER, cost: 1 });
    await service.workOnVirus(id, undefined, total(13));
    const { roll } = await service.useAbility(id, 'cloak', total(11));
    await service.jackOutUnsafe(id);
    await freshDive(service, dir, id, 'net');
    await service.jackOutUnsafe(id);
    await vi.waitFor(async () => expect((await file(id)).dive_logs).toHaveLength(2));
    expect((await service.listArchitecturesWithMeta(id))[0]).toMatchObject({ cloak_dv: null, viruses: [{ cloak_dv: roll.total }] });
  });
});
