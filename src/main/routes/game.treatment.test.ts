// #534: Quick Fix, Treatment and first aid by somebody the app knows, through the real app and SQLite (Core Rulebook PDF p.223-224).
// Invented [EXAMPLE] data.
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import request from 'supertest';
import fs from 'fs';
import path from 'path';
import { randomUUID } from 'crypto';
import { app, campaignManager, combatService, db, gameDataService, inventoryService } from '../server.js';
import { getDataDir } from '../utils/dataDir.js';
import { helperNpc } from '../services/combat/__fixtures__/helperNpc.js';
import { CARE_ERRORS } from '../../shared/combat/care.js';
import { AID_ERRORS } from '../../shared/combat/rules.js';
import { DECK_ERRORS } from '../../shared/netrunning/deck.js';
import { START_OF_GAME, addHours } from '../../shared/rules/calendar.js';

const FOUNDATION = { foundational: true, humanity_loss: '2d6', cost: 100, install: 'clinic', description: '[EXAMPLE]' };
const coreFile = path.join(getDataDir(), 'expansions', 'cyberpunk-red.json');
beforeAll(() => {
  fs.mkdirSync(path.dirname(coreFile), { recursive: true });
  fs.writeFileSync(coreFile, JSON.stringify({ cyberware: [
    { ...FOUNDATION, name: 'Cyberarm', type: 'cyberlimbs', slots_provided: 4, limb_type: 'arm' },
    { ...FOUNDATION, name: 'Cyberaudio Suite', type: 'cyberaudio', slots_provided: 3 },
  ] }));
  gameDataService.reloadGameData();
});
afterAll(() => { fs.rmSync(coreFile, { force: true }); gameDataService.reloadGameData(); });
afterEach(() => { vi.restoreAllMocks(); });

type Data = Record<string, any>;
const post = (url: string, body: object = {}) => request(app).post(url).send(body);
const said = async (res: PromiseLike<{ status: number; body: { error?: string } }>) => { const r = await res; return [r.status, r.body.error]; };
const nine = () => 9; const two = () => 2;
const noDie = () => { throw new Error('rolled'); };

async function scene(...injuries: object[]) {
  const id = (await campaignManager.create({ name: '[EXAMPLE] Ward', tone: 'gritty' })).id;
  await campaignManager.assignCharacter(id, {
    name: '[EXAMPLE] V', role: 'Solo', role_ability_rank: 4, stats: { INT: 5, REF: 8, DEX: 6, TECH: 5, COOL: 5, WILL: 5, LUCK: 5, MOVE: 5, BODY: 6, EMP: 5 },
    hp: { current: 40, max: 40 }, armor: { head_sp: { current: 0, max: 0 }, body_sp: { current: 0, max: 0 } },
    skills: [{ name: 'Paramedic', level: 4 }, { name: 'Cybertech', level: 3 }], death_save: 6, critical_injuries: [],
  } as never);
  const c = campaignManager.getCampaignCharacterId(id)!;
  const file = path.join(getDataDir(), 'campaigns', id, 'world-state.json');
  const world = () => JSON.parse(fs.readFileSync(file, 'utf8')) as Data;
  const edit = (change: (w: Data) => void) => { const w = world(); change(w); fs.writeFileSync(file, JSON.stringify(w)); };
  edit((w) => { w.character.critical_injuries = injuries; });
  return {
    id, c, world, edit,
    npc: (more: Parameters<typeof helperNpc>[2] = {}) => helperNpc(db, id, more),
    arm: (side: string, data: object = {}) => {
      const row = randomUUID();
      db.getDatabase().prepare(`INSERT INTO character_inventory (id, character_id, item_key, item_name, item_category, item_data, quantity, purchase_price, acquired_at, equipped, slot)
        VALUES (?, ?, 'cyberware:cyberarm', 'Cyberarm', 'cyberware', ?, 1, 100, 'now', 1, ?)`).run(row, c, JSON.stringify({ hl_install: { total: 0 }, ...data }), side);
      return row;
    },
    treat: (body: object) => post('/api/game/treat-injury', { campaign_id: id, injury_name: 'Broken Arm', body_part: 'body', kind: 'treatment', skill: 'Surgery', ...body }),
    aid: (body: object = {}) => post('/api/game/stabilize', { campaign_id: id, skill: 'First Aid', ...body }),
    /** The same through the service, with the dice given. */
    rolled: (die: () => number, opts: object) => combatService.treatInjury(id, { injuryName: 'Broken Arm', bodyPart: 'body', kind: 'treatment', skill: 'Surgery', ...opts } as never, die),
    date: () => (db.getDatabase().prepare('SELECT game_time FROM campaigns WHERE id = ?').get(id) as { game_time: string | null }).game_time ?? START_OF_GAME,
    fight: async () => (await post('/api/game/encounter', { campaign_id: id })).body.encounter.combatants[0].id as string,
    status: async () => (await request(app).get(`/api/game/combat-status/${id}`)).body as Data,
  };
}
const broken = (more: object = {}) => ({ name: 'Broken Arm', effect: '[EXAMPLE]', body_part: 'body', treated: false, quick_fix: 'Paramedic DV13', treatment: 'Paramedic DV15 or Surgery DV13', ...more });

