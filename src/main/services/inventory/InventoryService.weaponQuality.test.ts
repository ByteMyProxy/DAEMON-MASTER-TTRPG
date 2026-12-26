// #470 Phase 2 (plan .omc/02_plans/resolved/issue-470.md): worst worn-armor penalty, inventory weapon rows (attack
// lookup, jam split, clear-jam scope, status list) and the wizard weapon equip flag. Catalog rows are invented
// [EXAMPLE] data (RTG policy), merged into SYNTHETIC_CORE (an override replaces a whole category).
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'fs';
import path from 'path';
import { v4 as uuidv4 } from 'uuid';
import { DatabaseService } from '../database/sqlite.js';
import { GameDataService } from '../GameDataService.js';
import { InventoryService, type InventoryItem } from './InventoryService.js';
import { ConflictError, NotFoundError } from '../../../shared/errors.js';
import { SYNTHETIC_CORE, SYN_SHIELD, writeSyntheticCore } from '../../../shared/data/__fixtures__/syntheticCatalog.js';
import type { CyberpunkCharacter } from '../../../shared/types/character.js';

const JUNK_PISTOL = {
  name: '[EXAMPLE] Junk Pistol', type: 'ranged', damage: '2d6', rof: 2, magazine: 8, cost: 20, skill: 'Handgun',
  availability: 'cheap', quality: 'poor', description: '[EXAMPLE] invented weapon.',
};
const FINE_RIFLE = {
  name: '[EXAMPLE] Fine Rifle', type: 'ranged', damage: '5d6', rof: 1, magazine: 4, cost: 900, skill: 'Shoulder Arms',
  availability: 'expensive', quality: 'excellent', description: '[EXAMPLE] invented weapon.',
};
const JUNK_KNIFE = {
  name: '[EXAMPLE] Junk Knife', type: 'melee', damage: '1d6', rof: 2, cost: 10, skill: 'Melee Weapon',
  availability: 'cheap', quality: 'poor', description: '[EXAMPLE] invented weapon.',
};
const HEAVY_VEST = {
  name: '[EXAMPLE] Heavy Vest', sp: 12, penalty: -2, covers: ['body'], cost: 500, availability: 'expensive',
  description: '[EXAMPLE] invented armor.',
};
const STEEL_HELM = {
  name: '[EXAMPLE] Steel Helm', sp: 12, penalty: -4, covers: ['head'], cost: 500, availability: 'expensive',
  description: '[EXAMPLE] invented armor.',
};
const LEAD_BOX = {
  name: '[EXAMPLE] Lead Box', cost: 20, availability: 'cheap', category: 'tool', penalty: -9, description: '[EXAMPLE] invented gear.',
};
const SKIN = {
  name: '[EXAMPLE] Skin Mesh', type: 'internal', humanity_loss: '2', cost: 500, install: 'clinic',
  description: '[EXAMPLE] Woven armor under the skin at SP7.',
};

let TEST_DIR: string;
let db: DatabaseService;
let svc: InventoryService;

beforeEach(() => {
  TEST_DIR = fs.mkdtempSync(path.join(process.env.DATA_DIR!, 'inv-weapon-'));
  const expansionsDir = path.join(TEST_DIR, 'expansions');
  writeSyntheticCore(expansionsDir, {
    weapons: [...SYNTHETIC_CORE.weapons, JUNK_PISTOL, FINE_RIFLE, JUNK_KNIFE],
    armor: [...SYNTHETIC_CORE.armor, HEAVY_VEST, STEEL_HELM],
    cyberware: [...SYNTHETIC_CORE.cyberware, SKIN],
    gear: [...SYNTHETIC_CORE.gear, LEAD_BOX],
  });
  db = new DatabaseService(path.join(TEST_DIR, 'test.sqlite'));
  const gameDataService = new GameDataService(undefined, { expansionsDir });
  gameDataService.init();
  svc = new InventoryService(db, gameDataService);
});

