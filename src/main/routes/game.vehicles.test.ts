// #588: vehicles lose SDP and are repaired, through the routes. Synthetic table: minor DV10 in 4 hours, major DV12 in 34, Destroyed DV14 in 64.
// +20 from modifiers always succeeds and -20 always fails, whatever the dice.
import { describe, it, expect, beforeAll } from 'vitest';
import request from 'supertest';
import path from 'path';
import { randomUUID } from 'crypto';
import { app, db, campaignManager, combatService, gameDataService, inventoryService } from '../server.js';
import { getDataDir } from '../utils/dataDir.js';
import { writeSyntheticCore } from '../../shared/data/__fixtures__/syntheticCatalog.js';
import { legalBuild } from '../../shared/data/__fixtures__/legalCharacter.js';
import { helperNpc } from '../services/combat/__fixtures__/helperNpc.js';
import { REPAIR_ERRORS } from '../../shared/data/itemRepair.js';
import { VEHICLE_STATE_ERRORS } from '../../shared/data/vehicleState.js';
import { projectInventoryForGM } from '../services/chat/inventoryProjection.js';

const row = (name: string, more: object) => ({ name, cost: 90, availability: 'everyday', description: '[EXAMPLE]', ...more });
const BIKE = row('Scrap Bike', { category: 'Motorcycle', sdp: 12, current_sdp: 3 }); // a catalog row cannot say what is left
const load = (vehicles: object[]) => {
  writeSyntheticCore(path.join(getDataDir(), 'expansions'), { vehicles } as never);
  gameDataService.reloadGameData();
};
const ALL = [BIKE, row('Raft', { category: 'Boat', sdp: 9 }), row('Kite', { category: 'AV', sdp: 9 }), row('Thing', { sdp: 9 }), row('Riddle', { category: 'Boat' })];
beforeAll(() => load(ALL));

const post = (url: string, body: object) => request(app).post(url).send(body);
const plus = (n: number) => ({ modifiers: [1, 2].map((i) => ({ source: 'manual', label: `[EXAMPLE] ${i}`, value: n / 2 })) });
const said = (res: { status: number; body: { error?: string } }) => [res.status, res.body.error];

async function driver() {
  const lib = (await post('/api/characters', { data: { name: '[EXAMPLE] Vex', role: 'Solo', ...legalBuild({ LUCK: 6 }), cyberware: [], gear: [], weapons: [] } })).body;
  const id = (await campaignManager.create({ name: '[EXAMPLE] Garage', tone: 'gritty' })).id;
  await campaignManager.assignCharacter(id, lib.data, lib.id);
  const me = campaignManager.getCampaignCharacterId(id)!;
  const own = (name: string, data: object = {}, quantity = 1) => {
    const item = randomUUID();
    db.getDatabase().prepare(`INSERT INTO character_inventory (id, character_id, item_key, item_name, item_category, item_data, quantity, purchase_price, acquired_at, equipped, slot)
      VALUES (?, ?, ?, ?, 'vehicles', ?, ?, 90, 'now', 0, NULL)`).run(item, me, `vehicles:${name.toLowerCase()}`, name, JSON.stringify(data), quantity);
    return item;
  };
  const rows = () => inventoryService.getInventory(me).filter((r) => r.item_category === 'vehicles');
  return {
    id, me, own, rows,
    data: (item: string) => JSON.parse(rows().find((r) => r.id === item)!.item_data),
    hit: (item: string, amount: unknown) => post('/api/game/vehicle-damage', { campaign_id: id, inventory_id: item, amount }),
    repair: (item: string, body: object = plus(20)) => post('/api/game/repair', { campaign_id: id, inventory_id: item, ...body }),
    stop: (item: string) => post('/api/game/repair/cancel', { campaign_id: id, inventory_id: item }),
    pass: (hours: number) => post('/api/game/pass-time', { campaign_id: id, hours }),
    status: async () => (await request(app).get(`/api/game/combat-status/${id}`)).body,
  };
}