describe('who may do it', () => {
  it('Surgery is for a Medtech who has it', async () => {
    const s = await scene(broken());
    const solo = s.npc({ role: 'Solo', stats: { TECH: 8 } });
    const medtech = s.npc({ role: 'Medtech', rank: 2, stats: { TECH: 6 } });
    const surgeon = s.npc({ role: null, stats: { TECH: 6 }, skills: { Surgery: 5 } });
    expect(await said(s.treat({ treater_id: solo, skill_level: 6 }))).toEqual([409, CARE_ERRORS.SURGERY]);
    expect(await said(s.treat({ treater_id: medtech, skill_level: 5 }))).toEqual([409, CARE_ERRORS.SURGERY]);
    expect(await said(s.treat({ treater_id: medtech }))).toEqual([409, CARE_ERRORS.SURGERY]);
    expect(s.date()).toBe(START_OF_GAME); // a refusal takes no time
    expect(await s.rolled(two, { treaterId: medtech, skillLevel: 4 })).toMatchObject({ success: false, roll: 12, dv: 13 });
    expect(await s.rolled(nine, { treaterId: surgeon })).toMatchObject({ success: true, roll: 20, dv: 13 });
  });

  it('nobody treats themselves for good, but a Quick Fix is allowed, by the sheet', async () => {
    const s = await scene(broken());
    expect(await said(s.treat({ skill: 'Paramedic' }))).toEqual([400, CARE_ERRORS.OWN_TREATMENT]);
    expect(await said(s.treat({ skill: 'Paramedic', actor_tech: 8 }))).toEqual([400, CARE_ERRORS.OWN_TREATMENT]);
    expect(await said(s.treat({ skill: 'Paramedic', kind: 'quick_fix', actor_tech: 8 }))).toEqual([400, AID_ERRORS.OWN_TECH]);
    const fixed = await s.rolled(nine, { kind: 'quick_fix', skill: 'Paramedic', skillLevel: 10 });
    expect(fixed).toMatchObject({ success: true, roll: 18, time: '1 minute' }); // TECH 5, stored level 4: the typed one counts for nothing
    expect(s.date()).toBe(START_OF_GAME);
  });

  it('a helper is somebody of this campaign, with the numbers stored for them', async () => {
    const s = await scene(broken()); const other = await scene();
    expect(await said(s.treat({ treater_id: other.npc(), actor_tech: 5, skill_level: 5 }))).toEqual([404, 'Treater not found']);
    expect(await said(s.treat({ treater_id: randomUUID(), actor_tech: 5, skill_level: 5 }))).toEqual([404, 'Treater not found']);
    expect((await s.treat({ treater_id: 'doc' })).status).toBe(400);
    expect(await said(s.treat({ treater_id: s.npc(), skill_level: 5 }))).toEqual([400, AID_ERRORS.THEIR_TECH]);
    const doc = s.npc({ stats: { TECH: 3 }, skills: { Paramedic: 1 } });
    expect(await s.rolled(two, { treaterId: doc, skill: 'Paramedic', actorTech: 20, skillLevel: 10 })).toMatchObject({ roll: 6 });
  });
});

