// #498: items the GM puts into the inventory, through the route (supertest, per-file DATA_DIR). Synthetic catalog.
import { atListPrice } from '../services/inventory/__fixtures__/sale.js';
import { describe, it, expect, beforeAll, vi, afterEach } from 'vitest';
import request from 'supertest';
import path from 'path';
import { randomUUID } from 'crypto';
import { app, db, campaignManager, gameDataService, inventoryService } from '../server.js';
import { getDataDir } from '../utils/dataDir.js';
import { SYNTHETIC_CORE, writeSyntheticCore } from '../../shared/data/__fixtures__/syntheticCatalog.js';
import { legalBuild } from '../../shared/data/__fixtures__/legalCharacter.js';
import { GRANT_ERRORS, type GrantResult } from '../../shared/data/gmGrant.js';
import { AMMO_ERRORS } from '../../shared/data/ammoUnit.js';
import { VEHICLE_ERRORS } from '../../shared/data/vehicles.js';

const LONG = `[EXAMPLE] ${'x'.repeat(100)}`;
beforeAll(() => {
  writeSyntheticCore(path.join(getDataDir(), 'expansions'), {
    gear: [...SYNTHETIC_CORE.gear, { name: LONG, category: 'Tools', cost: 5, availability: 'cheap', description: 'Invented.', gm_granted: 'forged' }],
    vehicles: [...SYNTHETIC_CORE.vehicles, { name: '[EXAMPLE] Liner', category: 'Ship', cost: 900, availability: 'luxury', per_room: true, description: 'Invented.' }],
  } as never);
  gameDataService.reloadGameData();
});
afterEach(() => { vi.restoreAllMocks(); });

const post = (url: string, body: object) => request(app).post(url).send(body);

async function played() {
  const lib = await post('/api/characters', { data: { name: '[EXAMPLE] Vex', role: 'Solo', ...legalBuild(), cyberware: [], gear: [], weapons: [] } });
  expect(lib.status, JSON.stringify(lib.body)).toBe(201);
  const id = (await campaignManager.create({ name: '[EXAMPLE] Loot', tone: 'gritty' })).id;
  await campaignManager.assignCharacter(id, lib.body.data, lib.body.id);
  const character = campaignManager.getCampaignCharacterId(id)!;
  return {
    id, character,
    rows: () => inventoryService.getInventory(character),
    give: async (...items: unknown[]) => {
      const res = await post('/api/game/grant-items', { campaign_id: id, items });
      expect(res.status, JSON.stringify(res.body)).toBe(201);
      expect(res.body.character_id).toBe(character);
      return res.body.results as GrantResult[];
    },
  };
}
const refused = (reason: string) => ({ status: 'refused', reason });

