// #593: what upgrades do to the vehicle itself, read from their text, and the windows of bulletproof glass. Invented [EXAMPLE] numbers.
import { describe, it, expect } from 'vitest';
import { NO_EFFECTS, effectsOf, readUpgradeEffect, seatsOf, vehicleEffects } from './vehicleEffects.js';
import { isWindow, readLost, windowLeft, windowsText } from './vehicleWindows.js';
import { DEFENCE_TEXTS } from './__fixtures__/vehicleDefences.js';
import { MAX_PER_VEHICLE } from './vehicleUpgrades.js';

const read = (description: string) => readUpgradeEffect({ description });
const of = (...names: (keyof typeof DEFENCE_TEXTS)[]) => effectsOf(names.map((n) => ({ description: DEFENCE_TEXTS[n] })));

describe('readUpgradeEffect', () => {
  it('each of them', () => {
    expect(read(DEFENCE_TEXTS.plates)).toEqual({ sp: 5 });
    expect(read(DEFENCE_TEXTS.frame)).toEqual({ sdp: 7, tow_tons: 3 });
    expect(read(DEFENCE_TEXTS.glass)).toEqual({ glass: [9, 21] });
    expect(read(DEFENCE_TEXTS.seats)).toEqual({ seats: 3, ejector: 'Very Heavy Melee Weapon' });
    expect(read(DEFENCE_TEXTS.lock)).toEqual({ lock: { dv: 14, weapon: 'Practice Zapper' }, cloak: 16 });
  });
  it('another wording, a number out of range or half a text is no effect', () => {
    for (const text of ['', '[EXAMPLE] A loud horn.', 'Armors the vehicle at SP 51', 'Armors the vehicle at SP 0', 'Armors the vehicle well', 'Adds 501 SDP to the vehicle', 'Adds many seats to the vehicle', 'can tow up to 5000 tons',
      'considered to be cover: Thin Bulletproof Glass (9 HP)', DEFENCE_TEXTS.seats.replace('Adds three seats to the vehicle', '')]) expect(read(text), text).toEqual({});
    expect(read(DEFENCE_TEXTS.lock.replace('Practice Zapper', 'x'))).toEqual({ cloak: 16 }); // nobody knows what a failure does
  });
  it('hostile lengths are read in no time', () => {
    const from = performance.now();
    for (const bait of ['struck by a helicopter blade ', 'hit in the body by a Aa ', 'Adds ', ' ']) read(bait.repeat(200_000));
    expect(performance.now() - from).toBeLessThan(500);
  });
});

describe('effectsOf', () => {
  it('taken together: thicker glass the second time, seats and SDP add up, the best armor', () => {
    expect(of()).toEqual(NO_EFFECTS);
    expect(of('glass').glass).toBe(9);
    expect([of('glass', 'glass').glass, of('glass', 'glass', 'glass').glass]).toEqual([21, 21]);
    expect(of('seats', 'plates', 'seats', 'plates', 'frame')).toMatchObject({ seats: 6, sp: 5, sdp: 7, tow_tons: 3, glass: null });
    expect(effectsOf(Array.from({ length: 400 }, () => ({ description: DEFENCE_TEXTS.seats }))).seats).toBe(3 * MAX_PER_VEHICLE);
  });
  it('only what is on this vehicle', () => {
    const economy = [{ name: 'Plates', kind: 'vehicle-upgrade', rank: 1, fits: ['all'], cost: 1, availability: 'cheap', description: DEFENCE_TEXTS.plates }] as never;
    const row = (id: string, on_vehicle?: string) => ({ id, item_name: 'Plates', item_category: 'gear', item_key: 'gear:plates', item_data: JSON.stringify({ on_vehicle }) });
    const rows = [{ id: 'v', item_name: 'Cart', item_category: 'vehicles', item_key: 'vehicles:cart', item_data: '{}' }, row('a'), row('b', 'v')] as never;
    expect(vehicleEffects('v', rows, economy).sp).toBe(5);
    expect(vehicleEffects('w', rows, economy).sp).toBe(0);
    expect(vehicleEffects('v', rows, [])).toEqual(NO_EFFECTS); // its book is off
  });
});

it('seats: the catalog, times the rooms, plus what was added', () => {
  const two = { ...NO_EFFECTS, seats: 2 };
  expect(seatsOf({}, { seats: 4 }, two)).toBe(6);
  expect(seatsOf({ seats: 1 }, null, two)).toBe(3);
  expect(seatsOf({ rooms: 5, per_room: true }, { seats: 4, per_room: true }, two)).toBe(22);
  expect(seatsOf({}, { seats: 4, per_room: true }, two)).toBeNull(); // nobody knows how many rooms
  for (const seats of [undefined, -1, 1.5, '4', 1e9]) expect(seatsOf({}, { seats }, two), String(seats)).toBeNull();
});

describe('windows', () => {
  it('what is stored is never trusted', () => {
    expect(readLost({ 1: 4, 2: 99, 3: 0, 4: -2, 5: 1.5, 6: '3', 31: 4, x: 4, __proto__: { 7: 3 } }, 9)).toEqual({ 1: 4, 2: 9 });
    for (const bad of [null, undefined, 7, 'x', [1, 2].slice(2)]) expect(readLost(bad, 9)).toEqual({});
    expect([1, 30].every(isWindow) && ![0, 31, 1.5, '1', null].some(isWindow)).toBe(true);
  });
  it('what is left, and how it is said', () => {
    const glass = { max: 9, lost: { 2: 4, 5: 9 } };
    expect([1, 2, 5].map((w) => windowLeft(glass, w))).toEqual([9, 5, 0]);
    expect(windowsText(glass)).toBe('window 2: 5/9, window 5: 0/9');
    expect(windowsText({ max: 9 })).toBeNull();
  });
});
