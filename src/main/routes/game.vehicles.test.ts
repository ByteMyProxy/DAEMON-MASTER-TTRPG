// #588: vehicles lose SDP and are repaired, through the routes. Synthetic table: minor DV10 in 4 hours, major DV12 in 34, Destroyed DV14 in 64.
// +20 from modifiers always succeeds and -20 always fails, whatever the dice.
import { describe, it, expect, beforeAll } from 'vitest';
import request from 'supertest';
import path from 'path';
import { randomUUID } from 'crypto';
import { app, db, campaignManager, combatService, encounterService, gameDataService, inventoryService } from '../server.js';
import { updateJson } from '../utils/json.js';
import type { WorldState } from '../../shared/types/world.js';
import { getDataDir } from '../utils/dataDir.js';
import { writeSyntheticCore } from '../../shared/data/__fixtures__/syntheticCatalog.js';
import { legalBuild } from '../../shared/data/__fixtures__/legalCharacter.js';
import { helperNpc } from '../services/combat/__fixtures__/helperNpc.js';
import { REPAIR_ERRORS } from '../../shared/data/itemRepair.js';
import { VEHICLE_STATE_ERRORS } from '../../shared/data/vehicleState.js';
import { DRIVING_ERRORS } from '../../shared/combat/driving.js';
import { projectInventoryForGM } from '../services/chat/inventoryProjection.js';