describe('SDP', () => {
  it('a new vehicle is whole whatever its catalog row says; losses are kept, never below 0', async () => {
    const d = await driver();
    expect((await post(`/api/inventory/${d.me}/checkout`, { source: 'street', items: [{ itemKey: 'vehicles:scrap bike', quantity: 1 }] })).status).toBe(201);
    const bike = d.rows()[0].id;
    expect(d.data(bike)).not.toHaveProperty('current_sdp');
    expect((await d.status()).vehicles).toEqual([{ inventory_id: bike, name: 'Scrap Bike', sdp: { current: 12, max: 12 }, sp: { current: 0, max: 0 }, damage: null, destroyed: false }]);
    expect((await d.status()).repairs).toEqual([]);
    expect((await d.hit(bike, 4)).body).toEqual({ inventory_id: bike, name: 'Scrap Bike', before: 12, after: 8, max: 12, damage: 'minor', destroyed: false, repair_ended: false });
    expect((await d.hit(bike, 1000)).body).toMatchObject({ before: 8, after: 0, damage: 'destroyed', destroyed: true });
    expect((await d.hit(bike, 5)).body).toMatchObject({ before: 0, after: 0 });
    expect((await d.status()).vehicles[0]).toMatchObject({ sdp: { current: 0, max: 12 }, damage: 'destroyed', destroyed: true });
    expect(projectInventoryForGM(d.rows(), () => undefined as never, undefined, undefined, undefined, undefined, [], (r) => inventoryService.vehicleStateOf(r))[0]).toMatchObject({ sdp: '0/12', condition: 'destroyed' });
    expect(inventoryService.worthOf(d.me, bike).broken).toBe(true); // neither sold nor traded, like anything destroyed
  });
  it('refuses a wrong amount, somebody else\'s vehicle, another item and one without a known SDP', async () => {
    const d = await driver();
    const other = await driver();
    const bike = d.own('Scrap Bike');
    for (const amount of [0, -1, 1.5, 1001, '5', null, undefined]) expect(said(await d.hit(bike, amount)), String(amount)).toEqual([400, VEHICLE_STATE_ERRORS.AMOUNT]);
    expect((await d.hit(other.own('Scrap Bike'), 1)).status).toBe(404);
    const coat = randomUUID();
    db.getDatabase().prepare(`INSERT INTO character_inventory (id, character_id, item_key, item_name, item_category, item_data, quantity, purchase_price, acquired_at, equipped, slot)
      VALUES (?, ?, 'vehicles:scrap bike', 'Coat', 'gear', '{"sdp":9}', 1, 5, 'now', 0, NULL)`).run(coat, d.me);
    expect((await d.hit(coat, 1)).status).toBe(404);
    const riddle = d.own('Riddle', {}, 2);
    expect(said(await d.hit(riddle, 1))).toEqual([409, VEHICLE_STATE_ERRORS.UNKNOWN]);
    expect(d.rows().find((r) => r.id === riddle)!.quantity).toBe(2);
  });
  it('one of several in an old row: it keeps its id, the others stay whole', async () => {
    const d = await driver();
    const bikes = d.own('Scrap Bike', { cost: 90 }, 3);
    await d.hit(bikes, 2);
    expect(d.rows().map((r) => [r.id === bikes, r.quantity, r.purchase_price, JSON.parse(r.item_data).current_sdp]).sort()).toEqual([[false, 2, 90, undefined], [true, 1, 90, 10]]);
  });
  it('a row at the size cap still takes the hit', async () => {
    const d = await driver();
    const bike = d.own('Scrap Bike', { notes: 'x'.repeat(4096 - 12) });
    expect((await d.hit(bike, 2)).body.after).toBe(10);
    expect(d.data(bike).current_sdp).toBe(10);
  });
});

