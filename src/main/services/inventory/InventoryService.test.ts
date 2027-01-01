import { atListPrice } from './__fixtures__/sale.js';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import fs from 'fs';
import path from 'path';
import { DatabaseService } from '../database/sqlite.js';
import { GameDataService } from '../GameDataService.js';
import { InventoryService } from './InventoryService.js';
import type { CyberpunkCharacter } from '../../../shared/types/character.js';
import { v4 as uuidv4 } from 'uuid';
import { ValidationError } from '../../../shared/errors.js';
import { SYN_VEHICLE, SYN_WEAPON_MELEE_LIGHT, synKey, writeSyntheticCore } from '../../../shared/data/__fixtures__/syntheticCatalog.js';
import { VEHICLE_ERRORS } from '../../../shared/data/vehicles.js';

// #255: a fresh dir under this file's DATA_DIR per test, seeded with the synthetic Core catalog.
let TEST_DIR: string;

let db: DatabaseService;
let gameDataService: GameDataService;
let inventoryService: InventoryService;

// An item key of the synthetic Core catalog. GameDataService.getItemByKey() does a case-insensitive name lookup,
// so lowercase keys work correctly.
const KNOWN_ITEM = SYN_WEAPON_MELEE_LIGHT;
const KNOWN_ITEM_KEY = synKey('weapons', KNOWN_ITEM);

// Minimal character fixture
const makeChar = (overrides: Partial<CyberpunkCharacter> = {}): CyberpunkCharacter => ({
  name: 'Test',
  role: 'Solo',
  stats: { INT: 5, REF: 5, DEX: 5, TECH: 5, COOL: 5, WILL: 5, LUCK: 5, MOVE: 5, BODY: 5, EMP: 5 },
  hp: { current: 25, max: 25 },
  skills: [], cyberware: [], gear: [], weapons: [],
  ...overrides,
});

beforeEach(() => {
  TEST_DIR = fs.mkdtempSync(path.join(process.env.DATA_DIR!, 'inventory-svc-'));
  db = new DatabaseService(path.join(TEST_DIR, 'test.sqlite'));
  // SEC: temp expansionsDir inside TEST_DIR (removed in afterEach) so the test never touches the
  // developer's real ./data/expansions.
  writeSyntheticCore(path.join(TEST_DIR, 'expansions'));
  gameDataService = new GameDataService(undefined, { expansionsDir: path.join(TEST_DIR, 'expansions') });
  gameDataService.init();
  inventoryService = new InventoryService(db, gameDataService);
});

afterEach(() => {
  db.close();
  fs.rmSync(TEST_DIR, { recursive: true, force: true });
});

// ── Helper: register a fake character row (bypasses CharacterManager) ─────────

function insertCharacter(id: string): void {
  const now = new Date().toISOString();
  db.getDatabase().prepare(
    `INSERT INTO characters (id, name, role, data, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)`
  ).run(id, 'Test', 'Solo', JSON.stringify(makeChar()), now, now);
}

