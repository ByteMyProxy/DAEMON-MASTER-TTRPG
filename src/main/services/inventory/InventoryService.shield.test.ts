// Issue #286 (plan: .omc/02_plans/resolved/issue-286.md, Phase 2). Rules: Core Rulebook p.723, p.725.
// Fixture: temp expansionsDir/cyberpunk-red.json with armor rows
//   Bulletproof Shield { hp: 10, covers: ['body'], penalty: 0, cost: 100, availability: 'premium' } (p.725)
//   one body armor { sp: 11, covers: ['body'] }.
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { v4 as uuidv4 } from 'uuid';
import { DatabaseService } from '../database/sqlite.js';
import { GameDataService } from '../GameDataService.js';
import { InventoryService, type InventoryItem } from './InventoryService.js';
import { CharacterManager } from '../character/CharacterManager.js';
import { ValidationError } from '../../../shared/errors.js';
import { isShield } from '../../../shared/data/shields.js';
import type { CyberpunkCharacter } from '../../../shared/types/character.js';
import { legalBuild } from '../../../shared/data/__fixtures__/legalCharacter.js';

const SHIELD = { name: 'Bulletproof Shield', hp: 10, covers: ['body'], penalty: 0, cost: 100, availability: 'premium' };
const BODY_ARMOR = { name: 'Light Armorjack', sp: 11, covers: ['body'], penalty: 0, cost: 100, availability: 'premium' };
const SHIELD_KEY = 'armor:Bulletproof Shield';

let root: string;
let db: DatabaseService;
let gameDataService: GameDataService;
let svc: InventoryService;

const makeChar = (overrides: Partial<CyberpunkCharacter> = {}): CyberpunkCharacter => ({
  name: 'Test',
  role: 'Solo',
  ...legalBuild({ BODY: 5, EMP: 5 }),
  hp: { current: 25, max: 25 },
  cyberware: [], gear: [], weapons: [],
  ...overrides,
});

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'inv-shield-'));
  const expansionsDir = path.join(root, 'expansions');
  fs.mkdirSync(expansionsDir);
  fs.writeFileSync(path.join(expansionsDir, 'cyberpunk-red.json'), JSON.stringify({ armor: [SHIELD, BODY_ARMOR] }));
  db = new DatabaseService(path.join(root, 'test.sqlite'));
  gameDataService = new GameDataService(undefined, { expansionsDir });
  gameDataService.init();
  svc = new InventoryService(db, gameDataService);
});

afterEach(() => {
  db.close();
  fs.rmSync(root, { recursive: true, force: true });
});

function insertCharacter(): string {
  const id = uuidv4();
  const now = new Date().toISOString();
  db.getDatabase().prepare(
    'INSERT INTO characters (id, name, role, data, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)'
  ).run(id, 'Test', 'Solo', JSON.stringify(makeChar()), now, now);
  return id;
}