describe('repair', () => {
  it.each([['Scrap Bike', 'Land Vehicle Tech'], ['Raft', 'Sea Vehicle Tech'], ['Kite', 'Air Vehicle Tech']])('%s: %s, whole after the hours, for no money', async (name, skill) => {
    const d = await driver();
    const v = d.own(name);
    await d.hit(v, 1);
    const cash = inventoryService.getBalance(d.me);
    expect((await d.status()).repairs[0]).toMatchObject({ kind: 'vehicle', skill, rule: { dv: 10, hours: 4 }, job: null });
    expect(said(await d.repair(v, { ...plus(20), skill: 'Basic Tech' }))).toEqual([400, REPAIR_ERRORS.WRONG_SKILL]);
    expect((await d.repair(v, { ...plus(20), skill })).body).toMatchObject({ skill, success: true, check: { stat_name: 'TECH' }, job: { hours: 4, by: 'self' } });
    await d.pass(3);
    expect((await d.status()).vehicles[0].damage).toBe('minor');
    expect((await d.pass(1)).body.repairs).toEqual([{ name, success: true }]);
    expect((await d.status()).vehicles[0]).toMatchObject({ damage: null, destroyed: false });
    expect(d.data(v)).toEqual({});
    expect(inventoryService.getBalance(d.me)).toBe(cash);
  });
  it('DV and time go by the damage, and a failed one starts over halfway', async () => {
    const d = await driver();
    const bike = d.own('Scrap Bike');
    await d.hit(bike, 7);
    expect((await d.status()).repairs[0]).toMatchObject({ state: 'SDP 5/12, Major Damage', rule: { dv: 12, hours: 34 } });
    await d.hit(bike, 5);
    expect((await d.repair(bike, plus(-20))).body).toMatchObject({ success: false, rule: { dv: 14, hours: 64 }, job: { hours: 32, failed: true } });
    expect((await d.pass(32)).body.repairs).toEqual([{ name: 'Scrap Bike', success: false }]);
    expect((await d.status()).vehicles[0]).toMatchObject({ sdp: { current: 0, max: 12 }, destroyed: true });
  });
  it('an NPC of the campaign can do it with their own numbers', async () => {
    const d = await driver();
    const bike = d.own('Scrap Bike');
    await d.hit(bike, 1);
    const treater_id = helperNpc(db, d.id, { role: 'Tech', stats: { TECH: 8 }, skills: { 'Land Vehicle Tech': 6 } });
    expect((await d.repair(bike, { ...plus(20), treater_id })).body).toMatchObject({ check: { stat: 8 }, job: { by: 'other' } });
  });
  it('worse damage ends the work begun for less, the same level does not, and the hours of a failed one are owed', async () => {
    const d = await driver();
    const bike = d.own('Scrap Bike');
    await d.hit(bike, 1);
    await d.repair(bike);
    expect((await d.hit(bike, 1)).body.repair_ended).toBe(false);
    expect((await d.hit(bike, 6)).body.repair_ended).toBe(true);
    expect(d.data(bike)).toEqual({ current_sdp: 4 });
    await d.repair(bike, plus(-20));
    expect((await d.hit(bike, 4)).body.repair_ended).toBe(false);
    expect(d.data(bike)).toMatchObject({ current_sdp: 0, repair_job: { failed: true } });
  });
  it('nobody knows who repairs it, or what it takes: refused; an open job can always be stopped', async () => {
    const d = await driver();
    const thing = d.own('Thing');
    await d.hit(thing, 1);
    expect(said(await d.repair(thing))).toEqual([409, VEHICLE_STATE_ERRORS.KIND]);
    const bike = d.own('Scrap Bike');
    await d.hit(bike, 1);
    await d.repair(bike);
    try {
      load([row('Other', {})]); // the book is turned off
      expect((await d.status()).repairs).toContainEqual(expect.objectContaining({ inventory_id: bike, state: 'SDP unknown', rule: null, problem: VEHICLE_STATE_ERRORS.UNKNOWN, job: { hours: 4, by: 'self' } }));
      expect(combatService.repairsForGM(d.id)).toHaveLength(1);
      expect((await d.stop(bike)).status).toBe(200);
      expect(d.data(bike)).toEqual({ current_sdp: 11 });
    } finally { load(ALL); }
  });
  it('whole after the catalog was corrected: the work can be stopped, and nothing new begins', async () => {
    const d = await driver();
    const bike = d.own('Scrap Bike');
    await d.hit(bike, 1);
    await d.repair(bike);
    try {
      load([row('Scrap Bike', { category: 'Motorcycle', sdp: 11 })]);
      expect((await d.status()).repairs[0]).toMatchObject({ state: 'intact', rule: null, problem: REPAIR_ERRORS.NOT_DAMAGED, job: { hours: 4 } });
      expect((await d.stop(bike)).status).toBe(200);
      expect(said(await d.repair(bike))).toEqual([409, REPAIR_ERRORS.NOT_DAMAGED]);
    } finally { load(ALL); }
  });
  it('a copy of the inventory keeps the damage, not the work', async () => {
    const d = await driver();
    const other = await driver();
    const bike = d.own('Scrap Bike');
    await d.hit(bike, 7);
    await d.repair(bike);
    db.getDatabase().transaction(() => inventoryService.cloneInventory(d.me, other.me))();
    expect(other.rows().map((r) => JSON.parse(r.item_data))).toEqual([{ current_sdp: 5 }]);
  });
});
