// #587: buying, getting and giving away vehicles, through the routes. Invented [EXAMPLE] rows.
import { describe, it, expect, beforeAll } from 'vitest';
import request from 'supertest';
import path from 'path';
import { app, db, gameDataService, campaignManager, inventoryService } from '../server.js';
import { getDataDir } from '../utils/dataDir.js';
import { SYNTHETIC_CORE, writeSyntheticCore } from '../../shared/data/__fixtures__/syntheticCatalog.js';
import { legalBuild } from '../../shared/data/__fixtures__/legalCharacter.js';
import { VEHICLE_ERRORS } from '../../shared/data/vehicles.js';
import { WEAPON_QUALITY_ERRORS } from '../../shared/data/weaponQuality.js';
import { MARKET_ERRORS } from '../../shared/rules/market.js';
import { atListPrice } from '../services/inventory/__fixtures__/sale.js';

const row = (name: string, more: object) => ({ name, category: 'Ship', cost: 30, availability: 'everyday', description: '[EXAMPLE]', ...more });
beforeAll(() => {
  writeSyntheticCore(path.join(getDataDir(), 'expansions'), { vehicles: [
    row('Scrap Bike', { cost: 90, sdp: 12 }),
    row('Raft House', { per_room: true, min_rooms: 2, seats: 3 }),
    row('Forged House', { per_room: true, min_rooms: 2, rooms: 50 }),
    row('Old House', { per_room: true }),
  ], gear: SYNTHETIC_CORE.gear } as never);
  gameDataService.reloadGameData();
});

async function buyer(cash = 2000) {
  const lib = (await request(app).post('/api/characters').send({ data: { name: '[EXAMPLE] Vex', role: 'Solo', ...legalBuild(), cyberware: [], gear: [], weapons: [] } })).body as { id: string; data: never };
  const campaign = (await campaignManager.create({ name: '[EXAMPLE] Garage', tone: 'gritty' })).id;
  await campaignManager.assignCharacter(campaign, lib.data, lib.id);
  const id = campaignManager.getCampaignCharacterId(campaign)!;
  inventoryService.adjustBalance(id, cash - inventoryService.getBalance(id), '[EXAMPLE]');
  return {
    id, campaign, rows: () => inventoryService.getInventory(id), cash: () => inventoryService.getBalance(id),
    buy: (item: object) => request(app).post(`/api/inventory/${id}/checkout`).send({ source: 'street', items: [{ quantity: 1, ...item }] }),
    give: async (value: string) => (await request(app).post('/api/game/grant-items').send({ campaign_id: campaign, items: [{ value, category: 'vehicles' }] })).body.results[0],
  };
}