describe('Cybertech', () => {
  it('treats a cyberarm on the injured side, at the lowest DV, and no flesh', async () => {
    const s = await scene(broken({ side: 'right' }));
    const tech = s.npc({ role: 'Tech', stats: { TECH: 7 }, skills: { Cybertech: 4 } });
    const cyber = { skill: 'Cybertech', treater_id: tech };
    expect(await said(s.treat(cyber))).toEqual([409, CARE_ERRORS.NOT_CYBER]);
    s.arm('left');
    expect(await said(s.treat(cyber))).toEqual([409, CARE_ERRORS.NOT_CYBER]);
    expect((await s.status()).critical_injuries[0]).not.toHaveProperty('cyber');
    s.arm('right');
    expect((await s.status()).critical_injuries[0].cyber).toBe('cyber');
    expect(await s.rolled(nine, { skill: 'Cybertech', treaterId: tech })).toMatchObject({ success: true, dv: 13, skill_used: 'Cybertech', injury: { treated: true } });
    expect(s.world().character.critical_injuries[0]).not.toHaveProperty('cyber'); // worked out, never stored
  });

  it('is a Quick Fix the character can do on their own arm', async () => {
    const s = await scene(broken());
    s.arm('left'); s.arm('right');
    expect(await s.rolled(nine, { kind: 'quick_fix', skill: 'Cybertech' })).toMatchObject({ success: true, roll: 17, dv: 13 });
  });

  it('the second Lost Ear still takes a medical-grade part', async () => {
    const lost = { name: 'Lost Ear', effect: '[EXAMPLE]', body_part: 'head', treated: false, quick_fix: 'N/A', treatment: 'Surgery DV17' };
    const s = await scene(lost);
    const ear = { injuryName: 'Lost Ear', bodyPart: 'head', treaterId: s.npc(), actorTech: 8, skillLevel: 8, replacement: { part: 'medical_grade' } };
    expect((await s.rolled(nine, ear)).injury.replaced_by).toBe('medical_grade');
    s.edit((w) => { w.character.critical_injuries = [lost]; });
    expect((await s.rolled(nine, ear)).injury.replaced_by).toBe('medical_grade');
    expect(inventoryService.getInventory(s.c).filter((r) => r.item_name === 'Cyberaudio Suite')).toHaveLength(2);
  });
});

describe('the time it takes', () => {
  it('four hours for a Treatment, whether it works or not, and a shorted piece works again', async () => {
    for (const [die, success] of [[nine, true], [two, false]] as const) {
      const s = await scene(broken({ side: 'left' }));
      const row = s.arm('right', { shorted: {} });
      const doc = s.npc({ stats: { TECH: 5 }, skills: { Surgery: 4 } });
      expect(await s.rolled(die, { treaterId: doc })).toMatchObject({ success, time: '4 hours' });
      expect(s.date()).toBe(addHours(START_OF_GAME, 4));
      expect(JSON.parse(inventoryService.getInventory(s.c).find((r) => r.id === row)!.item_data!)).not.toHaveProperty('shorted');
      expect(s.world().character.critical_injuries[0].treated).toBe(success);
    }
  });

  it('neither works in a fight or a run', async () => {
    const s = await scene(broken());
    const doc = s.npc({ stats: { TECH: 5 }, skills: { Surgery: 4 } });
    await s.fight();
    for (const opts of [{ treaterId: doc }, { kind: 'quick_fix', skill: 'Paramedic' }]) await expect(s.rolled(noDie, opts)).rejects.toThrow(DECK_ERRORS.BUSY);
    await post(`/api/game/encounter/${s.id}/end`);
    s.edit((w) => { w.netrun_state = { active: true, architecture_id: 'x', floors: [], active_programs: [], status_effects: [] }; });
    await expect(s.rolled(noDie, { treaterId: doc })).rejects.toThrow(DECK_ERRORS.BUSY);
    expect(s.date()).toBe(START_OF_GAME);
  });
});