describe('InventoryService', () => {
  describe('getBalance', () => {
    it('returns 0 for character with no money row', () => {
      const id = uuidv4();
      insertCharacter(id);
      expect(inventoryService.getBalance(id)).toBe(0);
    });
  });

  describe('adjustBalance', () => {
    it('creates a money row and returns new balance on first adjustment', () => {
      const id = uuidv4();
      insertCharacter(id);
      const result = inventoryService.adjustBalance(id, 1000, 'Grant');
      expect(result).toBe(1000);
      expect(inventoryService.getBalance(id)).toBe(1000);
    });

    it('increments an existing balance', () => {
      const id = uuidv4();
      insertCharacter(id);
      inventoryService.adjustBalance(id, 500, 'Init');
      const result = inventoryService.adjustBalance(id, 200, 'Top-up');
      expect(result).toBe(700);
    });

    it('decrements balance within limit', () => {
      const id = uuidv4();
      insertCharacter(id);
      inventoryService.adjustBalance(id, 500, 'Init');
      const result = inventoryService.adjustBalance(id, -200, 'Spend');
      expect(result).toBe(300);
    });

    it('throws ValidationError when balance would go negative', () => {
      const id = uuidv4();
      insertCharacter(id);
      inventoryService.adjustBalance(id, 100, 'Init');
      expect(() => inventoryService.adjustBalance(id, -500, 'Overspend')).toThrow('Insufficient funds');
    });

    it('records a transaction', () => {
      const id = uuidv4();
      insertCharacter(id);
      inventoryService.adjustBalance(id, 300, 'Test transaction');
      const txns = inventoryService.getTransactions(id);
      expect(txns).toHaveLength(1);
      expect(txns[0].amount).toBe(300);
      expect(txns[0].description).toBe('Test transaction');
      expect(txns[0].balance_after).toBe(300);
    });
  });

  it('transactions of the same millisecond are listed newest first, also in a copy', () => {
    vi.useFakeTimers({ now: new Date('2026-01-01T00:00:00Z') });
    try {
      const [id, copy] = [uuidv4(), uuidv4()];
      insertCharacter(id);
      insertCharacter(copy);
      for (const n of [1, 2, 3, 4, 5, 6]) inventoryService.adjustBalance(id, n, `t${n}`);
      const order = (who: string) => inventoryService.getTransactions(who).map((t) => t.description);
      expect(order(id)).toEqual(['t6', 't5', 't4', 't3', 't2', 't1']);
      inventoryService.cloneInventory(id, copy);
      expect(order(copy)).toEqual(order(id));
    } finally { vi.useRealTimers(); }
  });

  describe('checkout', () => {
    it('deducts server-derived price and inserts inventory row', () => {
      const id = uuidv4();
      insertCharacter(id);
      inventoryService.adjustBalance(id, 2000, 'Seed');

      const { items, newBalance } = inventoryService.checkout(
        id, [{ itemKey: KNOWN_ITEM_KEY, quantity: 1 }], 'street'
      );

      expect(items).toHaveLength(1);
      expect(items[0].item_name).toBe(KNOWN_ITEM.name);
      expect(items[0].purchase_price).toBe(KNOWN_ITEM.cost);
      expect(newBalance).toBe(2000 - KNOWN_ITEM.cost);
      expect(inventoryService.getBalance(id)).toBe(2000 - KNOWN_ITEM.cost);
    });

    it('throws ValidationError when balance is insufficient', () => {
      const id = uuidv4();
      insertCharacter(id);
      inventoryService.adjustBalance(id, 10, 'Seed');

      expect(() =>
        inventoryService.checkout(id, [{ itemKey: KNOWN_ITEM_KEY, quantity: 1 }], 'street')
      ).toThrow('Insufficient funds');

      // Balance unchanged on failure
      expect(inventoryService.getBalance(id)).toBe(10);
    });

    it('#476 R-S2: a per-room vehicle is refused with the fixed 400; no row or money change; a plain vehicle checks out', () => {
      const barge = { name: '[EXAMPLE] Barge Cabin', cost: 1000, availability: 'very_expensive', seats: 3, per_room: true, min_rooms: 2 };
      writeSyntheticCore(path.join(TEST_DIR, 'expansions'), { vehicles: [SYN_VEHICLE, barge] });
      gameDataService.reloadGameData();
      const id = uuidv4();
      insertCharacter(id);
      inventoryService.adjustBalance(id, 5000, 'Seed');
      let err: unknown;
      try {
        inventoryService.checkout(id, [{ itemKey: `vehicles:${barge.name}`, quantity: 1 }], 'street');
      } catch (e) { err = e; }
      expect(err).toBeInstanceOf(ValidationError);
      expect((err as ValidationError).statusCode).toBe(400);
      expect((err as Error).message).toBe(VEHICLE_ERRORS.PER_ROOM);
      expect(inventoryService.getBalance(id)).toBe(5000);
      expect(inventoryService.getInventory(id)).toHaveLength(0);

      const { items, newBalance } = inventoryService.checkout(id, [{ itemKey: synKey('vehicles', SYN_VEHICLE), quantity: 1 }], 'street');
      expect(items).toHaveLength(1);
      expect(newBalance).toBe(5000 - SYN_VEHICLE.cost);
    });

    it('throws ValidationError for unknown item key', () => {
      const id = uuidv4();
      insertCharacter(id);
      inventoryService.adjustBalance(id, 5000, 'Seed');

      expect(() =>
        inventoryService.checkout(id, [{ itemKey: 'weapons:nonexistent_item_xyz', quantity: 1 }], 'street')
      ).toThrow(/^Item not found$/);
    });

    it.each([-5, Infinity, -Infinity, NaN])('checkout rejects an item with negative or non-finite cost (%s) with ValidationError', (badCost) => {
      const id = uuidv4();
      insertCharacter(id);
      inventoryService.adjustBalance(id, 5000, 'Seed');
      vi.spyOn(gameDataService, 'getItemByKey').mockReturnValue({
        item: { name: 'Bad Item', cost: badCost },
        catalogCategory: 'weapons',
      });

      let caught: unknown;
      try {
        inventoryService.checkout(id, [{ itemKey: 'weapons:bad item', quantity: 1 }], 'street');
      } catch (err) {
        caught = err;
      }
      expect(caught).toBeInstanceOf(ValidationError);
      expect((caught as Error).message).toBe('Invalid item price');
      expect(inventoryService.getBalance(id)).toBe(5000);
      expect(inventoryService.getInventory(id)).toHaveLength(0);
    });

    it('checkout is atomic — no partial writes on failure', () => {
      const id = uuidv4();
      insertCharacter(id);
      inventoryService.adjustBalance(id, 200, 'Seed');

      // First item OK; fake second item causes lookup failure
      expect(() =>
        inventoryService.checkout(id, [
          { itemKey: KNOWN_ITEM_KEY, quantity: 1 },
          { itemKey: 'weapons:nonexistent_xyz', quantity: 1 },
        ], 'street')
      ).toThrow(/^Item not found$/);

      // Balance and inventory both unchanged
      expect(inventoryService.getBalance(id)).toBe(200);
      expect(inventoryService.getInventory(id)).toHaveLength(0);
    });
  });

  describe('sellItem', () => {
    it('pays what the deal brings; the listed price is the full one', () => {
      const id = uuidv4();
      insertCharacter(id);
      inventoryService.adjustBalance(id, 2000, 'Seed');
      const { items } = inventoryService.checkout(
        id, [{ itemKey: KNOWN_ITEM_KEY, quantity: 1 }], 'street'
      );

      const { sellPrice, newBalance } = inventoryService.sellItem(id, items[0].id, atListPrice);

      expect(sellPrice).toBe(KNOWN_ITEM.cost); // full price, not half
      expect(newBalance).toBe(2000); // net zero (bought then sold same item)
    });

    it('removes item from inventory after sale', () => {
      const id = uuidv4();
      insertCharacter(id);
      inventoryService.adjustBalance(id, 2000, 'Seed');
      const { items } = inventoryService.checkout(
        id, [{ itemKey: KNOWN_ITEM_KEY, quantity: 1 }], 'street'
      );

      inventoryService.sellItem(id, items[0].id);
      expect(inventoryService.getInventory(id)).toHaveLength(0);
    });

    it('throws NotFoundError for item belonging to another character', () => {
      const id1 = uuidv4();
      const id2 = uuidv4();
      insertCharacter(id1);
      insertCharacter(id2);
      inventoryService.adjustBalance(id1, 2000, 'Seed');
      const { items } = inventoryService.checkout(
        id1, [{ itemKey: KNOWN_ITEM_KEY, quantity: 1 }], 'street'
      );

      // id2 trying to sell id1's item
      expect(() => inventoryService.sellItem(id2, items[0].id)).toThrow();
    });
  });

  describe('wishlist', () => {
    it('adds and retrieves wishlist items', () => {
      const id = uuidv4();
      insertCharacter(id);
      const item = inventoryService.addWishlistItem(id, KNOWN_ITEM_KEY);
      expect(item.item_name).toBe(KNOWN_ITEM.name);
      expect(item.item_key).toBe(KNOWN_ITEM_KEY);
      expect(inventoryService.getWishlist(id)).toHaveLength(1);
    });

    it('duplicate add is idempotent (INSERT OR IGNORE)', () => {
      const id = uuidv4();
      insertCharacter(id);
      inventoryService.addWishlistItem(id, KNOWN_ITEM_KEY);
      inventoryService.addWishlistItem(id, KNOWN_ITEM_KEY);
      expect(inventoryService.getWishlist(id)).toHaveLength(1);
    });

    it('removes a wishlist item', () => {
      const id = uuidv4();
      insertCharacter(id);
      const item = inventoryService.addWishlistItem(id, KNOWN_ITEM_KEY);
      inventoryService.removeWishlistItem(id, item.id);
      expect(inventoryService.getWishlist(id)).toHaveLength(0);
    });

    it('throws NotFoundError when removing non-existent wishlist item', () => {
      const id = uuidv4();
      insertCharacter(id);
      expect(() => inventoryService.removeWishlistItem(id, uuidv4())).toThrow();
    });

    it('throws NotFoundError for unknown catalog item', () => {
      const id = uuidv4();
      insertCharacter(id);
      expect(() => inventoryService.addWishlistItem(id, 'weapons:does_not_exist')).toThrow();
    });
  });

  describe('seedFromCreation', () => {
    it('payload mode (legacy export) sets balance to data.money', () => {
      const id = uuidv4();
      insertCharacter(id);
      expect(inventoryService.seedFromCreation(id, makeChar({ money: 1200 }), { money: 'payload' })).toEqual({ balance: 1200, patronSpent: 0 });
      expect(inventoryService.getBalance(id)).toBe(1200);
    });

    it('catalog mode (default) ignores data.money (#473)', () => {
      const id = uuidv4();
      insertCharacter(id);
      inventoryService.seedFromCreation(id, makeChar({ money: 1200 }));
      expect(inventoryService.getBalance(id)).toBe(2550);
    });

    it('defaults to EQUIPMENT_BUDGET (2550) when data.money is absent', () => {
      const id = uuidv4();
      insertCharacter(id);
      inventoryService.seedFromCreation(id, makeChar());
      expect(inventoryService.getBalance(id)).toBe(2550);
    });

    it('is idempotent — a second call leaves rows and balance unchanged', () => {
      const id = uuidv4();
      insertCharacter(id);
      const weapons = [{ name: KNOWN_ITEM.name, type: 'melee' as const, damage: KNOWN_ITEM.damage, equipped: true }];
      expect(inventoryService.seedFromCreation(id, makeChar({ weapons }))).toEqual({ balance: 2550 - KNOWN_ITEM.cost, patronSpent: 0 });
      const rows = inventoryService.getInventory(id);
      expect(inventoryService.seedFromCreation(id, makeChar({ weapons: [...weapons, ...weapons], money: 9999 }))).toBeNull();
      expect(inventoryService.getInventory(id)).toEqual(rows);
      expect(inventoryService.getBalance(id)).toBe(2550 - KNOWN_ITEM.cost);
    });

    it('seeds structured weapons into inventory', () => {
      const id = uuidv4();
      insertCharacter(id);
      const char = makeChar({
        weapons: [{ name: KNOWN_ITEM.name, type: 'melee', damage: KNOWN_ITEM.damage, equipped: true }],
      });
      inventoryService.seedFromCreation(id, char);
      const inv = inventoryService.getInventory(id);
      expect(inv.some(i => i.item_name === KNOWN_ITEM.name)).toBe(true);
    });

    it('records a seed transaction', () => {
      const id = uuidv4();
      insertCharacter(id);
      inventoryService.seedFromCreation(id, makeChar());
      const txns = inventoryService.getTransactions(id);
      expect(txns.some(t => t.type === 'seed')).toBe(true);
    });

    it('seeds two inventory rows when head and body are different items', () => {
      const id = uuidv4();
      insertCharacter(id);
      const char = makeChar({
        armor: {
          head_sp: { current: 7, max: 7 },
          body_sp: { current: 4, max: 4 },
          head_name: 'Light Helmet',
          body_name: 'Leathers',
        },
      });
      inventoryService.seedFromCreation(id, char);
      const inv = inventoryService.getInventory(id);
      const armorRows = inv.filter(i => i.item_category === 'armor');
      expect(armorRows).toHaveLength(2);
      expect(armorRows.map(r => r.slot).sort()).toEqual(['body', 'head']);
      expect(armorRows.find(r => r.slot === 'head')?.item_name).toBe('Light Helmet');
      expect(armorRows.find(r => r.slot === 'body')?.item_name).toBe('Leathers');
      // #270: wizard armor is worn at creation; no catalog row -> {name, slot} only (client SP never stored)
      for (const r of armorRows) {
        expect(r.equipped).toBe(1);
        expect(JSON.parse(r.item_data)).toEqual({ name: r.item_name, slot: r.slot });
      }
    });

    it('seeds one inventory row with slot=set for full-body armor', () => {
      const id = uuidv4();
      insertCharacter(id);
      const char = makeChar({
        armor: {
          head_sp: { current: 11, max: 11 },
          body_sp: { current: 11, max: 11 },
          head_name: 'Bodyweight Suit',
          body_name: 'Bodyweight Suit',
        },
      });
      inventoryService.seedFromCreation(id, char);
      const inv = inventoryService.getInventory(id);
      const armorRows = inv.filter(i => i.item_category === 'armor');
      expect(armorRows).toHaveLength(1);
      expect(armorRows[0].slot).toBe('set');
      expect(armorRows[0].item_name).toBe('Bodyweight Suit');
      expect(armorRows[0].equipped).toBe(1);
    });
  });

  describe('setEquipped — armor slot enforcement', () => {
    // Helper to insert an armor row with a covers field in item_data
    function insertArmorItem(characterId: string, name: string, covers: ('head' | 'body')[], equipped: 0 | 1 = 0, extra: Record<string, unknown> = {}): string {
      const id = uuidv4();
      const now = new Date().toISOString();
      db.getDatabase().prepare(`
        INSERT INTO character_inventory (id, character_id, item_key, item_name, item_category, item_data, quantity, purchase_price, acquired_at, equipped)
        VALUES (?, ?, ?, ?, 'armor', ?, 1, null, ?, ?)
      `).run(id, characterId, `armor:${name.toLowerCase()}`, name, JSON.stringify({ name, covers, ...extra }), now, equipped);
      return id;
    }

    it('equipping body armor auto-unequips existing body armor', () => {
      const charId = uuidv4();
      insertCharacter(charId);
      const leathersId = insertArmorItem(charId, 'Leathers', ['body'], 1);
      const kevlarId = insertArmorItem(charId, 'Kevlar', ['body'], 0);

      const result = inventoryService.setEquipped(charId, kevlarId, true);

      expect(result.equipped.id).toBe(kevlarId);
      expect(result.equipped.equipped).toBe(1);
      expect(result.unequipped).toHaveLength(1);
      expect(result.unequipped[0].id).toBe(leathersId);
      expect(result.unequipped[0].equipped).toBe(0);

      const inv = inventoryService.getInventory(charId);
      expect(inv.find(i => i.id === leathersId)?.equipped).toBe(0);
      expect(inv.find(i => i.id === kevlarId)?.equipped).toBe(1);
    });

    it('equipping Bodyweight Suit (covers both) clears both head and body slots', () => {
      const charId = uuidv4();
      insertCharacter(charId);
      const helmId = insertArmorItem(charId, 'Light Helmet', ['head'], 1);
      const leathersId = insertArmorItem(charId, 'Leathers', ['body'], 1);
      // #270: a covers-both row without is_set and no slot hint now covers body only; the suit is a set (#379).
      const suitId = insertArmorItem(charId, 'Bodyweight Suit', ['head', 'body'], 0, { is_set: true });

      const result = inventoryService.setEquipped(charId, suitId, true);

      expect(result.equipped.id).toBe(suitId);
      expect(result.unequipped.map(u => u.id).sort()).toEqual([helmId, leathersId].sort());

      const inv = inventoryService.getInventory(charId);
      expect(inv.find(i => i.id === helmId)?.equipped).toBe(0);
      expect(inv.find(i => i.id === leathersId)?.equipped).toBe(0);
      expect(inv.find(i => i.id === suitId)?.equipped).toBe(1);
    });

    it('equipping head armor leaves body armor unaffected', () => {
      const charId = uuidv4();
      insertCharacter(charId);
      const leathersId = insertArmorItem(charId, 'Leathers', ['body'], 1);
      const helmId = insertArmorItem(charId, 'Light Helmet', ['head'], 0);

      const result = inventoryService.setEquipped(charId, helmId, true);

      expect(result.equipped.id).toBe(helmId);
      expect(result.unequipped).toHaveLength(0);

      const inv = inventoryService.getInventory(charId);
      expect(inv.find(i => i.id === leathersId)?.equipped).toBe(1);
      expect(inv.find(i => i.id === helmId)?.equipped).toBe(1);
    });
  });
});