afterEach(() => {
  db.close();
  fs.rmSync(TEST_DIR, { recursive: true, force: true });
});

const makeChar = (overrides: Partial<CyberpunkCharacter> = {}): CyberpunkCharacter => ({
  name: 'Test', role: 'Solo',
  stats: { INT: 5, REF: 5, DEX: 5, TECH: 5, COOL: 5, WILL: 5, LUCK: 5, MOVE: 5, BODY: 5, EMP: 5 },
  hp: { current: 25, max: 25 },
  skills: [], cyberware: [], gear: [], weapons: [],
  ...overrides,
});

function insertCharacter(): string {
  const id = uuidv4();
  const now = new Date().toISOString();
  db.getDatabase().prepare(
    'INSERT INTO characters (id, name, role, data, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)',
  ).run(id, 'Test', 'Solo', JSON.stringify(makeChar()), now, now);
  return id;
}

let seq = 0;
function insertRow(characterId: string, opts: {
  category: string; key: string; name: string; data: Record<string, unknown> | string;
  equipped?: 0 | 1; slot?: string | null; quantity?: number;
}): string {
  const id = uuidv4();
  const acquiredAt = new Date(Date.UTC(2026, 0, 1, 0, 0, seq++)).toISOString();
  const json = typeof opts.data === 'string' ? opts.data : JSON.stringify(opts.data);
  db.getDatabase().prepare(`
    INSERT INTO character_inventory (id, character_id, item_key, item_name, item_category, item_data, quantity, purchase_price, acquired_at, equipped, slot)
    VALUES (?, ?, ?, ?, ?, ?, ?, 50, ?, ?, ?)
  `).run(id, characterId, opts.key, opts.name, opts.category, json, opts.quantity ?? 1, acquiredAt, opts.equipped ?? 0, opts.slot ?? null);
  return id;
}

const weapon = (c: string, row: { name: string }, extra: Partial<Parameters<typeof insertRow>[1]> = {}) =>
  insertRow(c, { category: 'weapons', key: `weapons:${row.name}`, name: row.name, data: { ...row }, equipped: 1, ...extra });
const armor = (c: string, row: { name: string }, slot: string | null, equipped: 0 | 1 = 1) =>
  insertRow(c, { category: 'armor', key: `armor:${row.name}`, name: row.name, data: { ...row }, equipped, slot });

const getRow = (id: string): InventoryItem =>
  db.getDatabase().prepare('SELECT * FROM character_inventory WHERE id = ?').get(id) as InventoryItem;
const rowsOf = (c: string): InventoryItem[] =>
  db.getDatabase().prepare('SELECT * FROM character_inventory WHERE character_id = ? ORDER BY acquired_at, id').all(c) as InventoryItem[];

const HOLD = { injuries: [], body: null };

describe('getArmorPenalty (#470)', () => {
  it('only the worst equipped worn penalty applies, once', () => {
    const c = insertCharacter();
    armor(c, HEAVY_VEST, 'body');
    const helm = armor(c, STEEL_HELM, 'head');
    expect(svc.getArmorPenalty(c)).toBe(-4);
    db.getDatabase().prepare('UPDATE character_inventory SET equipped = 0, slot = NULL WHERE id = ?').run(helm);
    expect(svc.getArmorPenalty(c)).toBe(-2);
  });

  it('shields and cyberware armor carry none; no armor is 0', () => {
    const c = insertCharacter();
    expect(svc.getArmorPenalty(c)).toBe(0);
    insertRow(c, { category: 'armor', key: `armor:${SYN_SHIELD.name}`, name: SYN_SHIELD.name, data: { ...SYN_SHIELD, penalty: -3 }, equipped: 1, slot: 'shield' });
    expect(svc.getArmorPenalty(c)).toBe(0);
    insertRow(c, { category: 'cyberware', key: `cyberware:${SKIN.name}`, name: SKIN.name, data: { ...SKIN, penalty: -3 }, equipped: 1 });
    expect(svc.getArmorPenalty(c)).toBe(0);
  });

  it("a stored key naming another category's row gives no catalog penalty (#653)", () => {
    const c = insertCharacter();
    insertRow(c, { category: 'armor', key: `gear:${LEAD_BOX.name}`, name: '[EXAMPLE] Odd Plate', data: { sp: 5, penalty: -1 }, equipped: 1, slot: 'body' });
    expect(svc.getArmorPenalty(c)).toBe(-1);
  });

  it('a worn source carries its penalty', () => {
    const c = insertCharacter();
    armor(c, STEEL_HELM, 'head');
    expect(svc.getArmorSources(c).map(s => s.penalty)).toEqual([-4]);
  });
});

