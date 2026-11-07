// Issue #295 (plan: .omc/02_plans/resolved/issue-295.md, Phase 2).
// Rule: Core Rulebook PDF p.723 (destroyed until repaired if inorganic), PDF p.480 (repair to perfect condition;
// Premium = DV17, 1 Day). Fixture: temp expansionsDir/cyberpunk-red.json with the p.725 Bulletproof Shield
// { hp: 10, cost: 100, availability: 'premium' } and one body armor { sp: 11 }; real DatabaseService.
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { v4 as uuidv4 } from 'uuid';
import { DatabaseService } from '../database/sqlite.js';
import { GameDataService } from '../GameDataService.js';
import { InventoryService, type InventoryItem } from './InventoryService.js';
import { NotFoundError, ValidationError } from '../../../shared/errors.js';
import { shieldHp } from '../../../shared/data/shields.js';
import type { CyberpunkCharacter } from '../../../shared/types/character.js';

const SHIELD = { name: 'Bulletproof Shield', hp: 10, covers: ['body'], penalty: 0, cost: 100, availability: 'premium' };
const BODY_ARMOR = { name: 'Light Armorjack', sp: 11, covers: ['body'], penalty: 0, cost: 100, availability: 'premium' };
const SHIELD_KEY = 'armor:Bulletproof Shield';
const PREMIUM_HINT = { category: 'premium', dv: 17, time: '1 Day' };

let root: string;
let db: DatabaseService;
let svc: InventoryService;

