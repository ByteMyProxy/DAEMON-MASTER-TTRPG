// #565: the server rolls NET combat. An attack is Interface + ATK + 1d10 against DEF + 1d10 and its catalog dice lower REZ at
// once; Black ICE attacks with ATK + 1d10 at the start of a Round (Core PDF p.202, p.206). Invented [EXAMPLE] data.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import fs from 'fs';
import path from 'path';
import { NetrunningService } from './NetrunningService.js';
import { freshDive } from './__fixtures__/dive.js';
import { CampaignManager } from '../campaign/CampaignManager.js';
import { DatabaseService } from '../database/sqlite.js';
import { GameDataService } from '../GameDataService.js';
import type { LLMClient } from '../llm/LLMClient.js';
import { readJson, writeJsonAtomic } from '../../utils/json.js';
import { NETRUN_ERRORS } from '../../../shared/netrunning/rules.js';
import {
  SYNTHETIC_CORE, SYN_ICE, SYN_PROGRAM_ATTACKER_DUAL, SYN_PROGRAM_ATTACKER_NODAMAGE, SYN_PROGRAM_ATTACKER_SIMPLE, SYN_PROGRAM_BOOSTER, synIceNodeStats, writeSyntheticCore,
} from '../../../shared/data/__fixtures__/syntheticCatalog.js';
import type { RngFn } from '../../../shared/dice/index.js';
import type { ActiveProgram, ICENode, ICEType, NetrunState } from '../../../shared/types/netrun.js';
import type { WorldState } from '../../../shared/types/session.js';

const RANK = 4; // 3 NET Actions
const SKUNK = SYN_ICE.skunk.stats;
/** Works on a Netrunner only, though its text holds dice. */
const PERSONAL = {
  ...SYN_PROGRAM_ATTACKER_SIMPLE, name: '[EXAMPLE] Migraine', class: 'Anti-Personnel Attacker', effect: 'Deals 2d6 brain damage to a Netrunner.',
};
const ONCE = { ...SYN_PROGRAM_ATTACKER_SIMPLE, name: '[EXAMPLE] Flashbang', notes: 'Only usable once per Netrun.' };

let dir: string;
let db: DatabaseService;
let campaigns: CampaignManager;
let service: NetrunningService;
const llm = { complete: vi.fn(), parseJSON: JSON.parse, getProvider: () => 'cli' as const } as unknown as LLMClient;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(process.env.DATA_DIR!, 'net-combat-'));
  db = new DatabaseService(path.join(dir, 'test.sqlite'));
  campaigns = new CampaignManager(db, dir);
  writeSyntheticCore(path.join(dir, 'expansions'), { programs: [...SYNTHETIC_CORE.programs, PERSONAL, ONCE] });
  const gds = new GameDataService(undefined, { expansionsDir: path.join(dir, 'expansions') });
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
const node = (type: ICEType): ICENode => ({ name: SYN_ICE[type].name, type, status: 'active', ...synIceNodeStats(type) });

/** An [EXAMPLE] rank 4 Netrunner (HP 40) and an architecture with the given ICE per floor. */
async function campaign(...floors: ICENode[][]): Promise<string> {
  const c = await campaigns.create({ name: '[EXAMPLE] Combat', tone: 'gritty' });
  await writeJsonAtomic(wsPath(c.id), {
    character: {
      name: '[EXAMPLE] V', role: 'Netrunner', role_ability_rank: RANK,
      stats: { INT: 8, REF: 7, DEX: 6, TECH: 5, COOL: 7, WILL: 8, LUCK: 5, MOVE: 6, BODY: 5, EMP: 6 },
      hp: { current: 40, max: 40 }, armor: { head_sp: { current: 0, max: 0 }, body_sp: { current: 0, max: 0 } },
      death_save: 5, critical_injuries: [],
    },
    npcs: [], locations: [], facts: [], reputation: { base: 0, faction_modifiers: {} }, corpo_heat: { level: 0, decay: 0.1, sources: [] },
  }, dir);
  await service.saveArchitecture(c.id, 'net', floors.map((ice, i) => ({ level: String(i), floor_type: ice.length ? 'black_ice' as const : 'empty' as const, ice })));
  return c.id;
}
const dive = async (...floors: ICENode[][]) => {
  const id = await campaign(...floors);
  await freshDive(service, dir, id, 'net');
  return id;
};

const program = (row: { name: string }, over: Partial<ActiveProgram> = {}): ActiveProgram =>
  ({ id: 'p1', name: row.name, type: 'attacker', active: false, status: 'ready', ...over });
/** A dive on a Skunk's floor with the given programs. */
const armed = async (...programs: ActiveProgram[]) => {
  const id = await dive([node('skunk')], []);
  await setRun(id, { programs });
  return id;
};
const skunk = async (id: string) => (await run(id)).floors[0].ice[0];