describe('attackWeapon (#470)', () => {
  it('returns the row, its catalog facts and jam state', () => {
    const c = insertCharacter();
    const id = weapon(c, FINE_RIFLE);
    const got = svc.attackWeapon(c, id, HOLD);
    expect(got.row.id).toBe(id);
    expect(got.facts).toEqual({ quality: 'excellent', damage: '5d6', rof: 1, skill: 'Shoulder Arms', kind: 'ranged' });
    expect(got.jammed).toBe(false);
  });

  it("another character's row, a non-weapon row or a missing row -> 404; unequipped -> 409", () => {
    const owner = insertCharacter();
    const other = insertCharacter();
    const id = weapon(owner, JUNK_PISTOL);
    expect(() => svc.attackWeapon(other, id, HOLD)).toThrow(NotFoundError);
    expect(() => svc.attackWeapon(other, id, HOLD)).toThrow('Inventory item');
    const helm = armor(owner, STEEL_HELM, 'head');
    expect(() => svc.attackWeapon(owner, helm, HOLD)).toThrow(NotFoundError);
    expect(() => svc.attackWeapon(owner, uuidv4(), HOLD)).toThrow(NotFoundError);
    const loose = weapon(owner, JUNK_KNIFE, { equipped: 0 });
    expect(() => svc.attackWeapon(owner, loose, HOLD)).toThrow(ConflictError);
    expect(() => svc.attackWeapon(owner, loose, HOLD)).toThrow('Weapon is not equipped');
  });
});

