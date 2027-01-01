// #270 Phase 2 (plan .omc/02_plans/resolved/issue-270.md): inventory-side armor sources, ablation, recovery,
// armor equip slots and wizard armor seeding. Catalog rows are invented [EXAMPLE] data (RTG policy), written with
// writeSyntheticCore into a fresh dir under this file's DATA_DIR.
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'fs';
import path from 'path';
import { v4 as uuidv4 } from 'uuid';
import { DatabaseService } from '../database/sqlite.js';
import { GameDataService } from '../GameDataService.js';
import { InventoryService, type InventoryItem } from './InventoryService.js';
import { ValidationError } from '../../../shared/errors.js';
import { wornArmorParts } from '../../../shared/combat/armorSources.js';
import {
  SYNTHETIC_CORE, SYN_CYBER_SINGLE, SYN_SHIELD, synKey, writeSyntheticCore,
} from '../../../shared/data/__fixtures__/syntheticCatalog.js';
import type { CyberpunkCharacter } from '../../../shared/types/character.js';
import { installAverage } from './__fixtures__/installAverage.js';

const armorRow = (name: string, sp: number, covers: string[], extra: Record<string, unknown> = {}) => ({
  name, sp, penalty: 0, covers, cost: 50, availability: 'premium', description: '[EXAMPLE] invented armor.', ...extra,
});
const HEAD7 = armorRow('Example Head Shell', 7, ['head']);
const BODY4 = armorRow('Example Body Wrap', 4, ['body']);
const BODY11 = armorRow('Example Plate Vest', 11, ['body']);
const EITHER = armorRow('Example Hood Coat', 9, ['head', 'body']);
const SET = armorRow('Example Full Suit', 11, ['head', 'body'], { is_set: true });
// A catalog row carrying the keys a purchase must never store.
const CARRY = armorRow('Example Odd Vest', 6, ['body'], {
  head_sp: { current: 20, max: 20 }, body_sp: { current: 20, max: 20 }, current_sp: 1,
});
// Over the 4 KB item_data cap as a whole row (description + notes + flavorText).
const BIG = armorRow('Example Long Coat', 5, ['body'], {
  description: 'x'.repeat(2000), notes: 'y'.repeat(1000), flavorText: 'z'.repeat(2000),
});
const SKIN = {
  name: 'Example Skin Mesh', type: 'internal', humanity_loss: '2', cost: 500, install: 'clinic',
  description: '[EXAMPLE] Woven armor under the skin at SP7. Ablates like worn armor.',
};

const ARMOR = [HEAD7, BODY4, BODY11, EITHER, SET, CARRY, BIG, SYN_SHIELD];
/** Armor that needs a foundation. */
const PLATED = { ...SKIN, name: 'Example Plated Lens', type: 'cyberoptics', requires: 'Cybereye' };
const CYBERWARE = [...SYNTHETIC_CORE.cyberware, SKIN, PLATED];

let TEST_DIR: string;
let expansionsDir: string;
let db: DatabaseService;
let gameDataService: GameDataService;
let svc: InventoryService;

const makeChar = (overrides: Partial<CyberpunkCharacter> = {}): CyberpunkCharacter => ({
  name: 'Test', role: 'Solo',
  stats: { INT: 5, REF: 5, DEX: 5, TECH: 5, COOL: 5, WILL: 5, LUCK: 5, MOVE: 5, BODY: 5, EMP: 5 },
  hp: { current: 25, max: 25 },
  skills: [], cyberware: [], gear: [], weapons: [],
  ...overrides,
});

beforeEach(() => {
  TEST_DIR = fs.mkdtempSync(path.join(process.env.DATA_DIR!, 'inv-armor-'));
  expansionsDir = path.join(TEST_DIR, 'expansions');
  writeSyntheticCore(expansionsDir, { armor: ARMOR, cyberware: CYBERWARE });
  db = new DatabaseService(path.join(TEST_DIR, 'test.sqlite'));
  gameDataService = new GameDataService(undefined, { expansionsDir });
  gameDataService.init();
  svc = new InventoryService(db, gameDataService);
});

