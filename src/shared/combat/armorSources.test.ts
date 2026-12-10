// #270 Phase 1: rules from Core p.343/p.821 (highest SP source per location, all covering sources ablate) and
// p.409 (cyberware armor covers head and body, ablates, recovers by rest). Rows are invented [EXAMPLE] data.
import {
  MAX_ARMOR_SP,
  ablationTargets,
  allowedArmorSlots,
  clampCurrentSp,
  cyberwareArmorSp,
  effectiveSp,
  resolveArmorSlot,
  wornArmorCovers,
  wornArmorSp,
  type ArmorSource,
  type WornRowInput,
} from './armorSources.js';

const worn = (over: Partial<ArmorSource>): ArmorSource => ({
  kind: 'worn', inventoryId: 'w1', name: '[EXAMPLE] Vest', covers: ['body'], current: 11, max: 11, ...over,
});
const cyber = (over: Partial<ArmorSource> = {}): ArmorSource => ({
  kind: 'cyberware', inventoryId: 'c1', name: '[EXAMPLE] Dermal Mesh', covers: ['head', 'body'], current: 7, max: 7, ...over,
});
const row = (itemData: unknown, slot: string | null = null, catalogItem: Record<string, unknown> | null = null): WornRowInput =>
  ({ itemData, slot, catalogItem });

const HELMET = { name: '[EXAMPLE] Helmet', sp: 11, covers: ['head'], penalty: 0 };
const EITHER = { name: '[EXAMPLE] Long Coat', sp: 11, covers: ['head', 'body'], penalty: 0 };
const SUIT = { name: '[EXAMPLE] Suit', sp: 11, covers: ['head', 'body'], is_set: true, penalty: 0 };
const SNAPSHOT = { head_sp: { current: 7, max: 7 }, body_sp: { current: 4, max: 4 }, head_name: '[EXAMPLE] Cap', body_name: '[EXAMPLE] Shirt' };

