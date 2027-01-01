// #474 Phase 2: ammunition and weapon attachments at checkout, sell and equip; armor readers check the catalog
// category (S4). Catalog rows are invented [EXAMPLE] data written with writeSyntheticCore under this file's DATA_DIR.
import { atListPrice } from './__fixtures__/sale.js';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import fs from 'fs';
import path from 'path';
import { v4 as uuidv4 } from 'uuid';
import { DatabaseService } from '../database/sqlite.js';
import { GameDataService } from '../GameDataService.js';
import { InventoryService, type InventoryItem } from './InventoryService.js';
import { ValidationError } from '../../../shared/errors.js';
import {
  SYN_AMMO, SYN_AMMO_GRENADE, SYN_AMMO_MIXED, SYN_AMMO_OVERRIDE, SYN_AMMO_UNTYPED, SYN_ATTACHMENT, SYN_BODY_ARMOR,
  SYN_WEAPON_PISTOL, synKey, writeSyntheticCore,
} from '../../../shared/data/__fixtures__/syntheticCatalog.js';
import type { CyberpunkCharacter } from '../../../shared/types/character.js';

const PRACTICE = synKey('ammunition', SYN_AMMO);
const FLASH = synKey('ammunition', SYN_AMMO_MIXED);
const SMOKE = synKey('ammunition', SYN_AMMO_GRENADE);
const BLANK = synKey('ammunition', SYN_AMMO_UNTYPED);
const RAIL = synKey('weapon-attachments', SYN_ATTACHMENT);
const PISTOL = synKey('weapons', SYN_WEAPON_PISTOL);

let TEST_DIR: string;
let db: DatabaseService;
let gameDataService: GameDataService;
let svc: InventoryService;

const makeChar = (): CyberpunkCharacter => ({
  name: 'Test', role: 'Solo',
  stats: { INT: 5, REF: 5, DEX: 5, TECH: 5, COOL: 5, WILL: 5, LUCK: 5, MOVE: 5, BODY: 5, EMP: 5 },
  hp: { current: 25, max: 25 },
  skills: [], cyberware: [], gear: [], weapons: [],
});

function setup(ammunition: readonly unknown[] = SYN_AMMO_OVERRIDE): void {
  TEST_DIR = fs.mkdtempSync(path.join(process.env.DATA_DIR!, 'inv-ammo-'));
  writeSyntheticCore(path.join(TEST_DIR, 'expansions'), { ammunition });
  db = new DatabaseService(path.join(TEST_DIR, 'test.sqlite'));
  gameDataService = new GameDataService(undefined, { expansionsDir: path.join(TEST_DIR, 'expansions') });
  gameDataService.init();
  svc = new InventoryService(db, gameDataService);
}

afterEach(() => {
  vi.restoreAllMocks();
  db.close();
  fs.rmSync(TEST_DIR, { recursive: true, force: true });
});

function character(balance = 2550): string {
  const id = uuidv4();
  const now = new Date().toISOString();
  db.getDatabase().prepare(
    'INSERT INTO characters (id, name, role, data, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)',
  ).run(id, 'Test', 'Solo', JSON.stringify(makeChar()), now, now);
  svc.adjustBalance(id, balance, 'Seed');
  return id;
}

const data = (r: InventoryItem): Record<string, unknown> => JSON.parse(r.item_data) as Record<string, unknown>;

function caught(fn: () => unknown): Error {
  try {
    fn();
  } catch (err) {
    return err as Error;
  }
  throw new Error('expected a throw');
}

describe('checkout: ammunition', () => {
  beforeEach(() => setup());

  it('per 10: quantity counts purchases, item data records type and rounds', () => {
    const c = character();
    const res = svc.checkout(c, [{ itemKey: PRACTICE, quantity: 3, ammoType: 'rifle' }], 'street');
    expect(res.newBalance).toBe(2520);
    const rows = svc.getInventory(c);
    expect(rows).toHaveLength(1);
    expect(rows[0].quantity).toBe(3);
    expect(rows[0].purchase_price).toBe(10);
    expect(rows[0].item_category).toBe('ammunition');
    expect(data(rows[0])).toMatchObject({ ammo_type: 'rifle', rounds_per_unit: 10 });
  });

  it('mixed row: two types are two rows; selling both refunds the checkout total exactly (S2)', () => {
    const c = character();
    const res = svc.checkout(c, [
      { itemKey: FLASH, quantity: 2, ammoType: 'grenade' },
      { itemKey: FLASH, quantity: 1, ammoType: 'rifle' },
    ], 'street');
    expect(res.newBalance).toBe(2400);
    const rows = svc.getInventory(c);
    expect(rows).toHaveLength(2);
    const grenade = rows.find(r => data(r).ammo_type === 'grenade')!;
    const bullet = rows.find(r => data(r).ammo_type === 'rifle')!;
    expect(grenade).toMatchObject({ quantity: 2, purchase_price: 50 });
    expect(data(grenade).rounds_per_unit).toBe(1);
    expect(bullet).toMatchObject({ quantity: 1, purchase_price: 50 });
    expect(data(bullet).rounds_per_unit).toBe(10);

    expect(svc.sellItem(c, grenade.id, atListPrice).sellPrice).toBe(100);
    expect(svc.sellItem(c, bullet.id, atListPrice).sellPrice).toBe(50);
    expect(svc.getBalance(c)).toBe(2550);
  });

  it('per-unit row: Smoke Shell grenade q4 costs 120', () => {
    const c = character();
    const res = svc.checkout(c, [{ itemKey: SMOKE, quantity: 4, ammoType: 'grenade' }], 'street');
    expect(res.newBalance).toBe(2550 - 120);
    expect(data(svc.getInventory(c)[0])).toMatchObject({ ammo_type: 'grenade', rounds_per_unit: 1 });
  });

  it.each([
    ['no ammoType', { itemKey: PRACTICE, quantity: 1 }],
    ['a type the row does not list', { itemKey: PRACTICE, quantity: 1, ammoType: 'grenade' }],
    ['a row with no types', { itemKey: BLANK, quantity: 1, ammoType: 'rifle' }],
    ['ammoType on a non-ammo line', { itemKey: PISTOL, quantity: 1, ammoType: 'rifle' }],
  ])('refuses %s with the fixed text, rolling back the whole cart', (_label, bad) => {
    const c = character();
    const err = caught(() => svc.checkout(c, [{ itemKey: RAIL, quantity: 1 }, bad], 'street'));
    expect(err).toBeInstanceOf(ValidationError);
    expect(err.message).toBe('Invalid ammunition type');
    expect(svc.getBalance(c)).toBe(2550);
    expect(svc.getInventory(c)).toHaveLength(0);
  });
});

