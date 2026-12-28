// #473 Phase 3: creation purchases become inventory rows priced by the server. Real SQLite + GameDataService over the
// synthetic catalog (writeSyntheticCore, [EXAMPLE] rows only) in this file's DATA_DIR.
import { atListPrice } from './__fixtures__/sale.js';
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'fs';
import path from 'path';
import { DatabaseService } from '../database/sqlite.js';
import { GameDataService } from '../GameDataService.js';
import { InventoryService } from './InventoryService.js';
import { CharacterManager } from '../character/CharacterManager.js';
import { getDataDir } from '../../utils/dataDir.js';
import { ValidationError } from '../../../shared/errors.js';
import { CREATION_ERRORS, CREATION_MAX_ROWS } from '../../../shared/schemas/moneyLimits.js';
import { VEHICLE_ERRORS } from '../../../shared/data/vehicles.js';
import {
  SYNTHETIC_CORE, SYN_AMMO, SYN_VEHICLE, SYN_ATTACHMENT, SYN_CYBER_FOUNDATION, SYN_CYBER_SINGLE, SYN_FASHION, SYN_GEAR, SYN_GEAR_2, SYN_PROGRAM_BOOSTER, SYN_PROGRAM_CYBERDECK, SYN_WEAPON_MELEE_LIGHT,
  writeSyntheticCore,
} from '../../../shared/data/__fixtures__/syntheticCatalog.js';
import type { CyberpunkCharacter } from '../../../shared/types/character.js';
import { legalBuild, legalStats } from '../../../shared/data/__fixtures__/legalCharacter.js';

const CRATE = { name: '[EXAMPLE] Cargo Crate', category: 'Tools', cost: 2080, availability: 'luxury', description: 'An invented crate.' };
const PRICEY = { name: '[EXAMPLE] Gold Lamp', category: 'Tools', cost: 2600, availability: 'luxury', description: 'An invented lamp.' };
const PRICEY_COAT = { name: '[EXAMPLE] Gold Coat', category: 'Jacket', style: '[EXAMPLE] Gilt', cost: 820, availability: 'luxury' };

let root: string;
let expansionsDir: string;
let db: DatabaseService;
let gds: GameDataService;
let inv: InventoryService;
let cm: CharacterManager;

// #476 R-S2: an invented per-room vehicle (seats and cost per room).
const BARGE = { name: '[EXAMPLE] Barge Cabin', cost: 1000, availability: 'very_expensive', seats: 3, per_room: true };

const gearOverrides = {
  gear: [SYN_GEAR, SYN_GEAR_2, CRATE, PRICEY],
  fashion: [...SYNTHETIC_CORE.fashion, PRICEY_COAT],
  vehicles: [SYN_VEHICLE, BARGE],
};

beforeEach(() => {
  root = fs.mkdtempSync(path.join(getDataDir(), 'inv-creation-'));
  expansionsDir = path.join(root, 'expansions');
  writeSyntheticCore(expansionsDir, gearOverrides);
  db = new DatabaseService(path.join(root, 'test.sqlite'));
  gds = new GameDataService(undefined, { expansionsDir });
  gds.init();
  inv = new InventoryService(db, gds);
  cm = new CharacterManager(db, inv);
});

afterEach(() => {
  db.close();
  fs.rmSync(root, { recursive: true, force: true });
});

