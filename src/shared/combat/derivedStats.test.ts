// #470 Phase 1 (plan .omc/02_plans/resolved/issue-470.md): worst worn-armor penalty, effective STATs, weapon row facts,
// wound constants. All item names and values are invented [EXAMPLE] data (RTG policy).
import { describe, it, expect } from 'vitest';
import {
  wornArmorPenalty,
  worstArmorPenalty,
  inventoryArmorPenalty,
  effectiveStat,
  effectiveStats,
  weaponRowFacts,
} from './derivedStats.js';
import {
  WOUND_ACTION_PENALTY,
  MORTAL_MOVE_PENALTY,
  MORTAL_MOVE_MIN,
  woundActionPenalty,
} from './rules.js';

const row = (itemData: unknown, catalogItem: Record<string, unknown> | null = null) =>
  ({ itemData, slot: null, catalogItem });

describe('wound constants (#470)', () => {
  it('serious -2, mortal -4, MOVE -6 minimum 1; other states 0', () => {
    expect(WOUND_ACTION_PENALTY).toEqual({ serious: -2, mortal: -4 });
    expect(MORTAL_MOVE_PENALTY).toBe(-6);
    expect(MORTAL_MOVE_MIN).toBe(1);
    expect(woundActionPenalty('serious')).toBe(-2);
    expect(woundActionPenalty('mortal')).toBe(-4);
    expect(woundActionPenalty('light')).toBe(0);
    expect(woundActionPenalty('full')).toBe(0);
    expect(woundActionPenalty(undefined)).toBe(0);
    expect(woundActionPenalty(null)).toBe(0);
  });
});

describe('worstArmorPenalty / wornArmorPenalty (#470)', () => {
  it('only the single worst penalty applies, once', () => {
    expect(worstArmorPenalty([-2, -4])).toBe(-4);
    expect(worstArmorPenalty([-4, -2, 0])).toBe(-4);
    expect(worstArmorPenalty([])).toBe(0);
    expect(worstArmorPenalty([0, 0])).toBe(0);
  });

  it('the live catalog row beats a stored penalty', () => {
    const catalog = { name: '[EXAMPLE] Heavy Vest', sp: 11, penalty: -2, covers: ['body'] };
    expect(wornArmorPenalty(row({ penalty: -4, sp: 11 }, catalog))).toBe(-2);
    expect(wornArmorPenalty(row(JSON.stringify({ penalty: -4, sp: 11 })))).toBe(-4);
  });

  it('a row without readable SP still counts; a shield has none', () => {
    expect(wornArmorPenalty(row({ penalty: -2 }))).toBe(-2);
    expect(wornArmorPenalty(row({ hp: 10, penalty: -2 }))).toBe(0);
    expect(wornArmorPenalty(row({}, { name: '[EXAMPLE] Riot Board', hp: 10, penalty: -2 }))).toBe(0);
  });

  it('non-integers truncate toward zero; out-of-range values clamp; junk and inherited keys are 0', () => {
    expect(wornArmorPenalty(row({ penalty: -2.5 }))).toBe(-2);
    expect(wornArmorPenalty(row({ penalty: -11 }))).toBe(-10);
    expect(wornArmorPenalty(row({ penalty: 3 }))).toBe(0);
    expect(wornArmorPenalty(row({ penalty: 'x' }))).toBe(0);
    expect(wornArmorPenalty(row({ penalty: Number.NaN }))).toBe(0);
    expect(wornArmorPenalty(row('{"__proto__":{"penalty":-4}}'))).toBe(0);
    expect(wornArmorPenalty(row(Object.create({ penalty: -4 })))).toBe(0);
    expect(wornArmorPenalty(row('not json'))).toBe(0);
    expect(Object.is(wornArmorPenalty(row({ penalty: -0.5 })), 0)).toBe(true);
  });
});

