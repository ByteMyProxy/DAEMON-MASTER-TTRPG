// #573: one floor at a time, Backdoor, known Passwords and Difficulty Ratings (Core PDF p.199-200, p.210-211).
// Real SQLite and world state; invented [EXAMPLE] data.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import fs from 'fs';
import path from 'path';
import { NetrunningService, NET_RATING_ERROR, ARCHITECTURE_WHERE_ERROR } from './NetrunningService.js';
import { freshDive } from './__fixtures__/dive.js';
import { CampaignManager } from '../campaign/CampaignManager.js';
import { CombatService } from '../combat/CombatService.js';
import { EncounterService } from '../combat/EncounterService.js';
import { DatabaseService } from '../database/sqlite.js';
import { GameDataService } from '../GameDataService.js';
import type { LLMClient } from '../llm/LLMClient.js';
import { readJson, writeJsonAtomic } from '../../utils/json.js';
import { SYN_NET_ARCHITECTURE, SYN_NET_DV, SYN_PROGRAM_BOOSTER, writeSyntheticCore } from '../../../shared/data/__fixtures__/syntheticCatalog.js';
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
  dir = fs.mkdtempSync(path.join(process.env.DATA_DIR!, 'net-password-'));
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
/** 1, a Password with DV 9 on 2, 3. */
const TOWER = [floor('1'), floor('2', { floor_type: 'password', dv: 9 }), floor('3')];

async function campaign(floors: NetFloor[] = TOWER, meta?: Parameters<NetrunningService['saveArchitecture']>[3]): Promise<string> {
  const { id } = await campaigns.create({ name: '[EXAMPLE] Tower', tone: 'gritty' });
  await writeJsonAtomic(wsPath(id), {
    character: SHEET, npcs: [], locations: [], facts: [], reputation: { base: 0, faction_modifiers: {} }, corpo_heat: { level: 0, decay: 0.1, sources: [] },
  }, dir);
  await service.saveArchitecture(id, 'net', floors, meta);
  return id;
}
/** Jacked in and standing on the Password of floor 2. */
async function atPassword(floors?: NetFloor[], meta?: Parameters<NetrunningService['saveArchitecture']>[3]): Promise<string> {
  const id = await campaign(floors, meta);
  await freshDive(service, dir, id, 'net');
  await service.moveFloor(id, 'up');
  return id;
}

describe('moving', () => {
  it('never skips a floor and stops at a closed Password; back up and the unsafe exit stay open', async () => {
    const id = await campaign();
    await freshDive(service, dir, id, 'net');
    await refused(service.navigateToFloor(id, 2), NETRUN_ERRORS.NOT_ADJACENT);
    await service.moveFloor(id, 'up');
    await refused(service.moveFloor(id, 'up'), NETRUN_ERRORS.PASSWORD_CLOSED);
    await refused(service.navigateToFloor(id, 2), NETRUN_ERRORS.PASSWORD_CLOSED);
    expect(await run(id)).toMatchObject({ current_floor: 1, net_actions_remaining: 3 }); // moving is free
    expect((await service.moveFloor(id, 'down')).current_floor).toBe(0);
    await service.moveFloor(id, 'up');
    expect((await service.jackOutUnsafe(id)).active).toBe(false);
  });
});

