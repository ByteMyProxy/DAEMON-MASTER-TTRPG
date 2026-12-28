import { SALE_ERRORS } from '../../shared/rules/selling.js';
import { describe, it, expect, beforeAll } from 'vitest';
import request from 'supertest';
import path from 'path';
import { app, gameDataService } from '../server.js';
import { getDataDir } from '../utils/dataDir.js';
import {
  SYN_AMMO, SYN_AMMO_OVERRIDE, SYN_ATTACHMENT, SYN_WEAPON_MELEE_LIGHT, SYN_WEAPON_MELEE_MEDIUM, synKey, writeSyntheticCore,
} from '../../shared/data/__fixtures__/syntheticCatalog.js';
import { validateCheckout, validateWishlist } from '../../shared/schemas/inventory.js';
import { legalBuild } from '../../shared/data/__fixtures__/legalCharacter.js';

process.env.NODE_ENV = 'test';

const INVALID_UUID = 'not-a-uuid';
const NONEXISTENT_UUID = '00000000-0000-4000-8000-000000000000';

// Minimal valid character payload
const validCharacter = {
  name: 'Market Test',
  role: 'Solo',
  ...legalBuild({ BODY: 5, EMP: 5 }),
  cyberware: [], gear: [], weapons: [],
};

// Item of the synthetic Core catalog (#255). Pattern requires lowercase: '^[a-z]+:[a-z0-9 _-]+$'. Lookup is
// case-insensitive.
const KNOWN_ITEM = SYN_WEAPON_MELEE_LIGHT;
const KNOWN_ITEM_KEY = synKey('weapons', KNOWN_ITEM);

// File scope, so it runs before every describe-level hook: the app singleton reads this file's DATA_DIR.
beforeAll(() => {
  writeSyntheticCore(path.join(getDataDir(), 'expansions'), { ammunition: SYN_AMMO_OVERRIDE });
  gameDataService.reloadGameData();
});