const makeChar = (): CyberpunkCharacter => ({
  name: 'Test',
  role: 'Solo',
  stats: { INT: 5, REF: 5, DEX: 5, TECH: 5, COOL: 5, WILL: 5, LUCK: 5, MOVE: 5, BODY: 5, EMP: 5 },
  hp: { current: 25, max: 25 },
  skills: [], cyberware: [], gear: [], weapons: [],
});

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'inv-shield-repair-'));
  const expansionsDir = path.join(root, 'expansions');
  fs.mkdirSync(expansionsDir);
  fs.writeFileSync(path.join(expansionsDir, 'cyberpunk-red.json'), JSON.stringify({ armor: [SHIELD, BODY_ARMOR] }));
  db = new DatabaseService(path.join(root, 'test.sqlite'));
  const gameDataService = new GameDataService(undefined, { expansionsDir });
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
  category?: string; key?: string; name?: string; data: Record<string, unknown>;
  equipped?: 0 | 1; slot?: string | null; acquiredAt?: string;
}): string {
  const id = uuidv4();
  db.getDatabase().prepare(`
    INSERT INTO character_inventory (id, character_id, item_key, item_name, item_category, item_data, quantity, purchase_price, acquired_at, equipped, slot)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(id, characterId, opts.key ?? SHIELD_KEY, opts.name ?? 'Bulletproof Shield', opts.category ?? 'armor',
    JSON.stringify(opts.data), 1, 100, opts.acquiredAt ?? new Date().toISOString(),
    opts.equipped ?? 0, opts.slot ?? null);
  return id;
}

function getRow(id: string): InventoryItem {
  return db.getDatabase().prepare('SELECT * FROM character_inventory WHERE id = ?').get(id) as InventoryItem;
}

describe('InventoryService.repairShield', () => {
  it('restores a damaged shield to max: 3/10 -> 10/10', () => {
    const c = insertCharacter();
    const id = insertRow(c, { data: { ...SHIELD, current_hp: 3 }, equipped: 1, slot: 'shield' });
    expect(svc.repairShield(c, id)).toEqual({
      inventory_id: id, name: 'Bulletproof Shield',
      hp_before: 3, hp_after: 10, hp_max: 10, repaired: true, hint: PREMIUM_HINT,
    });
    expect(shieldHp(getRow(id).item_data)).toMatchObject({ current: 10, max: 10 });
  });

  it('restores a destroyed shield: 0/10 -> 10/10 and it stays equipped in slot shield', () => {
    const c = insertCharacter();
    const id = insertRow(c, { data: { ...SHIELD, current_hp: 0 }, equipped: 1, slot: 'shield' });
    expect(svc.repairShield(c, id)).toMatchObject({ hp_before: 0, hp_after: 10, repaired: true });
    const row = getRow(id);
    expect(row.equipped).toBe(1);
    expect(row.slot).toBe('shield');
  });

  it('repairs an unequipped shield', () => {
    const c = insertCharacter();
    const id = insertRow(c, { data: { ...SHIELD, current_hp: 4 } });
    expect(svc.repairShield(c, id).hp_after).toBe(10);
    expect(getRow(id).equipped).toBe(0);
  });

  it('is a no-op on a full shield (10/10): 200-style result, row not rewritten', () => {
    const c = insertCharacter();
    const id = insertRow(c, { data: SHIELD });
    const before = getRow(id).item_data;
    expect(svc.repairShield(c, id)).toMatchObject({ hp_before: 10, hp_after: 10, repaired: false });
    expect(getRow(id).item_data).toBe(before);
  });

  it("throws NotFoundError for another character's row (no cross-character write)", () => {
    const a = insertCharacter();
    const b = insertCharacter();
    const id = insertRow(b, { data: { ...SHIELD, current_hp: 3 } });
    expect(() => svc.repairShield(a, id)).toThrow(NotFoundError);
    expect(() => svc.repairShield(a, id)).toThrow('Inventory item not found');
    expect(JSON.parse(getRow(id).item_data).current_hp).toBe(3);
  });

  it('throws NotFoundError for an unknown inventory id', () => {
    const c = insertCharacter();
    expect(() => svc.repairShield(c, uuidv4())).toThrow(NotFoundError);
    expect(() => svc.repairShield(c, uuidv4())).toThrow('Inventory item not found');
  });

  it('throws ValidationError "Item is not a shield" for a body armor row and for a non-armor row', () => {
    const c = insertCharacter();
    const body = insertRow(c, { key: 'armor:Light Armorjack', name: 'Light Armorjack', data: BODY_ARMOR });
    expect(() => svc.repairShield(c, body)).toThrow(ValidationError);
    expect(() => svc.repairShield(c, body)).toThrow('Item is not a shield');
    const gear = insertRow(c, { category: 'gear', key: 'gear:Thing', name: 'Thing', data: { name: 'Thing', hp: 10, current_hp: 2 } });
    expect(() => svc.repairShield(c, gear)).toThrow(ValidationError);
    expect(() => svc.repairShield(c, gear)).toThrow('Item is not a shield');
    expect(JSON.parse(getRow(gear).item_data).current_hp).toBe(2);
  });

  it('interposing works again after repairing a destroyed shield', () => {
    const c = insertCharacter();
    const id = insertRow(c, { data: { ...SHIELD, current_hp: 0 }, equipped: 1, slot: 'shield' });
    expect(() => svc.damageEquippedShield(c, 3)).toThrow('Shield is destroyed');
    expect(svc.repairShield(c, id).hp_after).toBe(10);
    expect(svc.damageEquippedShield(c, 7)).toMatchObject({ hp_before: 10, hp_after: 3 });
  });

  it('returns hint null for a legacy row without availability', () => {
    const c = insertCharacter();
    const id = insertRow(c, { data: { name: 'Bulletproof Shield', hp: 10, covers: ['body'], penalty: 0, cost: 100, current_hp: 2 } });
    expect(svc.repairShield(c, id)).toMatchObject({ hp_after: 10, hint: null });
  });

  it('returns hint null for an unvalidated (snapshot-restored) availability', () => {
    const c = insertCharacter();
    for (const availability of [17, { x: 1 }, '__proto__']) {
      const id = insertRow(c, { data: { ...SHIELD, availability, current_hp: 2 } });
      const result = svc.repairShield(c, id);
      expect(result).toMatchObject({ hp_after: 10, hint: null });
      expect(JSON.stringify(result)).not.toContain('__proto__');
    }
  });

  it('refuses to rewrite an over-4KB restored row (cap re-check)', () => {
    const c = insertCharacter();
    const id = insertRow(c, { data: { ...SHIELD, current_hp: 2, notes: 'x'.repeat(5000) } });
    const before = getRow(id).item_data;
    expect(() => svc.repairShield(c, id)).toThrow(ValidationError);
    expect(() => svc.repairShield(c, id)).toThrow('Item data exceeds 4096 byte limit');
    expect(getRow(id).item_data).toBe(before);
  });

  it('applies the 4096 cap to UTF-8 bytes, not UTF-16 code units', () => {
    const c = insertCharacter();
    // 1500 x U+20AC = 1500 code units but 4500 UTF-8 bytes; the whole row is well under 4096 code units.
    const multi = insertRow(c, { data: { ...SHIELD, current_hp: 2, notes: '€'.repeat(1500) } });
    expect(getRow(multi).item_data.length).toBeLessThan(4096);
    const before = getRow(multi).item_data;
    expect(() => svc.repairShield(c, multi)).toThrow(ValidationError);
    expect(() => svc.repairShield(c, multi)).toThrow('Item data exceeds 4096 byte limit');
    expect(getRow(multi).item_data).toBe(before);

    // Same code-unit length in ASCII is 1500 bytes of notes: still repairable.
    const ascii = insertRow(c, { data: { ...SHIELD, current_hp: 2, notes: 'x'.repeat(1500) } });
    expect(svc.repairShield(c, ascii)).toMatchObject({ hp_after: 10, repaired: true });
  });
});

describe('InventoryService.getShieldStatus', () => {
  it('returns shields and shield_repair from one pass, same order', () => {
    const c = insertCharacter();
    const premium = insertRow(c, { data: SHIELD, acquiredAt: '2026-01-02T00:00:00.000Z' });
    const legacy = insertRow(c, {
      data: { name: 'Bulletproof Shield', hp: 10, covers: ['body'], penalty: 0, cost: 100 },
      acquiredAt: '2026-01-01T00:00:00.000Z',
    });
    insertRow(c, { key: 'armor:Light Armorjack', name: 'Light Armorjack', data: BODY_ARMOR });
    const status = svc.getShieldStatus(c);
    expect(status.shields).toEqual(svc.getShields(c));
    expect(status.shields.map(s => s.inventory_id)).toEqual([premium, legacy]);
    expect(status.shield_repair).toEqual([
      { inventory_id: premium, hint: PREMIUM_HINT },
      { inventory_id: legacy, hint: null },
    ]);
  });
});
