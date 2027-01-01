// #473 Phase 2: pure resolve of creation purchases, deck loading and budget totals. Lookup stub mirrors
// GameDataService.getItemByKey (purchasable categories only, case-insensitive exact name, first row wins).
// Rows are the invented synthetic catalog ([EXAMPLE] data, no book text).
import {
  SYN_GEAR, SYN_GEAR_2, SYN_FASHION, SYN_PROGRAM_CYBERDECK, SYN_PROGRAM_BOOSTER, SYN_PROGRAM_DEFENDER,
  SYN_PROGRAM_ATTACKER_DUAL, SYN_PROGRAM_ATTACKER_SIMPLE, SYN_PROGRAM_ATTACKER_NODAMAGE, SYN_PROGRAM_HARDWARE, SYN_HARDWARE,
  SYN_WEAPON_PISTOL, SYN_BODY_ARMOR, SYN_HEAD_ARMOR, SYN_SHIELD, SYN_CYBER_FOUNDATION, SYN_CYBER_SINGLE,
  SYN_AMMO_OVERRIDE, SYN_ATTACHMENT,
} from './__fixtures__/syntheticCatalog.js';
import { FASHION_SLOTS } from './fashion.js';
import {
  resolveCreationPurchases, loadDeck, creationBudget, creationTotals, creationCharge, cashPaid, exceedsCreationBudget, creationQty, installedHumanityLoss, kitMissing, UNKNOWN_SHIELD_ERROR,
  type CreationLookup, type ResolvedPurchase,
} from './creationPurchases.js';
import { ValidationError } from '../errors.js';
import { makeCyberwareLookup } from './cyberwareInstall.js';
import { VEHICLE_ERRORS, assertPurchasable } from './vehicles.js';
import type { KitItem } from './roleKits.js';
import type { CyberpunkCharacter } from '../types/character.js';

const PURCHASABLE = new Set(['weapons', 'armor', 'cyberware', 'gear', 'fashion', 'programs', 'vehicles', 'ammunition', 'weapon-attachments']);
const SET_SUIT = { name: '[EXAMPLE] Mesh Suit', sp: 4, covers: ['head', 'body'], is_set: true, penalty: 0, cost: 300, availability: 'premium' };
const BOTH_SLOT = { name: '[EXAMPLE] Flex Plate', sp: 7, covers: ['head', 'body'], penalty: 0, cost: 100, availability: 'premium' };
const BODYWEIGHT = { ...SET_SUIT, name: 'Bodyweight Suit' };
const FASHION_SLOT_ROWS = FASHION_SLOTS.map((slot, i) => ({
  name: `[EXAMPLE] Plain Weave ${slot}`, category: slot, style: '[EXAMPLE] Plain Weave', cost: 10 + i, availability: 'everyday',
}));
const NEON_CAPE = { name: '[EXAMPLE] Neon Cape', category: '[EXAMPLE] Cape', style: '[EXAMPLE] Neon', cost: 55, availability: 'costly' };

const VAN = { name: '[EXAMPLE] Hover Van', cost: 30000, availability: 'super_luxury', seats: 2 };
const BARGE = { name: '[EXAMPLE] Barge Cabin', cost: 1000, availability: 'very_expensive', seats: 3, per_room: true };

const CATALOG: Record<string, Array<Record<string, unknown>>> = {
  weapons: [SYN_WEAPON_PISTOL],
  armor: [SYN_BODY_ARMOR, SYN_HEAD_ARMOR, SYN_SHIELD, SET_SUIT, BOTH_SLOT, BODYWEIGHT],
  cyberware: [SYN_CYBER_FOUNDATION, SYN_CYBER_SINGLE],
  gear: [SYN_GEAR, SYN_GEAR_2],
  fashion: [SYN_FASHION, ...FASHION_SLOT_ROWS, NEON_CAPE],
  programs: [
    SYN_PROGRAM_CYBERDECK, SYN_PROGRAM_BOOSTER, SYN_PROGRAM_DEFENDER, SYN_PROGRAM_ATTACKER_DUAL,
    SYN_PROGRAM_ATTACKER_SIMPLE, SYN_PROGRAM_ATTACKER_NODAMAGE, SYN_PROGRAM_HARDWARE, SYN_HARDWARE.range,
  ],
  vehicles: [VAN, BARGE],
  ammunition: SYN_AMMO_OVERRIDE,
  'weapon-attachments': [SYN_ATTACHMENT],
};