describe('Backdoor', () => {
  it('beats the DV: the way down is open, one NET Action is spent, the dive log has it, the answer never says the DV', async () => {
    const id = await atPassword();
    const r = await service.useAbility(id, 'backdoor', d10(6));
    expect(r).toMatchObject({ success: true, log: 'BACKDOOR: You 10 on floor 2 — OPEN', roll: { total: 10, modifier: 0, applied_modifiers: [] } });
    expect(JSON.stringify([r.log, r.roll])).not.toContain('dv');
    expect(r.netrun).toMatchObject({ net_actions_remaining: 2, floors: [{}, { opened: true }, {}] });
    expect(r.netrun.current_dive_log).toEqual([expect.objectContaining({ type: 'backdoor_created', floor: '2', success: true })]);
    expect((await service.moveFloor(id, 'up')).current_floor).toBe(2);
    // Coming back up and going down again needs no second roll
    await service.moveFloor(id, 'down');
    expect((await service.moveFloor(id, 'up')).current_floor).toBe(2);
  });

  it('a tie holds: the NET Action is gone and the way stays shut', async () => {
    const id = await atPassword();
    const r = await service.useAbility(id, 'backdoor', d10(5));
    expect(r).toMatchObject({ success: false, log: 'BACKDOOR: You 9 on floor 2 — IT HOLDS', netrun: { net_actions_remaining: 2 } });
    expect(r.netrun.current_dive_log ?? []).toEqual([]);
    await refused(service.moveFloor(id, 'up'), NETRUN_ERRORS.PASSWORD_CLOSED);
    expect((await service.useAbility(id, 'backdoor', d10(6))).success).toBe(true); // another NET Action, another try
  });

  it('Rezzed Boosters and wounds count', async () => {
    restart({ programs: [{ ...SYN_PROGRAM_BOOSTER, effect: 'Increases synthetic Backdoor checks by +3.' }] });
    const id = await atPassword();
    const booster: ActiveProgram = { id: 'p1', name: SYN_PROGRAM_BOOSTER.name, type: 'booster', active: true, status: 'rezzed', rez: { current: 6, max: 6 }, slots: 1 };
    await setRun(id, { programs: [booster] });
    await setWorld(id, { character: { ...SHEET, hp: { current: 10, max: 60 } } as never });
    const r = await service.useAbility(id, 'backdoor', d10(5));
    expect(r.roll.applied_modifiers.map((t) => [t.source, t.value])).toEqual([['program', 3], ['wound', -2]]);
    expect(r).toMatchObject({ success: true, roll: { total: 10, modifier: 1 } });
  });

  it('refusals cost nothing: no Password here, already open, no DV, no NET Action', async () => {
    const id = await campaign();
    await freshDive(service, dir, id, 'net');
    await refused(service.useAbility(id, 'backdoor', d10(9)), NETRUN_ERRORS.NO_PASSWORD);
    await service.moveFloor(id, 'up');
    await service.useAbility(id, 'backdoor', d10(9));
    await refused(service.useAbility(id, 'backdoor', d10(9)), NETRUN_ERRORS.NO_PASSWORD);
    expect((await run(id)).net_actions_remaining).toBe(2);
    await setRun(id, { net_actions_remaining: 0, floors: TOWER });
    await refused(service.useAbility(id, 'backdoor', d10(9)), NETRUN_ERRORS.NO_NET_ACTIONS);
    expect((await run(id)).floors[1].opened).toBeUndefined();
  });

  it('a Password without its own DV takes it from the rating (Standard when there is none); without the table it is refused', async () => {
    const plain = [floor('1'), floor('2', { floor_type: 'password' }), floor('3')];
    const hard = await atPassword(plain, { difficulty: 'uncommon' });
    expect((await service.useAbility(hard, 'backdoor', d10(SYN_NET_DV.uncommon - RANK))).success).toBe(false);
    expect((await run(hard)).difficulty).toBe('uncommon');
    const old = await atPassword(plain);
    expect((await service.useAbility(old, 'backdoor', d10(SYN_NET_DV.standard - RANK + 1))).success).toBe(true);

    restart({ 'net-architecture': SYN_NET_ARCHITECTURE.filter((r) => r.kind !== 'difficulty') });
    const none = await atPassword(plain);
    await refused(service.useAbility(none, 'backdoor', d10(9)), NETRUN_ERRORS.DV_UNKNOWN);
    expect((await run(none)).net_actions_remaining).toBe(3);
  });

  it('the next run finds the Password closed again', async () => {
    const id = await atPassword();
    await service.useAbility(id, 'backdoor', d10(9));
    await service.jackOutUnsafe(id);
    expect((await service.loadArchitecture(id, 'net'))![1].opened).toBeUndefined();
    const again = await freshDive(service, dir, id, 'net');
    expect(again.floors[1].opened).toBeUndefined();
  });
});