const row = (name: string, more: object) => ({ name, cost: 90, availability: 'everyday', description: '[EXAMPLE]', ...more });
const BIKE = row('Scrap Bike', { category: 'Motorcycle', sdp: 12, combat_move: 33, current_sdp: 3 }); // a catalog row cannot say what is left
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
  /** #589: a fight whose Initiative is set: the character last of three. */
  const fight = async (round: number | null = 1) => {
    const first = (await post('/api/game/encounter', { campaign_id: id })).body.encounter;
    const npc = async (name: string) => (await post(`/api/game/encounter/${id}/combatants`, { name: `[EXAMPLE] ${name}`, hp_max: 30, stats: { REF: 6, DEX: 6, BODY: 6, MOVE: 5 } })).body.combatant.id as string;
    const you = first.combatants.find((c: { kind: string }) => c.kind === 'player').id as string;
    const [a, b] = [await npc('Ann'), await npc('Bo')];
    const sql = db.getDatabase();
    const roll = (who: string, value: number) => sql.prepare('UPDATE encounter_combatants SET initiative = ? WHERE id = ?').run(value, who);
    if (round !== null) { roll(a, 80); roll(b, 70); roll(you, -50); /* out of reach of the dice: no ties */ sql.prepare('UPDATE encounters SET round = ?, active_combatant_id = ? WHERE id = ?').run(round, a, first.id); }
    const view = async () => (await request(app).get(`/api/game/encounter/${id}`)).body.encounter;
    const at = (who: string, act: string, body: object = {}) => post(`/api/game/encounter/${id}/combatants/${who}/${act}`, body);
    return {
      you, a, b, view, at, roll, npc,
      next: async () => { const v = await view(); const r = await post(`/api/game/encounter/${id}/next-turn`, { expected_active_id: v.active_combatant_id, expected_version: v.turn_version }); expect(r.status, JSON.stringify(r.body)).toBe(200); return (await view()).active_combatant_id as string; },
      of: async (who: string) => (await view()).combatants.find((c: { id: string }) => c.id === who),
      start: (who: string, item: string, more: object = {}) => at(who, 'start-vehicle', { inventory_id: item, ...more }),
    };
  };
  return {
    id, me, own, rows, fight,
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
    expect((await d.status()).vehicles).toEqual([{ inventory_id: bike, name: 'Scrap Bike', sdp: { current: 12, max: 12 }, sp: { current: 0, max: 0 }, damage: null, destroyed: false, move: 33, upgrades: [], seats: null }]);
    expect((await d.status()).repairs).toEqual([]);
    expect((await d.hit(bike, 4)).body).toEqual({ inventory_id: bike, name: 'Scrap Bike', before: 12, after: 8, max: 12, damage: 'minor', destroyed: false, repair_ended: false });
    expect((await d.hit(bike, 1000)).body).toMatchObject({ before: 8, after: 0, damage: 'destroyed', destroyed: true });
    expect((await d.hit(bike, 5)).body).toMatchObject({ before: 0, after: 0 });
    expect((await d.status()).vehicles[0]).toMatchObject({ sdp: { current: 0, max: 12 }, damage: 'destroyed', destroyed: true });
    expect(projectInventoryForGM(d.rows(), () => undefined as never, undefined, undefined, undefined, undefined, [], (r) => inventoryService.getVehicles(d.me).find((v) => v.inventory_id === r.id) ?? null)[0]).toMatchObject({ sdp: '0/12', condition: 'destroyed' });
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

describe('driving (#589)', () => {
  it('puts the driver on top from the next Round on, even with the lowest Initiative; nobody acts twice or is left out', async () => {
    const d = await driver();
    const f = await d.fight();
    const bike = d.own('Scrap Bike');
    expect([await f.next(), await f.next()]).toEqual([f.b, f.you]);
    expect((await f.start(f.you, bike)).body).toEqual({ driving: { item: bike, name: 'Scrap Bike', move: 33 } });
    expect((await f.view()).order).toEqual([f.a, f.b, f.you]);
    expect(await f.next()).toBe(f.you);
    expect(said(await f.at(f.you, 'run'))).toEqual([409, DRIVING_ERRORS.RUN_DRIVER]);
    expect(said(await f.start(f.you, d.own('Scrap Bike')))).toEqual([409, DRIVING_ERRORS.ALREADY]);
    expect([await f.next(), await f.next()]).toEqual([f.a, f.b]);
    expect(await f.view()).toMatchObject({ round: 2, order: [f.you, f.a, f.b] });
    expect((await f.of(f.you)).initiative).toBe(-50);
    // whoever comes later with more Initiative stays below
    f.roll(await f.npc('Cy'), 90);
    expect((await f.view()).order[0]).toBe(f.you);
    // stopping is an Action too and keeps the place
    expect(await f.next()).toBe(f.you);
    expect((await f.at(f.you, 'stop-vehicle')).status).toBe(200);
    expect((await f.at(f.you, 'run')).status).toBe(409); // the Action is used
    expect((await f.of(f.you)).driving).toBeUndefined();
    expect((await f.view()).order[0]).toBe(f.you);
    while (await f.next() !== f.you);
    expect((await f.at(f.you, 'run')).status).toBe(200);
  });
  it('the last one who started is first, and somebody on top who starts again keeps their place in this Round', async () => {
    const d = await driver();
    const f = await d.fight();
    const [bike, bike2] = [d.own('Scrap Bike'), d.own('Scrap Bike')];
    expect((await f.start(f.a, bike)).status).toBe(200);
    expect(said(await f.start(f.b, bike))).toEqual([409, DRIVING_ERRORS.TAKEN]);
    expect((await f.start(f.b, bike2)).status).toBe(200);
    expect([await f.next(), await f.next(), await f.next()]).toEqual([f.b, f.you, f.b]);
    expect((await f.view()).order).toEqual([f.b, f.a, f.you]);
    expect(await f.next()).toBe(f.a);
    await f.at(f.a, 'stop-vehicle');
    expect([await f.next(), await f.next(), await f.next()]).toEqual([f.you, f.b, f.a]);
    expect((await f.start(f.a, bike)).status).toBe(200);
    expect((await f.view()).order).toEqual([f.b, f.a, f.you]);
    expect([await f.next(), await f.next()]).toEqual([f.you, f.a]);
  });
  it('costs the Action, and no refusal does', async () => {
    const d = await driver();
    const other = await driver();
    const f = await d.fight();
    const wreck = d.own('Scrap Bike', { current_sdp: 0 });
    const bike = d.own('Scrap Bike');
    expect(said(await f.start(f.you, wreck))).toEqual([409, VEHICLE_STATE_ERRORS.DESTROYED]);
    expect(said(await f.start(f.you, d.own('Raft')))).toEqual([409, DRIVING_ERRORS.NO_MOVE]);
    expect(said(await f.start(f.you, d.own('Riddle')))).toEqual([409, VEHICLE_STATE_ERRORS.UNKNOWN]);
    expect((await f.start(f.you, other.own('Scrap Bike'))).status).toBe(404);
    expect((await f.start(f.you, 'x')).status).toBe(400);
    expect((await f.start(f.you, bike, { plugs: 'false' })).status).toBe(400);
    expect(said(await f.start(f.you, bike, { plugs: true }))).toEqual([409, DRIVING_ERRORS.NO_PLUGS]);
    expect(said(await f.at(f.you, 'stop-vehicle'))).toEqual([409, DRIVING_ERRORS.NOT_DRIVING]);
    expect((await f.of(f.you)).turn_action).toBeNull();
    expect((await f.start(f.you, bike)).status).toBe(200);
    expect((await f.of(f.you)).turn_action).not.toBeNull();
    expect((await f.at(f.you, 'stop-vehicle')).status).toBe(409); // that is the next Action
  });
  it('the vehicle\'s MOVE is the driver\'s, whatever lowers their own', async () => {
    const d = await driver();
    const f = await d.fight();
    const sheet = await d.status();
    const coat = randomUUID();
    db.getDatabase().prepare(`INSERT INTO character_inventory (id, character_id, item_key, item_name, item_category, item_data, quantity, purchase_price, acquired_at, equipped, slot)
      VALUES (?, ?, 'unpriced:armor:plate', 'Plate', 'armor', '{"sp":5,"penalty":-3,"covers":["body"]}', 1, 5, 'now', 1, 'body')`).run(coat, d.me);
    const own = sheet.effective_stats.MOVE - 3;
    expect((await d.status()).effective_stats.MOVE).toBe(own);
    const file = path.join(getDataDir(), 'campaigns', d.id, 'world-state.json');
    await updateJson<WorldState>(file, (w) => { w.character!.timed_penalties = [{ stat: 'MOVE', value: 2, source: 'x/y', label: '[EXAMPLE]' }] as never; w.character!.hp!.current = 0; return w; }, {} as WorldState);
    const lowered = (await d.status()).effective_stats.MOVE;
    expect(lowered).toBeLessThan(own);
    encounterService.startVehicle(d.id, f.you, { item: d.own('Scrap Bike'), name: 'Scrap Bike', move: 33 });
    expect(await d.status()).toMatchObject({ effective_stats: { MOVE: 33 }, own_move: lowered });
  });
  it('ends when the vehicle is Destroyed or the driver goes out; a vehicle in use is not given away, after the fight it is', async () => {
    const d = await driver();
    const f = await d.fight();
    const bike = d.own('Scrap Bike');
    await f.start(f.b, bike);
    const away = () => post(`/api/inventory/${d.me}/sell`, { inventoryId: bike, route: 'discard' });
    expect(said(await away())).toEqual([400, DRIVING_ERRORS.SALE]);
    await f.at(f.b, 'condition', { unconscious: true });
    await f.at(f.b, 'condition', { unconscious: false });
    expect((await f.of(f.b)).driving).toBeUndefined();
    await f.start(f.you, bike);
    await d.hit(bike, 1000);
    expect((await f.of(f.you)).driving).toBeUndefined();
    const second = d.own('Scrap Bike');
    await f.start(f.a, second);
    expect((await post(`/api/game/encounter/${d.id}/end`, {})).status).toBe(200);
    expect((await post(`/api/inventory/${d.me}/sell`, { inventoryId: second, route: 'discard' })).status).toBeLessThan(300);
  });
  it('before Initiative: driving, but no place on top and no free first Turn', async () => {
    const d = await driver();
    const f = await d.fight(null);
    expect((await f.start(f.you, d.own('Scrap Bike'))).status).toBe(200);
    expect(await f.of(f.you)).toMatchObject({ driving: { move: 33 } });
    expect((await f.of(f.you)).on_top).toBeUndefined();
  });
  it('another character in the campaign ends it for everybody', async () => {
    const d = await driver();
    const f = await d.fight();
    await f.start(f.a, d.own('Scrap Bike'));
    const lib = (await post('/api/characters', { data: { name: '[EXAMPLE] Nix', role: 'Solo', ...legalBuild({ LUCK: 6 }), cyberware: [], gear: [], weapons: [] } })).body;
    await campaignManager.assignCharacter(d.id, lib.data, lib.id);
    expect((await f.of(f.a)).driving).toBeUndefined();
  });
  it('a new character on top keeps the place, so nobody loses a Turn', async () => {
    const d = await driver();
    const f = await d.fight();
    await f.start(f.you, d.own('Scrap Bike'));
    expect([await f.next(), await f.next(), await f.next()]).toEqual([f.b, f.you, f.you]);
    const lib = (await post('/api/characters', { data: { name: '[EXAMPLE] Nix', role: 'Solo', ...legalBuild({ LUCK: 6 }), cyberware: [], gear: [], weapons: [] } })).body;
    await campaignManager.assignCharacter(d.id, lib.data, lib.id);
    expect((await f.view()).order).toEqual([f.you, f.a, f.b]);
    expect((await f.of(f.you)).driving).toBeUndefined();
    expect([await f.next(), await f.next()]).toEqual([f.a, f.b]);
  });
  it('the wheel needs a free hand: not the one that holds somebody, with the other arm broken', async () => {
    const d = await driver();
    const f = await d.fight();
    encounterService.startGrapple(d.id, f.a, f.b);
    encounterService.setInjuries(d.id, f.a, [{ name: 'Broken Arm', side: 'left', body_part: 'body', effect: '[EXAMPLE]', death_save_penalty: 0, treated: false } as never]);
    const bike = d.own('Scrap Bike');
    expect(said(await f.start(f.a, bike))).toEqual([409, DRIVING_ERRORS.NO_HAND]);
    expect((await f.start(f.a, bike, { plugs: true })).status).toBe(200);
  });
  it('a driver is not on foot', async () => {
    const d = await driver();
    const f = await d.fight();
    await f.start(f.a, d.own('Scrap Bike'));
    expect(said(await f.at(f.a, 'moved', { distance: 5 }))).toEqual([409, DRIVING_ERRORS.ON_FOOT]);
    expect((await f.at(f.b, 'moved', { distance: 0 })).status).toBe(409); // not their Turn
    expect((await f.at(f.a, 'moved', { distance: 0 })).status).toBe(200);
  });
  it('Run is for whoever can move', async () => {
    const d = await driver();
    const f = await d.fight();
    await f.at(f.a, 'condition', { prone: true });
    expect(said(await f.at(f.a, 'run'))).toEqual([409, DRIVING_ERRORS.RUN_STUCK]);
    expect((await f.at(f.b, 'run')).status).toBe(200);
    expect((await f.at(f.b, 'run')).status).toBe(409);
  });
  it('the undo of the Turn takes the start back', async () => {
    const d = await driver();
    const f = await d.fight();
    await f.next(); await f.next();
    await f.start(f.you, d.own('Scrap Bike'));
    const v = await f.view();
    expect((await post(`/api/game/encounter/${d.id}/undo`, { expected_active_id: v.active_combatant_id, expected_version: v.turn_version })).status).toBe(200);
    expect((await f.of(f.you)).driving).toBeUndefined();
    expect((await f.of(f.you)).on_top).toBeUndefined();
  });
});
