// #570: what a Liche or a Scorpion takes is on the character for an hour (Core PDF p.208). Invented [EXAMPLE] data.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { randomUUID } from 'crypto';
import fs from 'fs';
import path from 'path';
import { NetrunningService } from './NetrunningService.js';
import { freshDive, strikes, zapDown } from './__fixtures__/dive.js';
import { CampaignManager } from '../campaign/CampaignManager.js';
import { CombatService } from '../combat/CombatService.js';
import { EncounterService } from '../combat/EncounterService.js';
import { DatabaseService } from '../database/sqlite.js';
import { GameDataService } from '../GameDataService.js';
import type { LLMClient } from '../llm/LLMClient.js';
import { readJson, writeJsonAtomic } from '../../utils/json.js';
import { SYN_ICE, synIceNodeStats, writeSyntheticCore } from '../../../shared/data/__fixtures__/syntheticCatalog.js';
import type { ICENode, ICEType, NetrunState } from '../../../shared/types/netrun.js';
import type { WorldState } from '../../../shared/types/session.js';

let dir: string;
let db: DatabaseService;
let campaigns: CampaignManager;
let encounters: EncounterService;
let combat: CombatService;
let service: NetrunningService;
const llm = { complete: vi.fn(), parseJSON: JSON.parse, getProvider: () => 'cli' as const } as unknown as LLMClient;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(process.env.DATA_DIR!, 'net-timing-'));
  db = new DatabaseService(path.join(dir, 'test.sqlite'));
  campaigns = new CampaignManager(db, dir);
  encounters = new EncounterService(db);
  writeSyntheticCore(path.join(dir, 'expansions'));
  const gds = new GameDataService(undefined, { expansionsDir: path.join(dir, 'expansions') });
  gds.init();
  combat = new CombatService(db, campaigns, gds, dir);
  service = new NetrunningService(db, campaigns, llm, gds, dir, combat, encounters);
});
afterEach(() => {
  db.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

const wsPath = (id: string) => path.join(dir, 'campaigns', id, 'world-state.json'); // nosemgrep: javascript.lang.security.audit.path-traversal.path-join-resolve-traversal.path-join-resolve-traversal -- test fixture ids
const world = (id: string) => readJson<WorldState>(wsPath(id), {} as WorldState, dir);
const run = async (id: string) => (await world(id)).netrun_state!;
const setRun = async (id: string, over: Partial<NetrunState>) => {
  const ws = await world(id);
  await writeJsonAtomic(wsPath(id), { ...ws, netrun_state: { ...ws.netrun_state!, ...over } }, dir);
};
const node = (type: ICEType): ICENode => ({ name: SYN_ICE[type].name, type, status: 'active', ...synIceNodeStats(type) });

const SHEET = {
  name: '[EXAMPLE] V', role: 'Netrunner', role_ability_rank: 4,
  stats: { INT: 8, REF: 7, DEX: 6, TECH: 5, COOL: 7, WILL: 8, LUCK: 5, MOVE: 6, BODY: 5, EMP: 6 },
  hp: { current: 60, max: 60 }, armor: { head_sp: { current: 0, max: 0 }, body_sp: { current: 0, max: 0 } },
  death_save: 5, critical_injuries: [],
};
type Floor = [level: string, ...ice: ICENode[]];
async function dive(...floors: Floor[]): Promise<string> {
  const c = await campaigns.create({ name: '[EXAMPLE] Timing', tone: 'gritty' });
  await writeJsonAtomic(wsPath(c.id), {
    character: SHEET, npcs: [], locations: [], facts: [], reputation: { base: 0, faction_modifiers: {} }, corpo_heat: { level: 0, decay: 0.1, sources: [] },
  }, dir);
  await service.saveArchitecture(c.id, 'net', floors.map(([level, ...ice]) => ({ level, floor_type: ice.length ? 'black_ice' as const : 'empty' as const, ice })));
  await freshDive(service, dir, c.id, 'net');
  return c.id;
}

const timed = async (id: string) => (await world(id)).character!.timed_penalties;
const of = (stat: string, value: number, id: string, type: ICEType) => ({ stat, value, source: `net/${id}`, label: SYN_ICE[type].name });
/** A run whose Liche (and Scorpion) has just hit from an ambush: each 1d6 is `d6`. */
async function hit(d6: number, ...ice: ICENode[]): Promise<string> {
  const id = await dive(['1'], ['2', ...ice]);
  await service.navigateToFloor(id, 1, strikes(d6));
  return id;
}

it('a Liche lowers INT, REF and DEX, a Scorpion MOVE; nothing is kept on the run', async () => {
  const id = await hit(3, node('liche'), node('scorpion'));
  expect(await timed(id)).toEqual([
    of('INT', 3, 'ice-1-0', 'liche'), of('REF', 3, 'ice-1-0', 'liche'), of('DEX', 3, 'ice-1-0', 'liche'), of('MOVE', 3, 'ice-1-1', 'scorpion'),
  ]);
  expect((await run(id)).status_effects).toEqual([]);
  expect((await run(id)).encounter_log.join('\n')).toContain('INT -3, REF -3, DEX -3 for 1 hour');
  const s = await combat.getStatus(id);
  expect(s.effective_stats).toMatchObject({ INT: 5, REF: 4, DEX: 3, MOVE: 3 });
  expect(s.timed_penalties).toHaveLength(4);
  expect((await world(id)).character!.stats).toEqual(SHEET.stats);
});

it('the same Liche never adds up with itself; two of them do, never below 1', async () => {
  const id = await hit(3, node('liche'));
  await service.endTurn(id, strikes(2));
  expect((await timed(id))!.map((p) => p.value)).toEqual([3, 3, 3]);
  await service.endTurn(id, strikes(5));
  expect((await timed(id))!.map((p) => p.value)).toEqual([5, 5, 5]);
  const two = await hit(4, node('liche'), node('liche'));
  expect((await combat.getStatus(two)).effective_stats).toMatchObject({ INT: 1, REF: 1, DEX: 1, MOVE: 6 });
});

it('a Derez, a Jack Out and a new run do not end it; an unsafe exit can start it', async () => {
  const id = await hit(3, node('liche'));
  await zapDown(service, dir, id);
  expect(await timed(id)).toHaveLength(3);
  await service.jackOutSafe(id);
  await service.jackIn(id, 'net', undefined, () => 5);
  expect(await timed(id)).toHaveLength(3);
  const out = await dive(['1'], ['2', node('scorpion')]);
  await service.navigateToFloor(out, 1, (() => { let i = 0; return (_a: number, max: number) => (max === 10 ? (i++ % 2 === 0 ? 9 : 2) : 1); })());
  expect(await timed(out)).toBeUndefined();
  await service.jackOutUnsafe(out, strikes(2));
  expect(await timed(out)).toEqual([of('MOVE', 2, 'ice-1-0', 'scorpion')]);
});

it('every roll with that STAT uses it: a check, Initiative, an attack and the defence; an Interface Check does not', async () => {
  const id = await hit(3, node('liche'));
  const five = () => 5;
  expect(await combat.characterRoll(id, { statName: 'INT', skill: 2, terms: [] }, five)).toMatchObject({ base_stat: 8, stat: 5, total: 12 });
  expect(await combat.characterRoll(id, { roleAbility: true, skill: 4, terms: [] }, five)).toMatchObject({ total: 9 });
  await service.jackOutSafe(id);
  const { encounter } = await combat.startEncounter(id);
  encounters.addNpc(id, { name: '[EXAMPLE] Ganger', stats: { REF: 6, DEX: 5 }, hp_max: 20 });
  const view = (await combat.rollInitiative(id, []))!;
  const [player, npc] = [view.combatants.find((c) => c.kind === 'player')!, view.combatants.find((c) => c.kind === 'npc')!];
  expect(player.initiative_roll!.ref).toBe(4);
  expect(player.can_dodge).toBe(false);
  const base = { encounterId: encounter!.id, attackKind: 'brawling' as const, location: 'body' as const, weaponDamage: '1d6' };
  const own = await combat.resolveAttack(id, { ...base, attackerId: player.id, targetId: npc.id }, five);
  expect(own.attack.rollResult).toBe(5 + 3); // DEX 6 - 3, no Brawling
  const theirs = await combat.resolveAttack(id, { ...base, attackerId: npc.id, targetId: player.id }, five);
  expect(theirs.defense!.total).toBe(5 + 3);
});

it('a REF pushed under 8 cannot dodge a bullet', async () => {
  const c = await dive(['1'], ['2', node('liche')]);
  const ws = await world(c);
  await writeJsonAtomic(wsPath(c), { ...ws, character: { ...ws.character!, stats: { ...ws.character!.stats, REF: 8 } } }, dir);
  await combat.startEncounter(c);
  expect((await combat.getEncounterView(c))!.combatants[0].can_dodge).toBe(true);
  encounters.end(c);
  await service.navigateToFloor(c, 1, strikes(1));
  await combat.startEncounter(c);
  expect((await combat.getEncounterView(c))!.combatants[0].can_dodge).toBe(false);
});

it('an hour or a rest ends it, never while jacked in or in a fight', async () => {
  const id = await hit(3, node('liche'));
  await expect(combat.passTime(id, 1)).rejects.toMatchObject({ statusCode: 409 });
  await service.jackOutSafe(id);
  await combat.passTime(id, 1);
  expect(await timed(id)).toBeUndefined();
  expect((await combat.getStatus(id)).effective_stats.REF).toBe(7);
  const other = await hit(3, node('scorpion'));
  await service.jackOutSafe(other);
  await combat.rest(other, {});
  expect(await timed(other)).toBeUndefined();
});

it('without a character the hit is logged and nothing else; a STAT penalty of an older run is gone on read', async () => {
  const id = await dive(['1'], ['2', node('liche')]);
  await setRun(id, { status_effects: [{ type: 'stat_penalty', value: 3, source: 'ice-1-0:INT' }, { type: 'slide_penalty', value: 2, source: 'ice-9-9' }] });
  expect((await service.getNetrunStatus(id))!.status_effects.map((e) => e.type)).toEqual(['slide_penalty']);
  const ws = await world(id);
  await writeJsonAtomic(wsPath(id), { ...ws, character: null }, dir);
  const s = await service.navigateToFloor(id, 1, strikes(3));
  expect(s.encounter_log.join('\n')).toContain('No character: no STAT lowered');
  expect((await world(id)).character).toBeNull();
});