describe('checkout of vehicles', () => {
  it('two bikes are two rows, each with a state of its own', async () => {
    const b = await buyer();
    expect((await b.buy({ itemKey: 'vehicles:scrap bike', quantity: 2 })).status).toBe(201);
    expect(b.rows().map((r) => [r.item_category, r.quantity, r.purchase_price])).toEqual([['vehicles', 1, 90], ['vehicles', 1, 90]]);
    expect(b.cash()).toBe(1820);
  });
  it('a craft costs all its rooms, and sells for them', async () => {
    const b = await buyer();
    const res = await b.buy({ itemKey: 'vehicles:raft house', rooms: 3 });
    expect([res.status, b.cash()]).toEqual([201, 1910]);
    const [own] = b.rows();
    expect(JSON.parse(own.item_data)).toMatchObject({ per_room: true, rooms: 3, seats: 3, cost: 90 });
    expect(inventoryService.worthOf(b.id, own.id)).toMatchObject({ name: 'Raft House (3 rooms)', price: 90 });
    expect(inventoryService.sellItem(b.id, own.id, atListPrice).newBalance).toBe(2000);
  });
  it.each([
    [{ itemKey: 'vehicles:raft house' }, VEHICLE_ERRORS.PER_ROOM],
    [{ itemKey: 'vehicles:raft house', rooms: 1 }, VEHICLE_ERRORS.ROOMS],
    [{ itemKey: 'vehicles:old house', rooms: 2 }, VEHICLE_ERRORS.NO_MINIMUM],
    [{ itemKey: 'vehicles:scrap bike', rooms: 2 }, VEHICLE_ERRORS.NOT_BY_ROOM],
    [{ itemKey: 'weapons:training sidearm', rooms: 2, quality: 'poor' }, VEHICLE_ERRORS.NOT_BY_ROOM],
    [{ itemKey: 'vehicles:raft house', rooms: 2, quality: 'poor' }, WEAPON_QUALITY_ERRORS.NOT_OFFERED],
  ] as [object, string][])('%j is refused and costs nothing', async (item, error) => {
    const b = await buyer();
    const res = await b.buy(item);
    expect([res.status, res.body.error]).toEqual([400, error]);
    expect([b.cash(), b.rows()]).toEqual([2000, []]);
  });
  it('the limit of the street counts the whole price', async () => {
    const b = await buyer();
    expect((await b.buy({ itemKey: 'vehicles:raft house', rooms: 16 })).status).toBe(201); // 480eb
    const res = await b.buy({ itemKey: 'vehicles:raft house', rooms: 17 }); // 510eb
    expect([res.status, res.body.error]).toEqual([400, MARKET_ERRORS.STREET]);
  });
  it.each([[0], [51], [2.5], ['2']])('rooms %j is no request', async (rooms) => {
    const b = await buyer();
    expect((await b.buy({ itemKey: 'vehicles:raft house', rooms })).status).toBe(400);
    expect(b.rows()).toEqual([]);
  });
  it('a catalog row cannot say how many rooms somebody bought', async () => {
    const b = await buyer();
    expect((await b.buy({ itemKey: 'vehicles:forged house' })).body.error).toBe(VEHICLE_ERRORS.PER_ROOM);
    expect((await b.buy({ itemKey: 'vehicles:forged house', rooms: 2 })).status).toBe(201);
    const [own] = b.rows();
    expect([JSON.parse(own.item_data).rooms, inventoryService.worthOf(b.id, own.id).price]).toEqual([2, 60]);
  });
});

describe('a craft in the inventory', () => {
  it('from the GM has the fewest rooms there are', async () => {
    const b = await buyer();
    expect(await b.give('Forged House')).toMatchObject({ status: 'granted', name: 'Forged House (2 rooms)' });
    expect(JSON.parse(b.rows()[0].item_data)).toMatchObject({ rooms: 2, gm_granted: true });
    expect(await b.give('Old House')).toEqual({ status: 'refused', reason: VEHICLE_ERRORS.NO_MINIMUM });
  });
  it('with unknown rooms has no price: somebody has to say what it is worth', async () => {
    const b = await buyer();
    await b.buy({ itemKey: 'vehicles:raft house', rooms: 2 });
    const [own] = b.rows();
    db.getDatabase().prepare('UPDATE character_inventory SET item_data = ? WHERE id = ?').run(JSON.stringify({ per_room: true, cost: 30 }), own.id);
    expect(inventoryService.worthOf(b.id, own.id).price).toBeNull();
  });
  it('counts with all its rooms when it is given in a trade, and is not worn', async () => {
    const b = await buyer();
    await b.buy({ itemKey: 'vehicles:raft house', rooms: 3 });
    const [own] = b.rows();
    const res = await request(app).patch(`/api/inventory/${b.id}/items/${own.id}`).send({ equipped: true });
    expect([res.status, res.body.error]).toEqual([400, VEHICLE_ERRORS.EQUIP]);
    expect(inventoryService.barter(b.id, [{ inventoryId: own.id, quantity: 1 }], []).gave).toMatchObject([{ name: 'Raft House (3 rooms)', price: 90 }]);
    expect(b.rows()).toEqual([]);
  });
  it('is never asked for in a trade', () => {
    expect([inventoryService.goodsOf('vehicles:raft house'), inventoryService.goodsOf('vehicles:forged house')]).toEqual([[], []]);
  });
});
