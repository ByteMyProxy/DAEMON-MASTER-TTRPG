// #592: upgrades onto a vehicle and what the Nomad Family lends, through the routes (Core PDF p.162-166). Synthetic tables: a scooter and a
// groundcar from Moto 1, a barge from 4; Brass Horn (any, several times), Strong Frame (no bikes, once), Roof Crane (Moto 6, needs the frame).
import { describe, it, expect, beforeAll } from 'vitest';
import request from 'supertest';
import path from 'path';
import { randomUUID } from 'crypto';
import { app, db, campaignManager, gameDataService, inventoryService } from '../server.js';
import { updateJson } from '../utils/json.js';
import { getDataDir } from '../utils/dataDir.js';
import type { WorldState } from '../../shared/types/world.js';
import { writeSyntheticCore } from '../../shared/data/__fixtures__/syntheticCatalog.js';
import { legalBuild } from '../../shared/data/__fixtures__/legalCharacter.js';
import { projectInventoryForGM } from '../services/chat/inventoryProjection.js';
import { atListPrice } from '../services/inventory/__fixtures__/sale.js';
import { UPGRADE_ERRORS, needsText } from '../../shared/data/vehicleUpgrades.js';
import { CONTROL_ERRORS } from '../../shared/rules/cyberpsychosis.js';

const vehicle = (name: string, category: string, more: object = {}) => ({ name, category, cost: 500, availability: 'luxury', description: '[EXAMPLE]', sdp: 20, ...more });
const load = (more: object = {}) => {
  writeSyntheticCore(path.join(getDataDir(), 'expansions'), {
    vehicles: [vehicle('Delivery Scooter', 'Motorcycle', { family: true, on_vehicle: 'x' }), vehicle('Pedal Groundcar', 'Ground Vehicle'), vehicle('Barge', 'Boat', { per_room: true, min_rooms: 3 }), vehicle('Thing', 'Oddity')], ...more,
  } as never);
  gameDataService.reloadGameData();
};
beforeAll(() => load());

const post = (url: string, body: object = {}) => request(app).post(url).send(body);
const said = (res: { status: number; body: { error?: string } }) => [res.status, res.body.error];
const sql = () => db.getDatabase();

async function scene({ role = 'Nomad', rank = 4, library = false } = {}) {
  const lib = (await post('/api/characters', { data: { name: '[EXAMPLE] Vex', role, ...legalBuild({}), cyberware: [], gear: [], weapons: [] } })).body;
  expect(lib.id).toBeTruthy();
  const id = (await campaignManager.create({ name: '[EXAMPLE] Pack', tone: 'gritty' })).id;
  if (!library) await campaignManager.assignCharacter(id, lib.data, lib.id);
  const me: string = library ? lib.id : campaignManager.getCampaignCharacterId(id)!;
  sql().prepare("UPDATE characters SET data = json_set(json_remove(data, '$.role_ranks'), '$.role_ability_rank', ?) WHERE id = ?").run(rank, me);
  const own = (name: string, category = 'vehicles', data: object = {}, quantity = 1) => {
    const item = randomUUID();
    sql().prepare(`INSERT INTO character_inventory (id, character_id, item_key, item_name, item_category, item_data, quantity, purchase_price, acquired_at, equipped, slot)
      VALUES (?, ?, ?, ?, ?, ?, ?, 90, 'now', 0, NULL)`).run(item, me, `${category}:${name.toLowerCase()}`, name, category, JSON.stringify(data), quantity);
    return item;
  };
  const rows = () => inventoryService.getInventory(me);
  return {
    id, me, own, rows,
    part: (name: string, data: object = {}, quantity = 1) => own(name, 'gear', data, quantity),
    data: (item: string) => JSON.parse(rows().find((r) => r.id === item)!.item_data),
    fit: (ride: string, body: object) => post(`/api/inventory/${me}/vehicles/${ride}/upgrade`, body),
    draw: (name: unknown) => post(`/api/inventory/${me}/motorpool`, { vehicle: name }),
    views: () => inventoryService.getVehicles(me),
    set: (key: string, value: unknown) => sql().prepare(`UPDATE characters SET data = json_set(data, '$.${key}', json(?)) WHERE id = ?`).run(JSON.stringify(value), me),
  };
}