const lookup: CreationLookup = (key) => {
  const i = key.indexOf(':');
  if (i === -1) return undefined;
  const category = key.slice(0, i);
  const name = key.slice(i + 1).toLowerCase();
  if (!PURCHASABLE.has(category)) return undefined;
  const item = CATALOG[category].find(r => typeof r.name === 'string' && r.name.toLowerCase() === name);
  return item ? { item, catalogCategory: category } : undefined;
};

const char = (o: Partial<CyberpunkCharacter> = {}): CyberpunkCharacter => ({ name: '[EXAMPLE] Vex', role: 'Netrunner', ...o });
const gear = (name: string, category = 'Tools') => ({ name, cost: 0, category });
const prog = (name: string) => gear(name, 'Program');
const resolve = (o: Partial<CyberpunkCharacter>) => resolveCreationPurchases(char(o), lookup);
const byName = (rows: ResolvedPurchase[], n: string) => rows.find(r => r.name === n)!;

describe('resolveCreationPurchases: cross-bucket resolve (A1/S2)', () => {
  it('a deck sent as Tools gear is a programs row priced from the catalog', () => {
    const [row] = resolve({ gear: [gear('Practice Deck', 'Tools')] });
    expect(row).toMatchObject({ key: 'programs:Practice Deck', category: 'programs', price: 400, pool: 'equipment', equipped: 0, slot: null });
  });

  it('gear sent as a Program is a gear row priced 20', () => {
    const [row] = resolve({ gear: [prog('Pocket Lamp')] });
    expect(row).toMatchObject({ key: 'gear:Pocket Lamp', category: 'gear', price: 20, pool: 'equipment' });
  });

  it('a fashion entry naming a weapon is a weapon row in the equipment pool', () => {
    const [row] = resolve({ fashion: [{ name: 'Training Sidearm', cost: 0 }] });
    expect(row).toMatchObject({ key: 'weapons:Training Sidearm', category: 'weapon', price: 80, pool: 'equipment', equipped: 0 });
    expect(JSON.parse(row.itemJson)).not.toHaveProperty('equipped');
  });

  it('the stored name and key use the catalog spelling', () => {
    const [row] = resolve({ gear: [gear('pOCKET lAMP')] });
    expect(row).toMatchObject({ key: 'gear:Pocket Lamp', name: 'Pocket Lamp', price: 20 });
  });

  it('client cost is never read', () => {
    const [row] = resolve({ gear: [{ name: 'Fold Ladder', cost: 999999, category: 'Tools' }] });
    expect(row.price).toBe(SYN_GEAR_2.cost);
  });
});

describe('resolveCreationPurchases: string gear and unknown names', () => {
  it('string gear writes no row and spends 0', () => {
    const rows = resolve({ gear: ['[EXAMPLE] Rope'] });
    expect(rows).toEqual([]);
    expect(creationTotals(rows)).toEqual({ equipment: 0, fashion: 0 });
  });

  it('an unknown gear name is unpriced with {name} only', () => {
    const [row] = resolve({ gear: [gear('[EXAMPLE] Nowhere Widget')] });
    expect(row).toMatchObject({ key: 'unpriced:gear:[EXAMPLE] Nowhere Widget', category: 'gear', price: null, catalogItem: null });
    expect(JSON.parse(row.itemJson)).toEqual({ name: '[EXAMPLE] Nowhere Widget' });
  });

  it('an unknown program and fashion name keep their bucket category', () => {
    const rows = resolve({ gear: [prog('[EXAMPLE] Ghost Prog')], fashion: [{ name: '[EXAMPLE] Ghost Coat', cost: 5 }] });
    expect(rows[0]).toMatchObject({ key: 'unpriced:programs:[EXAMPLE] Ghost Prog', category: 'programs', price: null });
    expect(rows[1]).toMatchObject({ key: 'unpriced:fashion:[EXAMPLE] Ghost Coat', category: 'fashion', price: null });
  });

  it.each(['__proto__', 'constructor'])('%s gives an unpriced row and pollutes nothing', (name) => {
    const [row] = resolve({ gear: [gear(name)] });
    expect(row).toMatchObject({ key: `unpriced:gear:${name}`, price: null });
    expect(JSON.parse(row.itemJson)).toEqual({ name });
    expect(({} as Record<string, unknown>).name).toBeUndefined();
    expect(Object.prototype).not.toHaveProperty('name');
  });

  it('unknown weapon, armor and cyberware are unpriced', () => {
    const rows = resolve({
      weapons: [{ name: '[EXAMPLE] Late Blade', type: 'melee', damage: '9d6', equipped: true }],
      armor: { body_name: '[EXAMPLE] Ghost Vest' },
      cyberware: [{ name: '[EXAMPLE] Ghost Eye', type: 'cyberoptics', humanity_cost: 0, active: true }],
    });
    expect(rows.map(r => r.key)).toEqual([
      'unpriced:weapons:[EXAMPLE] Late Blade', 'unpriced:armor:[EXAMPLE] Ghost Vest', 'unpriced:cyberware:[EXAMPLE] Ghost Eye',
    ]);
    expect(rows.every(r => r.price === null)).toBe(true);
    expect(JSON.parse(rows[0].itemJson)).toEqual({ name: '[EXAMPLE] Late Blade', equipped: true });
  });
});