describe('effectiveStat / effectiveStats (#470)', () => {
  it('armor lowers REF/DEX/MOVE (min 0), mortal MOVE -6 min 1, EMP from Humanity', () => {
    const out = effectiveStats({ REF: 3, DEX: 6, MOVE: 4, EMP: 8 }, { armorPenalty: -4, wound: 'mortal', humanity: 52 });
    expect({ ...out }).toEqual({ REF: 0, DEX: 2, MOVE: 0, EMP: 5 });
  });

  it('mortal MOVE 8 -> 2; small MOVE stays at 1 minimum unless armor already took it lower', () => {
    expect(effectiveStats({ MOVE: 8 }, { armorPenalty: 0, wound: 'mortal' }).MOVE).toBe(2);
    expect(effectiveStat('MOVE', 4, { armorPenalty: 0, wound: 'mortal' })).toBe(1);
    expect(effectiveStat('MOVE', 1, { armorPenalty: 0, wound: 'mortal' })).toBe(1);
    expect(effectiveStat('MOVE', 6, { armorPenalty: 0, wound: 'serious' })).toBe(6);
  });

  it('EMP without Humanity stays base; armor never touches EMP or other STATs', () => {
    expect(effectiveStats({ EMP: 8 }, { armorPenalty: -4 }).EMP).toBe(8);
    expect(effectiveStat('EMP', 8, { armorPenalty: -4, humanity: 44 })).toBe(4);
    expect(effectiveStat('BODY', 7, { armorPenalty: -4, wound: 'mortal' })).toBe(7);
    expect(effectiveStat('REF', 8, { armorPenalty: -4 })).toBe(4);
  });

  it('effectiveStats skips non-numeric entries and returns a null-prototype map', () => {
    const out = effectiveStats({ REF: 5, DEX: 'x' as unknown as number }, { armorPenalty: -2 });
    expect({ ...out }).toEqual({ REF: 3 });
    expect(Object.getPrototypeOf(out)).toBe(null);
  });
});

describe('weaponRowFacts (#470)', () => {
  it('the catalog row wins per field; a ranged skill gives kind ranged', () => {
    const facts = weaponRowFacts(
      { quality: 'excellent', damage: '9d6' },
      { name: '[EXAMPLE] Junk Pistol', quality: 'poor', skill: 'Handgun', damage: '2d6', type: 'ranged' },
    );
    expect(facts).toEqual({ quality: 'poor', skill: 'Handgun', damage: '2d6', kind: 'ranged' });
  });

  it('a melee or ranged weapon bought in another quality keeps it, an exotic does not (#607); average is standard', () => {
    const row = { name: '[EXAMPLE] Pistol', quality: 'average', skill: 'Handgun', damage: '2d6', type: 'ranged' };
    expect(weaponRowFacts({ quality: 'excellent' }, row).quality).toBe('excellent');
    expect(weaponRowFacts({ quality: 'poor' }, { ...row, quality: undefined }).quality).toBe('poor');
    expect(weaponRowFacts({ quality: 'excellent' }, { ...row, type: 'exotic' }).quality).toBe('standard');
    expect(weaponRowFacts({}, row).quality).toBe('standard');
  });

  it('item_data only: quality, type melee -> melee; skill Melee Weapon -> melee', () => {
    expect(weaponRowFacts({ type: 'melee' }, null)).toEqual({ quality: 'standard', kind: 'melee' });
    expect(weaponRowFacts(JSON.stringify({ quality: 'poor', skill: 'Melee Weapon', damage: '1D6' }), null))
      .toEqual({ quality: 'poor', skill: 'Melee Weapon', damage: '1d6', kind: 'melee' });
    expect(weaponRowFacts({ quality: 'excellent', skill: 'shoulder arms' }, null))
      .toEqual({ quality: 'excellent', skill: 'Shoulder Arms', kind: 'ranged' });
  });

  it('an exotic row without a skill has no kind; junk values are ignored', () => {
    expect(weaponRowFacts({ type: 'exotic', damage: '4d6' }, null)).toEqual({ quality: 'standard', damage: '4d6' });
    expect(weaponRowFacts({ quality: 'legendary', damage: '99d99', skill: 42 }, null)).toEqual({ quality: 'standard' });
    expect(weaponRowFacts('{"__proto__":{"quality":"excellent"}}', null)).toEqual({ quality: 'standard' });
    expect(weaponRowFacts(null, null)).toEqual({ quality: 'standard' });
  });

  it('a missing catalog quality falls back to the row; damage never does (#662)', () => {
    expect(weaponRowFacts({ quality: 'poor', damage: '3d6' }, { name: '[EXAMPLE] Thing', skill: 'Archery' }))
      .toEqual({ quality: 'poor', damage_missing: true, skill: 'Archery', kind: 'ranged' });
    expect(weaponRowFacts({ quality: 'poor', damage: '3d6' }, { name: '[EXAMPLE] Thing', damage: '2d6', skill: 'Archery' }))
      .toEqual({ quality: 'poor', damage: '2d6', skill: 'Archery', kind: 'ranged' });
  });
});