describe('fitting an upgrade', () => {
  it('a bought one, by anybody, for good: it is on the vehicle and cannot be used twice', async () => {
    const s = await scene({ role: 'Solo' });
    const car = s.own('Pedal Groundcar');
    const horns = s.part('Brass Horn', {}, 2);
    expect((await s.fit(car, { item_id: horns })).status).toBe(200);
    expect(s.data(horns).on_vehicle).toBe(car);
    expect(s.rows().filter((r) => r.item_name === 'Brass Horn').map((r) => r.quantity)).toEqual([1, 1]); // one unit of the stack
    expect(said(await s.fit(car, { item_id: horns }))).toEqual([409, UPGRADE_ERRORS.ON_IT]);
    const other = s.rows().find((r) => r.item_name === 'Brass Horn' && r.id !== horns)!.id;
    expect((await s.fit(car, { item_id: other })).status).toBe(200); // this one can be had several times
    expect(s.views()[0].upgrades.map((u) => u.name)).toEqual(['Brass Horn', 'Brass Horn']);
  });
  it('refuses what the vehicle cannot have, and nothing changes', async () => {
    const s = await scene({ role: 'Solo' });
    const [car, bike, thing] = [s.own('Pedal Groundcar'), s.own('Delivery Scooter'), s.own('Thing')];
    const [frame, second, crane, rope] = [s.part('Strong Frame'), s.part('Strong Frame'), s.part('Roof Crane'), s.part('Rope')];
    const before = JSON.stringify(s.rows());
    expect(said(await s.fit(bike, { item_id: frame }))).toEqual([409, UPGRADE_ERRORS.WRONG_CLASS]);
    expect(said(await s.fit(thing, { item_id: frame }))).toEqual([409, UPGRADE_ERRORS.CLASS_UNKNOWN]);
    expect(said(await s.fit(car, { item_id: crane }))).toEqual([409, needsText('Strong Frame')]);
    expect(said(await s.fit(car, { item_id: rope }))).toEqual([409, UPGRADE_ERRORS.NO_UPGRADE]);
    expect(said(await s.fit(car, { item_id: bike }))).toEqual([409, UPGRADE_ERRORS.NO_UPGRADE]);
    expect(JSON.stringify(s.rows())).toBe(before);
    expect((await s.fit(car, { item_id: frame })).status).toBe(200);
    expect(said(await s.fit(car, { item_id: second }))).toEqual([409, UPGRADE_ERRORS.REPEAT]);
    expect((await s.fit(car, { item_id: crane })).status).toBe(200); // no Moto rank is asked for a bought one
  });
  it('refuses a request that is none and rows of somebody else', async () => {
    const [s, t] = [await scene(), await scene()];
    const [car, horn] = [s.own('Pedal Groundcar'), s.part('Brass Horn')];
    for (const body of [{}, { item_id: 'x' }, { item_id: horn, family: 'Brass Horn' }, { item_id: horn, rank: 9 }, { family: '' }, { family: 7 }]) expect(said(await s.fit(car, body)), JSON.stringify(body)).toEqual([400, UPGRADE_ERRORS.INVALID]);
    expect((await s.fit(car, { item_id: t.part('Brass Horn') })).status).toBe(404);
    expect((await s.fit(t.own('Pedal Groundcar'), { item_id: horn })).status).toBe(404);
    expect((await s.fit(horn, { item_id: horn })).status).toBe(404); // no vehicle
    expect((await s.fit('x', { item_id: horn })).status).toBe(400);
  });
  it('splits one off an old row of several vehicles', async () => {
    const s = await scene();
    const cars = s.own('Pedal Groundcar', 'vehicles', {}, 3);
    expect((await s.fit(cars, { item_id: s.part('Brass Horn') })).status).toBe(200);
    expect(s.rows().filter((r) => r.item_category === 'vehicles').map((r) => [r.id === cars, r.quantity]).sort()).toEqual([[false, 2], [true, 1]]);
    expect(s.views().map((v) => v.upgrades.length).sort()).toEqual([0, 1]);
  });
  it('not in a fight, not in a run, not while the GM plays the character', async () => {
    const s = await scene();
    const [car, horn] = [s.own('Pedal Groundcar'), s.part('Brass Horn')];
    const refused = async (text?: string) => { for (const res of [await s.fit(car, { item_id: horn }), await s.draw('Delivery Scooter')]) expect(said(res)).toEqual([409, text ?? expect.any(String)]); };
    expect((await post('/api/game/encounter', { campaign_id: s.id })).status).toBe(201);
    await refused();
    expect((await post(`/api/game/encounter/${s.id}/end`)).status).toBe(200);
    const file = path.join(getDataDir(), 'campaigns', s.id, 'world-state.json');
    const run = (netrun_state: unknown) => updateJson<WorldState>(file, (w) => ({ ...w, netrun_state: netrun_state as never }), {} as WorldState, getDataDir());
    await run({ active: true, floors: [], programs: [] });
    await refused();
    await run(null);
    s.set('humanity', -1); s.set('gm_controlled', true);
    await refused(CONTROL_ERRORS.GM);
    expect(s.rows()).toHaveLength(2);
  });
  it('a character of the Library too', async () => {
    const s = await scene({ library: true });
    const car = s.own('Pedal Groundcar');
    expect([(await s.fit(car, { item_id: s.part('Brass Horn') })).status, (await s.draw('Delivery Scooter')).status]).toEqual([200, 200]);
  });
  it('an upgrade is never worn', async () => {
    const s = await scene();
    expect(said(await request(app).patch(`/api/inventory/${s.me}/items/${s.part('Brass Horn')}`).send({ equipped: true }))).toEqual([400, UPGRADE_ERRORS.EQUIP]);
  });
});