afterEach(() => {
  db.close();
  fs.rmSync(TEST_DIR, { recursive: true, force: true });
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
  category?: string; row?: { name: string }; key?: string; name?: string; data: Record<string, unknown>;
  equipped?: 0 | 1; slot?: string | null;
}): string {
  const id = uuidv4();
  const category = opts.category ?? 'armor';
  const name = opts.name ?? opts.row?.name ?? 'Example Row';
  const key = opts.key ?? `${category === 'armor' ? 'armor' : 'cyberware'}:${name.toLowerCase()}`;
  // acquired_at strictly increasing so source order is insertion order
  const acquiredAt = new Date(Date.UTC(2026, 0, 1, 0, 0, seq++)).toISOString();
  db.getDatabase().prepare(`
    INSERT INTO character_inventory (id, character_id, item_key, item_name, item_category, item_data, quantity, purchase_price, acquired_at, equipped, slot)
    VALUES (?, ?, ?, ?, ?, ?, 1, 50, ?, ?, ?)
  `).run(id, characterId, key, name, category, JSON.stringify(opts.data), acquiredAt, opts.equipped ?? 0, opts.slot ?? null);
  return id;
}

const getRow = (id: string): InventoryItem =>
  db.getDatabase().prepare('SELECT * FROM character_inventory WHERE id = ?').get(id) as InventoryItem;
const data = (id: string): Record<string, unknown> => JSON.parse(getRow(id).item_data) as Record<string, unknown>;
const armorRows = (c: string): InventoryItem[] => svc.getInventory(c).filter(r => r.item_category === 'armor');
const sourceSummary = (c: string) =>
  svc.getArmorSources(c).map(s => ({ name: s.name, kind: s.kind, covers: [...s.covers], current: s.current, max: s.max }));
const bestAt = (c: string, loc: 'head' | 'body'): number =>
  Math.max(0, ...svc.getArmorSources(c).filter(s => s.covers.includes(loc)).map(s => s.current));

/** Equipped head 7, equipped body 11, installed cyberware armor 7 (plus rows that must be excluded). */
function standardLoadout(c: string): { head: string; body: string; skin: string } {
  const head = insertRow(c, { row: HEAD7, data: { ...HEAD7 }, equipped: 1, slot: 'head' });
  const body = insertRow(c, { row: BODY11, data: { ...BODY11 }, equipped: 1, slot: 'body' });
  const skin = insertRow(c, { category: 'cyberware', row: SKIN, data: { name: SKIN.name, type: 'internal' }, equipped: 1 });
  return { head, body, skin };
}