describe('attacking Black ICE with a program', () => {
  it('Interface + ATK + 1d10 against DEF + 1d10; the dice for Black ICE lower its REZ in the same step', async () => {
    const id = await armed(program(SYN_PROGRAM_ATTACKER_DUAL));
    const r = await service.attackICE(id, { id: 'p1' }, undefined, seq(9, 2, 1, 2, 1, 1)); // 4d6
    expect(r).toMatchObject({ success: true, damage: 5, playerTotal: RANK + 1 + 9, iceRoll: SKUNK.def + 2 });
    expect(r.roll).toMatchObject({ d10Roll: 9, modifier: 1, applied_modifiers: [{ source: 'program', label: SYN_PROGRAM_ATTACKER_DUAL.name, value: 1 }] });
    const after = await run(id);
    expect(after.floors[0].ice[0].rez.current).toBe(SKUNK.rez - 5);
    expect(after.programs[0]).toMatchObject({ status: 'spent', used_this_round: true });
    expect(after.net_actions_remaining).toBe(2);
    expect(after.encounter_log.at(-1)).toBe(`ATTACK: You 14 (Spikefork) vs Skunk DEF 5 — HIT — 4d6: 5 REZ, ${SKUNK.rez - 5} left`);
  });

  it('a tie is a miss: no damage dice, the program and the NET Action are gone all the same', async () => {
    const id = await armed(program(SYN_PROGRAM_ATTACKER_SIMPLE));
    const r = await service.attackICE(id, { id: 'p1' }, undefined, seq(2, RANK + 1 + 2 - SKUNK.def));
    expect(r).toMatchObject({ success: false, damage: undefined });
    expect(r.log).toMatch(/ — MISS$/);
    expect((await skunk(id)).rez.current).toBe(SKUNK.rez);
    expect(await run(id)).toMatchObject({ net_actions_remaining: 2, programs: [{ status: 'spent' }] });
  });

  it('0 REZ: Derezzed, no longer pursuing, and its own effects end', async () => {
    const id = await armed();
    await service.navigateToFloor(id, 1, seq());
    await setRun(id, { status_effects: [{ type: 'slide_penalty', value: 2, source: 'ice-0-0' }, { type: 'cyberdeck_fire', value: 2, source: 'ice-0-0' }] });
    await setRun(id, { programs: [program(SYN_PROGRAM_ATTACKER_SIMPLE)] });
    const r = await service.attackICE(id, { id: 'p1' }, undefined, seq(9, 2, 6, 6, 6));
    expect(r.ice_status).toBe('derezzed');
    expect(r.log).toMatch(/18 REZ — Skunk DEREZZED$/);
    expect(r.netrun.floors[0].ice[0]).toMatchObject({ status: 'derezzed', rez: { current: 0 } });
    expect(r.netrun.pursuing_ice).toEqual([]);
    expect(r.netrun.status_effects.map((e) => e.type)).toEqual(['cyberdeck_fire']);
  });

  it('wounds lower the attack', async () => {
    const id = await armed(program(SYN_PROGRAM_ATTACKER_SIMPLE));
    const ws = await world(id);
    ws.character!.hp!.current = 10;
    await writeJsonAtomic(wsPath(id), ws, dir);
    expect((await service.attackICE(id, { id: 'p1' }, undefined, seq(5, 9))).playerTotal).toBe(RANK + 1 + 5 - 2);
  });

  it.each([
    ['Anti-Personnel: only a Netrunner', program(PERSONAL), NETRUN_ERRORS.ANTI_PERSONNEL],
    ['no dice in the catalog', program(SYN_PROGRAM_ATTACKER_NODAMAGE), NETRUN_ERRORS.ATTACK_UNKNOWN],
    ['not in the catalog', program({ name: '[EXAMPLE] Unlisted' }), NETRUN_ERRORS.ATTACK_UNKNOWN],
    ['a Booster', program(SYN_PROGRAM_BOOSTER, { type: 'booster' }), NETRUN_ERRORS.NOT_ATTACKER],
    ['own Black ICE, loaded as an attacker', program(SYN_ICE.wisp), NETRUN_ERRORS.NOT_ATTACKER],
    ['already used this Round', program(SYN_PROGRAM_ATTACKER_SIMPLE, { status: 'spent' }), NETRUN_ERRORS.NO_ATTACKER],
    ['Destroyed', program(SYN_PROGRAM_ATTACKER_SIMPLE, { status: 'destroyed' }), NETRUN_ERRORS.NO_ATTACKER],
  ])('%s: refused before any roll, and nothing is spent', async (_name, copy, message) => {
    const id = await armed(copy);
    const before = await run(id);
    await refused(service.attackICE(id, { id: 'p1' }, undefined, seq()), message);
    expect(await run(id)).toEqual(before);
  });

  it('a program that is not in the deck is a 404', async () => {
    const id = await armed();
    await expect(service.attackICE(id, { name: '[EXAMPLE] Ghost' })).rejects.toMatchObject({ statusCode: 404 });
  });

  it('once per Netrun: still used up in the next Round', async () => {
    const id = await armed(program(ONCE));
    await service.attackICE(id, { id: 'p1' }, undefined, seq(2, 9));
    await service.endTurn(id, seq(9, 2));
    await refused(service.attackICE(id, { id: 'p1' }), NETRUN_ERRORS.NO_ATTACKER);
  });
});