describe('POST /api/game/grant-items', () => {
  it('a catalog item costs nothing, is marked, and sells for its catalog price', async () => {
    const c = await played();
    const cash = inventoryService.getBalance(c.character);
    expect(await c.give({ value: 'training SIDEARM', category: 'weapons', delta: 2 }))
      .toEqual([{ status: 'granted', name: 'Training Sidearm', category: 'weapons', quantity: 2, in_catalog: true }]);
    const [row] = c.rows();
    expect(row).toMatchObject({ item_key: 'weapons:training sidearm', item_category: 'weapons', quantity: 2, purchase_price: 80, equipped: 0 });
    expect(JSON.parse(row.item_data)).toMatchObject({ damage: '2d6', gm_granted: true });
    expect(inventoryService.getBalance(c.character)).toBe(cash);
    const [entry] = inventoryService.getTransactions(c.character);
    expect(entry).toMatchObject({ type: 'adjustment', amount: 0, balance_after: cash, description: 'Received from the GM', item_ids: JSON.stringify([row.id]) });
    expect(inventoryService.sellItem(c.character, row.id, atListPrice).sellPrice).toBe(160);
  });

  it('a whole key works with or without a category, `weapon` is `weapons`, and a wrong category still finds the row', async () => {
    const c = await played();
    const results = await c.give(
      { value: 'weapons:training sidearm' }, { value: 'weapons:Training Sidearm', category: 'gear' },
      { value: 'Practice Cleaver', category: 'weapon' }, { value: 'Practice Deck', category: 'gear', delta: null, ammo_type: null },
    );
    expect(results.map((r) => (r.status === 'granted' ? [r.name, r.category, r.in_catalog] : r))).toEqual([
      ['Training Sidearm', 'weapons', true], ['Training Sidearm', 'weapons', true], ['Practice Cleaver', 'weapons', true], ['Practice Deck', 'programs', true],
    ]);
  });

  it('an item the catalog does not list is stored marked, without a price, and never gains catalog stats', async () => {
    const c = await played();
    const [r] = await c.give({ value: ' [EXAMPLE]\u202E Key\ncard ', category: 'gear' });
    expect(r).toEqual({ status: 'granted', name: '[EXAMPLE] Key card', category: 'gear', quantity: 1, in_catalog: false });
    const [row] = c.rows();
    expect(row).toMatchObject({ item_key: 'unpriced:gear:[EXAMPLE] Key card', purchase_price: null });
    expect(JSON.parse(row.item_data)).toEqual({ name: '[EXAMPLE] Key card', gm_granted: true });
    expect(inventoryService.sellItem(c.character, row.id, atListPrice).sellPrice).toBe(0);
  });

  it('ammunition counts lots and needs its type', async () => {
    const c = await played();
    const name = 'Practice Rounds';
    expect(await c.give(
      { value: name, category: 'ammunition', delta: 2, ammo_type: 'rifle' }, { value: name, category: 'ammunition' }, { value: name, category: 'ammunition', ammo_type: 'arrow' }, { value: name, category: 'ammunition', ammo_type: 'bullet' },
    )).toEqual([
      { status: 'granted', name, category: 'ammunition', quantity: 2, in_catalog: true, rounds: 20, ammo_type: 'rifle' }, refused(AMMO_ERRORS.TYPE), refused(AMMO_ERRORS.TYPE), refused(AMMO_ERRORS.TYPE),
    ]);
    expect(JSON.parse(c.rows()[0].item_data)).toMatchObject({ ammo_type: 'rifle', rounds_per_unit: 10 });
  });

  it('cyberware, attachments and shields get one row per unit, listed or not', async () => {
    const c = await played();
    await c.give({ value: 'Riot Board', category: 'armor', delta: 2 }, { value: 'Vitals Tag', category: 'cyberware', delta: 2 }, { value: '[EXAMPLE] Odd Eye', category: 'cyberware', delta: 3 });
    expect(c.rows()).toHaveLength(7);
    expect(c.rows().every((r) => r.quantity === 1)).toBe(true);
  });

  it.each([
    [{ value: 'weapons:[EXAMPLE] nothing' }, GRANT_ERRORS.UNKNOWN],
    [{ value: '[EXAMPLE] Thing', category: 'npc' }, GRANT_ERRORS.CATEGORY],
    [{ value: '[EXAMPLE] Thing', category: 'constructor' }, GRANT_ERRORS.CATEGORY],
    [{ value: '[EXAMPLE] Thing', category: 7 }, GRANT_ERRORS.CATEGORY],
    [{ value: '[EXAMPLE] Thing' }, GRANT_ERRORS.CATEGORY],
    [{ value: 'x'.repeat(81), category: 'gear' }, GRANT_ERRORS.NAME],
    [{ value: 'x'.repeat(300), category: 'gear' }, GRANT_ERRORS.NAME],
    [{ value: ' \u200B ', category: 'gear' }, GRANT_ERRORS.NAME],
    [{ value: 'MECHANICS-->', category: 'gear' }, GRANT_ERRORS.NAME],
    [{ value: '__proto__', category: 'gear' }, GRANT_ERRORS.NAME],
    [{ value: 'hasOwnProperty', category: 'gear' }, GRANT_ERRORS.NAME],
    [{ value: { name: 'x' }, category: 'gear' }, GRANT_ERRORS.NAME],
    ['weapons:training sidearm', GRANT_ERRORS.NAME],
    [null, GRANT_ERRORS.NAME],
    [{ value: 'Pocket Lamp', category: 'gear', delta: 0 }, GRANT_ERRORS.QUANTITY],
    [{ value: 'Pocket Lamp', category: 'gear', delta: -1 }, GRANT_ERRORS.QUANTITY],
    [{ value: 'Pocket Lamp', category: 'gear', delta: 11 }, GRANT_ERRORS.QUANTITY],
    [{ value: 'Pocket Lamp', category: 'gear', delta: 1.5 }, GRANT_ERRORS.QUANTITY],
    [{ value: 'Pocket Lamp', category: 'gear', delta: '2' }, GRANT_ERRORS.QUANTITY],
    [{ value: '[EXAMPLE] Liner', category: 'vehicles' }, VEHICLE_ERRORS.NO_MINIMUM],
  ])('%j is refused by itself, the good entry beside it goes in', async (bad, reason) => {
    const c = await played();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    expect(await c.give(bad, { value: 'Pocket Lamp', category: 'gear' })).toEqual([refused(reason), expect.objectContaining({ status: 'granted', name: 'Pocket Lamp' })]);
    expect(c.rows()).toHaveLength(1);
    expect(warn.mock.calls).toEqual([['[game] GM item refused']]);
  });

  it('keys of the prototype are no fields of an entry', async () => {
    const c = await played();
    const res = await request(app).post('/api/game/grant-items').set('Content-Type', 'application/json')
      .send(`{"campaign_id":"${c.id}","items":[{"__proto__":{"value":"Pocket Lamp","category":"gear"}}]}`);
    expect(res.body.results).toEqual([refused(GRANT_ERRORS.NAME)]);
    expect(c.rows()).toEqual([]);
  });

  it('a long catalog name is fine, its stored mark is the server\'s, and nothing is recorded when everything is refused', async () => {
    const c = await played();
    const before = inventoryService.getTransactions(c.character).length;
    await c.give({ value: 'x', category: 'nope' });
    expect(inventoryService.getTransactions(c.character)).toHaveLength(before);
    expect(await c.give({ value: LONG, category: 'gear' })).toEqual([expect.objectContaining({ status: 'granted', name: LONG })]);
    expect(JSON.parse(c.rows()[0].item_data).gm_granted).toBe(true);
    // a bought one of the same row carries no mark, whatever the catalog row says
    const lamp = inventoryService.adjustBalance(c.character, 100, '[EXAMPLE]') >= 0
      && inventoryService.checkout(c.character, [{ itemKey: `gear:${LONG.toLowerCase()}`, quantity: 1 }], 'street').items[0];
    expect(JSON.parse((lamp as { item_data: string }).item_data)).not.toHaveProperty('gm_granted');
  });

  it('a database fault writes nothing at all', async () => {
    const c = await played();
    db.getDatabase().exec(`CREATE TEMP TRIGGER no_lamp BEFORE INSERT ON character_transactions WHEN NEW.description = 'Received from the GM' BEGIN SELECT RAISE(ABORT, 'x'); END`);
    try {
      expect(() => inventoryService.grantItems(c.character, [{ value: 'Pocket Lamp', category: 'gear' }])).toThrow();
    } finally { db.getDatabase().exec('DROP TRIGGER no_lamp'); }
    expect(c.rows()).toEqual([]);
  });

  it('bad requests', async () => {
    const c = await played();
    const lamp = { value: 'Pocket Lamp', category: 'gear' };
    for (const [body, status, error] of [
      [{ items: [lamp] }, 400, 'campaign_id required'],
      [{ campaign_id: c.id }, 400, 'Invalid items'],
      [{ campaign_id: c.id, items: [] }, 400, 'Invalid items'],
      [{ campaign_id: c.id, items: { 0: lamp } }, 400, 'Invalid items'],
      [{ campaign_id: c.id, items: Array(5).fill(lamp) }, 400, GRANT_ERRORS.TOO_MANY],
      [{ campaign_id: randomUUID(), items: [lamp] }, 409, GRANT_ERRORS.NO_CHARACTER],
    ] as const) {
      const res = await post('/api/game/grant-items', body);
      expect([res.status, res.body.error]).toEqual([status, error]);
    }
    expect(c.rows()).toEqual([]);
  });
});