describe('resolveCreationPurchases: cyberware (S4)', () => {
  it('a catalog match stores catalog JSON + allowlisted install fields only', () => {
    const cw = { name: 'Synapse Spine', type: 'neuralware', humanity_cost: 0, active: true, location: 'left', cost: 1, foo: 1 };
    const [row] = resolve({ cyberware: [cw as never] });
    const data = JSON.parse(row.itemJson);
    expect(data).toEqual({ ...SYN_CYBER_FOUNDATION, active: true, location: 'left' });
    expect(data).not.toHaveProperty('humanity_cost');
    expect(data).not.toHaveProperty('foo');
    expect(row).toMatchObject({ price: SYN_CYBER_FOUNDATION.cost, equipped: 1, slot: 'left', pool: 'equipment' });
  });

  it('a miss stores {name, active, ...} only', () => {
    const [row] = resolve({ cyberware: [{ name: '[EXAMPLE] Odd Chip', type: 'x', humanity_cost: 4, active: false, installed_in: 'Synapse Spine' }] });
    expect(JSON.parse(row.itemJson)).toEqual({ name: '[EXAMPLE] Odd Chip', active: false, installed_in: 'Synapse Spine' });
    expect(row).toMatchObject({ equipped: 0, slot: null, price: null });
  });

  it('fashionware is in the fashion pool', () => {
    const [row] = resolve({ cyberware: [{ name: 'Vitals Tag', type: 'fashionware', humanity_cost: 0, active: true }] });
    expect(row).toMatchObject({ pool: 'fashion', price: SYN_CYBER_SINGLE.cost });
  });
});

describe('resolveCreationPurchases: fashion per slot (A6)', () => {
  it('each slot row and an LLM-style row resolve through fashion:<name> in the fashion pool', () => {
    const rows = resolve({ fashion: [...FASHION_SLOT_ROWS, NEON_CAPE].map(r => ({ name: r.name, cost: 0 })) });
    expect(rows).toHaveLength(10);
    [...FASHION_SLOT_ROWS, NEON_CAPE].forEach((r, i) => {
      expect(rows[i]).toMatchObject({ key: `fashion:${r.name}`, category: 'fashion', price: r.cost, pool: 'fashion', equipped: 0 });
    });
  });
});

describe('resolveCreationPurchases: armor and shield', () => {
  it('a non-set pair in head and body is two rows and two charges', () => {
    const rows = resolve({ armor: { head_name: BOTH_SLOT.name, body_name: BOTH_SLOT.name } });
    expect(rows.map(r => r.slot)).toEqual(['head', 'body']);
    expect(rows.map(r => r.equipped)).toEqual([1, 1]);
    expect(creationTotals(rows).equipment).toBe(200);
  });

  it('an is_set pair is one row and one charge', () => {
    const rows = resolve({ armor: { head_name: SET_SUIT.name, body_name: SET_SUIT.name } });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ slot: 'set', equipped: 1, price: 300 });
    expect(creationTotals(rows).equipment).toBe(300);
  });

  it('a catalog shield is one unequipped row; a non-shield shield_name adds nothing; an unknown one throws', () => {
    expect(resolve({ armor: { shield_name: 'Riot Board' } })[0]).toMatchObject({ bucket: 'shield', equipped: 0, price: 110 });
    expect(resolve({ armor: { shield_name: SYN_BODY_ARMOR.name } })).toEqual([]);
    expect(() => resolve({ armor: { shield_name: '[EXAMPLE] No Board' } })).toThrow(ValidationError);
    expect(() => resolve({ armor: { shield_name: '[EXAMPLE] No Board' } })).toThrow(UNKNOWN_SHIELD_ERROR);
  });
});

