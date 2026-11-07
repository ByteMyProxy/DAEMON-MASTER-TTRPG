// Issue #286 (plan: .omc/02_plans/resolved/issue-286.md, Phase 1). Rules: Core Rulebook p.723, p.725.
import { describe, it, expect } from 'vitest';
import { isShield, shieldHp, equippedTwoHanded } from './shields.js';

describe('isShield', () => {
  it('is true for an armor row with hp and no sp', () => {
    expect(isShield({ name: 'Bulletproof Shield', hp: 10, covers: ['body'] })).toBe(true);
    expect(isShield({ hp: 10, covers: ['body'] })).toBe(true);
  });

  it('is false for an armor row with sp', () => {
    expect(isShield({ name: 'Kevlar', sp: 11, covers: ['body'] })).toBe(false);
    expect(isShield({ sp: 11, hp: 10, covers: ['body'] })).toBe(false);
  });

  it('is false for a non-finite or negative hp', () => {
    expect(isShield({ hp: -1 })).toBe(false);
    expect(isShield({ hp: NaN })).toBe(false);
    expect(isShield({})).toBe(false);
  });

  it('is false for a non-integer or out-of-range hp', () => {
    expect(isShield({ hp: 10.5 })).toBe(false);
    expect(isShield({ hp: 101 })).toBe(false);
    expect(isShield({ hp: '10' })).toBe(false);
    expect(isShield(null)).toBe(false);
  });
});

describe('shieldHp', () => {
  it('treats a missing current_hp as full', () => {
    expect(shieldHp('{"hp":10}')).toEqual({ current: 10, max: 10, destroyed: false });
  });

  it('reads, rounds down and clamps current_hp to [0, hp]', () => {
    expect(shieldHp('{"hp":10,"current_hp":3.7}')).toEqual({ current: 3, max: 10, destroyed: false });
    expect(shieldHp('{"hp":10,"current_hp":3}')).toEqual({ current: 3, max: 10, destroyed: false });
    expect(shieldHp('{"hp":10,"current_hp":99}')).toEqual({ current: 10, max: 10, destroyed: false });
    expect(shieldHp('{"hp":10,"current_hp":-5}')).toEqual({ current: 0, max: 10, destroyed: true });
  });

  it('accepts an already-parsed object', () => {
    expect(shieldHp({ hp: 10, current_hp: 0 })).toEqual({ current: 0, max: 10, destroyed: true });
  });

  it('returns null for a non-shield or malformed item_data', () => {
    expect(shieldHp('{"sp":11}')).toBeNull();
    expect(shieldHp('not json')).toBeNull();
  });
});

describe('equippedTwoHanded', () => {
  it('is true only for an equipped weapon row with hands === 2', () => {
    expect(equippedTwoHanded([{ item_category: 'weapons', equipped: 1, item_data: '{"hands":2}' }])).toBe(true);
    expect(equippedTwoHanded([{ item_category: 'weapons', equipped: 0, item_data: '{"hands":2}' }])).toBe(false);
    expect(equippedTwoHanded([{ item_category: 'weapon', equipped: 1, item_data: '{"hands":2}' }])).toBe(true);
    expect(equippedTwoHanded([{ item_category: 'weapons', equipped: 1, item_data: '{"name":"Knife"}' }])).toBe(false);
  });
});