describe('InventoryService armor sources (#270)', () => {
  it('getArmorSources returns equipped worn armor and installed cyberware armor only', () => {
    const c = insertCharacter();
    standardLoadout(c);
    insertRow(c, { row: BODY4, data: { ...BODY4 }, equipped: 0 }); // unequipped armor
    insertRow(c, { row: SYN_SHIELD, data: { ...SYN_SHIELD }, equipped: 1, slot: 'shield' }); // shield
    insertRow(c, { category: 'cyberware', row: SKIN, data: { name: SKIN.name }, equipped: 0 }); // uninstalled
    insertRow(c, { category: 'cyberware', row: SKIN, data: { name: SKIN.name, destroyed: true }, equipped: 1 }); // destroyed
    insertRow(c, { category: 'cyberware', row: SYN_CYBER_SINGLE, data: { name: SYN_CYBER_SINGLE.name }, equipped: 1 }); // not armor
    expect(sourceSummary(c)).toEqual([
      { name: HEAD7.name, kind: 'worn', covers: ['head'], current: 7, max: 7 },
      { name: BODY11.name, kind: 'worn', covers: ['body'], current: 11, max: 11 },
      { name: SKIN.name, kind: 'cyberware', covers: ['head'], current: 7, max: 7 },
      { name: SKIN.name, kind: 'cyberware', covers: ['body'], current: 7, max: 7 },
    ]);
    expect(svc.getArmorSources(c).every(s => typeof s.inventoryId === 'string')).toBe(true);
  });

  it('#764: cyberware armor without a valid place gives no SP', () => {
    const id = insertCharacter();
    // Two of a kind, as before #545: the earlier one is destroyed, the later one has no place
    for (const more of [{ destroyed: true }, {}]) insertRow(id, { category: 'cyberware', row: SKIN, data: { ...SKIN, ...more }, equipped: 1 });
    // An option whose foundation is gone
    insertRow(id, { category: 'cyberware', row: PLATED, data: { ...PLATED }, equipped: 1 });
    expect(svc.getArmorSources(id)).toEqual([]);
  });

  it('ablateArmor lowers every body source by 1 and persists current_sp', () => {
    const a = insertCharacter();
    const b = insertCharacter();
    const ids = standardLoadout(a);
    const other = standardLoadout(b);
    const changes = svc.ablateArmor(a, 'body');
    expect(changes).toEqual([
      { inventory_id: ids.body, name: BODY11.name, sp_before: 11, sp_after: 10 },
      { inventory_id: ids.skin, name: SKIN.name, location: 'body', sp_before: 7, sp_after: 6 },
    ]);
    expect(data(ids.body).current_sp).toBe(10);
    expect(data(ids.skin).current_sp).toEqual({ head: 7, body: 6 }); // #613
    expect(data(ids.head)).not.toHaveProperty('current_sp');
    // persisted: a fresh read sees the new values
    expect(sourceSummary(a).map(s => s.current)).toEqual([7, 10, 7, 6]);
    // another character's rows untouched
    for (const id of Object.values(other)) expect(data(id)).not.toHaveProperty('current_sp');
  });

  it('ablateArmor takes more when the ammunition says so, never below 0', () => {
    const c = insertCharacter();
    const body = insertRow(c, { row: BODY11, data: { ...BODY11, current_sp: 3 }, equipped: 1, slot: 'body' });
    expect(svc.ablateArmor(c, 'body', 2)).toEqual([{ inventory_id: body, name: BODY11.name, sp_before: 3, sp_after: 1 }]);
    svc.ablateArmor(c, 'body', 2);
    expect(data(body).current_sp).toBe(0);
  });

  it('ablateArmor skips a source already at 0', () => {
    const c = insertCharacter();
    const body = insertRow(c, { row: BODY11, data: { ...BODY11, current_sp: 0 }, equipped: 1, slot: 'body' });
    expect(svc.ablateArmor(c, 'body')).toEqual([]);
    expect(data(body).current_sp).toBe(0);
    expect(sourceSummary(c)).toHaveLength(1);
  });

  it('recoverCyberwareArmor raises cyberware only, never above max', () => {
    const c = insertCharacter();
    const body = insertRow(c, { row: BODY11, data: { ...BODY11, current_sp: 9 }, equipped: 1, slot: 'body' });
    const skin = insertRow(c, { category: 'cyberware', row: SKIN, data: { name: SKIN.name, current_sp: 6 }, equipped: 1 });
    expect(svc.recoverCyberwareArmor(c)).toEqual(['head', 'body'].map((location) => ({ inventory_id: skin, name: SKIN.name, location, sp_before: 6, sp_after: 7 })));
    expect(data(skin).current_sp).toBe(7);
    expect(svc.recoverCyberwareArmor(c)).toEqual([]);
    expect(data(skin).current_sp).toBe(7);
    expect(data(body).current_sp).toBe(9);
    // a large amount is capped at max
    db.getDatabase().prepare('UPDATE character_inventory SET item_data = ? WHERE id = ?')
      .run(JSON.stringify({ name: SKIN.name, current_sp: 2 }), skin);
    svc.recoverCyberwareArmor(c, 40);
    expect(data(skin).current_sp).toBe(7);
  });

  it('checkout never stores a catalog current_sp/head_sp/body_sp; a gone catalog row falls back to the stored sp only', () => {
    const c = insertCharacter();
    svc.adjustBalance(c, 1000, 'funds');
    const [row] = svc.checkout(c, [{ itemKey: synKey('armor', CARRY), quantity: 1 }], 'street').items;
    const stored = data(row.id);
    expect(stored).not.toHaveProperty('current_sp');
    expect(stored).not.toHaveProperty('head_sp');
    expect(stored).not.toHaveProperty('body_sp');
    expect(stored.sp).toBe(6);
    svc.setEquipped(c, row.id, true);
    expect(sourceSummary(c)).toEqual([{ name: CARRY.name, kind: 'worn', covers: ['body'], current: 6, max: 6 }]);

    // Remove the catalog row (expansion rewritten + reload): the stored row is not a legacy snapshot.
    fs.rmSync(path.join(expansionsDir, 'cyberpunk-red.json'));
    writeSyntheticCore(expansionsDir, { armor: [HEAD7, BODY4], cyberware: CYBERWARE });
    gameDataService.reloadGameData();
    expect(gameDataService.getItemByKey(synKey('armor', CARRY))).toBeUndefined();
    expect(wornArmorParts({ itemData: getRow(row.id).item_data, slot: 'body', catalogItem: null })).toEqual([{ loc: 'body', current: 6, max: 6 }]);
    expect(sourceSummary(c)).toEqual([{ name: CARRY.name, kind: 'worn', covers: ['body'], current: 6, max: 6 }]);
    const { sp: _sp, ...noSp } = stored;
    expect(wornArmorParts({ itemData: JSON.stringify(noSp), slot: 'body', catalogItem: null })).toEqual([]);
  });

  it('installCyberware and cloneInventory keep current_sp', () => {
    const c = insertCharacter();
    const skin = insertRow(c, { category: 'cyberware', row: SKIN, data: { name: SKIN.name, current_sp: 3 }, equipped: 0 });
    installAverage(svc, c, skin);
    expect(data(skin).current_sp).toBe(3);
    expect(sourceSummary(c)).toEqual(['head', 'body'].map((loc) => ({ name: SKIN.name, kind: 'cyberware', covers: [loc], current: 3, max: 7 })));
    const to = insertCharacter();
    svc.cloneInventory(c, to);
    const [copy] = svc.getInventory(to);
    expect(JSON.parse(copy.item_data).current_sp).toBe(3);
    expect(sourceSummary(to).map(s => s.current)).toEqual([3, 3]);
  });

  describe('a piece that covers head and body (#613)', () => {
    const suit = (c: string, more: object = {}) => insertRow(c, { row: SET, data: { ...SET, ...more }, equipped: 1, slot: 'set' });
    const skinOf = (c: string, more: object = {}) => insertRow(c, { category: 'cyberware', row: SKIN, data: { name: SKIN.name, ...more }, equipped: 1 });

    it('each location wears down by itself, also for a row from before', () => {
      const c = insertCharacter();
      const id = suit(c);
      expect(svc.ablateArmor(c, 'head')).toEqual([{ inventory_id: id, name: SET.name, location: 'head', sp_before: 11, sp_after: 10 }]);
      expect([bestAt(c, 'head'), bestAt(c, 'body')]).toEqual([10, 11]);
      svc.ablateArmor(c, 'body', 3);
      expect(data(id).current_sp).toEqual({ head: 10, body: 8 });
      const old = insertCharacter();
      const worn = suit(old, { current_sp: 5 });
      svc.ablateArmor(old, 'body');
      expect(data(worn).current_sp).toEqual({ head: 5, body: 4 });
      svc.ablateArmor(old, 'head');
      expect(data(worn).current_sp).toBe(4);
    });

    it('Armor Breaking takes its points from both, never below 0, and not from armor in the body', () => {
      const c = insertCharacter();
      const id = suit(c, { current_sp: { head: 1, body: 9 } });
      const skin = skinOf(c);
      expect(svc.ablateWorn(c, 2).map((x) => [x.location, x.sp_after])).toEqual([['head', 0], ['body', 7]]);
      expect(svc.ablateWorn(c, 2).map((x) => [x.location, x.sp_after])).toEqual([['body', 5]]);
      expect(data(id).current_sp).toEqual({ head: 0, body: 5 });
      expect(data(skin)).not.toHaveProperty('current_sp');
    });

    it('a rest gives both locations a point; a repair is dropped only when all of it is whole', () => {
      const c = insertCharacter();
      const skin = skinOf(c, { current_sp: { head: 5, body: 7 }, repair_job: { hours: 9, by: 'self' } });
      expect(svc.recoverCyberwareArmor(c).map((x) => [x.location, x.sp_before, x.sp_after])).toEqual([['head', 5, 6]]);
      expect(data(skin)).toMatchObject({ current_sp: { head: 6, body: 7 }, repair_job: { hours: 9 } });
      svc.recoverCyberwareArmor(c);
      expect(data(skin).current_sp).toBe(7);
      expect(data(skin)).not.toHaveProperty('repair_job');
    });

    it('a copy keeps both, and a second suit takes the first one off', () => {
      const c = insertCharacter();
      const first = suit(c, { current_sp: { head: 2, body: 9 } });
      const to = insertCharacter();
      svc.cloneInventory(c, to);
      expect(sourceSummary(to).map((s) => s.current)).toEqual([2, 9]);
      const second = insertRow(c, { row: SET, data: { ...SET } });
      expect(svc.setEquipped(c, second, true).unequipped.map((r) => r.id)).toEqual([first]);
      expect([bestAt(c, 'head'), bestAt(c, 'body')]).toEqual([11, 11]);
      expect(data(first).current_sp).toEqual({ head: 2, body: 9 });
    });
  });
});