describe('loadDeck', () => {
  const programs = ['Glimmerscan', 'Lattice Wall', 'Spikefork', 'Needlecast', 'Dullhex'];

  it('deck + hardware + 5 programs: deck, hardware and 4 programs equipped, the 5th not', () => {
    const rows = loadDeck(resolve({ gear: [gear('Practice Deck'), prog('[EXAMPLE] Signal Booster'), ...programs.map(prog)] }));
    const eq = (n: string) => byName(rows, n).equipped;
    expect(eq('Practice Deck')).toBe(1);
    expect(eq('[EXAMPLE] Signal Booster')).toBe(1);
    expect(programs.slice(0, 4).map(eq)).toEqual([1, 1, 1, 1]);
    expect(eq('Dullhex')).toBe(0);
  });

  it('a worn Bodyweight Suit holds one 1-slot piece of hardware (#571, p.350)', () => {
    const gears = [gear('Practice Deck'), ...programs.map(prog), prog('Glimmerscan'), prog(SYN_HARDWARE.range.name), prog(SYN_HARDWARE.range.name)];
    const cables = (o: Partial<CyberpunkCharacter>) => loadDeck(resolve({ gear: gears, ...o })).filter(r => r.name === SYN_HARDWARE.range.name).map(r => r.equipped);
    expect(cables({})).toEqual([0, 0]);
    expect(cables({ armor: { body_name: BODYWEIGHT.name, head_name: BODYWEIGHT.name } as never })).toEqual([1, 0]);
  });

  it('with no deck nothing is equipped', () => {
    const rows = loadDeck(resolve({ gear: programs.map(prog) }));
    expect(rows.every(r => r.equipped === 0)).toBe(true);
  });

  it('with two decks only the first is equipped', () => {
    const rows = loadDeck(resolve({ gear: [gear('Practice Deck'), gear('Practice Deck'), prog('Glimmerscan')] }));
    expect(rows.map(r => r.equipped)).toEqual([1, 0, 1]);
  });

  it('an unpriced program is never equipped', () => {
    const rows = loadDeck(resolve({ gear: [gear('Practice Deck'), prog('[EXAMPLE] Ghost Prog')] }));
    expect(byName(rows, '[EXAMPLE] Ghost Prog').equipped).toBe(0);
  });

  it('is pure: the input rows are not changed', () => {
    const input = resolve({ gear: [gear('Practice Deck'), prog('Glimmerscan')] });
    loadDeck(input);
    expect(input.map(r => r.equipped)).toEqual([0, 0]);
  });
});

describe('creationTotals and budgets', () => {
  it('splits equipment and fashion pools', () => {
    const rows = resolve({
      gear: [gear('Pocket Lamp')], fashion: [{ name: 'Plain Weave Top', cost: 0 }],
      cyberware: [{ name: 'Vitals Tag', type: 'fashionware', humanity_cost: 0, active: true }],
    });
    expect(creationTotals(rows)).toEqual({ equipment: SYN_GEAR.cost, fashion: SYN_FASHION.cost + SYN_CYBER_SINGLE.cost });
  });

  const FULL = creationBudget(undefined);

  it('fashion over 800 comes out of the 2550; together they pay at most 3350 (#481)', () => {
    expect(creationCharge({ equipment: 100, fashion: 790 }, FULL)).toEqual({ equipment: 100, fashion: 790, spill: 0 });
    expect(creationCharge({ equipment: 100, fashion: 820 }, FULL)).toEqual({ equipment: 120, fashion: 800, spill: 20 });
    expect(exceedsCreationBudget({ equipment: 2550, fashion: 800 }, FULL)).toBe(false);
    expect(exceedsCreationBudget({ equipment: 0, fashion: 3350 }, FULL)).toBe(false);
    expect(exceedsCreationBudget({ equipment: 2551, fashion: 0 }, FULL)).toBe(true);
    expect(exceedsCreationBudget({ equipment: 2550, fashion: 801 }, FULL)).toBe(true);
    expect(exceedsCreationBudget({ equipment: 0, fashion: 3351 }, FULL)).toBe(true);
  });

  it('cashPaid: the fashion money is used up in order; the rest is what a sale gives back (#481)', () => {
    const row = (pool: 'equipment' | 'fashion', price: number | null, quantity = 1) => ({ pool, price, quantity }) as ResolvedPurchase;
    expect(cashPaid([
      row('fashion', 700), row('equipment', 20, 3), row('fashion', null), row('fashion', 300), row('fashion', 50),
    ], FULL)).toEqual([null, 20, null, 200, 50]);
    expect(cashPaid([row('fashion', 800), row('fashion', 0)], FULL)).toEqual([null, null]);
  });
});

