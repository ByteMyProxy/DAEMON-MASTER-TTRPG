// #473 Phase 2: pure resolve of creation purchases, deck loading and budget totals. Lookup stub mirrors
// GameDataService.getItemByKey (purchasable categories only, case-insensitive exact name, first row wins).
// Rows are the invented synthetic catalog ([EXAMPLE] data, no book text).
import {
  SYN_GEAR, SYN_GEAR_2, SYN_FASHION, SYN_PROGRAM_CYBERDECK, SYN_PROGRAM_BOOSTER, SYN_PROGRAM_DEFENDER,
  SYN_PROGRAM_ATTACKER_DUAL, SYN_PROGRAM_ATTACKER_SIMPLE, SYN_PROGRAM_ATTACKER_NODAMAGE, SYN_PROGRAM_HARDWARE,
  SYN_WEAPON_PISTOL, SYN_BODY_ARMOR, SYN_HEAD_ARMOR, SYN_SHIELD, SYN_CYBER_FOUNDATION, SYN_CYBER_SINGLE,
} from './__fixtures__/syntheticCatalog.js';
import { FASHION_SLOTS } from './fashion.js';
import {
  resolveCreationPurchases, loadDeck, creationTotals, exceedsCreationBudget, UNKNOWN_SHIELD_ERROR,
  type CreationLookup, type ResolvedPurchase,
} from './creationPurchases.js';
import { ValidationError } from '../errors.js';
import type { CyberpunkCharacter } from '../types/character.js';

const PURCHASABLE = new Set(['weapons', 'armor', 'cyberware', 'gear', 'fashion', 'programs', 'vehicles']);
const SET_SUIT = { name: '[EXAMPLE] Mesh Suit', sp: 4, covers: ['head', 'body'], is_set: true, penalty: 0, cost: 300, availability: 'premium' };
const BOTH_SLOT = { name: '[EXAMPLE] Flex Plate', sp: 7, covers: ['head', 'body'], penalty: 0, cost: 100, availability: 'premium' };
const FASHION_SLOT_ROWS = FASHION_SLOTS.map((slot, i) => ({
  name: `[EXAMPLE] Plain Weave ${slot}`, category: slot, style: '[EXAMPLE] Plain Weave', cost: 10 + i, availability: 'everyday',
}));
const NEON_CAPE = { name: '[EXAMPLE] Neon Cape', category: '[EXAMPLE] Cape', style: '[EXAMPLE] Neon', cost: 55, availability: 'costly' };

const CATALOG: Record<string, Array<Record<string, unknown>>> = {
  weapons: [SYN_WEAPON_PISTOL],
  armor: [SYN_BODY_ARMOR, SYN_HEAD_ARMOR, SYN_SHIELD, SET_SUIT, BOTH_SLOT],
  cyberware: [SYN_CYBER_FOUNDATION, SYN_CYBER_SINGLE],
  gear: [SYN_GEAR, SYN_GEAR_2],
  fashion: [SYN_FASHION, ...FASHION_SLOT_ROWS, NEON_CAPE],
  programs: [
    SYN_PROGRAM_CYBERDECK, SYN_PROGRAM_BOOSTER, SYN_PROGRAM_DEFENDER, SYN_PROGRAM_ATTACKER_DUAL,
    SYN_PROGRAM_ATTACKER_SIMPLE, SYN_PROGRAM_ATTACKER_NODAMAGE, SYN_PROGRAM_HARDWARE,
  ],
  vehicles: [],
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

  it('2550/800 pass, 2551 or 801 is over budget', () => {
    expect(exceedsCreationBudget({ equipment: 2550, fashion: 800 })).toBe(false);
    expect(exceedsCreationBudget({ equipment: 2551, fashion: 0 })).toBe(true);
    expect(exceedsCreationBudget({ equipment: 0, fashion: 801 })).toBe(true);
  });
});