describe('armorSources (#270)', () => {
  it('exports the SP cap', () => {
    expect(MAX_ARMOR_SP).toBe(50);
  });

  describe('effectiveSp', () => {
    it('picks the highest current SP covering the location', () => {
      const head = worn({ inventoryId: 'h1', name: '[EXAMPLE] Helmet', covers: ['head'] });
      const sources = [head, cyber()];
      const h = effectiveSp(sources, 'head');
      expect(h.current).toBe(11);
      expect(h.max).toBe(11);
      expect(h.source).toBe(head);
      const b = effectiveSp(sources, 'body');
      expect(b.current).toBe(7);
      expect(b.max).toBe(7);
      expect(b.source?.kind).toBe('cyberware');
    });

    it('an ablated worn row loses to a stronger cyberware source', () => {
      const r = effectiveSp([worn({ current: 6, max: 11 }), cyber()], 'body');
      expect(r).toMatchObject({ current: 7, max: 7 });
      expect(r.source?.kind).toBe('cyberware');
    });

    it('no covering source gives 0 and no source', () => {
      expect(effectiveSp([worn({ covers: ['head'] })], 'body')).toEqual({ current: 0, max: 0, source: null });
      expect(effectiveSp([], 'head')).toEqual({ current: 0, max: 0, source: null });
    });

    it('ties: worn before cyberware, then higher max, then name', () => {
      expect(effectiveSp([cyber({ current: 7 }), worn({ current: 7, max: 7 })], 'body').source?.kind).toBe('worn');
      const a = worn({ inventoryId: 'a', name: '[EXAMPLE] B', current: 5, max: 9 });
      const b = worn({ inventoryId: 'b', name: '[EXAMPLE] A', current: 5, max: 11 });
      expect(effectiveSp([a, b], 'body').source?.inventoryId).toBe('b');
      const c = worn({ inventoryId: 'c', name: '[EXAMPLE] Z', current: 5, max: 11 });
      expect(effectiveSp([c, b], 'body').source?.inventoryId).toBe('b');
    });
  });

  describe('ablationTargets', () => {
    it('lowers every covering source with SP left; a source at 0 is not a target but stays in the list', () => {
      const zero = worn({ inventoryId: 'z', name: '[EXAMPLE] Torn Vest', current: 0, max: 11 });
      const headOnly = worn({ inventoryId: 'h', covers: ['head'] });
      const sources = [worn({}), cyber(), zero, headOnly];
      expect(ablationTargets(sources, 'body')).toEqual([
        { inventoryId: 'w1', after: 10 },
        { inventoryId: 'c1', after: 6 },
      ]);
      expect(sources).toHaveLength(4);
      expect(sources).toContain(zero);
      expect(effectiveSp(sources, 'body').current).toBe(11);
    });
  });

  describe('cyberwareArmorSp', () => {
    it('reads SP from an armour-mentioning description with exactly one SP value', () => {
      expect(cyberwareArmorSp({ description: '[EXAMPLE] armored at SP9. Ablates.' })).toEqual({ current: 9, max: 9 });
      expect(cyberwareArmorSp({ description: '[EXAMPLE] armored at SP9. Ablates.', current_sp: 4 })).toEqual({ current: 4, max: 9 });
      expect(cyberwareArmorSp({ description: '[EXAMPLE] armor SP9, upgraded SP12' })).toBeNull();
      expect(cyberwareArmorSp({ description: '[EXAMPLE] subdermal armor plating' })).toBeNull();
      expect(cyberwareArmorSp({ description: '[EXAMPLE] reflex booster SP9' })).toBeNull();
    });

    it('an out-of-range sp, a destroyed row or no data is not armor', () => {
      expect(cyberwareArmorSp({ sp: 60 })).toBeNull();
      expect(cyberwareArmorSp({ sp: 8, destroyed: true })).toBeNull();
      expect(cyberwareArmorSp({ description: '[EXAMPLE] armored at SP9.', destroyed: true })).toBeNull();
      expect(cyberwareArmorSp({ name: '[EXAMPLE] Implant' })).toBeNull();
      expect(cyberwareArmorSp('{')).toBeNull();
    });

    it('no description in item_data: the catalog row description decides', () => {
      const catalog = { name: '[EXAMPLE] Dermal Mesh', description: '[EXAMPLE] armored at SP9.' };
      expect(cyberwareArmorSp({ name: '[EXAMPLE] Dermal Mesh' }, catalog)).toEqual({ current: 9, max: 9 });
      expect(cyberwareArmorSp(JSON.stringify({ name: '[EXAMPLE] Dermal Mesh' }), catalog)).toEqual({ current: 9, max: 9 });
    });

    it('a catalog row alone decides max SP; item_data sp/description are ignored', () => {
      const plain = { name: '[EXAMPLE] Dermal Mesh', description: '[EXAMPLE] a mesh under the skin' };
      expect(cyberwareArmorSp({ sp: 50, description: '[EXAMPLE] armor SP40' }, plain)).toBeNull();
      const armored = { name: '[EXAMPLE] Dermal Mesh', description: '[EXAMPLE] armored at SP9.' };
      expect(cyberwareArmorSp({ sp: 50, current_sp: 3 }, armored)).toEqual({ current: 3, max: 9 });
      expect(cyberwareArmorSp({ sp: 8 }, null)).toEqual({ current: 8, max: 8 });
    });

    it('the catalog sp field wins over its description', () => {
      expect(cyberwareArmorSp({}, { sp: 8, description: '[EXAMPLE] armored at SP9.' })).toEqual({ current: 8, max: 8 });
    });
  });

  describe('clampCurrentSp', () => {
    it('floors, clamps to [0, max] and treats non-finite as max', () => {
      expect(clampCurrentSp(4.7, 11)).toBe(4);
      expect(clampCurrentSp(-1, 11)).toBe(0);
      expect(clampCurrentSp(12, 11)).toBe(11);
      expect(clampCurrentSp(NaN, 11)).toBe(11);
      expect(clampCurrentSp(undefined, 11)).toBe(11);
      expect(clampCurrentSp('5', 11)).toBe(11);
    });
  });

  describe('wornArmorSp', () => {
    it('clamps current_sp from item_data; absent means full', () => {
      expect(wornArmorSp(row({ current_sp: -3 }, 'head', HELMET))).toEqual({ current: 0, max: 11 });
      expect(wornArmorSp(row({ current_sp: 99 }, 'head', HELMET))).toEqual({ current: 11, max: 11 });
      expect(wornArmorSp(row({}, 'head', HELMET))).toEqual({ current: 11, max: 11 });
    });

    it('legacy snapshot (no catalog row, no sp): max from the slot', () => {
      expect(wornArmorSp(row(SNAPSHOT, 'head'))).toEqual({ current: 7, max: 7 });
      expect(wornArmorSp(row({ ...SNAPSHOT, slot: 'body' }, null))).toEqual({ current: 4, max: 4 });
      const set11 = { head_sp: { current: 11, max: 11 }, body_sp: { current: 11, max: 11 }, slot: 'set' };
      expect(wornArmorSp(row(set11, 'set'))).toEqual({ current: 11, max: 11 });
      const set11x7 = { head_sp: { current: 11, max: 11 }, body_sp: { current: 7, max: 7 }, slot: 'set' };
      expect(wornArmorSp(row(set11x7, 'set'))).toBeNull();
      expect(wornArmorSp(row({ head_sp: { current: 60, max: 60 }, slot: 'head' }, 'head'))).toEqual({ current: 50, max: 50 });
    });

    it('a catalog row replaces the snapshot', () => {
      const snap13 = { head_sp: { current: 13, max: 13 }, slot: 'head' };
      expect(wornArmorSp(row(snap13, 'head', HELMET))).toEqual({ current: 11, max: 11 });
      const snap50 = { head_sp: { current: 50, max: 50 }, slot: 'head' };
      const { sp: _sp, ...helmetNoSp } = HELMET;
      expect(wornArmorSp(row(snap50, 'head', helmetNoSp))).toBeNull();
      const shield = { name: '[EXAMPLE] Riot Board', hp: 10 };
      const snap11 = { body_sp: { current: 11, max: 11 }, slot: 'body' };
      expect(wornArmorSp(row(snap11, 'body', shield))).toBeNull();
      expect(wornArmorCovers(row(snap11, 'body', shield))).toEqual([]);
    });

    it('a catalog sp outside 0-50 is not a source', () => {
      expect(wornArmorSp(row({}, 'head', { ...HELMET, sp: 60 }))).toBeNull();
      expect(wornArmorSp(row({}, 'head', { ...HELMET, sp: 7.5 }))).toBeNull();
    });

    it('stored sp (no catalog row) uses the same rules over item_data', () => {
      expect(wornArmorSp(row({ name: '[EXAMPLE] Vest', sp: 11, covers: ['body'], current_sp: 9 }, 'body'))).toEqual({ current: 9, max: 11 });
      expect(wornArmorSp(row({ name: '[EXAMPLE] Vest', sp: 60, covers: ['body'] }, 'body'))).toBeNull();
    });

    it('malformed item_data reads as {} and throws nothing', () => {
      for (const bad of ['null', '[]', '5', '{']) {
        expect(wornArmorSp(row(bad, 'body'))).toBeNull();
        expect(wornArmorCovers(row(bad, null))).toEqual([]);
        expect(allowedArmorSlots(row(bad, null))).toEqual([]);
      }
    });

    it('coverage does not need SP', () => {
      const r = row({ name: '[EXAMPLE] Vest', covers: ['body'] }, null);
      expect(wornArmorSp(r)).toBeNull();
      expect(wornArmorCovers(r)).toEqual(['body']);
    });

    it('a shield in item_data (no catalog row) is not worn armor', () => {
      const r = row({ name: '[EXAMPLE] Riot Board', hp: 10 }, null);
      expect(wornArmorSp(r)).toBeNull();
      expect(wornArmorCovers(r)).toEqual([]);
    });
  });

  describe('wornArmorCovers', () => {
    it('comes from one resolved slot', () => {
      expect(wornArmorCovers(row({}, 'set', HELMET))).toEqual(['head']);
      expect(wornArmorCovers(row({}, 'head', EITHER))).toEqual(['head']);
      expect(wornArmorCovers(row({ slot: 'head' }, null, EITHER))).toEqual(['head']);
      expect(wornArmorCovers(row({}, null, EITHER))).toEqual(['body']);
      expect(wornArmorCovers(row({}, null, SUIT))).toEqual(['head', 'body']);
      expect(wornArmorCovers(row({ head_sp: { current: 11, max: 11 }, body_sp: { current: 11, max: 11 }, slot: 'set' }, null)))
        .toEqual(['head', 'body']);
    });

    it('an either-slot row with a single stored covers member takes it', () => {
      expect(wornArmorCovers(row({ covers: ['head'] }, null, EITHER))).toEqual(['head']);
    });
  });

  describe('allowedArmorSlots / resolveArmorSlot', () => {
    it('helmet: head only; a forced set is refused', () => {
      expect(allowedArmorSlots(row({}, null, HELMET))).toEqual(['head']);
      expect(resolveArmorSlot(row({}, null, HELMET), 'set')).toBeNull();
      expect(resolveArmorSlot(row({}, null, HELMET), 'head')).toBe('head');
      expect(resolveArmorSlot(row({}, null, HELMET))).toBe('head');
    });

    it('set armor: set only', () => {
      expect(allowedArmorSlots(row({}, null, SUIT))).toEqual(['set']);
      expect(resolveArmorSlot(row({}, null, SUIT), 'head')).toBeNull();
    });

    it('either-slot: head and body; a forced slot is honoured', () => {
      expect(allowedArmorSlots(row({}, null, EITHER))).toEqual(['head', 'body']);
      expect(resolveArmorSlot(row({}, null, EITHER), 'head')).toBe('head');
      expect(resolveArmorSlot(row({}, null, EITHER), 'set')).toBeNull();
      expect(resolveArmorSlot(row({ slot: 'head' }, 'body', EITHER))).toBe('body');
    });

    it('legacy snapshot: the item_data slot', () => {
      expect(allowedArmorSlots(row({ ...SNAPSHOT, slot: 'body' }, null))).toEqual(['body']);
    });

    it('no covers and a slot hint only: the hint (coverage only)', () => {
      const r = row({ name: '[EXAMPLE] Cap', slot: 'head' }, null);
      expect(allowedArmorSlots(r)).toEqual(['head']);
      expect(wornArmorSp(r)).toBeNull();
    });

    it('a catalog row with invalid covers and no is_set has no slot', () => {
      const bad = { name: '[EXAMPLE] Pads', sp: 4, covers: ['arm'] };
      expect(allowedArmorSlots(row({ slot: 'body' }, 'body', bad))).toEqual([]);
      expect(resolveArmorSlot(row({ slot: 'body' }, 'body', bad))).toBeNull();
    });
  });
});