describe('ammunition and attachments (#474)', () => {
  const ammo = (name: string, ammo_type: unknown, quantity?: unknown) =>
    ({ name, cost: 0, category: 'Ammunition', ammo_type, ...(quantity !== undefined && { quantity }) }) as never;
  const attach = (name: string, quantity?: unknown) =>
    ({ name, cost: 0, category: 'Weapon Attachment', ...(quantity !== undefined && { quantity }) }) as never;

  it('a mixed row bought as grenades is one row of 2 purchases, 1 round each, priced per purchase', () => {
    const rows = resolve({ gear: [ammo('[EXAMPLE] Flash Canister', 'grenade', 2)] });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      key: 'ammunition:[EXAMPLE] Flash Canister', category: 'ammunition', price: 50, quantity: 2, pool: 'equipment', equipped: 0,
    });
    expect(JSON.parse(rows[0].itemJson)).toMatchObject({ ammo_type: 'grenade', rounds_per_unit: 1 });
    expect(creationTotals(rows).equipment).toBe(100);
  });

  it('a per-10 row bought as rifle rounds records 10 rounds per purchase', () => {
    const [row] = resolve({ gear: [ammo('Practice Rounds', 'rifle', 3)] });
    expect(row).toMatchObject({ price: 10, quantity: 3 });
    expect(JSON.parse(row.itemJson)).toMatchObject({ ammo_type: 'rifle', rounds_per_unit: 10 });
    expect(creationTotals([row]).equipment).toBe(30);
  });

  it('an attachment bought twice is two rows of one (200)', () => {
    const rows = resolve({ gear: [attach('Rail Clip', 2)] });
    expect(rows).toHaveLength(2);
    expect(rows.every(r => r.key === 'weapon-attachments:Rail Clip' && r.category === 'weapon-attachments' && r.quantity === 1 && r.price === 100)).toBe(true);
    expect(creationTotals(rows).equipment).toBe(200);
  });

  it('a type the row does not list is one unpriced row (#252)', () => {
    const rows = resolve({ gear: [ammo('Practice Rounds', 'grenade', 4)] });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ key: 'unpriced:ammunition:Practice Rounds', price: null, catalogItem: null });
    expect(creationTotals(rows).equipment).toBe(0);
  });

  it('an untyped row and an unknown ammunition name are unpriced', () => {
    const rows = resolve({ gear: [ammo('[EXAMPLE] Blank Lot', 'rifle'), ammo('[EXAMPLE] Ghost Rounds', 'bullet', 3)] });
    expect(rows.map(r => r.key)).toEqual(['unpriced:ammunition:[EXAMPLE] Blank Lot', 'unpriced:ammunition:[EXAMPLE] Ghost Rounds']);
    expect(rows.every(r => r.price === null && r.quantity === 1)).toBe(true);
  });

  it('an unknown attachment bought 5 times is one unpriced row (A6)', () => {
    const rows = resolve({ gear: [attach('[EXAMPLE] Ghost Scope', 5)] });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ key: 'unpriced:weapon-attachments:[EXAMPLE] Ghost Scope', price: null, quantity: 1 });
  });

  it('an attachment name that is a gear row falls back to plain gear with its count (A2, #481)', () => {
    const rows = resolve({ gear: [attach('Pocket Lamp', 3)] });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ key: 'gear:Pocket Lamp', category: 'gear', price: SYN_GEAR.cost, quantity: 3 });
  });

  it('an Ammunition entry without ammo_type is priced as gear (A2)', () => {
    const [row] = resolve({ gear: [{ name: 'Pocket Lamp', cost: 0, category: 'Ammunition' }] });
    expect(row).toMatchObject({ key: 'gear:Pocket Lamp', category: 'gear', price: SYN_GEAR.cost, quantity: 1 });
  });

  it.each([-5, 2.5, 1e9, '3', Number.NaN, 0, 11])('S1: quantity %s counts as 1', (q) => {
    const [row] = resolve({ gear: [ammo('Practice Rounds', 'rifle', q)] });
    expect(row.quantity).toBe(1);
    expect(creationTotals([row]).equipment).toBe(10);
    expect(resolve({ gear: [attach('Rail Clip', q)] })).toHaveLength(1);
  });

  const tools = (name: string, quantity: unknown) => ({ name, cost: 0, category: 'Tools', quantity }) as never;

  it('#481: three of one gear item are one row of 3, charged three times', () => {
    const rows = resolve({ gear: [tools('Pocket Lamp', 3)] });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ price: SYN_GEAR.cost, quantity: 3 });
    expect(creationTotals(rows).equipment).toBe(3 * SYN_GEAR.cost);
  });

  it('#481: a gear entry found in another category is one row per unit, each charged', () => {
    for (const row of [SYN_SHIELD, SYN_PROGRAM_CYBERDECK, SYN_CYBER_SINGLE, SYN_FASHION, SYN_WEAPON_PISTOL]) {
      const rows = resolve({ gear: [tools(row.name, 2)] });
      expect(rows.map(r => [r.name, r.quantity])).toEqual([[row.name, 1], [row.name, 1]]);
      const { equipment, fashion } = creationTotals(rows);
      expect(equipment + fashion).toBe(2 * row.cost);
    }
    // Two decks: only the first is equipped.
    expect(loadDeck(resolve({ gear: [tools(SYN_PROGRAM_CYBERDECK.name, 2)] })).map(r => r.equipped)).toEqual([1, 0]);
  });

  it('#481: a program entry and an unpriced entry ignore the quantity', () => {
    const rows = resolve({ gear: [
      { name: SYN_PROGRAM_BOOSTER.name, cost: 0, category: 'Program', quantity: 4 }, tools('[EXAMPLE] Nowhere Widget', 4),
    ] });
    expect(rows.map(r => r.quantity)).toEqual([1, 1]);
  });

  it('creationQty reads an inherited quantity as 1', () => {
    const entry = Object.assign(Object.create({ quantity: 5 }), { name: 'Rail Clip', cost: 0, category: 'Weapon Attachment' });
    expect(creationQty(entry)).toBe(1);
    expect(creationQty({ name: 'Rail Clip', cost: 0, category: 'Weapon Attachment', quantity: 10 })).toBe(10);
  });
});