describe('Inventory API', () => {
  let characterId: string;

  // Create a fresh character (which also seeds balance via seedFromCreation)
  beforeAll(async () => {
    const res = await request(app)
      .post('/api/characters')
      .send({ data: validCharacter });
    expect(res.status).toBe(201);
    characterId = res.body.id;
  });

  // ── UUID validation (applies to all endpoints) ──────────────────────────────

  it('GET /balance - rejects invalid UUID', async () => {
    const res = await request(app).get(`/api/inventory/${INVALID_UUID}/balance`);
    expect(res.status).toBe(400);
  });

  it('GET /balance - returns 0 balance for unknown character', async () => {
    const res = await request(app).get(`/api/inventory/${NONEXISTENT_UUID}/balance`);
    expect(res.status).toBe(200);
    expect(res.body.balance).toBe(0);
  });

  // ── Balance ────────────────────────────────────────────────────────────────

  it('GET /balance - returns seeded starting balance', async () => {
    const res = await request(app).get(`/api/inventory/${characterId}/balance`);
    expect(res.status).toBe(200);
    // seedFromCreation defaults to 2550eb (EQUIPMENT_BUDGET)
    expect(typeof res.body.balance).toBe('number');
    expect(res.body.balance).toBeGreaterThanOrEqual(0);
  });

  it('PATCH /balance - rejects invalid UUID', async () => {
    const res = await request(app)
      .patch(`/api/inventory/${INVALID_UUID}/balance`)
      .send({ amount: 100, description: 'Test' });
    expect(res.status).toBe(400);
  });

  it('PATCH /balance - rejects missing required fields', async () => {
    const res = await request(app)
      .patch(`/api/inventory/${characterId}/balance`)
      .send({ amount: 100 }); // missing description
    expect(res.status).toBe(400);
  });

  it('PATCH /balance - rejects non-numeric amount', async () => {
    const res = await request(app)
      .patch(`/api/inventory/${characterId}/balance`)
      .send({ amount: 'lots', description: 'Bad' });
    expect(res.status).toBe(400);
  });

  it('PATCH /balance - adjusts balance and returns new value', async () => {
    // Add funds
    const addRes = await request(app)
      .patch(`/api/inventory/${characterId}/balance`)
      .send({ amount: 500, description: 'Test grant' });
    expect(addRes.status).toBe(200);
    const newBalance = addRes.body.balance;
    expect(typeof newBalance).toBe('number');

    // Verify with GET
    const getRes = await request(app).get(`/api/inventory/${characterId}/balance`);
    expect(getRes.body.balance).toBe(newBalance);
  });

  it('PATCH /balance - rejects spend that would go negative', async () => {
    const res = await request(app)
      .patch(`/api/inventory/${characterId}/balance`)
      .send({ amount: -9_999_999, description: 'Overspend' });
    expect(res.status).toBe(400);
  });

  // ── Inventory items ────────────────────────────────────────────────────────

  it('GET /items - rejects invalid UUID', async () => {
    const res = await request(app).get(`/api/inventory/${INVALID_UUID}/items`);
    expect(res.status).toBe(400);
  });

  it('GET /items - returns empty items array initially', async () => {
    // Fresh character created via beforeAll — may have seeded items from wizard
    const res = await request(app).get(`/api/inventory/${characterId}/items`);
    expect(res.status).toBe(200);
    expect(Array.isArray(res.body.items)).toBe(true);
  });

  // ── Checkout ───────────────────────────────────────────────────────────────

  it('POST /checkout - rejects invalid UUID', async () => {
    const res = await request(app)
      .post(`/api/inventory/${INVALID_UUID}/checkout`)
      .send({ items: [{ itemKey: KNOWN_ITEM_KEY, quantity: 1 }], source: 'street' });
    expect(res.status).toBe(400);
  });

  it('POST /checkout - rejects missing items array', async () => {
    const res = await request(app)
      .post(`/api/inventory/${characterId}/checkout`)
      .send({ source: 'street' });
    expect(res.status).toBe(400);
  });

  it('POST /checkout - rejects invalid source enum', async () => {
    const res = await request(app)
      .post(`/api/inventory/${characterId}/checkout`)
      .send({ items: [{ itemKey: KNOWN_ITEM_KEY, quantity: 1 }], source: 'black_market' });
    expect(res.status).toBe(400);
  });

  it('POST /checkout - rejects empty items array', async () => {
    const res = await request(app)
      .post(`/api/inventory/${characterId}/checkout`)
      .send({ items: [], source: 'street' });
    expect(res.status).toBe(400);
  });

  it('POST /checkout - purchases item and deducts balance', async () => {
    // First ensure character has enough balance
    await request(app)
      .patch(`/api/inventory/${characterId}/balance`)
      .send({ amount: 5000, description: 'Checkout test seed' });

    const balanceBefore = (await request(app).get(`/api/inventory/${characterId}/balance`)).body.balance;

    const res = await request(app)
      .post(`/api/inventory/${characterId}/checkout`)
      .send({ items: [{ itemKey: KNOWN_ITEM_KEY, quantity: 1 }], source: 'street' });
    expect(res.status).toBe(201);
    expect(res.body.items).toHaveLength(1);
    expect(res.body.items[0].item_name).toBe(KNOWN_ITEM.name);
    // Server-derived price
    expect(res.body.items[0].purchase_price).toBe(KNOWN_ITEM.cost);
    expect(res.body.newBalance).toBe(balanceBefore - KNOWN_ITEM.cost);
  });

  it('POST /checkout - rejects unknown item key', async () => {
    const res = await request(app)
      .post(`/api/inventory/${characterId}/checkout`)
      .send({ items: [{ itemKey: 'weapons:does_not_exist_xyz', quantity: 1 }], source: 'street' });
    expect(res.status).toBe(400);
  });

  // ── Sell ───────────────────────────────────────────────────────────────────

  it('POST /sell - rejects invalid UUID', async () => {
    const res = await request(app)
      .post(`/api/inventory/${INVALID_UUID}/sell`)
      .send({ inventoryId: NONEXISTENT_UUID });
    expect(res.status).toBe(400);
  });

  it('POST /sell - rejects invalid inventoryId format', async () => {
    const res = await request(app)
      .post(`/api/inventory/${characterId}/sell`)
      .send({ inventoryId: 'not-a-uuid' });
    expect(res.status).toBe(400);
  });

  it('POST /sell - without a Fixer an item can only be thrown away (#621)', async () => {
    await request(app).patch(`/api/inventory/${characterId}/balance`).send({ amount: 1000, description: 'Sell test seed' });
    const bought = await request(app).post(`/api/inventory/${characterId}/checkout`)
      .send({ items: [{ itemKey: KNOWN_ITEM_KEY, quantity: 1 }], source: 'street' });
    expect(bought.status).toBe(201);
    const inventoryId = bought.body.items[0].id;
    const sell = (body: object) => request(app).post(`/api/inventory/${characterId}/sell`).send({ inventoryId, ...body });
    expect((await sell({})).body.error).toBe(SALE_ERRORS.INVALID); // no plain sale at the full price any more
    const direct = await sell({ route: 'direct', npc_id: NONEXISTENT_UUID, cut: 10 });
    expect([direct.status, direct.body.error]).toEqual([400, SALE_ERRORS.NO_CAMPAIGN]);
    const gone = await sell({ route: 'discard' });
    expect([gone.status, gone.body]).toEqual([200, expect.objectContaining({ eb: 0, newBalance: bought.body.newBalance })]);
  });

  it('POST /sell - returns 404 for non-existent inventory item', async () => {
    const res = await request(app)
      .post(`/api/inventory/${characterId}/sell`)
      .send({ inventoryId: NONEXISTENT_UUID, route: 'discard' });
    expect(res.status).toBe(404);
  });

  // ── Transactions ───────────────────────────────────────────────────────────

  it('GET /transactions - rejects invalid UUID', async () => {
    const res = await request(app).get(`/api/inventory/${INVALID_UUID}/transactions`);
    expect(res.status).toBe(400);
  });

  it('GET /transactions - returns transaction history', async () => {
    const res = await request(app).get(`/api/inventory/${characterId}/transactions`);
    expect(res.status).toBe(200);
    expect(Array.isArray(res.body.transactions)).toBe(true);
    expect(res.body.transactions.length).toBeGreaterThan(0);
  });

  // ── Wishlist ───────────────────────────────────────────────────────────────

  it('GET /wishlist - rejects invalid UUID', async () => {
    const res = await request(app).get(`/api/inventory/${INVALID_UUID}/wishlist`);
    expect(res.status).toBe(400);
  });

  it('GET /wishlist - returns empty wishlist for new character', async () => {
    // Create a brand-new character for isolation
    const charRes = await request(app)
      .post('/api/characters')
      .send({ data: { ...validCharacter, name: 'Wishlist Test' } });
    const wlCharId = charRes.body.id;

    const res = await request(app).get(`/api/inventory/${wlCharId}/wishlist`);
    expect(res.status).toBe(200);
    expect(res.body.wishlist).toHaveLength(0);
  });

  it('POST /wishlist - rejects invalid UUID', async () => {
    const res = await request(app)
      .post(`/api/inventory/${INVALID_UUID}/wishlist`)
      .send({ itemKey: KNOWN_ITEM_KEY });
    expect(res.status).toBe(400);
  });

  it('POST /wishlist - rejects missing itemKey', async () => {
    const res = await request(app)
      .post(`/api/inventory/${characterId}/wishlist`)
      .send({});
    expect(res.status).toBe(400);
  });

  it('POST /wishlist - adds item and GET returns it', async () => {
    const addRes = await request(app)
      .post(`/api/inventory/${characterId}/wishlist`)
      .send({ itemKey: KNOWN_ITEM_KEY });
    expect(addRes.status).toBe(201);
    expect(addRes.body.item_name).toBe(KNOWN_ITEM.name);
    // item_key stored as supplied (lowercase), item_name comes from catalog
    expect(addRes.body.item_key).toBe(KNOWN_ITEM_KEY);

    const getRes = await request(app).get(`/api/inventory/${characterId}/wishlist`);
    expect(getRes.status).toBe(200);
    const wishlist = getRes.body.wishlist as Array<{ item_key: string }>;
    expect(wishlist.some(w => w.item_key === KNOWN_ITEM_KEY)).toBe(true);
  });

  it('DELETE /wishlist/:id - rejects invalid wishlist item UUID', async () => {
    const res = await request(app)
      .delete(`/api/inventory/${characterId}/wishlist/${INVALID_UUID}`);
    expect(res.status).toBe(400);
  });

  it('DELETE /wishlist/:id - removes wishlist item', async () => {
    // Add first
    const addRes = await request(app)
      .post(`/api/inventory/${characterId}/wishlist`)
      .send({ itemKey: synKey('weapons', SYN_WEAPON_MELEE_MEDIUM) });
    expect(addRes.status).toBe(201);
    const wishlistItemId = addRes.body.id;

    const deleteRes = await request(app)
      .delete(`/api/inventory/${characterId}/wishlist/${wishlistItemId}`);
    expect(deleteRes.status).toBe(204);
  });

  it('DELETE /wishlist/:id - returns 404 for non-existent item', async () => {
    const res = await request(app)
      .delete(`/api/inventory/${characterId}/wishlist/${NONEXISTENT_UUID}`);
    expect(res.status).toBe(404);
  });
});