describe('weaponRowFacts melee_class kind rule (#475, A9/S5)', () => {
  const GLOW_KNIFE = { name: '[EXAMPLE] Glow Knife', type: 'exotic', damage: '1d6', melee_class: 'light' };

  it('a catalog exotic with a melee class and no skill is melee', () => {
    expect(weaponRowFacts({ name: GLOW_KNIFE.name }, GLOW_KNIFE)).toEqual({ quality: 'standard', own: {}, damage: '1d6', kind: 'melee', rof: 2 }); // #519: by its class
    expect(weaponRowFacts({ melee_class: 'very_heavy', damage: '2d6' }, null)).toEqual({ quality: 'standard', damage: '2d6', kind: 'melee', rof: 1 });
  });

  it('item_data melee_class never gives a kind to a catalog exotic without a class', () => {
    const exotic = { name: '[EXAMPLE] Glow Thing', type: 'exotic', damage: '2d6' };
    expect(weaponRowFacts({ melee_class: 'light' }, exotic)).toEqual({ quality: 'standard', own: {}, damage: '2d6' });
  });

  it('a stale item_data skill or type never changes a catalog row\'s kind (security review)', () => {
    // a pre-#475 purchase copy carrying an LLM-guessed skill must not turn a melee-class exotic into a ranged weapon
    const stale = { skill: 'Handgun', damage: '9d9', quality: 'excellent', type: 'ranged' };
    expect(weaponRowFacts(stale, GLOW_KNIFE)).toEqual({ quality: 'excellent', own: {}, damage: '1d6', kind: 'melee', rof: 2 });
    const noDamage = { name: '[EXAMPLE] Glow Thing', type: 'exotic' };
    expect(weaponRowFacts(stale, noDamage)).toEqual({ quality: 'excellent', own: {}, damage_missing: true });
    // without a catalog row, item_data still decides
    expect(weaponRowFacts(stale, null)).toEqual({ quality: 'excellent', damage: '9d9', skill: 'Handgun', kind: 'ranged' });
  });

  it('a ranged type or a ranged skill wins over a melee class; an unknown class is ignored', () => {
    expect(weaponRowFacts(null, { name: 'x', type: 'ranged', melee_class: 'light' }).kind).toBe('ranged');
    expect(weaponRowFacts(null, { name: 'x', type: 'exotic', skill: 'Handgun', melee_class: 'light' }).kind).toBe('ranged');
    expect(weaponRowFacts(null, { name: 'x', type: 'exotic', melee_class: 'huge' }).kind).toBeUndefined();
  });

  it('an exotic by its own text (#598): no damage is no gap, and shells only is an area', () => {
    const glove = { name: '[EXAMPLE] Spark Glove', type: 'exotic', skill: 'Handgun' };
    for (const damage of [undefined, '2d6']) {
      const facts = weaponRowFacts(null, { ...glove, damage, exotic_rules: { no_damage: true } });
      expect(facts).toMatchObject({ no_damage: true, own: { read: true, noDamage: true } });
      expect(facts).not.toHaveProperty('damage');
      expect(facts).not.toHaveProperty('damage_missing');
    }
    expect(weaponRowFacts(null, { ...glove, damage: '2d6', burns: 3, no_critical_injury: true, exotic_rules: { loads: { type: 'shell', only: 'any' } } }))
      .toMatchObject({ shells: true, shell_only: true, own: { read: true, burns: 3, noInjury: true } });
    expect(weaponRowFacts({ exotic_rules: { no_damage: true }, burns: 3 }, { ...glove, damage: '2d6' })).toMatchObject({ damage: '2d6', own: {} }); // never from the stored item
    expect(weaponRowFacts(null, { ...glove, type: 'ranged', damage: '2d6', exotic_rules: { no_damage: true } })).not.toHaveProperty('own');
  });

  it('a weapon without damage says what it can be filled with (#603)', () => {
    const paint = { name: '[EXAMPLE] Paint', type: 'exotic', damage: '2d6' };
    const lowers_sp = { by: 2, with: 'acid' };
    expect(weaponRowFacts(null, { ...paint, exotic_rules: { no_damage: true, lowers_sp } })).toMatchObject({ no_damage: true, filling: 'acid' });
    expect(weaponRowFacts(null, { ...paint, exotic_rules: { no_damage: true, lowers_sp } })).not.toHaveProperty('damage_missing');
    expect(weaponRowFacts(null, { ...paint, exotic_rules: { lowers_sp } })).toMatchObject({ damage: '2d6' }); // only one without damage is read so
    expect(weaponRowFacts(null, { ...paint, exotic_rules: { no_damage: true, lowers_sp: { by: 2 } } })).not.toHaveProperty('filling');
  });

  it('a catalog weapon with no damage dice is flagged (#662)', () => {
    const glove = { name: '[EXAMPLE] Spark Glove', type: 'exotic' };
    expect(weaponRowFacts(null, glove)).toEqual({ quality: 'standard', own: {}, damage_missing: true });
    expect(weaponRowFacts(null, { ...glove, damage: 'special' })).toEqual({ quality: 'standard', own: {}, damage_missing: true });
    expect(weaponRowFacts(null, { ...glove, damage: '3d6' })).toEqual({ quality: 'standard', own: {}, damage: '3d6' });
  });

  it('a row that is not in the catalog is never flagged (#662)', () => {
    expect(weaponRowFacts({ damage: '3d6' }, null)).toEqual({ quality: 'standard', damage: '3d6' });
    expect(weaponRowFacts({ name: '[EXAMPLE] Heirloom' }, null)).toEqual({ quality: 'standard' });
  });
});