describe('markJammed (#470)', () => {
  it('splits one jammed unit off a stack; the remainder keeps equipped, slot and item_data', () => {
    const c = insertCharacter();
    const id = weapon(c, JUNK_PISTOL, { quantity: 3, slot: null });
    const before = getRow(id);
    const jammedId = svc.markJammed(c, before);
    expect(jammedId).not.toBe(id);
    const after = getRow(id);
    expect(after.quantity).toBe(2);
    expect(after.equipped).toBe(1);
    expect(after.slot).toBe(before.slot);
    expect(after.item_data).toBe(before.item_data);
    const copy = getRow(jammedId);
    expect(copy).toMatchObject({
      quantity: 1, equipped: before.equipped, slot: before.slot, item_key: before.item_key, item_name: before.item_name,
      item_category: before.item_category, purchase_price: before.purchase_price, acquired_at: before.acquired_at,
    });
    expect(JSON.parse(copy.item_data)).toEqual({ ...JUNK_PISTOL, jammed: true });
    const status = svc.getWeaponStatus(c, HOLD);
    expect(status.map(w => [w.inventory_id, w.jammed, w.quantity])).toEqual(expect.arrayContaining([
      [id, false, 2], [jammedId, true, 1],
    ]));
    expect(status).toHaveLength(2);
  });

  it('a single unit is marked in place', () => {
    const c = insertCharacter();
    const id = weapon(c, JUNK_KNIFE);
    expect(svc.markJammed(c, getRow(id))).toBe(id);
    expect(JSON.parse(getRow(id).item_data)).toEqual({ ...JUNK_KNIFE, jammed: true });
    expect(svc.attackWeapon(c, id, HOLD).jammed).toBe(true);
  });

  it('a stale stack (quantity already 1 in the DB) throws and inserts nothing', () => {
    const c = insertCharacter();
    const id = weapon(c, JUNK_PISTOL, { quantity: 3 });
    const stale = getRow(id);
    db.getDatabase().prepare('UPDATE character_inventory SET quantity = 1 WHERE id = ?').run(id);
    const snapshot = rowsOf(c);
    expect(() => svc.markJammed(c, stale)).toThrow(ConflictError);
    expect(rowsOf(c)).toEqual(snapshot);
  });

  it('over the 4 KB item_data cap -> ConflictError, nothing written; jamFits agrees', () => {
    const c = insertCharacter();
    const big = { ...JUNK_PISTOL, notes: 'x'.repeat(4096 - JSON.stringify({ ...JUNK_PISTOL, notes: '' }).length - 5) };
    const id = insertRow(c, { category: 'weapons', key: `weapons:${JUNK_PISTOL.name}`, name: JUNK_PISTOL.name, data: big, equipped: 1 });
    const row = getRow(id);
    expect(Buffer.byteLength(row.item_data)).toBeLessThanOrEqual(4096);
    expect(svc.jamFits(row)).toBe(false);
    expect(() => svc.markJammed(c, row)).toThrow('Weapon data too large to record a jam');
    expect(getRow(id).item_data).toBe(row.item_data);
    const small = weapon(c, JUNK_KNIFE);
    expect(svc.jamFits(getRow(small))).toBe(true);
  });
});

describe('clearJam (#470)', () => {
  it('clears once (was_jammed true, then false) and keeps every other key byte-equal', () => {
    const c = insertCharacter();
    const stored = '{"name":"[EXAMPLE] Junk Pistol","quality":"poor","jammed":true,"extra":{"b":2,"a":1}}';
    const id = insertRow(c, { category: 'weapon', key: `weapons:${JUNK_PISTOL.name}`, name: JUNK_PISTOL.name, data: stored, equipped: 1 });
    expect(svc.clearJam(c, id)).toEqual({ inventory_id: id, name: JUNK_PISTOL.name, was_jammed: true });
    const cleared = getRow(id).item_data;
    expect(cleared).toBe('{"name":"[EXAMPLE] Junk Pistol","quality":"poor","extra":{"b":2,"a":1}}');
    expect(svc.clearJam(c, id)).toEqual({ inventory_id: id, name: JUNK_PISTOL.name, was_jammed: false });
    expect(getRow(id).item_data).toBe(cleared);
  });

  it('armor, shields and foreign rows -> 404 with the row unchanged', () => {
    const c = insertCharacter();
    const other = insertCharacter();
    const vest = insertRow(c, { category: 'armor', key: `armor:${HEAVY_VEST.name}`, name: HEAVY_VEST.name, data: { ...HEAVY_VEST, current_sp: 3, jammed: true }, equipped: 1, slot: 'body' });
    const shield = insertRow(c, { category: 'armor', key: `armor:${SYN_SHIELD.name}`, name: SYN_SHIELD.name, data: { ...SYN_SHIELD, current_hp: 2, jammed: true }, equipped: 1, slot: 'shield' });
    const gun = weapon(c, JUNK_PISTOL, { data: { ...JUNK_PISTOL, jammed: true } });
    const before = rowsOf(c);
    expect(() => svc.clearJam(c, vest)).toThrow(NotFoundError);
    expect(() => svc.clearJam(c, shield)).toThrow(NotFoundError);
    expect(() => svc.clearJam(other, gun)).toThrow('Inventory item');
    expect(rowsOf(c)).toEqual(before);
  });
});

