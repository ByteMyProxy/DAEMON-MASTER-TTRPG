// #487: values derived from BODY and WILL. Descriptions are invented wording, not book text.
import { describe, it, expect } from 'vitest';
import {
  derivedVitals, effectiveBody, HP_MAX_LIMIT, maxHp, NO_BODY_EFFECTS, readBodyEffect, seriouslyWoundedAt, shiftHp,
} from './derived.js';

const REACHES = 'This changes the HP and Death Save of the wearer.';

describe('maximum HP and Seriously Wounded threshold (Core PDF p.80)', () => {
  it.each([
    // body, will, max, threshold
    [2, 2, 20, 10], [2, 3, 25, 13], [5, 5, 35, 18], [6, 7, 45, 23], [7, 6, 45, 23], [8, 8, 50, 25], [14, 8, 65, 33], [20, 20, 110, 55],
  ])('BODY %i WILL %i -> %i HP, Seriously Wounded below %i', (body, will, max, threshold) => {
    expect(maxHp(body, will)).toBe(max);
    expect(seriouslyWoundedAt(max)).toBe(threshold);
  });
  it('the limit is the largest possible maximum', () => expect(maxHp(20, 20)).toBe(HP_MAX_LIMIT));
});

describe('readBodyEffect', () => {
  it('reads an addition with its cap', () => {
    expect(readBodyEffect(`Denser fibres. Increases BODY by 2. ${REACHES} Cannot raise BODY above 10.`)).toEqual({ kind: 'add', value: 2, cap: 10 });
    expect(readBodyEffect(`Increases your BODY by 2. ${REACHES} User cannot raise their BODY to 11 or higher this way.`)).toEqual({ kind: 'add', value: 2, cap: 10 });
    expect(readBodyEffect(`Increases BODY by 1. ${REACHES}`)).toEqual({ kind: 'add', value: 1 });
  });
  it('reads a set value', () => {
    expect(readBodyEffect(`Increases user\u2019s BODY to 12. ${REACHES}`)).toBeNull(); // unknown wording is not guessed
    expect(readBodyEffect(`Increases the user\u2019s BODY to 12. ${REACHES}`)).toEqual({ kind: 'set', value: 12 });
  });
  it('a text that leaves HP and Death Save alone, or does not mention them, is no effect', () => {
    expect(readBodyEffect('Increases BODY to 12. This does not change your HP or Death Save.')).toBeNull();
    expect(readBodyEffect('Increases BODY to 12.')).toBeNull();
    expect(readBodyEffect(REACHES)).toBeNull();
    expect(readBodyEffect(`Increases BODY to 99. ${REACHES}`)).toBeNull();
    for (const v of [undefined, null, 5, {}, '']) expect(readBodyEffect(v)).toBeNull();
  });
  it('reads only the first 2000 characters, quickly', () => {
    expect(readBodyEffect(`${'x'.repeat(2000)}. Increases BODY by 2. ${REACHES}`)).toBeNull();
    const t0 = performance.now();
    readBodyEffect('increases '.repeat(300_000));
    expect(performance.now() - t0).toBeLessThan(200);
  });
});

describe('effectiveBody', () => {
  const lace = { kind: 'add', value: 2, cap: 10 } as const;
  it('adds up to the cap, then takes the highest set value', () => {
    expect(effectiveBody(6, [lace])).toBe(8);
    expect(effectiveBody(7, [lace, lace])).toBe(10);
    expect(effectiveBody(8, [{ kind: 'set', value: 14 }, lace, { kind: 'set', value: 12 }])).toBe(14);
  });
  it('never lowers the natural BODY', () => {
    expect(effectiveBody(11, [lace])).toBe(11);
    expect(effectiveBody(13, [{ kind: 'set', value: 12 }])).toBe(13);
    expect(effectiveBody(6, [])).toBe(6);
  });
});