describe('#476 R-S2: a per-room vehicle is never a creation purchase (C4)', () => {
  it('a gear entry or a programs-bucket entry that resolves to a per-room vehicle throws the fixed text', () => {
    for (const entry of [gear(BARGE.name), prog(BARGE.name)]) {
      expect(() => resolve({ gear: [entry] })).toThrow(ValidationError);
      expect(() => resolve({ gear: [entry] })).toThrow(VEHICLE_ERRORS.PER_ROOM);
    }
    // a stub lookup that returns the per-room vehicle for any key: every bucket goes through the one wrapper
    const always: CreationLookup = () => ({ item: BARGE, catalogCategory: 'vehicles' });
    expect(() => resolveCreationPurchases(char({ fashion: [{ name: 'x', cost: 0 }] as never }), always)).toThrow(VEHICLE_ERRORS.PER_ROOM);
  });

  it('a vehicle without per_room still resolves; assertPurchasable passes other categories', () => {
    expect(resolve({ gear: [gear(VAN.name)] })[0]).toMatchObject({ category: 'vehicles', price: 30000 });
    expect(() => assertPurchasable({ item: { per_room: true }, catalogCategory: 'gear' })).not.toThrow();
    expect(() => assertPurchasable({ item: Object.create({ per_room: true }), catalogCategory: 'vehicles' })).not.toThrow();
    expect(VEHICLE_ERRORS.PER_ROOM).toBe('This vehicle is priced per room and cannot be bought yet');
  });
});

