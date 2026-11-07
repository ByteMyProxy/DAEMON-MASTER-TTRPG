// Issue #295 (plan: .omc/02_plans/resolved/issue-295.md, Phase 1). Expected values come from the Core
// Rulebook PDF p.480 "Item Repair" table, not from the implementation.
import { describe, it, expect } from 'vitest';
import { itemRepairHint, formatRepairHint } from './shieldRepair.js';

const GENERIC = 'DV and time by price category (Core Rulebook p.480)';

describe('itemRepairHint (Core Rulebook PDF p.480 Item Repair)', () => {
  it('Premium (the p.725 Bulletproof Shield, 100eb) -> DV17, 1 Day', () => {
    expect(itemRepairHint({ availability: 'premium' })).toEqual({ category: 'premium', dv: 17, time: '1 Day' });
  });

  it('maps every price category to the PDF row', () => {
    const expected: Array<[string, number, string]> = [
      ['cheap', 9, '1 Hour'],
      ['everyday', 9, '1 Hour'],
      ['costly', 13, '6 Hours'],
      ['premium', 17, '1 Day'],
      ['expensive', 21, '1 Week'],
      ['very_expensive', 24, '2 Weeks'],
      ['luxury', 29, '1 Month'],
      ['super_luxury', 29, '1 Month per 10,000eb of Item Price'],
    ];
    for (const [category, dv, time] of expected) {
      expect(itemRepairHint({ availability: category })).toEqual({ category, dv, time });
    }
  });

  it('returns null when the price category is missing or unknown (no cost-band guessing)', () => {
    expect(itemRepairHint({})).toBeNull();
    expect(itemRepairHint({ availability: 'rare' })).toBeNull();
    expect(itemRepairHint({ cost: 100 })).toBeNull();
    expect(itemRepairHint({ availability: '__proto__' })).toBeNull();
    expect(itemRepairHint(null)).toBeNull();
  });

  it('returns null for a non-string availability (snapshot-restored rows are unvalidated)', () => {
    expect(itemRepairHint({ availability: 17 })).toBeNull();
    expect(itemRepairHint({ availability: { dv: 9 } })).toBeNull();
    expect(itemRepairHint({ availability: ['premium'] })).toBeNull();
    expect(itemRepairHint({ availability: true })).toBeNull();
  });

  it('returns null for prototype-named strings and never echoes them', () => {
    for (const a of ['__proto__', 'constructor', 'toString', 'hasOwnProperty']) {
      expect(itemRepairHint({ availability: a })).toBeNull();
      const text = formatRepairHint(itemRepairHint({ availability: a }));
      expect(text).toBe(GENERIC);
      expect(text).not.toContain(a);
    }
    expect(itemRepairHint('{"availability":"__proto__"}')).toBeNull();
  });

  it('accepts item data as a JSON string and returns null for bad JSON', () => {
    expect(itemRepairHint('{"availability":"costly"}')).toEqual({ category: 'costly', dv: 13, time: '6 Hours' });
    expect(itemRepairHint('{not json')).toBeNull();
  });
});

describe('formatRepairHint', () => {
  it('formats a known hint with the rule and page', () => {
    expect(formatRepairHint({ category: 'premium', dv: 17, time: '1 Day' }))
      .toBe('TECH skill check DV17, 1 Day (Core Rulebook p.480)');
  });

  it('formats an unknown category as a fixed pointer to the table', () => {
    expect(formatRepairHint(null)).toBe(GENERIC);
  });

  it('uses only table values, never the category text', () => {
    const text = formatRepairHint({ category: 'very_expensive', dv: 24, time: '2 Weeks' });
    expect(text).toBe('TECH skill check DV24, 2 Weeks (Core Rulebook p.480)');
    expect(text).not.toContain('very_expensive');
  });
});
