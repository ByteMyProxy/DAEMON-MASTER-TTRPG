// #538: the pure rules of falling and exposure. Invented [EXAMPLE] numbers.
import { describe, expect, it } from 'vitest';
import { exposedText, exposureText, readExposure, weatherOf } from './exposure.js';
import { toldForGM } from '../utils/toldOnce.js';
import { fallText, fallTimes } from './falling.js';

describe('falling', () => {
  it('rolls once for every full stretch, from the shortest fall that hurts', () => {
    expect([5, 9, 10, 19, 20, 35].map((d) => fallTimes({ from: 10, per: 10 }, d))).toEqual([0, 0, 1, 1, 2, 3]);
    expect(fallTimes({ from: 6, per: 5 }, 5)).toBe(0);
  });

  it('says what happened', () => {
    const base = { combatant_id: null, name: '[EXAMPLE] V', distance: 12 };
    expect(fallText({ ...base, landing: 'short' })).toBe('[EXAMPLE] V falls 12 m/yds. Too short to hurt.');
    expect(fallText({ ...base, distance: 0, landing: 'dead', edge: { caught: false, by: 'out' } })).toBe('[EXAMPLE] V falls: Unconscious, no try to catch the edge. Nobody survives that: [EXAMPLE] V is dead.');
    expect(fallText({ ...base, landing: 'caught', edge: { caught: true, by: 'grapple' } })).toBe('[EXAMPLE] V falls: a grapple line holds. No damage.');
    expect(fallText({ ...base, landing: 'hurt', damage: { raw_damage: 7, penetrating_damage: 3 } as never, hp_after: 20, check: { total: 9, dv: 12, passed: false }, stabilization_lost: true }))
      .toBe('[EXAMPLE] V falls 12 m/yds. 7 damage, 3 through armor. Athletics 9 vs DV 12: no whole leg left to break. HP 20, no longer stabilized.');
  });

  it('tells the GM only of what is new, and drops what is no fall', () => {
    const at = (h: number) => `2026-01-01T0${h}:00:00.000Z`;
    expect(toldForGM([{ text: 'a', at: at(1) }, { text: 5, at: at(3) }, null, { text: 'b', at: at(3) }], at(2))).toEqual(['b']);
    expect([toldForGM(undefined, undefined), toldForGM([{ text: 'a', at: 'x' }], at(1))]).toEqual([undefined, undefined]);
  });
});

describe('exposure', () => {
  const E = { count: 1, sides: 6, hours: 20 };
  it('reads only what it wrote', () => {
    expect([readExposure(E), readExposure({ ...E, hours: 99 }), readExposure({ hours: 3 }), readExposure('x')]).toEqual([E, { ...E, hours: 0 }, null, null]);
  });
  it('rolls at the end of each day, stops where the HP are gone, and never at 0 HP', () => {
    expect(weatherOf(E, 40, 3, () => 2)).toEqual({ rolls: [], hours: 3, left: 23 });
    expect(weatherOf(E, 40, 28, () => 2)).toEqual({ rolls: [2, 2], hours: 28, left: 0 });
    expect(weatherOf(E, 3, 100, () => 2)).toEqual({ rolls: [2, 2], hours: 28, left: 0 });
    expect(weatherOf(E, 0, 100, () => 2)).toEqual({ rolls: [], hours: 100, left: 0 });
  });
  it('says so', () => {
    expect(exposedText(E)).toContain('1d6');
    expect(exposureText({ days: 2, damage: 5, hp_after: 3, stabilization_lost: true })).toBe('Exposure: 5 HP lost in 2 days, HP 3, no longer stabilized.');
  });
});