describe('inventoryArmorPenalty (#653)', () => {
  const VEST = { name: '[EXAMPLE] Heavy Vest', sp: 12, penalty: -2, covers: ['body'] };
  const HELM = { name: '[EXAMPLE] Steel Helm', sp: 12, penalty: -4, covers: ['head'] };
  const BOARD = { name: '[EXAMPLE] Riot Board', hp: 10, penalty: -5 };
  const catalog = new Map<string, { item: Record<string, unknown>; catalogCategory: string }>([
    [`armor:${VEST.name}`, { item: VEST, catalogCategory: 'armor' }],
    [`armor:${HELM.name}`, { item: HELM, catalogCategory: 'armor' }],
    ['gear:[EXAMPLE] Lead Box', { item: { name: '[EXAMPLE] Lead Box', penalty: -9 }, catalogCategory: 'gear' }],
  ]);
  const lookup = (key: string) => catalog.get(key);
  const inv = (item_key: string, data: object, extra: { equipped?: number; item_category?: string } = {}) =>
    ({ item_key, item_category: 'armor', item_data: JSON.stringify(data), equipped: 1, ...extra });

  it('applies only the worst equipped worn penalty, once', () => {
    expect(inventoryArmorPenalty([inv(`armor:${VEST.name}`, VEST), inv(`armor:${HELM.name}`, HELM)], lookup)).toBe(-4);
    expect(inventoryArmorPenalty([], lookup)).toBe(0);
  });

  it('ignores unequipped, shield and non-armor rows', () => {
    expect(inventoryArmorPenalty([
      inv(`armor:${VEST.name}`, VEST),
      inv(`armor:${HELM.name}`, HELM, { equipped: 0 }),
      inv(`armor:${BOARD.name}`, BOARD),
      inv('cyberware:[EXAMPLE] Skin Mesh', { penalty: -6 }, { item_category: 'cyberware' }),
    ], lookup)).toBe(-2);
  });

  it('the live catalog row wins over item_data; an unknown or unpriced key uses item_data', () => {
    expect(inventoryArmorPenalty([inv(`armor:${VEST.name}`, { ...VEST, penalty: -8 })], lookup)).toBe(-2);
    expect(inventoryArmorPenalty([inv('unpriced:armor:[EXAMPLE] Old Plate', { sp: 9, penalty: -3 })], lookup)).toBe(-3);
  });

  it('a key naming another category gives no catalog facts', () => {
    expect(inventoryArmorPenalty([inv('gear:[EXAMPLE] Lead Box', { sp: 5, penalty: -1 })], lookup)).toBe(-1);
    expect(inventoryArmorPenalty([inv('gear:[EXAMPLE] Lead Box', { sp: 5 })], lookup)).toBe(0);
  });
});