function insertRow(characterId: string, opts: {
  id?: string; category?: string; key?: string; name?: string; data: Record<string, unknown>;
  equipped?: 0 | 1; slot?: string | null; acquiredAt?: string; quantity?: number;
}): string {
  const id = opts.id ?? uuidv4();
  db.getDatabase().prepare(`
    INSERT INTO character_inventory (id, character_id, item_key, item_name, item_category, item_data, quantity, purchase_price, acquired_at, equipped, slot)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(id, characterId, opts.key ?? SHIELD_KEY, opts.name ?? 'Bulletproof Shield', opts.category ?? 'armor',
    JSON.stringify(opts.data), opts.quantity ?? 1, 100, opts.acquiredAt ?? new Date().toISOString(),
    opts.equipped ?? 0, opts.slot ?? null);
  return id;
}

function getRow(id: string): InventoryItem {
  return db.getDatabase().prepare('SELECT * FROM character_inventory WHERE id = ?').get(id) as InventoryItem;
}

function equippedShieldRows(characterId: string): InventoryItem[] {
  return svc.getInventory(characterId)
    .filter(r => r.equipped === 1 && r.item_category === 'armor' && isShield(JSON.parse(r.item_data)));
}

describe('InventoryService shields: setEquipped', () => {
  it("puts a shield in slot 'shield' and leaves equipped body armor equipped", () => {
    const c = insertCharacter();
    const body = insertRow(c, { key: 'armor:Light Armorjack', name: 'Light Armorjack', data: BODY_ARMOR, equipped: 1, slot: 'body' });
    const shield = insertRow(c, { data: SHIELD });
    const res = svc.setEquipped(c, shield, true);
    expect(res.equipped.slot).toBe('shield');
    expect(res.unequipped).toEqual([]);
    expect(getRow(body).equipped).toBe(1);
    expect(getRow(body).slot).toBe('body');
  });

  it("ignores a forced 'body' slot on a shield and leaves body armor equipped", () => {
    const c = insertCharacter();
    const body = insertRow(c, { key: 'armor:Light Armorjack', name: 'Light Armorjack', data: BODY_ARMOR, equipped: 1, slot: 'body' });
    const shield = insertRow(c, { data: SHIELD });
    const res = svc.setEquipped(c, shield, true, 'body');
    expect(res.equipped.slot).toBe('shield');
    expect(res.unequipped).toEqual([]);
    expect(getRow(body).equipped).toBe(1);
  });

  it('keeps at most one shield equipped', () => {
    const c = insertCharacter();
    const a = insertRow(c, { data: SHIELD });
    const b = insertRow(c, { data: SHIELD });
    svc.setEquipped(c, a, true);
    const res = svc.setEquipped(c, b, true);
    expect(res.unequipped.map(u => u.id)).toEqual([a]);
    expect(res.unequipped[0].equipped).toBe(0);
    expect(res.unequipped[0].slot).toBeNull();
    expect(getRow(a).equipped).toBe(0);
    expect(getRow(a).slot).toBeNull();
    expect(equippedShieldRows(c).map(r => r.id)).toEqual([b]);
  });

  it('does not evict a shield when body armor is equipped', () => {
    const c = insertCharacter();
    const shield = insertRow(c, { data: SHIELD, equipped: 1, slot: 'shield' });
    // Legacy shield equipped in 'body' before #286 must not be evicted either.
    const legacy = insertRow(c, { data: SHIELD, equipped: 1, slot: 'body' });
    const body = insertRow(c, { key: 'armor:Light Armorjack', name: 'Light Armorjack', data: BODY_ARMOR });
    const res = svc.setEquipped(c, body, true);
    expect(res.equipped.slot).toBe('body');
    expect(res.unequipped.map(u => u.id)).not.toContain(shield);
    expect(res.unequipped.map(u => u.id)).not.toContain(legacy);
    expect(getRow(shield).equipped).toBe(1);
    expect(getRow(legacy).equipped).toBe(1);
  });

  it("rejects forcedSlot 'shield' on a non-shield", () => {
    const c = insertCharacter();
    const body = insertRow(c, { key: 'armor:Light Armorjack', name: 'Light Armorjack', data: BODY_ARMOR });
    expect(() => svc.setEquipped(c, body, true, 'shield')).toThrow(ValidationError);
    expect(() => svc.setEquipped(c, body, true, 'shield')).toThrow('Only a shield fits the shield slot');
    expect(() => svc.setEquipped(c, body, false, 'shield')).toThrow('Only a shield fits the shield slot');
    expect(getRow(body).equipped).toBe(0);
    expect(getRow(body).slot).toBeNull();
  });

  it("rejects cyberware with slot 'shield' or 'head' and leaves the row unchanged", () => {
    const c = insertCharacter();
    const cw = insertRow(c, { category: 'cyberware', key: 'cyberware:Biomonitor', name: 'Biomonitor', data: { name: 'Biomonitor' } });
    expect(() => svc.setEquipped(c, cw, true, 'shield')).toThrow(ValidationError);
    expect(() => svc.setEquipped(c, cw, true, 'head')).toThrow(ValidationError);
    expect(() => svc.setEquipped(c, cw, false, 'head')).toThrow(ValidationError);
    expect(getRow(cw).equipped).toBe(0);
    expect(getRow(cw).slot).toBeNull();
    // #288: cyberware installs only through the install route, so left/right is rejected too
    expect(() => svc.setEquipped(c, cw, true, 'left')).toThrow('Install cyberware from the Cyberware tab');
    expect(getRow(cw).equipped).toBe(0);
  });

  it('drop (equipped=false) keeps the item owned', () => {
    const c = insertCharacter();
    const shield = insertRow(c, { data: { ...SHIELD, current_hp: 4 }, equipped: 1, slot: 'shield' });
    const res = svc.setEquipped(c, shield, false);
    expect(res.unequipped).toEqual([]);
    const row = getRow(shield);
    expect(row).toBeDefined();
    expect(row.equipped).toBe(0);
    expect(row.slot).toBeNull();
    expect(svc.getShieldStatus(c).shields[0]).toMatchObject({ inventory_id: shield, current: 4, max: 10, equipped: false });
  });

  it('dropping a shield evicts nothing', () => {
    const c = insertCharacter();
    const a = insertRow(c, { data: SHIELD, equipped: 1, slot: 'shield' });
    const body = insertRow(c, { key: 'armor:Light Armorjack', name: 'Light Armorjack', data: BODY_ARMOR, equipped: 1, slot: 'body' });
    const b = insertRow(c, { data: SHIELD });
    const res = svc.setEquipped(c, a, false);
    expect(res.unequipped).toEqual([]);
    expect(getRow(body).equipped).toBe(1);
    expect(getRow(body).slot).toBe('body');
    expect(getRow(b).equipped).toBe(0);
  });

  it('picks the equipped shield deterministically when acquired_at ties', () => {
    const c = insertCharacter();
    const t = '2026-11-07T10:00:00.000Z';
    const aId = 'aaaaaaaa-0000-4000-8000-000000000000';
    const bId = 'bbbbbbbb-0000-4000-8000-000000000000';
    insertRow(c, { id: aId, data: SHIELD, equipped: 1, slot: null, acquiredAt: t });
    insertRow(c, { id: bId, data: SHIELD, equipped: 1, slot: null, acquiredAt: t });
    expect(svc.damageEquippedShield(c, 1).inventory_id).toBe(bId);

    // A row in slot 'shield' wins over both, even when older.
    const cId = insertRow(c, { data: SHIELD, equipped: 1, slot: 'shield', acquiredAt: '2020-01-01T00:00:00.000Z' });
    expect(svc.damageEquippedShield(c, 1).inventory_id).toBe(cId);
  });

  it('returns the two_handed_weapon warning only when an equipped weapon has hands 2', () => {
    const c = insertCharacter();
    const shield = insertRow(c, { data: SHIELD });
    const res1 = svc.setEquipped(c, shield, true);
    expect(res1.warnings ?? []).toEqual([]);

    const c2 = insertCharacter();
    insertRow(c2, { category: 'weapons', key: 'weapons:Test Rifle', name: 'Test Rifle', data: { name: 'Test Rifle', hands: 2 }, equipped: 1 });
    const shield2 = insertRow(c2, { data: SHIELD });
    const res2 = svc.setEquipped(c2, shield2, true);
    expect(res2.warnings).toEqual(['two_handed_weapon']);
    expect(getRow(shield2).equipped).toBe(1);
  });
});

describe('InventoryService shields: HP', () => {
  it('damageEquippedShield absorbs the full amount', () => {
    const c = insertCharacter();
    const shield = insertRow(c, { data: SHIELD, equipped: 1, slot: 'shield' });
    expect(svc.damageEquippedShield(c, 7)).toEqual({
      inventory_id: shield, name: 'Bulletproof Shield',
      hp_before: 10, hp_after: 3, hp_max: 10, absorbed: 7, excess_lost: 0, destroyed: false,
    });
    expect(svc.getShieldStatus(c).shields[0]).toMatchObject({ current: 3, max: 10 });
  });

  it('damageEquippedShield rounds fractional damage down', () => {
    const c = insertCharacter();
    const shield = insertRow(c, { data: SHIELD, equipped: 1, slot: 'shield' });
    expect(svc.damageEquippedShield(c, 7.5)).toMatchObject({ hp_after: 3, absorbed: 7 });
    expect(JSON.parse(getRow(shield).item_data).current_hp).toBe(3);
  });

  it('damageEquippedShield loses excess over 0 HP', () => {
    const c = insertCharacter();
    insertRow(c, { data: SHIELD, equipped: 1, slot: 'shield' });
    expect(svc.damageEquippedShield(c, 12)).toMatchObject({ hp_after: 0, absorbed: 10, excess_lost: 2, destroyed: true });
  });

  it('damageEquippedShield never raises HP for a negative amount', () => {
    const c = insertCharacter();
    const shield = insertRow(c, { data: { ...SHIELD, current_hp: 4 }, equipped: 1, slot: 'shield' });
    expect(svc.damageEquippedShield(c, -5)).toMatchObject({ hp_before: 4, hp_after: 4, absorbed: 0, excess_lost: 0 });
    expect(JSON.parse(getRow(shield).item_data).current_hp).toBe(4);
  });

  it('damageEquippedShield treats a legacy quantity 3 row as one shield', () => {
    const c = insertCharacter();
    insertRow(c, { data: SHIELD, equipped: 1, slot: 'body', quantity: 3 });
    expect(svc.damageEquippedShield(c, 12)).toMatchObject({ hp_before: 10, hp_after: 0, excess_lost: 2 });
  });

  it('damageEquippedShield rejects a destroyed or missing shield', () => {
    const c = insertCharacter();
    expect(() => svc.damageEquippedShield(c, 3)).toThrow('No shield equipped');
    // An owned but unequipped shield does not count.
    insertRow(c, { data: SHIELD });
    expect(() => svc.damageEquippedShield(c, 3)).toThrow('No shield equipped');
    const destroyed = insertRow(c, { data: { ...SHIELD, current_hp: 0 }, equipped: 1, slot: 'shield' });
    expect(() => svc.damageEquippedShield(c, 3)).toThrow(ValidationError);
    expect(() => svc.damageEquippedShield(c, 3)).toThrow('Shield is destroyed');
    expect(JSON.parse(getRow(destroyed).item_data).current_hp).toBe(0);
  });

  it('damageEquippedShield enforces the 4 KB item_data cap on write', () => {
    const c = insertCharacter();
    // 4096 chars once current_hp is added; the stored row is left unchanged.
    const base = { ...SHIELD, notes: '' };
    const fill = 4096 - JSON.stringify({ ...base, current_hp: 3 }).length + 1;
    const shield = insertRow(c, { data: { ...base, notes: 'x'.repeat(fill) }, equipped: 1, slot: 'shield' });
    const before = getRow(shield).item_data;
    expect(() => svc.damageEquippedShield(c, 7)).toThrow(ValidationError);
    expect(getRow(shield).item_data).toBe(before);
  });

  it('getShieldStatus lists every owned shield with its own HP', () => {
    const c = insertCharacter();
    insertRow(c, { data: { ...SHIELD, current_hp: 3 }, equipped: 1, slot: 'shield' });
    insertRow(c, { data: SHIELD });
    insertRow(c, { key: 'armor:Light Armorjack', name: 'Light Armorjack', data: BODY_ARMOR, equipped: 1, slot: 'body' });
    const shields = svc.getShieldStatus(c).shields;
    expect(shields).toHaveLength(2);
    expect(shields).toEqual(expect.arrayContaining([
      expect.objectContaining({ name: 'Bulletproof Shield', current: 3, max: 10, equipped: true }),
      expect.objectContaining({ name: 'Bulletproof Shield', current: 10, max: 10, equipped: false }),
    ]));
  });

  it('cloneInventory carries current_hp to the campaign copy', () => {
    const from = insertCharacter();
    const to = insertCharacter();
    insertRow(from, { data: { ...SHIELD, current_hp: 3 } });
    svc.cloneInventory(from, to);
    expect(svc.getShieldStatus(to).shields).toEqual([expect.objectContaining({ current: 3, max: 10 })]);
  });
});

describe('InventoryService shields: purchase and seeding', () => {
  it('checkout of a shield costs 100eb and starts at full HP', () => {
    const c = insertCharacter();
    svc.adjustBalance(c, 2550, 'start');
    const res = svc.checkout(c, [{ itemKey: SHIELD_KEY, quantity: 1 }], 'street');
    expect(res.newBalance).toBe(2450);
    expect(svc.getShieldStatus(c).shields).toEqual([expect.objectContaining({ current: 10, max: 10, equipped: false })]);
  });

  it('checkout of 2 shields inserts 2 rows, each its own 10/10 shield, for 200eb', () => {
    const c = insertCharacter();
    svc.adjustBalance(c, 2550, 'start');
    const res = svc.checkout(c, [{ itemKey: SHIELD_KEY, quantity: 2 }], 'street');
    expect(res.newBalance).toBe(2350);
    expect(res.items).toHaveLength(2);
    expect(res.items.every(i => i.quantity === 1)).toBe(true);
    const shields = svc.getShieldStatus(c).shields;
    expect(shields).toHaveLength(2);
    expect(shields.every(s => s.current === 10 && s.max === 10)).toBe(true);
    // Damaging the equipped one leaves the other at full HP.
    svc.setEquipped(c, shields[0].inventory_id, true);
    svc.damageEquippedShield(c, 7);
    const after = svc.getShieldStatus(c).shields;
    expect(after.find(s => s.inventory_id === shields[0].inventory_id)?.current).toBe(3);
    expect(after.find(s => s.inventory_id === shields[1].inventory_id)?.current).toBe(10);
  });

  it('checkout and damage never mutate the catalog row', () => {
    const c = insertCharacter();
    svc.adjustBalance(c, 2550, 'start');
    const catalogBefore = structuredClone(gameDataService.getItemByKey(SHIELD_KEY)!.item);
    const [row] = svc.checkout(c, [{ itemKey: SHIELD_KEY, quantity: 1 }], 'street').items;
    svc.setEquipped(c, row.id, true);
    svc.damageEquippedShield(c, 7);
    expect(gameDataService.getItemByKey(SHIELD_KEY)!.item).toEqual(catalogBefore);
    expect(gameDataService.getItemByKey(SHIELD_KEY)!.item).not.toHaveProperty('current_hp');
  });

  it('seedFromCreation inserts the wizard shield from the catalog', () => {
    const c = insertCharacter();
    svc.seedFromCreation(c, makeChar({
      armor: { head_sp: { current: 0, max: 0 }, body_sp: { current: 0, max: 0 }, shield_name: 'Bulletproof Shield' },
    }));
    const rows = svc.getInventory(c);
    expect(rows).toHaveLength(1);
    const [row] = rows;
    expect(row.item_category).toBe('armor');
    expect(row.item_key).toBe(SHIELD_KEY);
    expect(row.purchase_price).toBe(100);
    expect(row.equipped).toBe(0);
    expect(row.slot).toBeNull();
    const data = JSON.parse(row.item_data);
    expect(data.hp).toBe(10);
    expect(data).not.toHaveProperty('current_hp');
    // #473: the server charges the catalog price once (the client's money is ignored).
    expect(svc.getBalance(c)).toBe(2450);
  });

  it('seedFromCreation keeps shield_name out of the head and body rows', () => {
    const c = insertCharacter();
    svc.seedFromCreation(c, makeChar({
      armor: {
        head_sp: { current: 11, max: 11 }, body_sp: { current: 11, max: 11 },
        head_name: 'Light Armorjack', body_name: 'Light Armorjack', shield_name: 'Bulletproof Shield',
      },
    }));
    const rows = svc.getInventory(c);
    const shieldRows = rows.filter(r => r.item_key === SHIELD_KEY);
    expect(shieldRows).toHaveLength(1);
    const others = rows.filter(r => r.item_key !== SHIELD_KEY);
    expect(others.length).toBeGreaterThan(0);
    for (const r of others) expect(JSON.parse(r.item_data)).not.toHaveProperty('shield_name');
    // #270: the catalog body armor is seeded from its catalog row; head entry falls to its only allowed slot (body),
    // so the first row is worn and the second (same slot) is not. The shield row stays unequipped.
    expect(others.map(r => r.equipped).sort()).toEqual([0, 1]);
    for (const r of others) {
      expect(r.slot).toBe('body');
      expect(JSON.parse(r.item_data)).toMatchObject({ sp: 11, covers: ['body'], slot: 'body' });
    }
    expect(shieldRows[0].equipped).toBe(0);
    // #473 (RAW p.97, p.185): the non-set pair is two purchases, plus the shield.
    expect(svc.getBalance(c)).toBe(2550 - 100 - 100 - 100);
  });

  // #473: the refund branch is gone. A catalog non-shield shield_name is neither seeded nor charged; the client's
  // money is ignored in catalog mode.
  it('seedFromCreation seeds no row for a catalog non-shield shield_name and charges nothing', () => {
    const c = insertCharacter();
    svc.seedFromCreation(c, makeChar({
      money: 2450,
      armor: { head_sp: { current: 0, max: 0 }, body_sp: { current: 0, max: 0 }, shield_name: 'Light Armorjack' },
    }));
    expect(svc.getInventory(c)).toEqual([]);
    expect(svc.getBalance(c)).toBe(2550);
  });

  // Payload mode (legacy export): the payload money is the balance, capped at the schema maximum; a non-shield
  // shield_name adds nothing.
  it('payload-mode seedFromCreation keeps a money of 100,000,000 and a non-shield adds nothing', () => {
    const c = insertCharacter();
    svc.seedFromCreation(c, makeChar({
      money: 100000000,
      armor: { head_sp: { current: 0, max: 0 }, body_sp: { current: 0, max: 0 }, shield_name: 'Light Armorjack' },
    }), { money: 'payload' });
    expect(svc.getBalance(c)).toBe(100000000);
    expect(svc.getInventory(c)).toEqual([]);
  });

  it('payload-mode seedFromCreation: 99,999,950 and 99,999,850 stay as sent (no refund)', () => {
    const a = insertCharacter();
    svc.seedFromCreation(a, makeChar({
      money: 99999950,
      armor: { head_sp: { current: 0, max: 0 }, body_sp: { current: 0, max: 0 }, shield_name: 'Light Armorjack' },
    }), { money: 'payload' });
    expect(svc.getBalance(a)).toBe(99999950);
    const b = insertCharacter();
    svc.seedFromCreation(b, makeChar({
      money: 99999850,
      armor: { head_sp: { current: 0, max: 0 }, body_sp: { current: 0, max: 0 }, shield_name: 'Light Armorjack' },
    }), { money: 'payload' });
    expect(svc.getBalance(b)).toBe(99999850);
  });

  it('MAX_CHARACTER_MONEY is the money schema maximum (100,000,000)', async () => {
    const { MAX_CHARACTER_MONEY, LibraryCharacterSchema } = await import('../../../shared/schemas/character-library.js');
    expect(MAX_CHARACTER_MONEY).toBe(100000000);
    expect(LibraryCharacterSchema.properties.money.maximum).toBe(100000000);
  });

  it('seedFromCreation rejects a shield_name missing from the catalog (cost unknown) and writes nothing', () => {
    const c = insertCharacter();
    let caught: unknown;
    try {
      svc.seedFromCreation(c, makeChar({
        money: 2450,
        armor: { head_sp: { current: 0, max: 0 }, body_sp: { current: 0, max: 0 }, shield_name: 'Nope' },
      }));
    } catch (e) { caught = e; }
    expect(caught).toBeInstanceOf(ValidationError);
    expect((caught as Error).message).toBe('Selected shield is not in the catalog. Choose the shield again.');
    expect(svc.getInventory(c)).toEqual([]);
    const money = db.getDatabase().prepare('SELECT COUNT(*) AS n FROM character_money WHERE character_id = ?').get(c) as { n: number };
    expect(money.n).toBe(0);
  });

  it('CharacterManager.create with an unknown shield_name rejects and leaves no character row', async () => {
    const manager = new CharacterManager(db, svc);
    const count = () => (db.getDatabase().prepare('SELECT COUNT(*) AS n FROM characters').get() as { n: number }).n;
    const before = count();
    await expect(manager.create({
      data: makeChar({ armor: { head_sp: { current: 0, max: 0 }, body_sp: { current: 0, max: 0 }, shield_name: 'Nope' } }),
    })).rejects.toThrow('Selected shield is not in the catalog. Choose the shield again.');
    expect(count()).toBe(before);

    const ok = await manager.create({
      data: makeChar({ armor: { head_sp: { current: 0, max: 0 }, body_sp: { current: 0, max: 0 }, shield_name: 'Bulletproof Shield' } }),
    });
    expect(count()).toBe(before + 1);
    expect(svc.getInventory(ok.id).map(r => r.item_key)).toEqual([SHIELD_KEY]);
  });
});
