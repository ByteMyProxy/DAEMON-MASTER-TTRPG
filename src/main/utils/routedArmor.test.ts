// #282: covers inference for gear rows routed to the armor bucket. Expected values are hand-written from the
// approved plan/milestone (name-only inference, shield guard), never copied from running the code.
import { describe, it, expect } from 'vitest';
import { normalizeRoutedArmor } from './routedArmor.js';

const SHIELD_REASON = 'shield row has sp and no hp; shields use hp (not converted)';
const base = { penalty: 0, cost: 100, availability: 'everyday' };

describe('normalizeRoutedArmor', () => {
  it('(a) leaves a valid covers untouched and reports no inference', () => {
    const out = normalizeRoutedArmor({ name: 'Anything', sp: 4, covers: ['head'], ...base });
    expect(out.item.covers).toEqual(['head']);
    expect(out.coversInferred).toBe(false);
    expect(out.dropReason).toBeUndefined();
  });

  it('(b) infers ["body"] from a name without head words', () => {
    const out = normalizeRoutedArmor({ name: 'Kevlar Vest', sp: 7, ...base });
    expect(out.item.covers).toEqual(['body']);
    expect(out.coversInferred).toBe(true);
  });

  it('(c) infers ["head"] from a helmet name', () => {
    const out = normalizeRoutedArmor({ name: 'Combat Helmet', sp: 7, ...base });
    expect(out.item.covers).toEqual(['head']);
    expect(out.coversInferred).toBe(true);
  });

  it('(d) infers ["head","body"] when the name has both words', () => {
    const out = normalizeRoutedArmor({ name: 'Head and Body Suit', sp: 7, ...base });
    expect(out.item.covers).toEqual(['head', 'body']);
    expect(out.coversInferred).toBe(true);
  });

  it('(d2) never reads the description or notes', () => {
    const out = normalizeRoutedArmor({
      name: 'Kevlar Vest', sp: 7, description: 'does not protect the head', notes: 'helmet sold separately', ...base,
    });
    expect(out.item.covers).toEqual(['body']);
  });

  it('(d3) matches an optional plural', () => {
    expect(normalizeRoutedArmor({ name: 'Riot Helmets', sp: 7, ...base }).item.covers).toEqual(['head']);
    expect(normalizeRoutedArmor({ name: 'Visors', sp: 3, ...base }).item.covers).toEqual(['head']);
  });

  it('(e) treats an empty covers and an invalid zone as missing', () => {
    expect(normalizeRoutedArmor({ name: 'Plate', sp: 7, covers: [], ...base }).item.covers).toEqual(['body']);
    const arm = normalizeRoutedArmor({ name: 'Plate', sp: 7, covers: ['arm'], ...base });
    expect(arm.item.covers).toEqual(['body']);
    expect(arm.coversInferred).toBe(true);
    expect(normalizeRoutedArmor({ name: 'Plate', sp: 7, covers: 'head', ...base }).item.covers).toEqual(['body']);
  });

  it('(f) collapses duplicate zones instead of re-inferring them', () => {
    const out = normalizeRoutedArmor({ name: 'Ballistic Cap', sp: 7, covers: ['head', 'head'], ...base });
    expect(out.item.covers).toEqual(['head']);
    expect(out.coversInferred).toBe(false);
    expect(normalizeRoutedArmor({ name: 'X', sp: 7, covers: ['head', 'body'], ...base }).item.covers).toEqual(['head', 'body']);
  });

  it('(g) does not mutate the input and leaves sp, hp and penalty alone', () => {
    const input = Object.freeze({ name: 'Kevlar Vest', sp: 7, penalty: -2, cost: 100, availability: 'everyday' });
    const out = normalizeRoutedArmor(input as unknown as Record<string, unknown>);
    expect(input).toEqual({ name: 'Kevlar Vest', sp: 7, penalty: -2, cost: 100, availability: 'everyday' });
    expect(out.item).toEqual({ name: 'Kevlar Vest', sp: 7, penalty: -2, cost: 100, availability: 'everyday', covers: ['body'] });
    expect(out.item).not.toBe(input);
  });

  it('(h) does not copy prototype-named keys and causes no pollution', () => {
    const input = JSON.parse('{"name":"Kevlar Vest","sp":7,"penalty":0,"__proto__":{"polluted":true},"constructor":{"x":1}}');
    const out = normalizeRoutedArmor(input);
    expect(Object.hasOwn(out.item, '__proto__')).toBe(false);
    expect(Object.hasOwn(out.item, 'constructor')).toBe(false);
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
    expect(out.item.covers).toEqual(['body']);
  });

  it('(i) matches head words on word boundaries only', () => {
    // each of these would be ['head'] if the word boundary were missing
    for (const name of ['Headstrong Jacket', 'Hooded Coat', 'Hoodie', 'Hatchback Plate', 'Helmsman Vest']) {
      expect(normalizeRoutedArmor({ name, sp: 7, ...base }).item.covers, name).toEqual(['body']);
    }
  });

  it('(j) infers nothing for a row with neither sp nor hp', () => {
    const out = normalizeRoutedArmor({ name: 'Combat Helmet', penalty: 0 });
    expect('covers' in out.item).toBe(false);
    expect(out.coversInferred).toBe(false);
  });

  it('(k) keeps a shield that has hp and no sp, with ["body"]', () => {
    const out = normalizeRoutedArmor({ name: 'Bulletproof Shield', hp: 10, penalty: 0 });
    expect(out.item).toEqual({ name: 'Bulletproof Shield', hp: 10, penalty: 0, covers: ['body'] });
    expect(out.dropReason).toBeUndefined();
  });

  it('(l) reports a drop reason for a shield with sp and no hp, and never converts sp', () => {
    const out = normalizeRoutedArmor({ name: 'Bulletproof Shield', sp: 10, penalty: 0 });
    expect(out.dropReason).toBe(SHIELD_REASON);
    expect('hp' in out.item).toBe(false);
    expect(out.item.sp).toBe(10);
    // a plural and a different case are still shields
    expect(normalizeRoutedArmor({ name: 'RIOT SHIELDS', sp: 10, penalty: 0 }).dropReason).toBe(SHIELD_REASON);
    // not a shield word: no drop reason
    expect(normalizeRoutedArmor({ name: 'Shieldwall Vest', sp: 10, penalty: 0 }).dropReason).toBeUndefined();
  });
});