describe('the Family', () => {
  it('lends vehicles up to the Moto rank and upgrades for them, one pick each, for nothing', async () => {
    const s = await scene({ rank: 4 });
    const money = inventoryService.getBalance(s.me);
    expect((await s.draw('Barge')).status).toBe(200);
    const barge = s.rows()[0];
    expect([barge.purchase_price, JSON.parse(barge.item_data)]).toEqual([null, expect.objectContaining({ family: true, rooms: 3 })]); // the fewest rooms
    expect((await s.draw('Pedal Groundcar')).status).toBe(200);
    const car = s.rows().find((r) => r.item_name === 'Pedal Groundcar')!.id;
    expect(said(await s.fit(car, { family: 'Roof Crane' }))).toEqual([409, UPGRADE_ERRORS.RANK]);
    expect(said(await s.fit(car, { family: 'strong frame' }))).toEqual([409, UPGRADE_ERRORS.NO_UPGRADE]);
    expect((await s.fit(car, { family: 'Strong Frame' })).status).toBe(200);
    expect(said(await s.fit(car, { family: 'Strong Frame' }))).toEqual([409, UPGRADE_ERRORS.REPEAT]);
    expect(s.views().find((v) => v.inventory_id === car)).toMatchObject({ family: true, upgrades: [{ name: 'Strong Frame' }] });
    expect((await s.fit(car, { family: 'Brass Horn' })).status).toBe(200);
    for (const res of [await s.draw('Delivery Scooter'), await s.fit(car, { family: 'Brass Horn' })]) expect(said(res)).toEqual([409, UPGRADE_ERRORS.NO_PICKS]);
    expect(inventoryService.getBalance(s.me)).toBe(money);
    s.set('role_ability_rank', 6);
    expect((await s.fit(car, { family: 'Roof Crane' })).status).toBe(200);
  });
  it('only a Nomad, only what the rank reaches, only its own vehicles', async () => {
    const solo = await scene({ role: 'Solo' });
    expect(said(await solo.draw('Delivery Scooter'))).toEqual([409, UPGRADE_ERRORS.NOT_A_NOMAD]);
    const s = await scene({ rank: 3 });
    expect(said(await s.draw('Barge'))).toEqual([409, UPGRADE_ERRORS.RANK]);
    expect(said(await s.draw('Thing'))).toEqual([409, UPGRADE_ERRORS.NO_TABLE]);
    for (const name of ['', 7, null]) expect(said(await s.draw(name))).toEqual([400, UPGRADE_ERRORS.INVALID]);
    const [car, loose] = [s.own('Pedal Groundcar'), s.part('Brass Horn', { family: true })];
    for (const body of [{ family: 'Brass Horn' }, { item_id: loose }]) expect(said(await s.fit(car, body))).toEqual([409, UPGRADE_ERRORS.NOT_FAMILY]);
  });
  it('two requests at once share the last pick', async () => {
    const s = await scene({ rank: 1 });
    expect((await Promise.all([s.draw('Delivery Scooter'), s.draw('Pedal Groundcar')])).map((r) => r.status).sort()).toEqual([200, 409]);
    expect(s.rows()).toHaveLength(1);
  });
  it('nothing of it is sold, traded or thrown away', async () => {
    const s = await scene();
    await s.draw('Pedal Groundcar');
    const car = s.rows()[0].id;
    expect(said(await post(`/api/inventory/${s.me}/sell`, { inventoryId: car, route: 'discard' }))).toEqual([400, UPGRADE_ERRORS.FAMILY]);
    expect(() => inventoryService.barter(s.me, [{ inventoryId: car, quantity: 1 }], [] as never)).toThrow(UPGRADE_ERRORS.FAMILY);
    const mine = s.part('Brass Horn');
    await s.fit(car, { item_id: mine });
    expect(said(await post(`/api/inventory/${s.me}/sell`, { inventoryId: mine, route: 'discard' }))).toEqual([400, UPGRADE_ERRORS.FIXED]);
  });
  it('a vehicle that is bought is never the Family\'s, whatever its catalog row says', async () => {
    const s = await scene();
    load({ vehicles: [vehicle('Delivery Scooter', 'Motorcycle', { cost: 50, availability: 'costly', family: true, on_vehicle: 'x' })] }); // one everybody can buy
    try {
      const bought = await post(`/api/inventory/${s.me}/checkout`, { source: 'street', items: [{ itemKey: 'vehicles:delivery scooter', quantity: 1 }] });
      expect(bought.status, JSON.stringify(bought.body)).toBe(201);
    } finally { load(); }
    const data = JSON.parse(s.rows()[0].item_data);
    expect([data.family, data.on_vehicle]).toEqual([undefined, undefined]);
  });
});

