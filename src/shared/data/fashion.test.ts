// #473 Phase 1: fashion slot keys (names only).
import { FASHION_SLOTS, CORE_FASHION_STYLES, fashionSlotKey } from './fashion.js';
import * as rules from '../../main/services/extractorRules.js';

describe('fashionSlotKey (#473)', () => {
  it('Tops/Top and Hat/Hats share a key', () => {
    expect(fashionSlotKey('Tops')).toBe(fashionSlotKey('Top'));
    expect(fashionSlotKey('Hat')).toBe(fashionSlotKey('Hats'));
  });

  it('the 9 printed slots give 9 distinct keys', () => {
    expect(FASHION_SLOTS).toHaveLength(9);
    expect(new Set(FASHION_SLOTS.map(fashionSlotKey)).size).toBe(9);
  });

  it('folds case and non-letters', () => {
    expect(fashionSlotKey('contact-lenses')).toBe(fashionSlotKey('Contact Lenses'));
    expect(fashionSlotKey('  JACKETS ')).toBe(fashionSlotKey('Jacket'));
  });

  it('extractorRules re-exports the same lists', () => {
    expect(rules.FASHION_SLOTS).toBe(FASHION_SLOTS);
    expect(rules.CORE_FASHION_STYLES).toBe(CORE_FASHION_STYLES);
  });
});
