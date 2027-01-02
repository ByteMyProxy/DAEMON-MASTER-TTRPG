// #593: upgrades that change a vehicle's own stats and defences, through the real app and SQLite (Core Rulebook PDF p.164-165). Invented
// [EXAMPLE] data: Tin Plates SP 5, Log Frame +7 SDP, Hard Glass 9 then 21 HP, Spare Seats +3, Loud Lock DV14 and DV16, a Practice Zapper that stuns.
import { beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import path from 'path';
import { randomUUID } from 'crypto';
import { app, campaignManager, combatService, db, gameDataService, inventoryService, netrunningService } from '../server.js';
import { getDataDir } from '../utils/dataDir.js';
import { readJson, updateJson } from '../utils/json.js';
import type { WorldState } from '../../shared/types/world.js';
import { SYNTHETIC_CORE, SYN_RANGE_TABLE, atDv, writeSyntheticCore } from '../../shared/data/__fixtures__/syntheticCatalog.js';
import { DEFENCE_ROWS } from '../../shared/data/__fixtures__/vehicleDefences.js';
import { legalBuild } from '../../shared/data/__fixtures__/legalCharacter.js';
import { SECURITY_ERRORS } from '../../shared/combat/vehicleSecurity.js';
import { VEHICLE_TARGET_ERRORS as V } from '../../shared/combat/vehicleTarget.js';
import { SWITCH_ERRORS } from '../../shared/data/vehicleEffects.js';
import { VEHICLE_STATE_ERRORS } from '../../shared/data/vehicleState.js';
import { UPGRADE_ERRORS } from '../../shared/data/vehicleUpgrades.js';
import { REPAIR_ERRORS } from '../../shared/data/itemRepair.js';
import { CONTROL_ERRORS } from '../../shared/rules/cyberpsychosis.js';
import { LUCK_ERRORS } from '../../shared/rules/luck.js';
import type { AreaAttackResult, CombatResult, CombatantView, EncounterView } from '../../shared/types/combat.js';

const row = (name: string, more: object) => ({ name, cost: 90, availability: 'everyday', description: '[EXAMPLE]', ...more });
const melee = (name: string, more: object) => ({ name, type: 'melee', damage: '3d6', rof: 1, cost: 20, skill: 'Melee Weapon', concealable: false, availability: 'cheap', description: '[EXAMPLE]', ...more });
const load = (economy: readonly unknown[] = [...SYNTHETIC_CORE.economy, ...DEFENCE_ROWS]) => {
  writeSyntheticCore(path.join(getDataDir(), 'expansions'), {
    vehicles: [row('Tin Car', { category: 'Ground Vehicle', sdp: 40, seats: 4, combat_move: 30 }), row('Scrap Bike', { category: 'Motorcycle', sdp: 20, seats: 2, combat_move: 33 })],
    weapons: [
      ...SYNTHETIC_CORE.weapons, melee('Great Fan', { melee_class: 'very_heavy', damage: '4d6' }), melee('Practice Zapper', { type: 'exotic', damage: '2d6', exotic_rules: { leaves_at_one: true } }),
      melee('Big Tube', { type: 'ranged', damage: '4d6', skill: 'Heavy Weapons', magazine: 1 }),
      melee('Chatter Gun', { type: 'ranged', skill: 'Shoulder Arms', magazine: 30, alt_fire: { autofire: 3, suppressive_fire: true } }),
    ],
    'range-table': [...SYN_RANGE_TABLE, { name: '[EXAMPLE] rocket range', mode: 'single', weapon: 'Rocket Launcher', bands: [{ from: 0, to: 99, dv: 10 }] }],
    economy,
  } as never);
  gameDataService.reloadGameData();
};
beforeAll(() => load());

const post = (url: string, body: unknown = {}) => request(app).post(url).send(body as object);
const ok = <T extends { status: number; body: unknown }>(res: T, status = 200): T => { expect(res.status, JSON.stringify(res.body)).toBe(status); return res; };
const said = async (res: PromiseLike<{ status: number; body: { error?: string } }>) => { const r = await res; return [r.status, r.body.error]; };
const seq = (...dice: number[]) => () => { const d = dice.shift(); if (d === undefined) throw new Error('rng exhausted'); return d; };
const plus = (n: number) => ({ modifiers: [1, 2].map((i) => ({ source: 'manual', label: `[EXAMPLE] ${i}`, value: n / 2 })) });

async function garage() {
  const lib = ok(await post('/api/characters', { data: { name: '[EXAMPLE] Vex', role: 'Solo', ...legalBuild({ LUCK: 6 }), cyberware: [], gear: [], weapons: [] } }), 201).body;
  const id = (await campaignManager.create({ name: '[EXAMPLE] Garage', tone: 'gritty' })).id;
  await campaignManager.assignCharacter(id, lib.data, lib.id);
  const me = campaignManager.getCampaignCharacterId(id)!;
  const sql = db.getDatabase();
  const own = (name: string, category = 'vehicles', data: object = {}) => {
    const item = randomUUID();
    sql.prepare(`INSERT INTO character_inventory (id, character_id, item_key, item_name, item_category, item_data, quantity, purchase_price, acquired_at, equipped, slot)
      VALUES (?, ?, ?, ?, ?, ?, 1, 90, 'now', 0, NULL)`).run(item, me, `${category}:${name.toLowerCase()}`, name, category, JSON.stringify(data));
    return item;
  };
  const fit = (ride: string, part: string) => post(`/api/inventory/${me}/vehicles/${ride}/upgrade`, { item_id: own(part, 'gear') });
  /** A vehicle with these upgrades on it. */
  const built = async (name: string, ...parts: string[]) => { const ride = own(name); for (const p of parts) ok(await fit(ride, p)); return ride; };
  const file = path.join(getDataDir(), 'campaigns', id, 'world-state.json');
  return {
    id, me, own, fit, built,
    data: (item: string) => JSON.parse(inventoryService.getInventory(me).find((r) => r.id === item)!.item_data),
    store: (item: string, data: object) => sql.prepare('UPDATE character_inventory SET item_data = json_patch(item_data, ?) WHERE id = ?').run(JSON.stringify(data), item),
    view: (item: string) => inventoryService.vehicleOf(me, item)!,
    hit: (item: string, amount: unknown, more: object = {}) => post('/api/game/vehicle-damage', { campaign_id: id, inventory_id: item, amount, ...more }),
    flip: (item: string, what: unknown, on: unknown) => post(`/api/inventory/${me}/vehicles/${item}/switch`, { what, on }),
    repair: (item: string, more: object = plus(20)) => post('/api/game/repair', { campaign_id: id, inventory_id: item, ...more }),
    pass: (hours: number) => post('/api/game/pass-time', { campaign_id: id, hours }),
    status: async () => ok(await request(app).get(`/api/game/combat-status/${id}`)).body,
    world: () => readJson<WorldState>(file, {} as WorldState, getDataDir()),
    edit: (f: (w: WorldState) => WorldState) => updateJson<WorldState>(file, f, {} as WorldState, getDataDir()),
    lock: (body: object) => post('/api/game/vehicle-lock', { campaign_id: id, ...body }),
    spot: (body: object) => post('/api/game/vehicle-spot', { campaign_id: id, ...body }),
  };
}
type Garage = Awaited<ReturnType<typeof garage>>;

/** Ann attacks; Bo sits in the vehicle. */
async function fight(g: Garage, round: number | null = null) {
  const e = ok(await post('/api/game/encounter', { campaign_id: g.id }), 201).body.encounter as EncounterView;
  const url = `/api/game/encounter/${g.id}`;
  const npc = async (name: string, more: object = {}) => ok(await post(`${url}/combatants`, { name: `[EXAMPLE] ${name}`, hp_max: 60, stats: { INT: 5, REF: 8, DEX: 8, TECH: 5, BODY: 6, MOVE: 5, WILL: 5 }, skills: { 'Melee Weapon': 10, Handgun: 10, 'Heavy Weapons': 10, Autofire: 10 }, ...more }), 201).body.combatant.id as string;
  const you = e.combatants.find((c) => c.kind === 'player')!.id;
  const [ann, bo] = [await npc('Ann'), await npc('Bo')];
  const sql = db.getDatabase();
  if (round !== null) {
    for (const [who, n] of [[ann, 80], [bo, 70], [you, -50]] as const) sql.prepare('UPDATE encounter_combatants SET initiative = ? WHERE id = ?').run(n, who);
    sql.prepare('UPDATE encounters SET round = ?, active_combatant_id = ? WHERE id = ?').run(round, ann, e.id);
  }
  const view = async () => ok(await request(app).get(url)).body.encounter as EncounterView;
  const at = (who: string, act: string, body: unknown = {}) => post(`${url}/combatants/${who}/${act}`, body);
  const of = async (who: string) => (await view()).combatants.find((c) => c.id === who)!;
  const add = async (body: unknown) => ok(await post(`${url}/vehicles`, body), 201).body.combatant as CombatantView;
  const base = { encounterId: e.id, attackerId: ann, location: 'body' as const, dodge: false, modifiers: [], weaponDamage: '3d6' };
  return {
    e, url, you, ann, bo, npc, view, at, of, add, base,
    sit: async (who: string, vehicle: string, more: object = {}) => ok(await at(who, 'condition', { aboard: vehicle, ...more })),
    shot: (targetId: string, dice: number[], more: object = {}): Promise<CombatResult> =>
      combatService.resolveAttack(g.id, { ...base, targetId, attackKind: 'ranged', weaponSkill: 'Handgun', weaponType: 'Pistol', distance: atDv(13), ...more } as never, seq(...dice)),
    blow: (targetId: string, dice: number[], more: object = {}): Promise<CombatResult> => combatService.resolveAttack(g.id, { ...base, targetId, attackKind: 'melee', ...more } as never, seq(...dice)),
    blast: (targets: object[], dice: number[]): Promise<AreaAttackResult> =>
      combatService.areaAttack(g.id, { mode: 'blast', attackerId: ann, targets, weaponName: 'Big Tube', weaponType: 'Rocket Launcher', distance: 5, modifiers: [], encounterId: e.id } as never, seq(...dice)) as Promise<AreaAttackResult>,
    next: async () => { const v = await view(); ok(await post(`${url}/next-turn`, { expected_active_id: v.active_combatant_id, expected_version: v.turn_version })); },
  };
}

describe('Armored Chassis and Heavy Chassis', () => {
  it('SP of the body, more SDP, what it can tow, and the seats', async () => {
    const g = await garage();
    const car = await g.built('Tin Car', 'Tin Plates', 'Log Frame', 'Spare Seats');
    expect(g.view(car)).toMatchObject({ sdp: { current: 47, max: 47 }, sp: { current: 5, max: 5 }, seats: 7, tow_tons: 3, damage: null, ejector_seats: false });
    expect(g.view(car)).not.toHaveProperty('glass');
  });
  it('more SDP counts for what is left, and a Destroyed vehicle stays Destroyed', async () => {
    const g = await garage();
    const [hurt, wreck] = [g.own('Tin Car', 'vehicles', { current_sdp: 10 }), g.own('Tin Car', 'vehicles', { current_sdp: 0 })];
    for (const v of [hurt, wreck]) ok(await g.fit(v, 'Log Frame'));
    expect([g.view(hurt).sdp, g.view(wreck).sdp]).toEqual([{ current: 17, max: 47 }, { current: 0, max: 47 }]);
  });
  it('a hit meets the SP, wears it down in the inventory too, and the repair makes both whole', async () => {
    const g = await garage();
    const car = await g.built('Tin Car', 'Tin Plates');
    const f = await fight(g);
    const v = await f.add({ inventory_id: car });
    expect(v.armor.body).toEqual({ current: 5, max: 5 });
    expect(await f.shot(v.id, [5, 4, 4, 2])).toMatchObject({ hp_after: 35, vehicle: { destroyed: false } }); // 10 against SP 5
    expect(g.view(car)).toMatchObject({ sdp: { current: 35 }, sp: { current: 4, max: 5 } });
    expect((await f.of(v.id)).armor.body).toEqual({ current: 4, max: 5 });
    ok(await post(`${f.url}/end`));
    expect((await g.status()).repairs[0]).toMatchObject({ inventory_id: car, state: 'SDP 35/40, SP 4/5, Minor Damage' });
    ok(await g.repair(car));
    ok(await g.pass(4));
    expect(g.view(car)).toMatchObject({ sdp: { current: 40 }, sp: { current: 5 }, damage: null });
    expect(g.data(car)).toEqual({});
  });
  it('armor alone worn off is damage somebody can repair', async () => {
    const g = await garage();
    const car = await g.built('Tin Car', 'Tin Plates');
    g.store(car, { current_sp: 2 });
    expect((await g.status()).repairs[0]).toMatchObject({ state: 'SDP 40/40, SP 2/5, Minor Damage' });
  });
  it('a craft with more SDP than the tracker holds is still a target', async () => {
    load([...SYNTHETIC_CORE.economy, ...DEFENCE_ROWS, { ...DEFENCE_ROWS[1], name: 'Huge Frame', description: 'Adds 500 SDP to the vehicle' }]);
    const g = await garage();
    const car = g.own('Mystery Hull', 'vehicles', { sdp: 900, category: 'Ground Vehicle' });
    ok(await g.fit(car, 'Huge Frame'));
    const f = await fight(g);
    expect((await f.add({ inventory_id: car })).hp).toEqual({ current: 1000, max: 1000 });
    load();
  });
});

describe('Bulletproof Glass', () => {
  it('takes the whole hit at who sits behind it, breaks, and then is no cover', async () => {
    const g = await garage();
    const car = await g.built('Tin Car', 'Hard Glass');
    const f = await fight(g);
    const v = await f.add({ inventory_id: car });
    await f.sit(f.bo, v.id);
    expect((await f.of(f.bo)).glass).toEqual({ vehicle_id: v.id, vehicle: 'Tin Car', window: 1, left: 9, max: 9 });
    const first = await f.shot(f.bo, [5, 2, 2, 2]);
    expect(first).toMatchObject({ hp_after: 60, window: { window: 1, hp_before: 9, hp_after: 3, max: 9 } });
    expect(first).not.toHaveProperty('damage');
    expect(g.view(car).glass!.lost).toEqual({ 1: 6 }); // and not the SDP
    expect(g.view(car).sdp.current).toBe(40);
    expect(await f.shot(f.bo, [5, 6, 6, 2])).toMatchObject({ hp_after: 60, window: { hp_after: 0 } }); // 14: what is left over is lost, and two 6s behind glass are no Critical Injury
    expect(await f.of(f.bo)).not.toHaveProperty('glass');
    expect((await f.shot(f.bo, [5, 3, 3, 3])).hp_after).toBe(51);
  });
  it('a window for every seat; the seat of who got out is free again, with its damage', async () => {
    const g = await garage();
    const car = await g.built('Tin Car', 'Hard Glass');
    const f = await fight(g);
    const v = await f.add({ inventory_id: car });
    const cy = await f.npc('Cy');
    await f.sit(f.bo, v.id);
    await f.sit(cy, v.id);
    expect([(await f.of(f.bo)).glass!.window, (await f.of(cy)).glass!.window]).toEqual([1, 2]);
    await f.shot(f.bo, [5, 2, 2, 2]);
    ok(await f.at(f.bo, 'condition', { aboard: null }));
    await f.sit(f.you, v.id);
    expect((await f.of(f.you)).glass).toMatchObject({ window: 1, left: 3 });
    expect((await f.of(cy)).glass).toMatchObject({ window: 2, left: 9 });
  });
  it('not for a fellow passenger, who is on top, an open window, or a wreck', async () => {
    const g = await garage();
    const car = await g.built('Tin Car', 'Hard Glass');
    const f = await fight(g);
    const v = await f.add({ inventory_id: car });
    await f.sit(f.bo, v.id);
    expect((await f.shot(f.bo, [5, 2, 2, 2], { noGlass: true })).hp_after).toBe(54);
    await f.sit(f.ann, v.id);
    expect((await f.shot(f.bo, [5, 2, 2, 2])).hp_after).toBe(48);
    await f.sit(f.ann, v.id, { outside: true }); // from the roof the glass is in between
    expect((await f.shot(f.bo, [5, 2, 2, 2])).window).toBeDefined();
    await f.sit(f.bo, v.id, { outside: true });
    expect(await f.of(f.bo)).not.toHaveProperty('glass');
    await f.sit(f.bo, v.id);
    ok(await g.hit(car, 40));
    expect(await f.of(f.bo)).not.toHaveProperty('glass');
    expect((await f.shot(f.bo, [5, 2, 2, 2])).hp_after).toBe(42);
  });
  it('no_glass is for somebody in a vehicle only, and a boolean', async () => {
    const g = await garage();
    const f = await fight(g);
    const attack = (more: object) => post('/api/game/attack', { campaign_id: g.id, encounter_id: f.e.id, attacker_id: f.ann, target_id: f.bo, attack_kind: 'melee', weapon_damage: '3d6', in_reach: true, ...more });
    expect(await said(attack({ no_glass: true }))).toEqual([400, V.GLASS]);
    expect((await said(attack({ no_glass: 'yes' })))[0]).toBe(400);
    expect((await said(attack({ no_glass: false })))[0]).toBe(200);
  });
  it('comes before a shield, also in a Melee Attack', async () => {
    const g = await garage();
    const f = await fight(g);
    const v = await f.add({ name: '[EXAMPLE] Van', sdp: 50, glass: 30 });
    const guard = await f.npc('Guard', { shield: { current: 8, max: 10 } });
    ok(await f.at(guard, 'shield', { in_hand: true }));
    await f.sit(guard, v.id);
    const r = await f.blow(guard, [5, 3, 3, 3], { interpose: true });
    expect(r).toMatchObject({ window: { hp_after: 21 }, hp_after: 60 });
    expect(r).not.toHaveProperty('shield');
    expect((await f.of(guard)).shield!.current).toBe(8);
  });
  it('a burst multiplies, and Suppressive Fire does nothing to who is behind it', async () => {
    const g = await garage();
    const f = await fight(g);
    const v = await f.add({ name: '[EXAMPLE] Van', sdp: 50, glass: 30 });
    await f.sit(f.bo, v.id);
    const fire = (targets: object[]) => combatService.areaAttack(g.id, { mode: 'suppressive', attackerId: f.ann, targets, weaponName: 'Chatter Gun', modifiers: [], encounterId: f.e.id } as never, seq(5, 5));
    await expect(fire([{ id: f.bo, dodge: false }])).rejects.toThrow(V.BEHIND);
    await fire([{ id: f.bo, dodge: false, no_glass: true }]);
    const burst = await f.shot(f.bo, [5, 2, 3], { fireMode: 'autofire', weaponName: 'Chatter Gun', weaponDamage: undefined, weaponSkill: undefined, weaponType: 'Rifle', distance: 0 });
    expect(burst.attack.hit).toBe(true);
    expect(burst).toMatchObject({ window: { hp_before: 30, hp_after: 15 }, hp_after: 60 }); // 5 x 3
  });
  it('the SP of an Armored Chassis does not protect the glass', async () => {
    const g = await garage();
    const car = await g.built('Tin Car', 'Tin Plates', 'Hard Glass');
    const f = await fight(g);
    const v = await f.add({ inventory_id: car });
    await f.sit(f.bo, v.id);
    expect(await f.shot(f.bo, [5, 1, 1, 2])).toMatchObject({ window: { hp_before: 9, hp_after: 5 }, hp_after: 60 });
  });
  it('somebody on top of it takes no window', async () => {
    const g = await garage();
    const f = await fight(g);
    const v = await f.add({ name: '[EXAMPLE] Van', sdp: 50, glass: 30 });
    await f.sit(f.ann, v.id, { outside: true });
    await f.sit(f.bo, v.id);
    expect((await f.of(f.bo)).glass!.window).toBe(1);
    await f.sit(f.ann, v.id);
    expect((await f.of(f.ann)).glass!.window).toBe(2);
  });
  it('a blast: glass that holds keeps them whole, glass that breaks is none, and each window is its own', async () => {
    const g = await garage();
    const f = await fight(g);
    const v = await f.add({ name: '[EXAMPLE] Van', sdp: 50, glass: 14 });
    const cy = await f.npc('Cy');
    await f.sit(f.bo, v.id);
    await f.sit(cy, v.id);
    const targets = [{ id: f.bo, dodge: false }, { id: cy, dodge: false, no_glass: true }];
    const held = await f.blast(targets, [9, 3, 3, 3, 4]); // 13
    expect(held.targets.map((t) => [t.hp_after, t.window?.hp_after])).toEqual([[60, 1], [47, undefined]]);
    const broke = await f.blast([{ id: f.bo, dodge: false }], [9, 3, 3, 3, 4]);
    expect(broke.targets[0]).toMatchObject({ window: { hp_before: 1, hp_after: 0 }, hp_after: 47 });
    const covered = await f.blast([{ id: cy, dodge: false, cover_hp: 50 }], [9, 3, 3, 3, 4]); // what the GM says stands in its place
    expect(covered.targets[0]).toMatchObject({ cover: { left: 37 }, hp_after: 47 });
    expect((await f.of(cy)).glass!.left).toBe(14);
  });
  it('stops a Defense too', async () => {
    const g = await garage();
    const f = await fight(g);
    const v = await f.add({ name: '[EXAMPLE] Van', sdp: 50, glass: 14 });
    const gun = await f.npc('Turret');
    db.getDatabase().prepare("UPDATE encounter_combatants SET defense_spot = '' WHERE id = ?").run(gun);
    await f.sit(f.bo, v.id);
    const strike = { combatantId: gun, targetId: f.bo, arm: { name: 'Gun', kind: 'ranged', damage: '3d6', effect: {} }, combatNumber: 20, dv: 13, dodge: false, location: 'body' } as never;
    expect(combatService.defenseStrike(g.id, await g.world(), strike, seq(5, 3, 3, 3))).toMatchObject({ window: { hp_after: 5 }, hp_after: 60 });
    expect(combatService.defenseStrike(g.id, await g.world(), { ...(strike as object), noGlass: true } as never, seq(5, 3, 3, 3))).toMatchObject({ hp_after: 51 });
  });
  it('damage by hand: one window, never the SDP; strict', async () => {
    const g = await garage();
    const car = await g.built('Tin Car', 'Hard Glass');
    expect(ok(await g.hit(car, 4, { window: 3 })).body).toEqual({ vehicle: expect.stringContaining('Tin Car'), window: 3, hp_before: 9, hp_after: 5, max: 9 });
    expect(g.view(car)).toMatchObject({ sdp: { current: 40 }, glass: { lost: { 3: 4 } } });
    for (const window of [0, 31, 1.5, '2', null]) expect(await said(g.hit(car, 4, { window })), String(window)).toEqual([400, V.WINDOW]);
    expect(await said(g.hit(g.own('Tin Car'), 4, { window: 1 }))).toEqual([409, V.NO_WINDOW]);
    expect(await said(g.hit(car, 4, { more: 1 }))).toEqual([400, V.REQUEST]);
    expect(await said(g.hit(car, 0, { window: 1 }))).toEqual([400, VEHICLE_STATE_ERRORS.AMOUNT]);
    const f = await fight(g);
    const van = await f.add({ name: '[EXAMPLE] Van', sdp: 50, glass: 14 });
    const byRow = (more: object) => post('/api/game/vehicle-damage', { campaign_id: g.id, amount: 5, ...more });
    expect(ok(await byRow({ vehicle_id: van.id, window: 2 })).body).toMatchObject({ vehicle: '[EXAMPLE] Van', hp_after: 9 });
    expect(await said(byRow({ vehicle_id: van.id }))).toEqual([400, V.WINDOW]);
    expect(await said(byRow({ vehicle_id: van.id, inventory_id: car, window: 2 }))).toEqual([400, V.ONE_ID]);
    expect(await said(byRow({ vehicle_id: f.bo, window: 2 }))).toEqual([409, V.NOT_A_VEHICLE]);
    expect((await said(byRow({ vehicle_id: randomUUID(), window: 2 })))[0]).toBe(404);
    expect((await said(g.hit((await garage()).own('Tin Car'), 4, { window: 1 })))[0]).toBe(404);
  });
  it('windows are repaired one by one; a hit on the one under work ends it', async () => {
    const g = await garage();
    const car = await g.built('Tin Car', 'Hard Glass');
    ok(await g.hit(car, 4, { window: 3 }));
    ok(await g.hit(car, 9, { window: 5 }));
    const glass = g.view(car).glass!.item;
    const view = (await g.status()).repairs[0];
    expect(view).toMatchObject({ inventory_id: glass, kind: 'glass', skill: 'Land Vehicle Tech', state: 'window 3: 5/9, window 5: 0/9', windows: [3, 5] });
    expect(await said(g.repair(glass, { ...plus(20), window: 1 }))).toEqual([expect.any(Number), REPAIR_ERRORS.WINDOW]);
    expect(ok(await g.repair(glass, { ...plus(20), window: 5 })).body.job).toMatchObject({ window: 5 });
    ok(await g.hit(car, 1, { window: 3 })); // another one
    ok(await g.pass(1));
    expect((await g.status()).repairs[0].job.window).toBe(5);
    ok(await g.pass(view.rule.hours - 1));
    expect(g.view(car).glass!.lost).toEqual({ 3: 5 });
    ok(await g.repair(glass, { ...plus(20), window: 3 }));
    ok(await g.hit(car, 1, { window: 3 }));
    expect((await g.status()).repairs[0]).toMatchObject({ job: null, windows: [3] });
  });
  it('the second time it is thicker, and new', async () => {
    const g = await garage();
    const car = await g.built('Tin Car', 'Hard Glass');
    ok(await g.hit(car, 4, { window: 3 }));
    ok(await g.fit(car, 'Hard Glass'));
    expect(g.view(car).glass).toMatchObject({ max: 21, lost: {} });
    ok(await g.hit(car, 4, { window: 3 }));
    const copy = (await garage()).me;
    inventoryService.cloneInventory(g.me, copy);
    expect(inventoryService.getVehicles(copy)[0].glass).toMatchObject({ max: 21, lost: { 3: 4 } });
  });
  it('a stored value of a wrong shape, and a book that is turned off in the middle of a fight, stop nothing', async () => {
    const g = await garage();
    const car = await g.built('Tin Car', 'Hard Glass', 'Tin Plates');
    g.store(g.view(car).glass!.item, { windows: { 1: 'x', 2: 1e9, 99: 4 } });
    expect(g.view(car).glass!.lost).toEqual({ 2: 9 });
    const f = await fight(g);
    const v = await f.add({ inventory_id: car });
    await f.sit(f.bo, v.id);
    load(SYNTHETIC_CORE.economy);
    expect((await f.shot(f.bo, [5, 2, 2, 2])).window).toBeDefined();
    expect((await f.shot(v.id, [5, 4, 4, 2])).hp_after).toBeLessThan(40);
    load();
    db.getDatabase().prepare('UPDATE encounter_combatants SET conditions = ? WHERE id = ?').run(JSON.stringify({ vehicle: { item: car, glass: { max: 'x', lost: 7 } } }), v.id);
    expect((await f.of(v.id)).vehicle).not.toHaveProperty('glass');
  });
  it('a blast on the vehicle and on who is in it lands although the upgrade left the catalog meanwhile', async () => {
    const g = await garage();
    const car = await g.built('Tin Car', 'Hard Glass');
    const f = await fight(g);
    const v = await f.add({ inventory_id: car });
    await f.sit(f.bo, v.id);
    load(SYNTHETIC_CORE.economy);
    try {
      const r = await f.blast([{ id: v.id, dodge: false }, { id: f.bo, dodge: false }], [9, 3, 3, 3, 4]); // 13
      expect(r.targets.map((t) => t.hp_after)).toEqual([27, 47]);
    } finally { load(); }
  });
  it('a snapshot brings the windows back', async () => {
    const g = await garage();
    const car = await g.built('Tin Car', 'Hard Glass');
    ok(await g.hit(car, 2, { window: 1 }));
    const snap = ok(await post('/api/sessions/snapshots', { campaign_id: g.id, name: '[EXAMPLE] x' }), 201).body.id as string;
    ok(await g.hit(car, 7, { window: 1 }));
    ok(await post(`/api/sessions/snapshots/${g.id}/${snap}/restore`));
    expect(g.view(car).glass!.lost).toEqual({ 1: 2 });
  });
});

describe('Seating Upgrade', () => {
  it('a bike takes one only', async () => {
    const g = await garage();
    const bike = await g.built('Scrap Bike', 'Spare Seats');
    expect(g.view(bike).seats).toBe(5);
    expect((await said(g.fit(bike, 'Spare Seats')))).toEqual([409, UPGRADE_ERRORS.REPEAT]);
    const car = await g.built('Tin Car', 'Spare Seats', 'Spare Seats');
    expect(g.view(car).seats).toBe(10);
  });
  it('ejector seats: a switch of its own, then out without an Action, and a rotor blade hits like the weapon of its class', async () => {
    const g = await garage();
    const [car, plain] = [await g.built('Tin Car', 'Spare Seats'), g.own('Tin Car')];
    expect(await said(g.flip(plain, 'ejector_seats', true))).toEqual([409, SWITCH_ERRORS.NO_SEATS]);
    for (const [what, on] of [['ejector_seats', 'yes'], ['wings', true], [undefined, true]]) expect(await said(g.flip(car, what, on))).toEqual([400, SWITCH_ERRORS.INVALID]);
    const f = await fight(g, 1);
    const v = await f.add({ inventory_id: car });
    await f.sit(f.bo, v.id);
    expect(await said(f.at(f.bo, 'eject'))).toEqual([409, SECURITY_ERRORS.SEATS_OFF]);
    expect((await said(g.flip(car, 'ejector_seats', true)))[0]).toBe(409); // not in a fight
    ok(await post(`${f.url}/end`));
    ok(await g.flip(car, 'ejector_seats', true));

    const h = await fight(g, 1);
    const w = await h.add({ inventory_id: car });
    for (const bad of [{ rotor: 1 }, { more: true }]) expect(await said(h.at(h.bo, 'eject', bad))).toEqual([400, SECURITY_ERRORS.EJECT]);
    expect(await said(h.at(h.bo, 'eject'))).toEqual([409, V.NOT_IN_ONE]);
    await h.sit(h.bo, w.id);
    expect(ok(await h.at(h.bo, 'eject')).body).toMatchObject({ vehicle: 'Tin Car', combatant_id: h.bo });
    expect(await h.of(h.bo)).toMatchObject({ turn_action: null, hp: { current: 60 } });
    expect(await h.of(h.bo)).not.toHaveProperty('aboard');
    await h.sit(h.bo, w.id);
    await h.sit(h.ann, w.id);
    ok(await h.at(h.ann, 'start-vehicle', { inventory_id: car }));
    const hit = ok(await h.at(h.ann, 'eject', { rotor: true })).body;
    expect(hit.rotor).toMatchObject({ weapon: 'Very Heavy Melee Weapon' });
    expect(hit.rotor.hp_after).toBeLessThan(60);
    expect(await h.of(h.ann)).not.toHaveProperty('driving');
    expect((await h.of(w.id)).vehicle).toMatchObject({ moving: true }); // it goes on without a driver
    expect((await g.world()).vehicles_done!.length).toBeGreaterThan(0);
  });
  it('the blade that kills leaves 0 HP and no weapon of that class is a refusal before anybody moves', async () => {
    const g = await garage();
    const f = await fight(g);
    const van = await f.add({ name: '[EXAMPLE] Van', sdp: 50 });
    const frail = await f.npc('Frail', { hp_max: 4 });
    await f.sit(frail, van.id);
    const r = netrunningService.eject.bind(netrunningService);
    expect((await r(g.id, frail, true, seq(3, 3, 3, 3))).rotor).toMatchObject({ hp_after: 0 });
    load([...SYNTHETIC_CORE.economy, ...DEFENCE_ROWS.map((d) => ({ ...d, description: d.description.replace('Very Heavy Melee Weapon', 'Spoon') }))]);
    await f.sit(f.bo, van.id);
    expect(await said(f.at(f.bo, 'eject', { rotor: true }))).toEqual([409, V.NO_ROTOR]);
    expect((await f.of(f.bo)).aboard).toBe(van.id);
    load();
  });
});

describe('Security Upgrade', () => {
  const near = (more: object = {}) => ({ near: true, ...more });
  it('opening it: an Action with the DV of its text; a failure near it is a hit of its weapon, farther away nothing', async () => {
    const g = await garage();
    const car = await g.built('Tin Car', 'Loud Lock');
    expect(g.view(car)).toMatchObject({ lock_dv: 14, cloak: { dv: 16, on: false } });
    const f = await fight(g, 1);
    const good = ok(await g.lock(near({ inventory_id: car, combatant_id: f.ann, ...plus(20) }))).body;
    expect(good).toMatchObject({ opened: true, vehicle: 'Tin Car', check: { dv: 14 } });
    expect(good).not.toHaveProperty('shock');
    expect((await said(g.lock(near({ inventory_id: car, combatant_id: f.ann }))))[0]).toBe(409); // the Action is used
    const bad = ok(await g.lock(near({ inventory_id: car, combatant_id: f.bo, ...plus(-20) }))).body;
    expect(bad).toMatchObject({ opened: false, shock: { weapon: 'Practice Zapper' } });
    expect((await f.of(f.bo)).hp!.current).toBe(bad.shock.hp_after);
    expect(bad.shock.hp_after).toBeLessThan(60);
    const far = ok(await g.lock({ near: false, inventory_id: car, combatant_id: f.you, ...plus(-20) })).body;
    expect(far).toMatchObject({ opened: false });
    expect(far).not.toHaveProperty('shock');
  });
  it('a wrong key rolls nothing, takes no Luck, and hits; who would fall below 1 HP is out for a minute', async () => {
    const g = await garage();
    const car = await g.built('Tin Car', 'Loud Lock');
    for (const more of [{ luck_spent: 1 }, plus(2)]) expect(await said(g.lock(near({ inventory_id: car, wrong_key: true, ...more })))).toEqual([400, SECURITY_ERRORS.NO_ROLL]);
    await g.edit((w) => ({ ...w, character: { ...w.character!, hp: { ...w.character!.hp, current: 2 } } }));
    const r = ok(await g.lock(near({ inventory_id: car, wrong_key: true }))).body;
    expect(r).toMatchObject({ opened: false, combatant_id: null, shock: { hp_after: 1 } });
    expect(r).not.toHaveProperty('check');
    expect((await g.world()).character).toMatchObject({ hp: { current: 1 }, unconscious: { minutes: 1 } }); // outside a fight too
    expect((await said(g.lock(near({ inventory_id: car }))))[0]).toBe(409);
  });
  it('the character spends Luck on it, an NPC never', async () => {
    const g = await garage();
    const car = await g.built('Tin Car', 'Loud Lock');
    const r = ok(await g.lock({ near: false, inventory_id: car, luck_spent: 3 })).body;
    expect(r.check.applied_modifiers).toContainEqual(expect.objectContaining({ source: 'luck', value: 3 }));
    const f = await fight(g);
    expect(await said(g.lock(near({ inventory_id: car, combatant_id: f.ann, luck_spent: 1 })))).toEqual([400, LUCK_ERRORS.ROLL_TYPE]);
  });
  it('refusals cost nothing: no lock, no STAT, no weapon, somebody else\'s row, a vehicle that tries, wrong bodies', async () => {
    const g = await garage();
    const [car, plain] = [await g.built('Tin Car', 'Loud Lock'), g.own('Tin Car')];
    const f = await fight(g, 1);
    const dull = await f.npc('Dull', { stats: { REF: 5 } });
    const van = await f.add({ name: '[EXAMPLE] Van', sdp: 50 });
    expect(await said(g.lock(near({ inventory_id: plain, combatant_id: f.ann })))).toEqual([409, SECURITY_ERRORS.NO_LOCK]);
    expect(await said(g.lock(near({ inventory_id: car, combatant_id: dull })))).toEqual([409, SECURITY_ERRORS.STAT]);
    expect((await said(g.lock(near({ inventory_id: car, combatant_id: van.id }))))[0]).toBe(409);
    expect((await said(g.lock(near({ inventory_id: (await garage()).own('Tin Car'), combatant_id: f.ann }))))[0]).toBe(404);
    for (const body of [{}, { near: 'yes' }, near({ inventory_id: 'x' }), near({ wrong_key: 1 }), near({ more: 1 })]) expect(await said(g.lock(body)), JSON.stringify(body)).toEqual([400, SECURITY_ERRORS.LOCK]);
    load([...SYNTHETIC_CORE.economy, ...DEFENCE_ROWS.map((d) => ({ ...d, description: d.description.replace('Practice Zapper', 'Lost Zapper') }))]);
    expect(await said(g.lock(near({ inventory_id: car, combatant_id: f.ann })))).toEqual([409, SECURITY_ERRORS.NO_WEAPON]);
    load(SYNTHETIC_CORE.economy);
    expect(await said(g.lock(near({ combatant_id: f.ann })))).toEqual([409, SECURITY_ERRORS.NO_DATA]);
    load();
    expect((await f.of(f.ann)).turn_action).toBeNull();
    expect(ok(await g.lock(near({ combatant_id: f.ann, ...plus(20) }))).body).toMatchObject({ opened: true, vehicle: 'the vehicle' }); // somebody else's
  });
  it('the cloak: on outside a fight, a Perception Check sees through it, and it ends when the vehicle starts', async () => {
    const g = await garage();
    const [car, plain] = [await g.built('Tin Car', 'Loud Lock'), g.own('Tin Car')];
    expect(await said(g.flip(plain, 'cloak', true))).toEqual([409, SWITCH_ERRORS.NO_CLOAK]);
    expect(await said(g.spot({ inventory_id: car }))).toEqual([409, SECURITY_ERRORS.NOT_CLOAKED]);
    ok(await g.flip(car, 'cloak', true));
    const f = await fight(g, 1);
    const v = await f.add({ inventory_id: car });
    expect(v.vehicle).toMatchObject({ cloaked: true });
    expect(ok(await g.spot({ inventory_id: car, combatant_id: f.ann, ...plus(20) })).body).toMatchObject({ seen: true, check: { dv: 16 } });
    expect(ok(await g.spot({ inventory_id: car, combatant_id: f.ann, ...plus(-20) })).body).toMatchObject({ seen: false });
    expect((await f.of(f.ann)).turn_action).toBeNull(); // no Action
    await f.sit(f.ann, v.id);
    ok(await f.at(f.ann, 'start-vehicle', { inventory_id: car }));
    expect((await f.of(v.id)).vehicle).not.toHaveProperty('cloaked');
    expect(g.view(car).cloak).toEqual({ dv: 16, on: false });
    expect(await said(g.flip(car, 'cloak', true))).toEqual([409, expect.any(String)]); // not in a fight
  });
  it('off is never refused, and moving ends it too', async () => {
    const g = await garage();
    const car = await g.built('Tin Car', 'Loud Lock');
    ok(await g.flip(car, 'cloak', true));
    const f = await fight(g);
    const v = await f.add({ inventory_id: car });
    db.getDatabase().prepare("UPDATE characters SET data = json_set(data, '$.humanity', -1, '$.gm_controlled', json('true')) WHERE id = ?").run(g.me);
    expect(await said(g.flip(car, 'ejector_seats', true))).toEqual([409, CONTROL_ERRORS.GM]);
    ok(await g.flip(car, 'cloak', false));
    expect((await f.of(v.id)).vehicle).not.toHaveProperty('cloaked');
    g.store(car, { cloaked: true });
    ok(await f.at(v.id, 'condition', { moving: true }));
    expect(g.view(car).cloak!.on).toBe(false);
  });
  it('the undo of a Turn takes the try and its hit back, and the same dice come again', async () => {
    const g = await garage();
    const car = await g.built('Tin Car', 'Loud Lock');
    const f = await fight(g, 1);
    await f.next(); // Bo's Turn begins: the point to come back to
    const attempt = async () => ok(await g.lock(near({ inventory_id: car, combatant_id: f.bo, ...plus(-20) }))).body;
    const first = await attempt();
    const v = await f.view();
    ok(await post(`${f.url}/undo`, { expected_active_id: v.active_combatant_id, expected_version: v.turn_version }));
    expect((await f.of(f.bo)).hp!.current).toBe(60);
    const again = await attempt();
    expect([again.check.d10Roll, again.shock.hp_after]).toEqual([first.check.d10Roll, first.shock.hp_after]);
  });
});

it('the HP of the glass of somebody else\'s vehicle is 1 to 100', async () => {
  const f = await fight(await garage());
  for (const glass of [0, 101, 1.5, 'x']) expect(await said(post(`${f.url}/vehicles`, { name: 'Van', sdp: 9, glass })), String(glass)).toEqual([400, V.REQUEST]);
});