// ── Catalog endpoint ──────────────────────────────────────────────────────────

describe('Catalog API', () => {
  it('GET /api/catalog - returns merged catalog with all categories', async () => {
    const res = await request(app).get('/api/catalog');
    expect(res.status).toBe(200);
    expect(typeof res.body.catalogVersion).toBe('string');
    expect(Array.isArray(res.body.categories.weapons)).toBe(true);
    expect(Array.isArray(res.body.categories.armor)).toBe(true);
    expect(Array.isArray(res.body.categories.cyberware)).toBe(true);
    expect(Array.isArray(res.body.categories.gear)).toBe(true);
    expect(Array.isArray(res.body.categories.fashion)).toBe(true);
    expect(Array.isArray(res.body.categories.programs)).toBe(true);
    expect(Array.isArray(res.body.categories.vehicles)).toBe(true);
    expect(res.body.categories.weapons.length).toBeGreaterThan(0);
  });
});

// ── #258 template item keys; #353 removed the runtime template fill (catalog is empty until import) ──
// The example template "[EXAMPLE] Sample Jacket" is never loaded, so its key resolves to no catalog item.
describe('template items are not purchasable (#353)', () => {
  const TEMPLATE_KEY = 'armor:[example] sample jacket';
  let charId: string;

  beforeAll(async () => {
    const res = await request(app).post('/api/characters').send({ data: { ...validCharacter, name: 'Template Buyer' } });
    expect(res.status).toBe(201);
    charId = res.body.id;
    await request(app).patch(`/api/inventory/${charId}/balance`).send({ amount: 5000, description: 'Template test seed' });
  });

  it('checkout and wishlist schemas accept "weapons:[example] sample pistol" and still reject "weapons:<script>"', () => {
    expect(validateCheckout({ items: [{ itemKey: 'weapons:[example] sample pistol', quantity: 1 }], source: 'street' })).toBe(true);
    expect(validateWishlist({ itemKey: 'weapons:[example] sample pistol' })).toBe(true);
    expect(validateWishlist({ itemKey: 'weapons:<script>' })).toBe(false);
    expect(validateCheckout({ items: [{ itemKey: 'weapons:<script>', quantity: 1 }], source: 'street' })).toBe(false);
  });

  it('POST /checkout refuses "armor:[example] sample jacket" (item not found)', async () => {
    const res = await request(app)
      .post(`/api/inventory/${charId}/checkout`)
      .send({ items: [{ itemKey: TEMPLATE_KEY, quantity: 1 }], source: 'street' });
    expect(res.status).toBe(400);
  });

  it('POST /wishlist refuses "armor:[example] sample jacket" (not found)', async () => {
    const res = await request(app).post(`/api/inventory/${charId}/wishlist`).send({ itemKey: TEMPLATE_KEY });
    expect(res.status).toBe(404);
  });
});