describe('a known Password', () => {
  it('told before the run it is open from the start, in this run and the next, also under the displayed name', async () => {
    const id = await campaign();
    await service.saveArchitecture(id, 'North_Tower', TOWER);
    expect(await service.passwordKnown(id, '2', 'North Tower')).toEqual({ architecture: 'North_Tower', state: null });
    for (let i = 0; i < 2; i++) {
      await freshDive(service, dir, id, 'North_Tower');
      await service.moveFloor(id, 'up');
      expect(await service.moveFloor(id, 'up')).toMatchObject({ current_floor: 2, net_actions_remaining: 3 });
      await service.jackOutUnsafe(id);
    }
    expect(Object.fromEntries((await service.listArchitecturesWithMeta(id)).map((a) => [a.name, a.passwords]))).toEqual({
      net: [{ level: '2', known: false }], North_Tower: [{ level: '2', known: true }],
    });
  });

  it('told during the run it opens the floor at once, for nothing, and only once in the log', async () => {
    const id = await atPassword();
    const { architecture, state } = await service.passwordKnown(id, '2');
    expect([architecture, state!.net_actions_remaining, state!.floors[1].opened]).toEqual(['net', 3, true]);
    await service.passwordKnown(id, '2', 'net');
    expect((await run(id)).encounter_log.filter((l) => l.startsWith('PASSWORD:'))).toEqual(['PASSWORD: You know the one on floor 2 — OPEN']);
    expect((await service.moveFloor(id, 'up')).current_floor).toBe(2);
  });

  it("another Architecture's Password leaves the run alone", async () => {
    const id = await atPassword();
    await service.saveArchitecture(id, 'other', TOWER);
    await service.passwordKnown(id, '2', 'other');
    expect((await run(id)).floors[1].opened).toBeUndefined();
  });

  it('refuses an unknown floor, a floor that is no Password, an unknown Architecture, and no Architecture outside a run', async () => {
    const id = await campaign();
    for (const [level, name] of [['9', 'net'], ['1', 'net'], ['2', 'nowhere']]) await expect(service.passwordKnown(id, level, name)).rejects.toMatchObject({ statusCode: 404 });
    await refused(service.passwordKnown(id, '2'), ARCHITECTURE_WHERE_ERROR, 400);
  });

  it('told while the notes and a dive log are written: nothing is lost', async () => {
    const id = await atPassword();
    await Promise.all([
      service.updateArchitectureNotes(id, 'net', '[EXAMPLE] note'), service.passwordKnown(id, '2', 'net'), service.jackOutUnsafe(id),
    ]);
    await vi.waitFor(async () => expect(await service.loadArchitectureFile(id, 'net')).toMatchObject({
      player_notes: '[EXAMPLE] note', dive_logs: [{ outcome: 'unsafe' }], floors: [{}, { password_known: true }, {}],
    }));
  });

  it('deleting while the notes are written: it stays deleted', async () => {
    const id = await campaign();
    await Promise.all([service.updateArchitectureNotes(id, 'net', '[EXAMPLE] note'), service.deleteArchitecture(id, 'net')]).catch(() => undefined);
    await vi.waitFor(async () => expect(await service.listArchitectures(id)).toEqual([]));
    await expect(service.deleteArchitecture(id, 'net')).rejects.toMatchObject({ statusCode: 404 });
  });

  it('the Architecture of the run cannot be deleted before Jack Out', async () => {
    const id = await atPassword();
    await refused(service.deleteArchitecture(id, 'net'), NETRUN_ERRORS.DELETE_IN_RUN);
    await service.jackOutUnsafe(id);
    await service.deleteArchitecture(id, 'net');
    expect(await service.listArchitectures(id)).toEqual([]);
  });

  it('a file that went missing during a run is not made again at Jack Out', async () => {
    const id = await atPassword();
    fs.rmSync(path.join(dir, 'campaigns', id, 'net-architectures', 'net.json')); // nosemgrep: javascript.lang.security.audit.path-traversal.path-join-resolve-traversal.path-join-resolve-traversal -- test fixture ids
    expect((await service.jackOutUnsafe(id)).active).toBe(false);
    expect(await service.listArchitectures(id)).toEqual([]);
  });

  it('the dive log and the loot log of a long run keep their newest entries', async () => {
    const id = await atPassword();
    const entry = { type: 'file_copy' as const, floor: '1', turn: 1, detail: '[EXAMPLE] old', success: true };
    const loot = { turn: 1, floor: '1', type: 'data_file' as const, target: 'a', summary: '[EXAMPLE] old', value_tier: null, hot: false };
    await setRun(id, { current_dive_log: Array(200).fill(entry), current_loot_log: Array(100).fill(loot) });
    const logged = await service.addDiveLogEntry(id, { ...entry, detail: '[EXAMPLE] new' });
    expect([logged.current_dive_log.length, logged.current_dive_log.at(-1)!.detail]).toEqual([200, '[EXAMPLE] new']);
    const looted = await service.addLootEntry(id, { ...loot, summary: '[EXAMPLE] new' });
    expect([looted.current_loot_log!.length, looted.current_loot_log!.at(-1)!.summary]).toEqual([100, '[EXAMPLE] new']);
  });

  it('an older file whose labels lie above the entry is read as a plain line, so its Password bars the way', async () => {
    const id = await campaign([floor('3', { floor_type: 'password', dv: 9 }), floor('2'), floor('1')]);
    await freshDive(service, dir, id, 'net');
    expect((await run(id)).floors.map((f) => f.level)).toEqual(['0', '1', '2']);
    await refused(service.moveFloor(id, 'up'), NETRUN_ERRORS.PASSWORD_CLOSED);
    await service.passwordKnown(id, '0');
    expect((await service.moveFloor(id, 'up')).current_floor).toBe(1);
  });

  it('told just as the run ends or another one starts: stored, and the other run is left alone', async () => {
    const id = await atPassword();
    await service.saveArchitecture(id, 'other', TOWER);
    const inner = service as unknown as { change: (...a: unknown[]) => Promise<unknown> };
    const change = inner.change.bind(service);
    const first = (before: () => Promise<unknown>) => vi.spyOn(inner, 'change').mockImplementationOnce(async (...a) => { await before(); return change(...a); });

    first(() => service.jackOutUnsafe(id));
    expect(await service.passwordKnown(id, '2')).toMatchObject({ architecture: 'net', state: { active: false } });
    expect((await service.loadArchitecture(id, 'net'))![1].password_known).toBe(true);

    await service.saveArchitecture(id, 'net', TOWER);
    await freshDive(service, dir, id, 'net');
    first(async () => { await service.jackOutUnsafe(id); await freshDive(service, dir, id, 'other'); });
    await service.passwordKnown(id, '2');
    expect(await run(id)).toMatchObject({ active: true, architecture_name: 'other' });
    expect((await run(id)).floors[1].opened).toBeUndefined();
  });

  it('survives a dive and a change of the notes, like the rating and a printed DV', async () => {
    const id = await campaign(TOWER, { difficulty: 'advanced' });
    await service.passwordKnown(id, '2', 'net');
    await freshDive(service, dir, id, 'net');
    await service.jackOutUnsafe(id);
    await service.updateArchitectureNotes(id, 'net', '[EXAMPLE] note');
    expect(await service.loadArchitectureFile(id, 'net')).toMatchObject({
      difficulty: 'advanced', player_notes: '[EXAMPLE] note', floors: [{}, { dv: 9, password_known: true }, {}],
    });
  });
});