describe('seedFromCreation armor (#270)', () => {
  it('seeds catalog armor worn, from the catalog row; cyberware armor gives the catalog description SP', () => {
    const c = insertCharacter();
    svc.seedFromCreation(c, makeChar({
      armor: { head_sp: { current: 20, max: 20 }, body_sp: { current: 20, max: 20 }, head_name: HEAD7.name, body_name: BODY4.name },
      cyberware: [
        { name: SKIN.name, type: 'internal', humanity_cost: 2, active: true },
        { name: 'Example Unknown Ware', type: 'internal', humanity_cost: 2, active: true },
      ],
    }));
    const rows = armorRows(c);
    expect(rows).toHaveLength(2);
    for (const r of rows) {
      expect(r.equipped).toBe(1);
      const d = JSON.parse(r.item_data);
      expect(d).toHaveProperty('sp');
      expect(d).toHaveProperty('covers');
      expect(d).not.toHaveProperty('head_sp');
      expect(d).not.toHaveProperty('body_sp');
    }
    // seeded rows share one acquired_at, so their order is by id: compare as a set
    expect(sourceSummary(c)).toHaveLength(4);
    expect(sourceSummary(c)).toEqual(expect.arrayContaining([
      { name: HEAD7.name, kind: 'worn', covers: ['head'], current: 7, max: 7 },
      { name: BODY4.name, kind: 'worn', covers: ['body'], current: 4, max: 4 },
      { name: SKIN.name, kind: 'cyberware', covers: ['head'], current: 7, max: 7 },
      { name: SKIN.name, kind: 'cyberware', covers: ['body'], current: 7, max: 7 },
    ]));
    expect(bestAt(c, 'head')).toBe(7);
    // 'Example Unknown Ware' has no catalog row: not armor
    expect(svc.getArmorSources(c).some(s => s.name === 'Example Unknown Ware')).toBe(false);
  });

  it('security: a seed with no catalog row stores {name, slot} only, so client SP gives body SP 0', () => {
    const c = insertCharacter();
    svc.seedFromCreation(c, makeChar({
      armor: { head_sp: { current: 0, max: 0 }, body_sp: { current: 20, max: 20 }, body_name: 'Example Unknown Vest' },
    }));
    const [row] = armorRows(c);
    expect(JSON.parse(row.item_data)).toEqual({ name: 'Example Unknown Vest', slot: 'body' });
    expect(row.equipped).toBe(1);
    expect(bestAt(c, 'body')).toBe(0);
    expect(svc.getArmorSources(c)).toEqual([]);
  });

  it('security: a legacy-shaped row with a live catalog row reads the catalog SP, not the snapshot', () => {
    const c = insertCharacter();
    insertRow(c, {
      row: BODY11, equipped: 1, slot: 'body',
      data: { head_sp: { current: 20, max: 20 }, body_sp: { current: 20, max: 20 }, body_name: BODY11.name, slot: 'body' },
    });
    expect(sourceSummary(c)).toEqual([{ name: BODY11.name, kind: 'worn', covers: ['body'], current: 11, max: 11 }]);
  });

  it('a head/body name naming a catalog shield seeds no armor row and no equipped shield', () => {
    const c = insertCharacter();
    svc.seedFromCreation(c, makeChar({
      armor: { head_sp: { current: 0, max: 0 }, body_sp: { current: 0, max: 0 }, head_name: SYN_SHIELD.name, body_name: SYN_SHIELD.name },
    }));
    expect(armorRows(c)).toEqual([]);
    const d = insertCharacter();
    svc.seedFromCreation(d, makeChar({
      armor: { head_sp: { current: 0, max: 0 }, body_sp: { current: 0, max: 0 }, head_name: HEAD7.name, body_name: SYN_SHIELD.name },
    }));
    expect(armorRows(d).map(r => [r.item_name, r.equipped])).toEqual([[HEAD7.name, 1]]);
  });

  it('seed slot: body-only armor named as head_name goes to body; a second body row is not worn', () => {
    const c = insertCharacter();
    svc.seedFromCreation(c, makeChar({
      armor: { head_sp: { current: 4, max: 4 }, body_sp: { current: 11, max: 11 }, head_name: BODY4.name, body_name: BODY11.name },
    }));
    const rows = armorRows(c);
    expect(rows.map(r => [r.item_name, r.slot, r.equipped])).toEqual(expect.arrayContaining([
      [BODY4.name, 'body', 1],
      [BODY11.name, 'body', 0],
    ]));
    expect(rows).toHaveLength(2);
  });

  it('seed of a catalog set is one worn set row; another row after it is not worn', () => {
    const c = insertCharacter();
    svc.seedFromCreation(c, makeChar({
      armor: { head_sp: { current: 11, max: 11 }, body_sp: { current: 11, max: 11 }, head_name: SET.name, body_name: SET.name },
    }));
    expect(armorRows(c).map(r => [r.slot, r.equipped])).toEqual([['set', 1]]);
    expect(bestAt(c, 'head')).toBe(11);
    expect(bestAt(c, 'body')).toBe(11);
  });

  it('over-cap catalog JSON stores the trimmed subset', () => {
    const c = insertCharacter();
    svc.seedFromCreation(c, makeChar({
      armor: { head_sp: { current: 0, max: 0 }, body_sp: { current: 5, max: 5 }, body_name: BIG.name },
    }));
    const [row] = armorRows(c);
    expect(JSON.parse(row.item_data)).toEqual({ name: BIG.name, sp: 5, covers: ['body'], penalty: 0, cost: 50, slot: 'body' });
    expect(row.equipped).toBe(1);
  });
});