describe('resolveCreationPurchases: cyberware STAT minimum (#477, R-S4)', () => {
  const KIT = { name: '[EXAMPLE] Muscle Graft Kit', type: 'borgware', cost: 100, humanity_loss: '2' };
  const FRAME = { name: '[EXAMPLE] Frame Omega', type: 'borgware', cost: 500, humanity_loss: '4', requires: 'BODY 8 and 2 [EXAMPLE] Muscle Graft Kits' };
  const ROWS = [SYN_CYBER_FOUNDATION, SYN_CYBER_SINGLE, KIT, FRAME];
  const frameLookup: CreationLookup = (key) => {
    const name = key.startsWith('cyberware:') ? key.slice('cyberware:'.length).toLowerCase() : undefined;
    const item = name === undefined ? undefined : ROWS.find(r => r.name.toLowerCase() === name);
    return item ? { item, catalogCategory: 'cyberware' } : lookup(key);
  };
  const rules = makeCyberwareLookup(ROWS);
  const frameEntry = { name: FRAME.name, type: 'borgware', humanity_cost: 4, active: true, installed_in: 'Cyberarm:left' };
  const stats = (BODY: unknown) => ({ INT: 5, REF: 5, DEX: 5, TECH: 5, COOL: 5, WILL: 5, LUCK: 5, MOVE: 5, EMP: 5, BODY }) as never;

  it.each([
    ['BODY 7', stats(7)],
    ['a string BODY', stats('9')],
    ['no BODY', { EMP: 5 } as never],
    ['no stats', undefined],
  ])('%s: the frame is bought but seeded uninstalled with no install fields', (_label, s) => {
    const [row] = resolveCreationPurchases(char({ stats: s, cyberware: [frameEntry as never] }), frameLookup, rules);
    expect(row).toMatchObject({ key: `cyberware:${FRAME.name}`, price: 500, equipped: 0, slot: null });
    const data = JSON.parse(row.itemJson) as Record<string, unknown>;
    for (const k of ['active', 'location', 'installed_in']) expect(Object.prototype.hasOwnProperty.call(data, k)).toBe(false);
  });

  it('BODY 9: the frame is seeded installed with its install fields', () => {
    const [row] = resolveCreationPurchases(char({ stats: stats(9), cyberware: [frameEntry as never] }), frameLookup, rules);
    expect(row).toMatchObject({ price: 500, equipped: 1 });
    expect(JSON.parse(row.itemJson)).toMatchObject({ active: true, installed_in: 'Cyberarm:left' });
  });

  it('without installRules the STAT is not checked (client pricing path)', () => {
    const [row] = resolveCreationPurchases(char({ stats: stats(7), cyberware: [frameEntry as never] }), frameLookup);
    expect(row.equipped).toBe(1);
  });

  it('a row without stat_min is unaffected by low stats', () => {
    const [row] = resolveCreationPurchases(
      char({ stats: stats(1), cyberware: [{ name: KIT.name, type: 'borgware', humanity_cost: 2, active: true } as never] }),
      frameLookup, rules,
    );
    expect(row.equipped).toBe(1);
  });
});