describe('getWeaponStatus (#470)', () => {
  it('returns at most 100 rows, equipped first, names cleaned', () => {
    const c = insertCharacter();
    for (let i = 0; i < 104; i++) weapon(c, JUNK_KNIFE, { equipped: 0 });
    const named = insertRow(c, {
      category: 'weapons', key: `weapons:${FINE_RIFLE.name}`, name: '[EXAMPLE] Fine\u200B Rifle\u200D', data: { ...FINE_RIFLE }, equipped: 1,
    });
    const list = svc.getWeaponStatus(c, HOLD);
    expect(list).toHaveLength(100);
    expect(list[0]).toEqual({
      inventory_id: named, name: '[EXAMPLE] Fine Rifle', rof: 1, range_names: ['[EXAMPLE] Fine Rifle'], damage: '5d6', skill: 'Shoulder Arms', kind: 'ranged',
      quality: 'excellent', jammed: false, equipped: true, quantity: 1, untracked: true,
    });
    expect(list.slice(1).every(w => !w.equipped && w.quality === 'poor' && w.kind === 'melee')).toBe(true);
  });

  it('a row without a catalog entry reads its own item_data; other categories are not listed', () => {
    const c = insertCharacter();
    const id = insertRow(c, {
      category: 'weapon', key: 'weapons:[EXAMPLE] Gone Gun', name: '[EXAMPLE] Gone Gun',
      data: { name: '[EXAMPLE] Gone Gun', type: 'ranged', damage: '3d6', quality: 'excellent' }, equipped: 1,
    });
    armor(c, STEEL_HELM, 'head');
    expect(svc.getWeaponStatus(c, HOLD)).toEqual([{
      inventory_id: id, name: '[EXAMPLE] Gone Gun', range_names: ['[EXAMPLE] Gone Gun'], damage: '3d6', kind: 'ranged', quality: 'excellent', jammed: false,
      equipped: true, quantity: 1, untracked: true,
    }]);
  });
});

describe('seedFromCreation weapon equip flag (#470)', () => {
  it('an equipped wizard weapon is seeded equipped = 1; an unequipped one 0', () => {
    const c = insertCharacter();
    svc.seedFromCreation(c, makeChar({
      weapons: [
        { name: JUNK_PISTOL.name, type: 'ranged', damage: '2d6', equipped: true },
        { name: JUNK_KNIFE.name, type: 'melee', damage: '1d6', equipped: false },
      ],
    }));
    const byName = new Map(rowsOf(c).filter(r => r.item_category === 'weapon').map(r => [r.item_name, r.equipped]));
    expect(byName.get(JUNK_PISTOL.name)).toBe(1);
    expect(byName.get(JUNK_KNIFE.name)).toBe(0);
  });

  it('a non-catalog wizard weapon stores only name and equip flag, never client damage/type', () => {
    const c = insertCharacter();
    svc.seedFromCreation(c, makeChar({
      weapons: [{ name: '[EXAMPLE] Homemade', type: 'ranged', damage: '20d12', equipped: true }],
    }));
    const row = rowsOf(c).find(r => r.item_category === 'weapon')!;
    expect(JSON.parse(row.item_data)).toEqual({ name: '[EXAMPLE] Homemade', equipped: true });
    expect(row.equipped).toBe(1);
    expect(svc.attackWeapon(c, row.id, HOLD).facts).toEqual({ quality: 'standard' });
  });

  it('a catalog-matched wizard weapon stores the catalog facts, not the client ones', () => {
    const c = insertCharacter();
    svc.seedFromCreation(c, makeChar({
      weapons: [{ name: FINE_RIFLE.name, type: 'melee', damage: '20d12', equipped: false }],
    }));
    const row = rowsOf(c).find(r => r.item_category === 'weapon')!;
    expect(JSON.parse(row.item_data)).toEqual({ ...FINE_RIFLE, source: 'cyberpunk-red', equipped: false });
    expect(row.equipped).toBe(0);
  });
});