describe('first aid', () => {
  it('is by the character, somebody on the board or an NPC, never by a number alone', async () => {
    const s = await scene();
    s.edit((w) => { w.character.hp.current = 5; });
    expect(await said(s.aid({ actor_tech: 5, skill_level: 5 }))).toEqual([400, AID_ERRORS.OWN_TECH]);
    const doc = s.npc({ stats: { TECH: 3 }, skills: { 'First Aid': 1 } });
    expect(await said(s.aid({ treater_id: doc, combatant_id: randomUUID() }))).toEqual([400, AID_ERRORS.ONE_HELPER]);
    const typed = s.npc({ role: 'Solo', stats: { TECH: 3 }, skills: { 'First Aid': 1 } });
    vi.spyOn(globalThis.crypto, 'getRandomValues').mockImplementation(((a: Uint32Array) => a.fill(4)) as never); // a 5
    expect((await s.aid({ treater_id: typed, actor_tech: 20, skill_level: 10 })).body).toMatchObject({ roll: 9 });
  });

  it('by an NPC helps an Unconscious character and is not their Action; who is on the board uses their own', async () => {
    const s = await scene();
    s.edit((w) => { w.character.hp.current = 5; });
    const doc = s.npc({ stats: { TECH: 8 }, skills: { 'First Aid': 8 } });
    const fighter = s.npc({ stats: { TECH: 8, REF: 5 }, skills: { 'First Aid': 8 } });
    const me = await s.fight();
    const at = `/api/game/encounter/${s.id}`;
    const row = (await post(`${at}/combatants`, { name: '[EXAMPLE] Medic', npc_id: fighter, stats: { REF: 5, TECH: 8 }, hp_max: 30 })).body.combatant.id as string;
    await post(`${at}/initiative`);
    expect(await said(s.aid({ treater_id: fighter }))).toEqual([409, CARE_ERRORS.IN_FIGHT]);
    await request(app).patch(`${at}/combatants/${row}`).send({ defeated: true });
    expect(await said(s.aid({ treater_id: fighter }))).toEqual([409, CARE_ERRORS.IN_FIGHT]);
    await post(`${at}/combatants`, { name: '[EXAMPLE] By Name', stats: { REF: 5 }, hp_max: 30 }); // added without their record
    expect(await said(s.aid({ treater_id: s.npc({ name: '[Example] by name', stats: { TECH: 8 } }) }))).toEqual([409, CARE_ERRORS.IN_FIGHT]);
    await post(`${at}/combatants/${me}/condition`, { unconscious: true });
    const action = () => (db.getDatabase().prepare('SELECT turn_action FROM encounter_combatants WHERE id = ?').get(me) as { turn_action: unknown }).turn_action;
    const before = action();
    vi.spyOn(globalThis.crypto, 'getRandomValues').mockImplementation(((a: Uint32Array) => a.fill(4)) as never);
    const res = await s.aid({ treater_id: doc });
    expect([res.status, res.body.success], JSON.stringify(res.body)).toEqual([200, true]);
    expect(action()).toEqual(before);
  });
});

it('the GM hears of every attempt once, and another character starts without them', async () => {
  const s = await scene(broken());
  const doc = s.npc({ stats: { TECH: 5 }, skills: { Surgery: 4 } });
  await s.rolled(two, { treaterId: doc });
  await s.rolled(nine, { treaterId: doc });
  const told = (since?: string) => combatService.treatmentsForGM(s.id, since).then((t) => t.treatments);
  const entry = { injury: 'Broken Arm', kind: 'Treatment', by: '[EXAMPLE] Doc', skill: 'Surgery', time: '4 hours' };
  expect(await told()).toEqual([{ ...entry, success: false }, { ...entry, success: true }]);
  expect(await told(new Date(Date.now() + 1000).toISOString())).toBeUndefined();
  await campaignManager.assignCharacter(s.id, { ...s.world().character, name: '[EXAMPLE] W' } as never);
  expect(s.world().care_done).toBeUndefined();
});