describe('derivedVitals', () => {
  const at = (stats: unknown, extra: object = {}) => derivedVitals({ stats, ...extra }, NO_BODY_EFFECTS);
  it('derives both values, and nothing from an unknown STAT (#252)', () => {
    expect(at({ BODY: 6, WILL: 5 })).toEqual({ hpMax: 40, deathSave: 6 });
    expect(at({ BODY: 6 })).toEqual({ hpMax: null, deathSave: 6 });
    expect(at({ WILL: 6 })).toEqual({ hpMax: null, deathSave: null });
    expect(at({ BODY: '6', WILL: 5 })).toEqual({ hpMax: null, deathSave: null });
    expect(at(Object.create({ BODY: 6, WILL: 5 }))).toEqual({ hpMax: null, deathSave: null });
    expect(at(null)).toEqual({ hpMax: null, deathSave: null });
  });
  it('an override replaces the maximum only', () => {
    expect(at({ BODY: 6, WILL: 5 }, { hp_max_override: 55 })).toEqual({ hpMax: 55, deathSave: 6 });
    for (const bad of [0, 111, 1.5, '55', null]) expect(at({ BODY: 6, WILL: 5 }, { hp_max_override: bad }).hpMax).toBe(40);
  });
  it('a destroyed implant keeps the HP and drops the Death Save (FAQ p.20)', () => {
    expect(derivedVitals({ stats: { BODY: 8, WILL: 6 } }, { hp: [{ kind: 'set', value: 12 }], working: [] })).toEqual({ hpMax: 55, deathSave: 8 });
  });
});

describe('shiftHp', () => {
  it('an unchanged maximum changes nothing, whatever damage is carried', () => {
    expect(shiftHp({ current: 11, max: 20, carried_damage: 16 } as never, 20)).toEqual({ current: 11, max: 20, carried_damage: 16 });
    expect(shiftHp({ current: 11, max: 20 }, 20)).toEqual({ current: 11, max: 20 });
    expect(shiftHp({ current: 25, max: 20 }, 20)).toEqual({ current: 20, max: 20 });
  });
  it('keeps the damage taken', () => {
    expect(shiftHp({ current: 30, max: 40 }, 45)).toEqual({ current: 35, max: 45 });
    expect(shiftHp({ current: 40, max: 40 }, 35)).toEqual({ current: 35, max: 35 });
  });
  it('never kills and never wakes', () => {
    expect(shiftHp({ current: 3, max: 45 }, 35)).toEqual({ current: 1, max: 35, carried_damage: 8 });
    expect(shiftHp({ current: 0, max: 35 }, 45)).toEqual({ current: 0, max: 45 });
  });
  it('lowering and raising the maximum never heals', () => {
    expect(shiftHp(shiftHp({ current: 5, max: 40 }, 1), 40)).toEqual({ current: 5, max: 40 });
    expect(shiftHp(shiftHp(shiftHp({ current: 5, max: 40 }, 1), 20), 40)).toEqual({ current: 5, max: 40 });
    // 9 HP healed at the low maximum stay healed; the rest of the damage comes back.
    expect(shiftHp({ ...shiftHp({ current: 5, max: 40 }, 10), current: 10 }, 40)).toEqual({ current: 14, max: 40 });
    // At 0 HP the hidden damage is carried on the way down and shown again on the way up, never both.
    expect(shiftHp({ current: 0, max: 40 }, 1)).toEqual({ current: 0, max: 1, carried_damage: 39 });
    expect(shiftHp({ ...shiftHp({ current: 0, max: 40 }, 1), current: 1 }, 40)).toEqual({ current: 1, max: 40 });
    expect(shiftHp({ current: 0, max: 1, carried_damage: 35 } as never, 40)).toEqual({ current: 0, max: 40 });
    expect(shiftHp({ current: -3, max: 40 }, 30)).toEqual({ current: -3, max: 30, carried_damage: 10 });
    expect(shiftHp({ current: 30, max: 40, carried_damage: -5 } as never, 45)).toEqual({ current: 35, max: 45 });
  });
  it('unknown HP reads as unhurt', () => {
    expect(shiftHp(undefined, 40)).toEqual({ current: 40, max: 40 });
    expect(shiftHp({ current: Number.NaN, max: 1 }, 40)).toEqual({ current: 40, max: 40 });
  });
});