describe('Zap and the target', () => {
  it('Zap needs no program: Interface + 1d10, 1d6 REZ', async () => {
    const id = await armed();
    const r = await service.attackICE(id, 'zap', undefined, seq(9, 2, 4));
    expect(r).toMatchObject({ playerTotal: RANK + 9, damage: 4 });
    expect(r.log).toContain('ZAP: You 13 vs Skunk');
    expect((await skunk(id)).rez.current).toBe(SKUNK.rez - 4);
  });

  it('the floor comes before pursuers; a named node wins; one out of reach is refused', async () => {
    const id = await dive([node('skunk')], [node('wisp'), node('asp')], [node('liche')]);
    await service.navigateToFloor(id, 1, seq(9, 2, 9, 2)); // the Skunk pursues
    const hit = async (iceId?: string) => {
      await setRun(id, { net_actions_remaining: 3 });
      return (await service.attackICE(id, 'zap', iceId, seq(9, 1, 1))).log;
    };
    expect(await hit()).toContain('Wisp');
    expect(await hit('ice-1-1')).toContain('Asp');
    expect(await hit('ice-0-0')).toContain('Skunk');
    await refused(hit('ice-2-0'), NETRUN_ERRORS.NO_ICE);
  });

  it('without Black ICE there is nothing to attack or slide past', async () => {
    const id = await dive([]);
    await refused(service.attackICE(id, 'zap'), NETRUN_ERRORS.NO_ICE);
    await refused(service.slidePastICE(id), NETRUN_ERRORS.NO_ICE);
    expect((await run(id)).net_actions_remaining).toBe(3);
  });
});

describe('Slide', () => {
  it('works once per Turn; the second try is refused before it costs anything', async () => {
    const id = await dive([node('skunk'), node('wisp')], []);
    await service.slidePastICE(id, {}, seq(2, 9));
    await refused(service.slidePastICE(id, { iceId: 'ice-0-1' }), NETRUN_ERRORS.SLIDE_USED);
    expect((await run(id)).net_actions_remaining).toBe(2);
  });
});

describe('Black ICE attacks at the start of a Round (Core PDF p.206)', () => {
  it('a log line that is too long is cut and never blocks the Turn', async () => {
    const id = await dive([]);
    await setRun(id, { encounter_log: ['x'.repeat(600)] });
    await service.endTurn(id);
    expect((await run(id)).encounter_log[0]).toBe('x'.repeat(500));
  });

  it('ICE on the floor and in pursuit rolls ATK + 1d10; a tie or less does nothing', async () => {
    const id = await dive([node('wisp')], [node('raven')]);
    await service.navigateToFloor(id, 1, seq(9, 2));
    const tie = RANK + 9 - SYN_ICE.raven.stats.atk;
    const s = await service.endTurn(id, seq(9, tie, 9, 2)); // the Raven was met last, so it acts first
    expect(s.encounter_log.slice(-3)).toEqual([
      `ICE ATTACK: Raven ATK ${RANK + 9} vs You ${RANK + 9} — MISS`,
      `ICE ATTACK: Wisp ATK ${SYN_ICE.wisp.stats.atk + 2} vs You ${RANK + 9} — MISS`,
      '--- Turn 2 ---',
    ]);
    expect(s).toMatchObject({ brain_damage: 0, status_effects: [] });
  });

  it('a higher total lands its effect', async () => {
    const id = await dive([node('wisp')]);
    const s = await service.endTurn(id, seq(2, 9, 5));
    expect(s.brain_damage).toBe(5);
    expect(s.encounter_log.at(-3)).toMatch(/^ICE ATTACK: Wisp ATK 12 vs You 6 — HIT: Wisp EFFECT: 5 brain damage/);
  });

  it('once a Giant throws the runner out, nothing else attacks; the Wisp met earlier hits without a roll (#568)', async () => {
    const id = await dive([node('wisp'), node('giant')]);
    expect((await service.endTurn(id, seq(2, 9, 1, 1, 1, 4))).active).toBe(false);
    expect((await run(id)).brain_damage).toBe(3 + 4);
  });
});