// ── #474: ammunition and weapon attachments are purchasable ──
describe('ammunition and weapon attachments (#474)', () => {
  const RAIL_KEY = synKey('weapon-attachments', SYN_ATTACHMENT);
  const AMMO_KEY = synKey('ammunition', SYN_AMMO);
  let charId: string;

  beforeAll(async () => {
    const res = await request(app).post('/api/characters').send({ data: { ...validCharacter, name: 'Ammo Buyer' } });
    expect(res.status).toBe(201);
    charId = res.body.id;
  });

  it('POST /wishlist accepts a hyphenated category key', async () => {
    const res = await request(app).post(`/api/inventory/${charId}/wishlist`).send({ itemKey: RAIL_KEY });
    expect(res.status).toBe(201);
    expect(res.body.item_name).toBe(SYN_ATTACHMENT.name);
  });

  it('POST /checkout with ammoType -> 201 with type and rounds stored', async () => {
    const res = await request(app)
      .post(`/api/inventory/${charId}/checkout`)
      .send({ items: [{ itemKey: AMMO_KEY, quantity: 2, ammoType: 'bullet' }], source: 'street' });
    expect(res.status).toBe(201);
    const row = res.body.items[0] as { quantity: number; item_data: string };
    expect(row.quantity).toBe(2);
    expect(JSON.parse(row.item_data)).toMatchObject({ ammo_type: 'bullet', rounds_per_unit: 10 });
  });

  it('POST /checkout with an ammoType outside the enum -> 400', async () => {
    const res = await request(app)
      .post(`/api/inventory/${charId}/checkout`)
      .send({ items: [{ itemKey: AMMO_KEY, quantity: 1, ammoType: 'laser' }], source: 'street' });
    expect(res.status).toBe(400);
  });

  it('POST /checkout of an ammo line without ammoType -> 400 fixed text', async () => {
    const res = await request(app)
      .post(`/api/inventory/${charId}/checkout`)
      .send({ items: [{ itemKey: AMMO_KEY, quantity: 1 }], source: 'street' });
    expect(res.status).toBe(400);
    expect(res.body.error).toBe('Invalid ammunition type');
  });

  it('POST /checkout of an unknown key -> 400 "Item not found" with no key echo', async () => {
    const res = await request(app)
      .post(`/api/inventory/${charId}/checkout`)
      .send({ items: [{ itemKey: 'weapon-attachments:no such clip', quantity: 1 }], source: 'street' });
    expect(res.status).toBe(400);
    expect(res.body.error).toBe('Item not found');
  });
});