describe('starting kit rows (#486)', () => {
  const GUIDED = creationBudget('streetrat');
  const gear = (name: string, quantity = 1) => ({ name, cost: 0, category: 'Gear', quantity });
  const run = (o: Partial<CyberpunkCharacter>, kit: KitItem[]) => {
    const rows = resolveCreationPurchases(char(o), lookup, undefined, kit);
    return { rows, totals: creationTotals(rows), paid: cashPaid(rows, GUIDED), missing: kitMissing(rows, kit) };
  };

  it('a covered row is free and the rest of a stack is bought; its resale price never exceeds what was paid', () => {
    const kit: KitItem[] = [{ category: 'gear', name: SYN_GEAR.name, quantity: 2 }];
    expect(run({ gear: [gear(SYN_GEAR.name, 2)] }, kit)).toMatchObject({ totals: { equipment: 0, fashion: 0 }, paid: [null], missing: false });
    const more = run({ gear: [gear(SYN_GEAR.name, 5)] }, kit);
    expect(more.totals.equipment).toBe(SYN_GEAR.cost * 3);
    expect(more.paid[0]! * 5).toBeLessThanOrEqual(SYN_GEAR.cost * 3);
    expect(run({ gear: [gear(SYN_GEAR.name)] }, kit).missing).toBe(true);
  });

  it('a weapon in another quality is bought, never the one of the kit (#607)', () => {
    const economy = [{ name: '[EXAMPLE] at 80', kind: 'weapon-quality' as const, cost: SYN_WEAPON_PISTOL.cost, poor: 25, excellent: 620 }];
    const kit: KitItem[] = [{ category: 'weapons', name: SYN_WEAPON_PISTOL.name, quantity: 1 }];
    const gun = (quality?: 'poor' | 'excellent') => ({ name: SYN_WEAPON_PISTOL.name, type: 'ranged' as const, damage: '2d6', equipped: true, ...(quality ? { quality } : {}) });
    const rows = resolveCreationPurchases(char({ weapons: [gun('poor'), gun()] }), lookup, undefined, kit, { economy });
    expect([creationTotals(rows).equipment, cashPaid(rows, GUIDED), kitMissing(rows, kit)]).toEqual([25, [25, null], false]);
    expect(kitMissing(resolveCreationPurchases(char({ weapons: [gun('excellent')] }), lookup, undefined, kit, { economy }), kit)).toBe(true);
    // No price for it: nothing is charged, and the row says so
    expect(resolveCreationPurchases(char({ weapons: [gun('poor')] }), lookup)).toMatchObject([{ notSold: true, quality: 'poor' }]);
  });

  it('two kit items never cover the same unit; a worn weapon does not stand in for another item', () => {
    const twice: KitItem[] = [{ category: 'gear', name: SYN_GEAR.name, quantity: 1 }, { category: 'gear', name: SYN_GEAR.name, quantity: 1 }];
    expect(run({ gear: [gear(SYN_GEAR.name)] }, twice).missing).toBe(true);
    expect(run({ gear: [gear(SYN_GEAR.name, 2)] }, twice)).toMatchObject({ totals: { equipment: 0 }, missing: false });
  });

  it('an outfit item is covered in the category the catalog lists it in', () => {
    const kit: KitItem[] = [{ category: 'gear', name: SYN_WEAPON_PISTOL.name, quantity: 2 }];
    const r = run({ gear: [gear(SYN_WEAPON_PISTOL.name, 2)] }, kit);
    expect(r.rows.map((p) => p.category)).toEqual(['weapon', 'weapon']);
    expect(r).toMatchObject({ totals: { equipment: 0 }, paid: [null, null], missing: false });
  });

  it('an outfit item the catalog lacks keeps the printed count', () => {
    const kit: KitItem[] = [{ category: 'gear', name: 'Lucky Coin', quantity: 5 }];
    const r = run({ gear: [gear('Lucky Coin', 5)] }, kit);
    expect(r.rows).toMatchObject([{ catalogItem: null, quantity: 5 }]);
    expect(r).toMatchObject({ totals: { equipment: 0 }, paid: [null], missing: false });
    // outside the kit an unknown entry stays one row of one (#481)
    expect(run({ gear: [gear('Lucky Coin', 5)] }, []).rows).toMatchObject([{ quantity: 1 }]);
  });

  it('kit ammunition covers only its own type, kit cyberware only when installed', () => {
    const ammo = { ...gear(SYN_AMMO_OVERRIDE[0].name as string, 2), category: 'Ammunition' };
    const kit: KitItem[] = [{ category: 'ammunition', name: ammo.name, quantity: 2, ammo_type: 'slug' }];
    expect(run({ gear: [{ ...ammo, ammo_type: 'rifle' }] }, kit).missing).toBe(true);
    const spine = { name: SYN_CYBER_FOUNDATION.name, type: 'neuralware', humanity_cost: 0 };
    const cyber: KitItem[] = [{ category: 'cyberware', name: spine.name, quantity: 1 }];
    const on = run({ cyberware: [{ ...spine, active: true }] }, cyber);
    expect(on).toMatchObject({ totals: { equipment: 0 }, missing: false });
    expect(installedHumanityLoss(on.rows)).toBe(7);
    const off = run({ cyberware: [{ ...spine, active: false }] }, cyber);
    expect(off.missing).toBe(true);
    expect(installedHumanityLoss(off.rows)).toBe(0);
  });
});