describe('generating and importing', () => {
  it('3d6 floors, the rating and the rolled DVs are stored; the model can neither set a DV nor open a Password', async () => {
    const id = await campaign();
    complete.mockResolvedValue({ text: JSON.stringify([
      floor('1', { dv: 1 }), floor('2', { floor_type: 'empty', dv: 2, opened: true, password_known: true }), floor('3'),
    ]) });
    // 3 floors; Lobby 1 (File) and 2 (Password); Body 5 (File)
    const faces = [1, 1, 1, 1, 2, 1, 1, 3];
    await service.generateArchitecture(id, 'uncommon', 'gen', undefined, undefined, (min) => faces.shift() ?? min, { location: '[EXAMPLE] Bar' });
    const file = await service.loadArchitectureFile(id, 'gen');
    expect(file!.difficulty).toBe('uncommon');
    expect(file!.meta).toEqual({ location: '[EXAMPLE] Bar' }); // #586
    expect(file!.floors.map((f) => [f.floor_type, f.dv])).toEqual([['file', 3], ['password', 5], ['file', SYN_NET_DV.uncommon]]);
    expect(JSON.stringify(file!.floors)).not.toMatch(/"opened"|"password_known"/);
  });

  it.each([
    ['too long', ['the first basement', '2', '3']], ['used twice', ['1', '2', '2']], ['above the entry', ['3', '2', '1']], ['level with the entry', ['1a', '1b', '2']],
  ])('floor labels %s in an older file: the floors become a plain line', async (_, levels) => {
    const id = await campaign();
    await service.saveArchitecture(id, 'old', levels.map((level) => floor(level)));
    expect((await service.loadArchitecture(id, 'old'))!.map((f) => f.level)).toEqual(['0', '1', '2']);
  });

  it('usable branch labels are kept', async () => {
    const id = await campaign();
    await service.saveArchitecture(id, 'old', ['1', '2', '3a', '3b'].map((level) => floor(level)));
    expect((await service.loadArchitecture(id, 'old'))!.map((f) => f.level)).toEqual(['1', '2', '3a', '3b']);
  });

  it('a wrong rating word is refused before the model is asked', async () => {
    const id = await campaign();
    for (const word of ['hard', 5, '__proto__', undefined]) await refused(service.generateArchitecture(id, word as never), NET_RATING_ERROR, 400);
    expect(complete).not.toHaveBeenCalled();
  });

  it('an import keeps its rating; importing over it without one keeps the old one', async () => {
    const id = await campaign();
    const floors = [{ type: 'password', name: '[EXAMPLE] Gate' }, { type: 'file', name: '[EXAMPLE] Ledger' }];
    await service.importArchitecture(id, 'imp', floors, undefined, 'basic');
    await service.importArchitecture(id, 'imp', floors);
    expect((await service.loadArchitectureFile(id, 'imp'))!.difficulty).toBe('basic');
  });
});
