// #590: vehicles and who is in them as targets, through the real app and SQLite (Core Rulebook PDF p.192). Invented [EXAMPLE] data.
import { beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import fs from 'fs';
import path from 'path';
import { randomUUID } from 'crypto';
import { app, campaignManager, combatService, db, gameDataService, inventoryService } from '../server.js';
import { getDataDir } from '../utils/dataDir.js';
import { SYNTHETIC_CORE, SYN_RANGE_TABLE, atDv, writeSyntheticCore } from '../../shared/data/__fixtures__/syntheticCatalog.js';
import { makeOlder } from '../services/campaign/__fixtures__/olderSnapshot.js';
import { legalBuild } from '../../shared/data/__fixtures__/legalCharacter.js';
import { ENCOUNTER_ERRORS } from '../../shared/combat/combatants.js';
import { AMBUSH_ERRORS } from '../../shared/combat/ambush.js';
import { DRIVING_ERRORS } from '../../shared/combat/driving.js';
import { GRAPPLE_ERRORS } from '../../shared/combat/grapple.js';
import { VEHICLE_TARGET_ERRORS as V } from '../../shared/combat/vehicleTarget.js';
import type { CombatResult, CombatantView, EncounterView } from '../../shared/types/combat.js';

const row = (name: string, more: object) => ({ name, cost: 90, availability: 'everyday', description: '[EXAMPLE]', ...more });
beforeAll(() => {
  writeSyntheticCore(path.join(getDataDir(), 'expansions'), {
    vehicles: [row('Scrap Bike', { category: 'Motorcycle', sdp: 40, combat_move: 33 }), row('Riddle', { category: 'Boat' })],
    weapons: [...SYNTHETIC_CORE.weapons, { name: 'Big Tube', type: 'ranged', damage: '4d6', rof: 1, cost: 20, skill: 'Heavy Weapons', magazine: 1, concealable: false, availability: 'cheap', description: '[EXAMPLE]' }],
    'range-table': [...SYN_RANGE_TABLE, { name: '[EXAMPLE] rocket range', mode: 'single', weapon: 'Rocket Launcher', bands: [{ from: 0, to: 99, dv: 10 }] }],
  } as never);
  gameDataService.reloadGameData();
});

const post = (url: string, body: unknown = {}) => request(app).post(url).send(body as object);
const ok = <T extends { status: number; body: unknown }>(res: T, status = 200): T => { expect(res.status, JSON.stringify(res.body)).toBe(status); return res; };
const said = async (res: PromiseLike<{ status: number; body: { error?: string } }>) => { const r = await res; return [r.status, r.body.error]; };
const seq = (...dice: number[]) => () => { const d = dice.shift(); if (d === undefined) throw new Error('rng exhausted'); return d; };

async function scene(round: number | null = null) {
  const lib = ok(await post('/api/characters', { data: { name: '[EXAMPLE] Vex', role: 'Solo', ...legalBuild({ LUCK: 6 }), cyberware: [], gear: [], weapons: [] } }), 201).body;
  const id = (await campaignManager.create({ name: '[EXAMPLE] Garage', tone: 'gritty' })).id;
  await campaignManager.assignCharacter(id, lib.data, lib.id);
  const me = campaignManager.getCampaignCharacterId(id)!;
  const own = (name = 'Scrap Bike', data: object = {}) => {
    const item = randomUUID();
    db.getDatabase().prepare(`INSERT INTO character_inventory (id, character_id, item_key, item_name, item_category, item_data, quantity, purchase_price, acquired_at, equipped, slot)
      VALUES (?, ?, ?, ?, 'vehicles', ?, 1, 90, 'now', 0, NULL)`).run(item, me, `vehicles:${name.toLowerCase()}`, name, JSON.stringify(data));
    return item;
  };
  const e = ok(await post('/api/game/encounter', { campaign_id: id }), 201).body.encounter as EncounterView;
  const url = `/api/game/encounter/${id}`;
  const npc = async (name: string) => ok(await post(`${url}/combatants`, { name: `[EXAMPLE] ${name}`, hp_max: 60, stats: { REF: 8, DEX: 8, BODY: 6, MOVE: 5, COOL: 5 }, skills: { 'Melee Weapon': 10, Handgun: 10, 'Heavy Weapons': 10, 'Martial Arts (Karate)': 6 } }), 201).body.combatant.id as string;
  const you = e.combatants.find((c) => c.kind === 'player')!.id;
  const [ann, bo] = [await npc('Ann'), await npc('Bo')];
  const sql = db.getDatabase();
  if (round !== null) {
    for (const [who, n] of [[ann, 80], [bo, 70], [you, -50]] as const) sql.prepare('UPDATE encounter_combatants SET initiative = ? WHERE id = ?').run(n, who);
    sql.prepare('UPDATE encounters SET round = ?, active_combatant_id = ? WHERE id = ?').run(round, ann, e.id);
  }
  const view = async () => ok(await request(app).get(url)).body.encounter as EncounterView;
  const at = (who: string, act: string, body: unknown = {}) => post(`${url}/combatants/${who}/${act}`, body);
  const add = async (body: unknown) => ok(await post(`${url}/vehicles`, body), 201).body.combatant as CombatantView;
  const base = { encounterId: e.id, attackerId: ann, location: 'body' as const, dodge: false, modifiers: [], weaponDamage: '3d6' };
  return {
    id, me, e, you, ann, bo, own, url, view, at, add, npc,
    of: async (who: string) => (await view()).combatants.find((c) => c.id === who)!,
    van: (more: object = {}) => add({ name: '[EXAMPLE] Van', sdp: 50, sp: 4, move: 20, ...more }),
    sdp: (item: string) => inventoryService.getVehicles(me).find((v) => v.inventory_id === item)!.sdp.current,
    blow: (targetId: string, dice: number[], more: object = {}): Promise<CombatResult> => combatService.resolveAttack(id, { ...base, targetId, attackKind: 'melee', ...more } as never, seq(...dice)),
    shot: (targetId: string, dice: number[], more: object = {}): Promise<CombatResult> =>
      combatService.resolveAttack(id, { ...base, targetId, attackKind: 'ranged', weaponSkill: 'Handgun', weaponType: 'Pistol', distance: atDv(13), ...more } as never, seq(...dice)),
    http: (targetId: string, more: object = {}) => post('/api/game/attack', { campaign_id: id, encounter_id: e.id, attacker_id: ann, target_id: targetId, attack_kind: 'melee', weapon_damage: '3d6', in_reach: true, ...more }),
  };
}

describe('a vehicle on the board', () => {
  it('owned, from the catalog, or by hand; no Turn, no Initiative', async () => {
    const s = await scene();
    const item = s.own('Scrap Bike', { current_sdp: 15 });
    expect(await s.add({ inventory_id: item })).toMatchObject({ name: 'Scrap Bike', kind: 'npc', hp: { current: 15, max: 40 }, vehicle: { item }, initiative: null });
    expect(await s.add({ catalog: 'scrap bike', sp: 7 })).toMatchObject({ name: 'Scrap Bike', hp: { current: 40, max: 40 }, armor: { body: { current: 7, max: 7 } }, vehicle: { move: 33 } });
    const van = await s.van({ sdp: 900 });
    expect(van).toMatchObject({ hp: { current: 900, max: 900 }, vehicle: { move: 20 } });
    ok(await post(`${s.url}/initiative`));
    const v = await s.view();
    expect(v.order).toHaveLength(3);
    expect(v.order).not.toContain(van.id);
  });
  it('refusals, and hostile bodies', async () => {
    const s = await scene();
    const item = s.own();
    await s.add({ inventory_id: item });
    const say = (body: unknown) => said(post(`${s.url}/vehicles`, body));
    expect(await say({ inventory_id: item })).toEqual([409, V.HERE]);
    expect(await say({ catalog: 'Riddle' })).toEqual([409, V.NOT_IN_CATALOG]);
    expect(await say({ catalog: 'Nothing' })).toEqual([409, V.NOT_IN_CATALOG]);
    expect((await say({ inventory_id: (await scene()).own() }))[0]).toBe(404);
    for (const bad of [{}, [], { inventory_id: 'x' }, { name: 'Van' }, { name: 'Van', sdp: 0 }, { name: 'Van', sdp: 1001 }, { name: 'Van', sdp: 1.5 }, { name: 'Van', sdp: '9' }, { name: 'Van', sdp: 9, sp: 51 }, { name: 'Van', sdp: 9, moving: true }, { catalog: 'Scrap Bike', sdp: 9 }, { inventory_id: item, name: 'Van' }]) {
      expect(await say(bad), JSON.stringify(bad)).toEqual([400, V.REQUEST]);
    }
    expect((await s.view()).combatants).toHaveLength(4);
  });
  it('what the tracker can change, and that an owned one keeps its SDP in the inventory', async () => {
    const s = await scene();
    const own = await s.add({ inventory_id: s.own() });
    const van = await s.van();
    const patch = (who: string, body: object) => said(request(app).patch(`${s.url}/combatants/${who}`).send(body));
    expect(await patch(own.id, { hp_current: 3 })).toEqual([409, V.OWN_SDP]);
    expect(await patch(van.id, { stats: { DEX: 9 } })).toEqual([409, V.FIELDS]);
    expect((await patch(van.id, { hp_max: 800, hp_current: 700 }))[0]).toBe(200);
    expect((await s.of(van.id)).hp).toEqual({ current: 700, max: 800 });
    expect((await patch(s.ann, { hp_max: 800 }))[0]).toBe(400);
    for (const act of ['run', 'get-up', 'stop-vehicle']) expect((await said(s.at(own.id, act)))[0], act).toBe(409);
  });
});

describe('an attack on it', () => {
  it('a shot has its DV and no Evasion roll; the SP lowers the damage, the rest is SDP, two 6s injure nobody', async () => {
    const s = await scene();
    const item = s.own();
    const van = await s.van();
    const r = await s.shot(van.id, [5, 6, 6, 2]);
    expect(r).toMatchObject({ attack: { hit: true, dv: 13 }, defense: { mode: 'dv' }, damage: { raw_damage: 14, armor_sp: 4, penetrating_damage: 10 }, hp_before: 50, hp_after: 40, vehicle: { destroyed: false }, death_save_required: false });
    expect(r.critical_injuries).toBeUndefined();
    expect((await s.of(van.id)).armor.body.current).toBe(3);
    const bike = await s.add({ inventory_id: item });
    await s.shot(bike.id, [5, 4, 4, 2]);
    expect([s.sdp(item), (await s.of(bike.id)).hp!.current]).toEqual([30, 30]);
    expect(await said(s.http(van.id, { attack_kind: 'ranged', weapon_skill: 'Handgun', weapon_type: 'Pistol', distance: atDv(13), in_reach: undefined, dodge: true }))).toEqual([409, ENCOUNTER_ERRORS.DEFENDER_CANNOT_DODGE]);
  });
  it('the weak point: -8 in the breakdown, the damage past SP twice, the whole Action', async () => {
    const s = await scene(1);
    const van = await s.van();
    const r = await s.shot(van.id, [9, 5, 5, 4], { location: 'weak_point' });
    expect(r.attack.applied_modifiers).toContainEqual(expect.objectContaining({ source: 'aimed', value: -8 }));
    expect(r).toMatchObject({ damage: { penetrating_damage: 20, multiplier: 2 }, hp_after: 30 });
    expect((await said(s.http(van.id)))[0]).toBe(409); // the Action is used
  });
  it('a Melee Attack lands on a standing one; only the weak point of a moving one has a DV', async () => {
    const s = await scene();
    const van = await s.van({ sp: 0 });
    for (const location of ['body', 'weak_point'] as const) expect((await s.blow(van.id, [2, 1, 1, 2], { location })).defense!.mode, location).toBe('none');
    ok(await s.at(van.id, 'condition', { moving: true }));
    expect((await s.blow(van.id, [2, 1, 1, 2])).defense!.mode).toBe('none');
    const miss = await s.blow(van.id, [2], { location: 'weak_point' }); // 18 + 2 - 8 = 12
    expect(miss).toMatchObject({ attack: { hit: false, dv: 13 }, vehicle: { destroyed: false } });
    expect((await s.blow(van.id, [4, 1, 1, 2], { location: 'weak_point' })).attack.hit).toBe(true);
  });
  it('nothing else can be aimed at, a person has no weak point, and no burst goes for one', async () => {
    const s = await scene();
    const van = await s.van();
    for (const location of ['head', 'leg']) expect(await said(s.http(van.id, { location }))).toEqual([409, V.AREA]);
    expect(await said(s.http(s.bo, { location: 'weak_point' }))).toEqual([409, V.NO_WEAK_POINT]);
    expect(await said(s.http(van.id, { location: 'engine' }))).toEqual([400, expect.any(String)]);
    expect((await said(s.http(van.id, { attack_kind: 'ranged', fire_mode: 'autofire', weapon_name: 'Big Tube', distance: 5, location: 'weak_point', in_reach: undefined })))[0]).toBe(400);
    expect((await said(s.http(s.bo, { attacker_id: van.id })))[0]).toBe(409); // it has no STAT to attack with
  });
  it('at 0 SDP it is Destroyed: in the inventory, for the driver, and it stands', async () => {
    const s = await scene();
    const item = s.own('Scrap Bike', { current_sdp: 5 });
    const bike = await s.add({ inventory_id: item });
    ok(await s.at(s.bo, 'start-vehicle', { inventory_id: item }));
    expect(await s.of(bike.id)).toMatchObject({ vehicle: { item, moving: true } });
    expect(await s.of(s.bo)).toMatchObject({ aboard: bike.id, driving: { item } });
    expect(await s.blow(bike.id, [5, 4, 4, 4])).toMatchObject({ hp_after: 0, vehicle: { destroyed: true }, death_save_required: false });
    expect(s.sdp(item)).toBe(0);
    expect((await s.of(s.bo)).driving).toBeUndefined();
    expect((await s.of(bike.id)).vehicle!.moving).toBeUndefined();
    expect(await said(s.at(bike.id, 'condition', { moving: true }))).toEqual([409, V.STANDS]);
    expect(await said(s.at(s.ann, 'board', { vehicle_id: bike.id }))).toEqual([409, V.DESTROYED]);
  });
  it('a hit the GM types, and damage the table gives the owned one, reach the same SDP', async () => {
    const s = await scene();
    const item = s.own();
    const bike = await s.add({ inventory_id: item });
    const van = await s.van();
    const hit = (who: string, body: object) => s.at(who, 'damage', body);
    expect(ok(await hit(bike.id, { amount: 6 })).body).toMatchObject({ hp_after: 34, vehicle: { destroyed: false } });
    ok(await post('/api/game/vehicle-damage', { campaign_id: s.id, inventory_id: item, amount: 4 }));
    expect([s.sdp(item), (await s.of(bike.id)).hp!.current]).toEqual([30, 30]);
    expect(ok(await hit(van.id, { amount: 14, location: 'weak_point' })).body.hp_after).toBe(30);
    expect(await said(hit(van.id, { amount: 6, location: 'head' }))).toEqual([409, V.AREA]);
    expect(await said(hit(s.bo, { amount: 6, location: 'weak_point' }))).toEqual([409, V.NO_WEAK_POINT]);
  });
  it('a row whose vehicle is gone from the inventory stands alone; a hit never fails for it', async () => {
    const s = await scene();
    const item = s.own();
    const bike = await s.add({ inventory_id: item });
    expect(await said(post(`/api/inventory/${s.me}/sell`, { inventoryId: item, route: 'discard' }))).toEqual([400, V.SALE]);
    db.getDatabase().prepare('DELETE FROM character_inventory WHERE id = ?').run(item);
    expect((await s.blow(bike.id, [5, 2, 2, 2])).hp_after).toBe(34);
    expect((await s.of(bike.id)).hp!.current).toBe(34);
    ok(await request(app).delete(`${s.url}/combatants/${bike.id}`), 204);
  });
  it('no Grab, no Special Move, no Facedown and no shield for it', async () => {
    const s = await scene();
    const van = await s.van();
    expect(await said(post('/api/game/grab', { campaign_id: s.id, attacker_id: s.ann, target_id: van.id, in_reach: true, goal: 'hold' }))).toEqual([409, GRAPPLE_ERRORS.DEFENSE]);
    expect((await said(post('/api/game/facedown', { campaign_id: s.id, opponent_id: van.id })))[0]).toBe(409);
    expect((await said(s.at(van.id, 'condition', { prone: true })))[0]).toBe(409);
    expect((await said(s.at(van.id, 'shield', { in_hand: true })))[0]).toBe(409);
  });
});

describe('a blast and a fire', () => {
  it('a blast takes SDP like HP, and everybody inside is a target of their own', async () => {
    const s = await scene();
    const item = s.own();
    const bike = await s.add({ inventory_id: item });
    ok(await s.at(s.bo, 'condition', { aboard: bike.id }));
    const r = await combatService.areaAttack(s.id, { mode: 'blast', attackerId: s.ann, targets: [{ id: bike.id }, { id: s.bo }], weaponName: 'Big Tube', weaponType: 'Rocket Launcher', distance: 5, modifiers: [], encounterId: s.e.id } as never, seq(9, 3, 3, 3, 4)) as { targets: { name: string; hp_after: number; vehicle?: object }[] };
    expect(r.targets.map((t) => [t.name, t.hp_after, t.vehicle])).toEqual([['Scrap Bike', 27, { destroyed: false }], ['[EXAMPLE] Bo', 47, undefined]]);
    expect(s.sdp(item)).toBe(27);
  });
  it('a fire burns its SDP each Round, goes out when the table says so, and a wreck burns no more', async () => {
    const s = await scene(1);
    const item = s.own('Scrap Bike', { current_sdp: 6 });
    const bike = await s.add({ inventory_id: item });
    const mark = { vehicle: { item }, burning: 4 };
    const light = () => db.getDatabase().prepare('UPDATE encounter_combatants SET conditions = ? WHERE id = ?').run(JSON.stringify(mark), bike.id);
    light();
    const next = async () => { const v = await s.view(); ok(await post(`${s.url}/next-turn`, { expected_active_id: v.active_combatant_id, expected_version: v.turn_version })); };
    for (let i = 0; i < 3; i++) await next();
    expect(s.sdp(item)).toBe(2);
    for (let i = 0; i < 3; i++) await next();
    expect(s.sdp(item)).toBe(0);
    for (let i = 0; i < 3; i++) await next();
    expect(await said(s.at(bike.id, 'put-out'))).toEqual([409, GRAPPLE_ERRORS.NO_CREW]);
    ok(await post('/api/game/hazard/end', { campaign_id: s.id, combatant_id: bike.id, hazard: 'fire' }));
    expect((await s.of(bike.id)).burning).toBeNull();
  });
});

describe('who is inside', () => {
  it('is hit like on foot, with and without a dodge: glass is no cover', async () => {
    const s = await scene();
    const van = await s.van();
    ok(await s.at(s.bo, 'board', { vehicle_id: van.id }));
    expect((await s.of(s.bo)).aboard).toBe(van.id);
    const still = await s.shot(s.bo, [5, 4, 4, 2]);
    expect(still).toMatchObject({ defense: { mode: 'dv' }, hp_before: 60, hp_after: 50 });
    expect(await s.shot(s.bo, [3, 5, 4, 4, 2], { dodge: true })).toMatchObject({ defense: { mode: 'dodge' }, hp_after: 40 });
    expect((await s.blow(s.bo, [3, 5, 4, 4, 2])).defense!.mode).not.toBe('none');
    expect((await s.of(van.id)).hp!.current).toBe(50);
  });
  it('getting in is an Action, getting out is none; whoever drives stays', async () => {
    const s = await scene(1);
    const van = await s.van();
    expect(await said(s.at(s.ann, 'start-vehicle', { vehicle_id: van.id }))).toEqual([409, V.GET_IN]);
    expect((await s.of(s.ann)).turn_action).toBeNull();
    ok(await s.at(s.ann, 'board', { vehicle_id: van.id }));
    expect((await s.of(s.ann)).turn_action).not.toBeNull();
    expect((await said(s.at(s.ann, 'start-vehicle', { vehicle_id: van.id })))[0]).toBe(409); // the next Action
    expect(ok(await s.at(s.ann, 'condition', { aboard: null })).body.aboard).toBeUndefined();
    ok(await s.at(s.bo, 'condition', { aboard: van.id })); // the table's word
    ok(await s.at(s.bo, 'start-vehicle', { vehicle_id: van.id }));
    expect(await s.of(s.bo)).toMatchObject({ aboard: van.id, driving: { item: van.id, name: '[EXAMPLE] Van', move: 20 } });
    expect((await s.of(van.id)).vehicle).toEqual({ move: 20, moving: true });
    expect(await said(s.at(s.bo, 'condition', { aboard: null }))).toEqual([409, V.DRIVES]);
  });
  it('starting the own vehicle brings it onto the board with its driver', async () => {
    const s = await scene(1);
    const item = s.own();
    ok(await s.at(s.you, 'start-vehicle', { inventory_id: item }));
    const bike = (await s.view()).combatants.find((c) => c.vehicle)!;
    expect(bike.vehicle).toEqual({ item, moving: true });
    expect((await s.of(s.you)).aboard).toBe(bike.id);
    ok(await request(app).delete(`${s.url}/combatants/${bike.id}`), 204);
    expect(await s.of(s.you)).not.toHaveProperty('driving');
    expect(await s.of(s.you)).not.toHaveProperty('aboard');
  });
  it('refusals: both ids, none, no vehicle, a vehicle in a vehicle', async () => {
    const s = await scene();
    const van = await s.van();
    const blank = await s.add({ name: '[EXAMPLE] Cart', sdp: 5 });
    expect(await said(s.at(s.ann, 'start-vehicle', { vehicle_id: van.id, inventory_id: s.own() }))).toEqual([400, V.ONE_ID]);
    expect((await said(s.at(s.ann, 'start-vehicle')))[0]).toBe(400);
    expect(await said(s.at(s.ann, 'start-vehicle', { vehicle_id: s.bo }))).toEqual([409, V.NOT_A_VEHICLE]);
    expect(await said(s.at(s.ann, 'start-vehicle', { vehicle_id: blank.id }))).toEqual([409, DRIVING_ERRORS.NO_MOVE]);
    expect(await said(s.at(s.ann, 'board', { vehicle_id: 'x' }))).toEqual([400, V.VEHICLE_ID]);
    expect(await said(s.at(s.ann, 'board', { vehicle_id: s.bo }))).toEqual([409, V.NOT_A_VEHICLE]);
    expect((await said(s.at(s.ann, 'board', { vehicle_id: randomUUID() })))[0]).toBe(404);
    expect((await said(s.at(van.id, 'board', { vehicle_id: blank.id })))[0]).toBe(409);
    for (const bad of [{ aboard: 'x' }, { aboard: 1 }, { moving: 'yes' }]) expect(await said(s.at(s.ann, 'condition', bad))).toEqual([400, V.CONDITION]);
    expect(await said(s.at(s.ann, 'condition', { moving: true }))).toEqual([409, V.NOT_A_VEHICLE]);
  });
  it('one that leaves the fight is empty when it comes back', async () => {
    const s = await scene();
    const van = await s.van();
    ok(await s.at(s.ann, 'condition', { aboard: van.id }));
    ok(await s.at(s.bo, 'start-vehicle', { vehicle_id: van.id }));
    for (const defeated of [true, false]) ok(await request(app).patch(`${s.url}/combatants/${van.id}`).send({ defeated }));
    for (const who of [s.ann, s.bo]) { expect(await s.of(who)).not.toHaveProperty('aboard'); expect(await s.of(who)).not.toHaveProperty('driving'); }
    expect((await s.of(van.id)).vehicle).toEqual({ move: 20 });
  });
  it('a stored mark of a wrong shape is none', async () => {
    const s = await scene();
    const van = await s.van();
    const store = (who: string, c: object) => db.getDatabase().prepare('UPDATE encounter_combatants SET conditions = ? WHERE id = ?').run(JSON.stringify(c), who);
    store(s.ann, { vehicle: { move: 5 }, aboard: s.bo }); // no Defense spot, and aboard of a person
    expect(await s.of(s.ann)).not.toHaveProperty('vehicle');
    expect(await s.of(s.ann)).not.toHaveProperty('aboard');
    store(van.id, { vehicle: { item: '../x', move: 1e9, moving: 'yes', more: 1 } });
    expect((await s.of(van.id)).vehicle).toEqual({});
  });
});

describe('the rest of the app', () => {
  it('no part in an ambush, no target of Suppressive Fire; a netrun or Defense write leaves its row as it is', async () => {
    const s = await scene();
    const van = await s.van();
    expect(await said(post(`${s.url}/ambush`, { ambushers: [s.ann], victims: [van.id] }))).toEqual([409, AMBUSH_ERRORS.DEFENSE]);
    const fire = (targets: object[]) => combatService.areaAttack(s.id, { mode: 'suppressive', attackerId: s.ann, targets, weaponName: 'Big Tube', modifiers: [], encounterId: s.e.id } as never, seq(5, 5));
    await expect(fire([{ id: van.id }])).rejects.toThrow();
    ok(await post(`${s.url}/initiative`));
    const v = await s.view();
    ok(await post(`${s.url}/next-turn`, { expected_active_id: v.active_combatant_id, expected_version: v.turn_version }));
    expect(await s.of(van.id)).toMatchObject({ defense_spot: '', initiative: null, vehicle: { move: 20 } });
  });
  it('another character: the owned vehicle leaves the board, somebody else\'s stays with its driver', async () => {
    const s = await scene();
    const item = s.own();
    const bike = await s.add({ inventory_id: item });
    const van = await s.van();
    ok(await s.at(s.ann, 'start-vehicle', { inventory_id: item }));
    ok(await s.at(s.bo, 'start-vehicle', { vehicle_id: van.id }));
    const lib = ok(await post('/api/characters', { data: { name: '[EXAMPLE] Nix', role: 'Solo', ...legalBuild({ LUCK: 6 }), cyberware: [], gear: [], weapons: [] } }), 201).body;
    await campaignManager.assignCharacter(s.id, lib.data, lib.id);
    const v = await s.view();
    expect(v.combatants.some((c) => c.id === bike.id)).toBe(false);
    expect(v.combatants.find((c) => c.id === s.ann)).not.toHaveProperty('driving');
    expect(v.combatants.find((c) => c.id === s.bo)).toMatchObject({ aboard: van.id, driving: { item: van.id } });
  });
  it('snapshots: an older one leaves the fight on, and the row says what the inventory says; a new one brings the board back', async () => {
    const s = await scene();
    const item = s.own();
    const bike = await s.add({ inventory_id: item });
    ok(await s.at(s.bo, 'condition', { aboard: bike.id }));
    const snap = ok(await post('/api/sessions/snapshots', { campaign_id: s.id, name: '[EXAMPLE] x' }), 201).body.id as string;
    const file = (db.getDatabase().prepare('SELECT data_path FROM snapshots WHERE id = ?').get(snap) as { data_path: string }).data_path;
    const whole = fs.readFileSync(path.join(getDataDir(), file), 'utf8');
    const back = async () => { ok(await post(`/api/sessions/snapshots/${s.id}/${snap}/restore`)); return [s.sdp(item), (await s.of(bike.id)).hp!.current]; };
    ok(await s.at(bike.id, 'damage', { amount: 9 }));
    makeOlder(getDataDir(), file);
    const [kept, shown] = await back();
    expect(shown).toBe(kept);
    fs.writeFileSync(path.join(getDataDir(), file), whole);
    ok(await s.at(bike.id, 'damage', { amount: 3 }));
    expect(await back()).toEqual([40, 40]);
    expect((await s.of(s.bo)).aboard).toBe(bike.id);
  });
  it('a wreck that comes back with an older snapshot is not driven', async () => {
    const s = await scene();
    const item = s.own();
    const bike = await s.add({ inventory_id: item });
    ok(await s.at(s.bo, 'start-vehicle', { inventory_id: item }));
    db.getDatabase().prepare("UPDATE character_inventory SET item_data = json_set(item_data, '$.current_sdp', 0) WHERE id = ?").run(item);
    combatService.settleVehicles(s.id);
    expect(await s.of(bike.id)).toMatchObject({ hp: { current: 0 }, vehicle: { item } });
    expect((await s.of(bike.id)).vehicle).not.toHaveProperty('moving');
    expect(await s.of(s.bo)).not.toHaveProperty('driving');
  });
  it('the undo of a Turn gives the SDP back, on the board and in the inventory', async () => {
    const s = await scene(1);
    const item = s.own();
    const bike = await s.add({ inventory_id: item });
    const next = async () => { const v = await s.view(); ok(await post(`${s.url}/next-turn`, { expected_active_id: v.active_combatant_id, expected_version: v.turn_version })); };
    await next();
    ok(await s.at(bike.id, 'damage', { amount: 9 }));
    const v = await s.view();
    ok(await post(`${s.url}/undo`, { expected_active_id: v.active_combatant_id, expected_version: v.turn_version }));
    expect([s.sdp(item), (await s.of(bike.id)).hp!.current]).toEqual([40, 40]);
  });
});