describe('checkout: Item not found (S3)', () => {
  it('an unknown key gives the fixed text', () => {
    setup();
    const c = character();
    const err = caught(() => svc.checkout(c, [{ itemKey: 'ammunition:no such rounds', quantity: 1, ammoType: 'rifle' }], 'street'));
    expect(err).toBeInstanceOf(ValidationError);
    expect(err.message).toBe('Item not found');
  });

  it('an ammo row with a negative cost is dropped by the guard, giving the same 400', () => {
    setup([SYN_AMMO, { ...SYN_AMMO_GRENADE, cost: -5 }]);
    const c = character();
    const err = caught(() => svc.checkout(c, [{ itemKey: SMOKE, quantity: 1, ammoType: 'grenade' }], 'street'));
    expect(err).toBeInstanceOf(ValidationError);
    expect(err.message).toBe('Item not found');
    expect(svc.getBalance(c)).toBe(2550);
  });
});

describe('weapon attachments', () => {
  beforeEach(() => setup());

  it('one row per unit; selling one refunds its price', () => {
    const c = character();
    const res = svc.checkout(c, [{ itemKey: RAIL, quantity: 2 }], 'street');
    expect(res.newBalance).toBe(2350);
    const rows = svc.getInventory(c);
    expect(rows).toHaveLength(2);
    for (const r of rows) expect(r).toMatchObject({ quantity: 1, purchase_price: 100, item_category: 'weapon-attachments' });
    expect(svc.sellItem(c, rows[0].id, atListPrice).sellPrice).toBe(100);
    expect(svc.getBalance(c)).toBe(2450);
  });

  it.each([true, false])('A5: setEquipped(%s) refuses with the fixed text and leaves the row unchanged', (equipped) => {
    const c = character();
    svc.checkout(c, [{ itemKey: RAIL, quantity: 1 }], 'street');
    const before = svc.getInventory(c)[0];
    const err = caught(() => svc.setEquipped(c, before.id, equipped));
    expect(err).toBeInstanceOf(ValidationError);
    expect(err.message).toBe('An attachment is fitted to a weapon, in the details of that weapon');
    expect(svc.getInventory(c)[0]).toEqual(before);
  });
});

describe('S4: armor readers check the catalog category', () => {
  beforeEach(() => setup());

  function insertRow(c: string, category: string, key: string, itemData: Record<string, unknown>, slot: string | null): InventoryItem {
    const id = uuidv4();
    db.getDatabase().prepare(`
      INSERT INTO character_inventory (id, character_id, item_key, item_name, item_category, item_data, quantity, purchase_price, acquired_at, equipped, slot)
      VALUES (?, ?, ?, ?, ?, ?, 1, 10, ?, 1, ?)
    `).run(id, c, key, String(itemData.name), category, JSON.stringify(itemData), new Date().toISOString(), slot);
    return db.getDatabase().prepare('SELECT * FROM character_inventory WHERE id = ?').get(id) as InventoryItem;
  }

  it('an armor row keyed to an ammunition row gets no catalog item and no SP', () => {
    const c = character();
    const row = insertRow(c, 'armor', PRACTICE, { name: 'Practice Rounds' }, 'body');
    const input = (svc as unknown as { wornInput(r: InventoryItem): { catalogItem: unknown } }).wornInput(row);
    expect(input.catalogItem).toBeNull();
    expect(svc.getArmorSources(c)).toEqual([]);
  });

  it('a cyberware row keyed to an armor row is no cyberware SP source', () => {
    const c = character();
    insertRow(c, 'cyberware', synKey('armor', SYN_BODY_ARMOR), { name: 'Padded Vest' }, null);
    expect(svc.getArmorSources(c)).toEqual([]);
  });
});

describe('getItemByKey', () => {
  beforeEach(() => setup());

  it('resolves ammunition and weapon-attachments; never the non-item categories', () => {
    expect(gameDataService.getItemByKey(PRACTICE)?.catalogCategory).toBe('ammunition');
    expect(gameDataService.getItemByKey(RAIL)?.catalogCategory).toBe('weapon-attachments');
    for (const key of ['lifepath:synthetic_origin', 'situational-modifiers:[example] synthetic haze',
      'skills:signal reading', 'critical-injuries:cracked skull']) {
      expect(gameDataService.getItemByKey(key)).toBeUndefined();
    }
  });
});