describe('setEquipped armor slots (#270)', () => {
  it('re-equip of a seeded catalog-backed body row keeps body; equipping bought body armor evicts it', () => {
    const c = insertCharacter();
    svc.seedFromCreation(c, makeChar({
      armor: { head_sp: { current: 0, max: 0 }, body_sp: { current: 11, max: 11 }, body_name: BODY11.name },
    }));
    const [seeded] = armorRows(c);
    svc.setEquipped(c, seeded.id, false);
    expect(getRow(seeded.id).slot).toBeNull();
    const res = svc.setEquipped(c, seeded.id, true);
    expect(res.equipped.slot).toBe('body');
    expect(sourceSummary(c)).toEqual([{ name: BODY11.name, kind: 'worn', covers: ['body'], current: 11, max: 11 }]);
    svc.adjustBalance(c, 1000, 'funds');
    const [bought] = svc.checkout(c, [{ itemKey: synKey('armor', BODY4), quantity: 1 }], 'street').items;
    const ev = svc.setEquipped(c, bought.id, true);
    expect(ev.unequipped.map(u => u.id)).toEqual([seeded.id]);
    expect(getRow(seeded.id).equipped).toBe(0);
  });

  it('re-equip of a legacy-snapshot body row (no catalog row) keeps body, SP and coverage; bought body armor evicts it', () => {
    const c = insertCharacter();
    const legacy = insertRow(c, {
      key: 'armor:example gone vest', name: 'Example Gone Vest', equipped: 1, slot: 'body',
      data: { head_sp: { current: 0, max: 0 }, body_sp: { current: 11, max: 11 }, body_name: 'Example Gone Vest', slot: 'body' },
    });
    svc.setEquipped(c, legacy, false);
    expect(getRow(legacy).slot).toBeNull();
    expect(svc.setEquipped(c, legacy, true).equipped.slot).toBe('body');
    expect(sourceSummary(c)).toEqual([{ name: 'Example Gone Vest', kind: 'worn', covers: ['body'], current: 11, max: 11 }]);
    const bought = insertRow(c, { row: BODY4, data: { ...BODY4 } });
    expect(svc.setEquipped(c, bought, true).unequipped.map(u => u.id)).toEqual([legacy]);
  });

  it('either-slot: a legacy row hinted head re-equips to head and leaves body armor worn; no hint -> body', () => {
    const c = insertCharacter();
    const body = insertRow(c, { row: BODY11, data: { ...BODY11 }, equipped: 1, slot: 'body' });
    const hood = insertRow(c, {
      row: EITHER, slot: null,
      data: { head_sp: { current: 9, max: 9 }, body_sp: { current: 0, max: 0 }, head_name: EITHER.name, slot: 'head' },
    });
    const res = svc.setEquipped(c, hood, true);
    expect(res.equipped.slot).toBe('head');
    expect(res.unequipped).toEqual([]);
    expect(getRow(body).equipped).toBe(1);
    expect(svc.getArmorSources(c).find(s => s.name === EITHER.name)?.covers).toEqual(['head']);

    const d = insertCharacter();
    const hood2 = insertRow(d, { row: EITHER, slot: null, data: { name: EITHER.name } });
    expect(svc.setEquipped(d, hood2, true).equipped.slot).toBe('body');
  });

  it('forced slot: a helmet forced to set is refused (fixed text); either-slot armor forced head covers head only', () => {
    const c = insertCharacter();
    const helmet = insertRow(c, { row: HEAD7, data: { ...HEAD7 } });
    let caught: unknown;
    try { svc.setEquipped(c, helmet, true, 'set'); } catch (e) { caught = e; }
    expect(caught).toBeInstanceOf(ValidationError);
    expect((caught as Error).message).toBe('Armor cannot be worn in that slot');
    expect(getRow(helmet).equipped).toBe(0);
    expect(bestAt(c, 'body')).toBe(0);

    const hood = insertRow(c, { row: EITHER, data: { ...EITHER } });
    expect(svc.setEquipped(c, hood, true, 'head').equipped.slot).toBe('head');
    expect(svc.getArmorSources(c).find(s => s.name === EITHER.name)?.covers).toEqual(['head']);
    expect(bestAt(c, 'body')).toBe(0);
  });

  it('eviction reads coverage from the catalog row, not a stale column slot', () => {
    const c = insertCharacter();
    // a helmet whose column slot says 'set' (e.g. a forced slot before #270) covers only head
    const helmet = insertRow(c, { row: HEAD7, data: { ...HEAD7 }, equipped: 1, slot: 'set' });
    const vest = insertRow(c, { row: BODY11, data: { ...BODY11 } });
    expect(svc.setEquipped(c, vest, true).unequipped).toEqual([]);
    expect(getRow(helmet).equipped).toBe(1);
  });
});