describe('what goes along', () => {
  it('a vehicle is sold with its upgrades, at the price of all', async () => {
    const s = await scene();
    const car = s.own('Pedal Groundcar');
    for (const name of ['Brass Horn', 'Strong Frame']) await s.fit(car, { item_id: s.part(name) });
    const loose = s.part('Brass Horn');
    expect(inventoryService.worthOf(s.me, car)).toMatchObject({ name: 'Pedal Groundcar with 2 upgrades', price: 2500 });
    const before = inventoryService.getBalance(s.me);
    inventoryService.sellItem(s.me, car, atListPrice);
    expect(inventoryService.getBalance(s.me) - before).toBe(2500);
    expect(s.rows().map((r) => r.id)).toEqual([loose]);
  });
  it('the links survive a copy of the inventory and a snapshot', async () => {
    const [s, t] = [await scene(), await scene()];
    const car = s.own('Pedal Groundcar');
    const horn = s.part('Brass Horn');
    const stray = s.part('Strong Frame', { on_vehicle: 'nobody' });
    await s.fit(car, { item_id: horn });
    inventoryService.cloneInventory(s.me, t.me);
    const copy = (name: string) => t.rows().find((r) => r.item_name === name)!;
    expect(JSON.parse(copy('Brass Horn').item_data).on_vehicle).toBe(copy('Pedal Groundcar').id);
    expect(copy('Pedal Groundcar').id).not.toBe(car);
    expect(JSON.parse(copy('Strong Frame').item_data)).not.toHaveProperty('on_vehicle');
    const session = (await post('/api/sessions/start', { campaign_id: s.id })).body.id as string;
    const snap = await post('/api/sessions/snapshots', { campaign_id: s.id, session_id: session, name: 'x' });
    expect(snap.status).toBe(201);
    sql().prepare('DELETE FROM character_inventory WHERE id IN (?, ?)').run(horn, stray);
    expect((await post(`/api/sessions/snapshots/${s.id}/${snap.body.id}/restore`)).status).toBe(200);
    expect(s.data(horn).on_vehicle).toBe(car);
  });
  it('the GM reads what is on it and whose it is', async () => {
    const s = await scene();
    await s.draw('Pedal Groundcar');
    const car = s.rows()[0].id;
    for (const _ of [1, 2]) await s.fit(car, { family: 'Brass Horn' });
    const told = projectInventoryForGM(s.rows(), () => undefined as never) as unknown as Record<string, unknown>[];
    expect(told.find((r) => r.item_name === 'Pedal Groundcar' || r.name === 'Pedal Groundcar')).toMatchObject({ upgrades: ['Brass Horn (2)'], family_owned: true });
    expect(told.filter((r) => r.held_in === 'Pedal Groundcar')).toHaveLength(2);
  });
  it('without the book the upgrade stays where it is, and nothing new goes on', async () => {
    const s = await scene();
    const car = s.own('Pedal Groundcar');
    await s.fit(car, { item_id: s.part('Brass Horn') });
    const spare = s.part('Brass Horn');
    load({ economy: [{ name: '[EXAMPLE] Rickshaw', kind: 'service', cost: 25 }] });
    try {
      expect(s.views()[0].upgrades).toHaveLength(1);
      expect(said(await s.fit(car, { item_id: spare }))).toEqual([409, UPGRADE_ERRORS.NO_UPGRADE]);
      expect(said(await s.draw('Pedal Groundcar'))).toEqual([409, UPGRADE_ERRORS.NO_TABLE]);
    } finally { load(); }
  });
});