const makeChar = (o: Partial<CyberpunkCharacter> = {}): CyberpunkCharacter => ({
  name: '[EXAMPLE] Vex', role: 'Netrunner',
  ...legalBuild({ BODY: 5, EMP: 5 }),
  cyberware: [], gear: [], weapons: [],
  ...o,
});
const tool = (name: string, cost = 0) => ({ name, cost, category: 'Tools' });
const program = (name: string) => ({ name, cost: 0, category: 'Program' });
const count = (table: string) => (db.getDatabase().prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n;

describe('seedFromCreation via CharacterManager.create (#473)', () => {
  it('gear lands on the Gear tab: catalog key, catalog price, unequipped (Bag), cash 2530', async () => {
    const c = await cm.create({ data: makeChar({ gear: [tool('Pocket Lamp')] }) });
    const [row] = inv.getInventory(c.id);
    expect(row).toMatchObject({
      item_category: 'gear', item_key: 'gear:Pocket Lamp', item_name: 'Pocket Lamp', purchase_price: 20, equipped: 0, quantity: 1,
    });
    expect(inv.getBalance(c.id)).toBe(2530);
  });

  it('tampered cost and money are ignored; cash = 2550 - equipment spend, written back to data.money', async () => {
    const c = await cm.create({
      data: makeChar({
        money: 100000000,
        gear: [tool('Fold Ladder'), program('Glimmerscan')],
        fashion: [{ name: 'Plain Weave Top', cost: 0 }],
      }),
    });
    const expected = 2550 - SYN_GEAR_2.cost - SYN_PROGRAM_BOOSTER.cost;
    expect(expected).toBe(2380);
    expect(inv.getBalance(c.id)).toBe(2380);
    expect(c.data.money).toBe(2380);
    expect((await cm.get(c.id))!.data.money).toBe(2380);
    const rows = inv.getInventory(c.id);
    const fashion = rows.find(r => r.item_name === SYN_FASHION.name)!;
    expect(fashion).toMatchObject({ item_category: 'fashion', item_key: `fashion:${SYN_FASHION.name}`, purchase_price: null });
    expect(JSON.parse(fashion.item_data).cost).toBe(SYN_FASHION.cost);
    expect(rows.find(r => r.item_name === 'Glimmerscan')).toMatchObject({ item_category: 'programs', purchase_price: 120 });
    const seed = inv.getTransactions(c.id).find(t => t.type === 'seed')!;
    expect(seed).toMatchObject({ amount: 0, balance_after: 2380 });
  });

  it('S1: an equipment spend over 2550 is refused with the fixed 400 and nothing is written', async () => {
    const before = ['characters', 'character_money', 'character_inventory', 'character_transactions'].map(count);
    const err = await cm.create({ data: makeChar({ gear: [tool(PRICEY.name)] }) }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ValidationError);
    expect((err as Error).message).toBe(CREATION_ERRORS.BUDGET);
    expect(['characters', 'character_money', 'character_inventory', 'character_transactions'].map(count)).toEqual(before);
  });

  it('#474 review: more than CREATION_MAX_ROWS seeded rows is refused with fixed text and nothing is written', async () => {
    const entries = Math.floor(CREATION_MAX_ROWS / 10) + 1;
    const gear = Array.from({ length: entries }, () => ({ name: SYN_ATTACHMENT.name, cost: 0, category: 'Weapon Attachment', quantity: 10 }));
    const before = ['characters', 'character_money', 'character_inventory', 'character_transactions'].map(count);
    await expect(cm.create({ data: makeChar({ gear }) })).rejects.toThrow(CREATION_ERRORS.TOO_MANY_ITEMS);
    expect(['characters', 'character_money', 'character_inventory', 'character_transactions'].map(count)).toEqual(before);
  });

  it('#476 R-S2: a per-room vehicle gear entry is refused with the fixed 400 and nothing is written', async () => {
    expect(gds.getItemByKey(`vehicles:${BARGE.name}`)?.item).toMatchObject({ per_room: true });
    const before = ['characters', 'character_money', 'character_inventory', 'character_transactions'].map(count);
    const err = await cm.create({ data: makeChar({ gear: [tool(BARGE.name)] }) }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ValidationError);
    expect((err as Error).message).toBe(VEHICLE_ERRORS.PER_ROOM);
    expect(['characters', 'character_money', 'character_inventory', 'character_transactions'].map(count)).toEqual(before);
  });

  it('#669: a vehicle named by a gear entry is charged at its catalog price', async () => {
    expect(SYN_VEHICLE.cost).toBeLessThanOrEqual(2550);
    const c = await cm.create({ data: makeChar({ gear: [tool(SYN_VEHICLE.name)] }) });
    expect(inv.getInventory(c.id)[0]).toMatchObject({ item_category: 'vehicles', purchase_price: SYN_VEHICLE.cost });
    expect(inv.getBalance(c.id)).toBe(2550 - SYN_VEHICLE.cost);
  });

  const coat = { name: PRICEY_COAT.name, cost: 0 };

  it('#481: fashion over 800 is paid from the equipment money, and only that part is resale value', async () => {
    const c = await cm.create({ data: makeChar({ fashion: [{ name: SYN_FASHION.name, cost: 0 }, coat] }) });
    const over = SYN_FASHION.cost + PRICEY_COAT.cost - 800;
    expect(over).toBe(40);
    expect(inv.getBalance(c.id)).toBe(2550 - over);
    expect(c.data.money).toBe(2550 - over);
    const price = (name: string) => inv.getInventory(c.id).find(r => r.item_name === name)!.purchase_price;
    expect(price(SYN_FASHION.name)).toBeNull();
    expect(price(PRICEY_COAT.name)).toBe(over);
  });

  it('#481: a build the two budgets cannot pay together is refused and nothing is written', async () => {
    const before = count('characters');
    await expect(cm.create({ data: makeChar({ gear: [tool(CRATE.name)], fashion: [coat, coat] }) }))
      .rejects.toThrow(CREATION_ERRORS.BUDGET);
    await expect(cm.create({ data: makeChar({ fashion: [coat, coat, coat, coat, coat] }) })).rejects.toThrow(CREATION_ERRORS.BUDGET);
    expect(count('characters')).toBe(before);
    expect(count('character_inventory')).toBe(0);
  });

  it('#481: gear and ammunition bought three times are one row of 3 at the unit price', async () => {
    const c = await cm.create({
      data: makeChar({ gear: [
        { ...tool(SYN_GEAR.name), quantity: 3 },
        { name: SYN_AMMO.name, cost: 0, category: 'Ammunition', ammo_type: 'bullet', quantity: 3 },
      ] }),
    });
    expect(inv.getInventory(c.id).map(r => [r.item_name, r.quantity, r.purchase_price])).toEqual(
      expect.arrayContaining([[SYN_GEAR.name, 3, SYN_GEAR.cost], [SYN_AMMO.name, 3, SYN_AMMO.cost]]),
    );
    expect(inv.getBalance(c.id)).toBe(2550 - 3 * SYN_GEAR.cost - 3 * SYN_AMMO.cost);
  });

  it.each([
    ['equipment only', { gear: [tool(CRATE.name), tool('Pocket Lamp')], fashion: [{ name: 'Plain Weave Top', cost: 0 }] }, 0],
    ['stacks and fashion over 800', {
      gear: [{ ...tool('Pocket Lamp'), quantity: 10 }, { name: SYN_AMMO.name, cost: 0, category: 'Ammunition', ammo_type: 'bullet' as const, quantity: 7 }],
      fashion: [{ name: 'Plain Weave Top', cost: 0 }, coat, coat],
    }, 2550 - 450 - 200 - 70 - 860],
  ])('S1: what was paid for every row of a build (%s) adds up to exactly 2550; it sells for the listed prices (#621)', async (_label, bought, cash) => {
    const c = await cm.create({
      data: makeChar({ cyberware: [{ name: SYN_CYBER_FOUNDATION.name, type: 'neuralware', humanity_cost: 7, active: true }], ...bought }),
    });
    expect(inv.getBalance(c.id)).toBe(cash);
    const rows = inv.getInventory(c.id);
    expect(cash + rows.reduce((sum, r) => sum + (r.purchase_price ?? 0) * r.quantity, 0)).toBe(2550);
    const listed = rows.reduce((sum, r) => sum + (inv.worthOf(c.id, r.id).price ?? 0), 0);
    for (const row of rows) {
      if (row.item_category === 'cyberware' && row.equipped === 1) inv.uninstallCyberware(c.id, row.id);
      inv.sellItem(c.id, row.id, atListPrice);
    }
    expect(inv.getInventory(c.id)).toEqual([]);
    expect(inv.getBalance(c.id)).toBe(cash + listed);
    expect(listed).toBeGreaterThan(2550 - cash); // the fashion money too
  });

  it('S4: seeded cyberware stores the catalog row, never the client humanity_cost', async () => {
    const c = await cm.create({
      data: makeChar({ cyberware: [{ name: SYN_CYBER_FOUNDATION.name, type: 'x', humanity_cost: 0, active: true, installed_in: 'x' }] }),
    });
    const [row] = inv.getInventory(c.id);
    const data = JSON.parse(row.item_data);
    expect(data).not.toHaveProperty('humanity_cost');
    expect(data).toMatchObject({ name: SYN_CYBER_FOUNDATION.name, humanity_loss: SYN_CYBER_FOUNDATION.humanity_loss, active: true, installed_in: 'x' });
    expect(row).toMatchObject({ purchase_price: SYN_CYBER_FOUNDATION.cost, equipped: 1, slot: null });
  });

  it('S3: unpriced rows gain no catalog stats after a later import defines them', async () => {
    const c = await cm.create({
      data: makeChar({
        weapons: [{ name: '[EXAMPLE] Late Blade', type: 'melee', damage: '9d6', equipped: true }],
        armor: { head_sp: { current: 0, max: 0 }, body_sp: { current: 0, max: 0 }, body_name: '[EXAMPLE] Ghost Vest' },
        gear: [tool('Practice Deck'), program('[EXAMPLE] Ghost Prog')],
      }),
    });
    const rows = inv.getInventory(c.id);
    const blade = rows.find(r => r.item_name === '[EXAMPLE] Late Blade')!;
    const vest = rows.find(r => r.item_name === '[EXAMPLE] Ghost Vest')!;
    const prog = rows.find(r => r.item_name === '[EXAMPLE] Ghost Prog')!;
    expect([blade.item_key, vest.item_key, prog.item_key]).toEqual([
      'unpriced:weapons:[EXAMPLE] Late Blade', 'unpriced:armor:[EXAMPLE] Ghost Vest', 'unpriced:programs:[EXAMPLE] Ghost Prog',
    ]);
    expect([blade.purchase_price, vest.purchase_price, prog.purchase_price]).toEqual([null, null, null]);
    expect(prog.equipped).toBe(0);
    expect(rows.find(r => r.item_name === 'Practice Deck')!.equipped).toBe(1);
    // Cash: only the deck was priced.
    expect(inv.getBalance(c.id)).toBe(2550 - 400);

    // A sourcebook import now defines all three.
    writeSyntheticCore(expansionsDir, {
      ...gearOverrides,
      weapons: [...SYNTHETIC_CORE.weapons, {
        name: '[EXAMPLE] Late Blade', type: 'melee', damage: '4d6', rof: 1, cost: 500, skill: 'Melee Weapon', concealable: false,
        availability: 'luxury', quality: 'excellent', description: 'Invented.',
      }],
      armor: [...SYNTHETIC_CORE.armor, { name: '[EXAMPLE] Ghost Vest', sp: 11, penalty: 0, covers: ['body'], cost: 500, availability: 'luxury' }],
      programs: [...SYNTHETIC_CORE.programs, {
        name: '[EXAMPLE] Ghost Prog', type: 'booster', class: 'Booster', cost: 100, availability: 'premium', slot_cost: 1,
        stats: { atk: 0, def: 0, rez: 5 }, effect: 'Invented.',
      }],
    });
    gds.reloadGameData();
    expect(gds.getItemByKey('weapons:[EXAMPLE] Late Blade')).toBeDefined();

    expect(inv.attackWeapon(c.id, blade.id, { injuries: [], body: null }).facts.damage).toBeUndefined();
    expect(inv.getArmorSources(c.id)).toEqual([]);
  });

  it('S5: payload mode stores no resale price on any seeded row (weapons too); balance = data.money', async () => {
    const c = await cm.create(
      {
        data: makeChar({
          money: 1234, gear: [{ ...tool('Pocket Lamp'), quantity: 3 }], fashion: [{ name: 'Plain Weave Top', cost: 0 }, coat],
          weapons: [{ name: SYN_WEAPON_MELEE_LIGHT.name, type: 'melee', damage: '1d6', equipped: true }],
        }),
      },
      { seedMoney: 'payload' },
    );
    const rows = inv.getInventory(c.id);
    expect(rows).toHaveLength(4);
    const weapon = rows.find(r => r.item_category === 'weapon');
    expect(weapon?.item_key).toBe(`weapons:${SYN_WEAPON_MELEE_LIGHT.name}`);
    expect(weapon?.purchase_price).toBeNull();
    expect(rows.map(r => r.purchase_price)).toEqual([null, null, null, null]);
    expect(inv.getBalance(c.id)).toBe(1234);
    expect(c.data.money).toBe(1234);
  });

  // Security review: a catalog name in another canonical spelling (trailing space, fullwidth) is the catalog item.
  const fullwidth = (t: string) => t.replace(/[!-~]/g, ch => String.fromCharCode(ch.charCodeAt(0) + 0xfee0));
  it.each([
    ['a trailing space', `${SYN_CYBER_FOUNDATION.name} `],
    ['fullwidth letters', fullwidth(SYN_CYBER_FOUNDATION.name)],
  ])('cyberware named with %s is charged its catalog price under the priced key', async (_label, name) => {
    const c = await cm.create({ data: makeChar({ cyberware: [{ name, type: 'neuralware', humanity_cost: 0, active: true }] }) });
    const [row] = inv.getInventory(c.id);
    expect(row.item_key).toBe(`cyberware:${name}`);
    expect(row.purchase_price).toBe(SYN_CYBER_FOUNDATION.cost);
    expect(inv.getBalance(c.id)).toBe(2550 - SYN_CYBER_FOUNDATION.cost);
  });

  it('S6: update keeps the stored money', async () => {
    const c = await cm.create({ data: makeChar({ gear: [tool('Fold Ladder'), program('Glimmerscan')], fashion: [{ name: 'Plain Weave Top', cost: 0 }] }) });
    expect(c.data.money).toBe(2380);
    const updated = await cm.update(c.id, { data: { ...c.data, money: 100000000 } });
    expect(updated.data.money).toBe(2380);
    expect((await cm.get(c.id))!.data.money).toBe(2380);
  });

  it('S6: update drops a client money when none is stored', async () => {
    const c = await cm.create({ data: makeChar() }, { skipInventorySeed: true });
    expect(c.data).not.toHaveProperty('money');
    const updated = await cm.update(c.id, { data: { ...c.data, money: 5000 } });
    expect(updated.data).not.toHaveProperty('money');
  });
});

describe('seedFromCreation: cyberware STAT minimum (#477, R-S4)', () => {
  const KIT = { name: '[EXAMPLE] Muscle Graft Kit', type: 'borgware', description: 'Multiple installations stack.', humanity_loss: '2', cost: 100, install: 'clinic' };
  const FRAME = {
    name: '[EXAMPLE] Frame Omega', type: 'borgware', humanity_loss: '4', cost: 500, install: 'clinic',
    requires: 'BODY 8 and 2 [EXAMPLE] Muscle Graft Kits',
  };
  const frameEntry = { name: FRAME.name, type: 'borgware', humanity_cost: 4, active: true, installed_in: 'Cyberarm' };

  function withFrame(): void {
    db.close();
    fs.rmSync(root, { recursive: true, force: true });
    root = fs.mkdtempSync(path.join(getDataDir(), 'inv-creation-frame-'));
    expansionsDir = path.join(root, 'expansions');
    writeSyntheticCore(expansionsDir, { ...gearOverrides, cyberware: [...SYNTHETIC_CORE.cyberware, KIT, FRAME] });
    db = new DatabaseService(path.join(root, 'test.sqlite'));
    gds = new GameDataService(undefined, { expansionsDir });
    gds.init();
    inv = new InventoryService(db, gds);
    cm = new CharacterManager(db, inv);
  }

  /** A characters row, then the seed called directly (so a payload the character Ajv would refuse can be tried). */
  function seed(stats: Record<string, unknown> | undefined): { id: string; balance: number } {
    const id = crypto.randomUUID();
    const now = new Date().toISOString();
    db.getDatabase().prepare('INSERT INTO characters (id, name, role, data, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)')
      .run(id, 'Frame', 'Solo', '{}', now, now);
    const data = { ...makeChar({ cyberware: [frameEntry as never] }), stats: stats as never };
    const out = inv.seedFromCreation(id, data);
    return { id, balance: out!.balance };
  }

  const frameRow = (id: string) => inv.getInventory(id).find(r => r.item_name === FRAME.name)!;

  it.each([
    ['BODY 7', { EMP: 5, BODY: 7 }],
    ['a string BODY', { EMP: 5, BODY: '9' }],
    ['no BODY', { EMP: 5 }],
  ])('%s: the frame is bought (price charged) but seeded uninstalled with no installed_in', (_label, stats) => {
    withFrame();
    const installed = seed({ EMP: 5, BODY: 9 });
    const refused = seed(stats);
    const row = frameRow(refused.id);
    expect(row).toMatchObject({ equipped: 0, slot: null, purchase_price: 500, item_key: `cyberware:${FRAME.name}` });
    const data = JSON.parse(row.item_data) as Record<string, unknown>;
    for (const k of ['active', 'location', 'installed_in']) expect(Object.prototype.hasOwnProperty.call(data, k)).toBe(false);
    expect(refused.balance).toBe(installed.balance);
    expect(refused.balance).toBe(2550 - 500);
  });

  it('two copies of a repeatable piece and the frame that needs them are all installed (#545)', async () => {
    withFrame();
    const kit = { name: KIT.name, type: 'borgware', humanity_cost: 2, active: true };
    const c = await cm.create({ data: makeChar({ stats: legalStats({ BODY: 8 }), cyberware: [kit, kit, { ...frameEntry, installed_in: undefined }] }) });
    const rows = inv.getInventory(c.id).filter(r => r.item_category === 'cyberware');
    expect(rows.map(r => r.equipped)).toEqual([1, 1, 1]);
    expect(inv.cyberwareStates(c.id).every(s => s.working)).toBe(true);
  });

  it('BODY 9: the frame is seeded installed', () => {
    withFrame();
    const { id } = seed({ EMP: 5, BODY: 9 });
    expect(frameRow(id).equipped).toBe(1);
  });

  it('a row without stat_min is unaffected (CharacterManager.create path)', async () => {
    withFrame();
    const c = await cm.create({ data: makeChar({ stats: legalStats({ BODY: 2 }), cyberware: [{ name: KIT.name, type: 'borgware', humanity_cost: 2, active: true }] }) });
    const kit = inv.getInventory(c.id).find(r => r.item_name === KIT.name)!;
    expect(kit.equipped).toBe(1);
  });
});

describe('Option Slots at creation (#544)', () => {
  const GLANDS = [1, 2, 3].map((n) => ({ name: `[EXAMPLE] Gland ${n}`, type: 'internal', humanity_loss: '1', cost: 10, install: 'clinic', slot_cost: 3 }));
  const LENSES = [1, 2].map((n) => ({ name: `[EXAMPLE] Lens ${n}`, type: 'cyberoptics', humanity_loss: '1', cost: 10, install: 'clinic', requires: '[EXAMPLE] Visor' }));
  const VISOR = { name: '[EXAMPLE] Visor', type: 'cyberoptics', humanity_loss: '1', cost: 10, install: 'clinic', foundational: true, slots_provided: 1 };
  const chosen = [
    ...GLANDS.map((g) => ({ name: g.name, type: 'internal', humanity_cost: 1, active: true })),
    ...[VISOR, ...LENSES].map((l) => ({ name: l.name, type: 'cyberoptics', humanity_cost: 1, active: true, ...(l === VISOR ? {} : { installed_in: VISOR.name }) })),
    { name: SYN_CYBER_SINGLE.name, type: 'fashionware', humanity_cost: 0, active: true },
  ];
  const seeded = async (opts?: { seedMoney: 'payload' }) => {
    writeSyntheticCore(expansionsDir, { ...gearOverrides, cyberware: [...SYNTHETIC_CORE.cyberware, ...GLANDS, VISOR, ...LENSES] });
    gds.reloadGameData();
    const c = await cm.create({ data: makeChar({ cyberware: chosen as never }) }, opts);
    return inv.getInventory(c.id).filter((r) => r.item_category === 'cyberware').map((r) => [r.item_name, r.equipped, r.item_data] as const);
  };

  it('a piece that finds no free slots is bought and stays uninstalled; the earlier ones and other locations keep theirs', async () => {
    const rows = await seeded();
    expect(new Set(rows.filter(([, equipped]) => equipped === 0).map(([name]) => name))).toEqual(new Set([GLANDS[2].name, LENSES[1].name]));
    expect(rows).toHaveLength(chosen.length);
    for (const [, equipped, data] of rows) expect(Object.hasOwn(JSON.parse(data), 'active')).toBe(equipped === 1);
  });

  it('an exported character keeps what it had installed', async () => {
    expect((await seeded({ seedMoney: 'payload' })).every(([, equipped]) => equipped === 1)).toBe(true);
  });
});

describe('what is on the deck at creation (#567)', () => {
  const ARM = { name: 'Cyberarm', type: 'cyberlimbs', humanity_loss: '1d6', cost: 100, install: 'clinic', foundational: true, slots_provided: 4, limb_type: 'arm' };
  const OPTION = { name: 'Cyberdeck', type: 'cyberlimbs', humanity_loss: '1d6', cost: 100, install: 'clinic', requires: 'Cyberarm', slot_cost: 3, limb_type: 'arm' };
  const DECK = { ...SYN_PROGRAM_CYBERDECK, cost: 100, slots: 2 };
  const DEMON = { name: '[EXAMPLE] Imp', type: 'demon', cost: 10, availability: 'cheap', effect: 'Invented.' };
  const armed = [
    { name: 'Cyberarm', type: 'cyberlimbs', humanity_cost: 3, active: true, location: 'left' },
    { name: 'Cyberdeck', type: 'cyberlimbs', humanity_cost: 3, active: true, installed_in: 'Cyberarm:left' },
  ] as never;
  const create = async (over: Partial<CyberpunkCharacter>) => {
    writeSyntheticCore(expansionsDir, {
      cyberware: [...SYNTHETIC_CORE.cyberware, ARM, OPTION], programs: [...SYNTHETIC_CORE.programs.filter((p) => p.name !== DECK.name), DECK, DEMON],
    } as never);
    gds.reloadGameData();
    const rows = inv.getInventory((await cm.create({ data: makeChar(over) })).id);
    const of = (name: string, category = 'programs') => rows.filter((r) => r.item_name === name && r.item_category === category);
    return { of, on: (r: { item_data: string }) => (JSON.parse(r.item_data) as { installed_on?: string }).installed_on };
  };
  const glimmers = (n: number) => Array.from({ length: n }, () => program(SYN_PROGRAM_BOOSTER.name));

  it('programs go on the first deck while they fit, ready to use; a Demon never', async () => {
    const { of, on } = await create({ gear: [program(DEMON.name), program(DECK.name), ...glimmers(3)] });
    const [deck] = of(DECK.name);
    expect(deck.equipped).toBe(1);
    expect(of(SYN_PROGRAM_BOOSTER.name).map((r) => [r.equipped, on(r)]).sort()).toEqual([[0, undefined], [1, deck.id], [1, deck.id]]);
    expect(of(SYN_PROGRAM_BOOSTER.name).some((r) => r.item_data.includes('deck_job'))).toBe(false);
    expect(of(DEMON.name)[0].equipped).toBe(0);
  });

  it('a Cyberarm option takes the deck in and gives one more slot', async () => {
    const { of, on } = await create({ cyberware: armed, gear: [program(DECK.name), ...glimmers(3)] });
    const [deck] = of(DECK.name);
    expect(JSON.parse(deck.item_data)).toMatchObject({ in_cyberarm: 'left' });
    expect(of('Cyberdeck', 'cyberware')[0]).toMatchObject({ equipped: 1, slot: 'left' });
    expect(of(SYN_PROGRAM_BOOSTER.name).map(on)).toEqual([deck.id, deck.id, deck.id]);
  });

  it('without a deck the option is bought but not installed', async () => {
    const { of } = await create({ cyberware: armed });
    const [option] = of('Cyberdeck', 'cyberware');
    expect(option).toMatchObject({ equipped: 0, slot: null });
    // #764: it was never installed, so its price still covers that
    for (const key of ['active', 'location', 'installed_in']) expect(JSON.parse(option.item_data)).not.toHaveProperty(key);
    expect(of('Cyberarm', 'cyberware')[0]).toMatchObject({ equipped: 1, slot: 'left' });
  });
});
