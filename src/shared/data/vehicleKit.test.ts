// #595: what the driving upgrades do, read from their text, and what is ready. Invented [EXAMPLE] numbers.
import { describe, expect, it } from 'vitest';
import { effectsOf, isSpareFor, readUpgradeEffect, spareStripRows } from './vehicleEffects.js';
import { nosHours, readKit, stripUsed } from './vehicleKit.js';
import { catalogItemJson } from './catalogItemJson.js';
import { DRIVING_ROWS, DRIVING_TEXTS as T } from './__fixtures__/drivingUpgrades.js';
import { isBoosted, readNewVehicle, readVehicleMark } from '../combat/vehicleTarget.js';

const read = (description: string) => readUpgradeEffect({ description });
const ID = '11111111-1111-4111-8111-111111111111';

describe('the texts', () => {
  it('each of them', () => {
    expect(read(T.nos)).toEqual({ nos: true });
    expect(read(T.plow)).toEqual({ plow: { extra: '2d4' } });
    expect(read(T.plugs)).toEqual({ steering: true });
    expect(read(T.strip)).toEqual({ strip: { dv: 15, skill: 'Cart Steering', dice: { count: 2, sides: 6 } }, spare: 7 });
    expect(effectsOf(DRIVING_ROWS)).toMatchObject({ plow: { extra: '2d4' }, steering: true, strip: { dv: 15 } });
  });
  it('another wording or a number out of range is no effect; a plow without readable dice only spares', () => {
    for (const text of [T.nos.replace('once per day', 'often'), T.plow.replace('nobody in your vehicle', 'nobody'), T.plugs.replace('REF 8', 'REF 6'), T.strip.replace('DV15', 'DV41'), T.strip.replace('2d6', 'some'), T.strip.replace('by the driver as an Action', '')]) expect(read(text), text).toEqual({});
    expect(read(T.plow.replace('2d4', '99d99'))).toEqual({ plow: {} });
    expect(read(T.strip.replace('7eb', '0eb'))).not.toHaveProperty('spare');
  });
  it('hostile lengths are read in no time', () => {
    const from = performance.now();
    for (const bait of ['must make a DV 1 A', 'ramming increases by 1', 'vehicle takes 1d', 'Replacement spike strips are ', 'slam the front of the vehicle ']) read(bait.repeat(100_000));
    expect(performance.now() - from).toBeLessThan(500);
  });
});

it('spare strips: one row per upgrade with a price, never over a name that is taken', () => {
  const [spare, ...none] = spareStripRows(DRIVING_ROWS, []);
  expect([spare, none]).toEqual([expect.objectContaining({ name: 'Spare Spike Strip (Tack Rope)', cost: 7, source: 'cyberpunk-red' }), []]);
  expect(spareStripRows(DRIVING_ROWS, [{ name: 'spare spike strip (TACK ROPE)' }])).toEqual([]);
  expect(spareStripRows([...DRIVING_ROWS, ...DRIVING_ROWS], [])).toHaveLength(1);
  const key = 'gear:spare spike strip (tack rope)';
  expect([isSpareFor({ item_category: 'gear', item_key: key }, 'Tack Rope'), isSpareFor({ item_category: 'weapons', item_key: key }, 'Tack Rope'), isSpareFor({ item_category: 'gear', item_key: `unpriced:${key}` }, 'Tack Rope')]).toEqual([true, false, false]);
  expect(isSpareFor({ item_category: 'gear', item_key: 'gear:Spare Spike Strip (Tack Rope ®)' }, 'Tack Rope®')).toBe(true);
});

describe('what is stored', () => {
  it('the keys of an upgrade are the server\'s, and read within bounds', () => {
    expect(catalogItemJson({ name: 'x', nos_hours: 1, strip_used: true })).toBe('{"name":"x"}');
    expect([{}, { nos_hours: 5 }, { nos_hours: 99 }, { nos_hours: -1 }, { nos_hours: '5' }, { nos_hours: 0.2 }].map(nosHours)).toEqual([0, 5, 24, 0, 0, 1]);
    expect([{}, { strip_used: true }, { strip_used: 1 }].map(stripUsed)).toEqual([false, true, false]);
  });
  it('the mark of the row in a fight: known keys within bounds', () => {
    const kit = { plow: { extra: '2d4' }, steering: true, nos: { left: 1, total: 2 }, strips: { left: 0, total: 1, dv: 15 } };
    expect(readVehicleMark({ kit: { ...kit, more: 1 }, boosted: { round: 3, by: ID, more: 1 } })).toEqual({ kit, boosted: { round: 3, by: ID } });
    for (const bad of [null, [], {}, { plow: 'x' }, { steering: 1 }, { nos: { left: 3, total: 2 } }, { nos: { left: 0, total: 31 } }, { strips: { left: 1, total: 1 } }, Object.create(kit)]) expect(readKit(bad), JSON.stringify(bad)).toBeUndefined();
    expect(readKit({ plow: { extra: '2d4; x' } })).toEqual({ plow: {} });
    for (const boosted of [{ round: -1, by: ID }, { round: 1, by: 'x' }, { round: 1.5, by: ID }]) expect(readVehicleMark({ boosted })).toEqual({});
    expect([readNewVehicle({ name: 'x', sdp: 5, kit }), readNewVehicle({ name: 'x', sdp: 5, boosted: {} })]).toEqual([null, null]);
  });
  it('a boost counts in the Turn it was used in', () => {
    const mark = { boosted: { round: 3, by: ID } };
    expect([isBoosted(mark, 3, ID), isBoosted(mark, 3, 'x'), isBoosted(mark, 4, ID), isBoosted(mark, null, null), isBoosted({ boosted: { round: 0, by: ID } }, null, null), isBoosted({}, 3, ID)]).toEqual([true, false, false, false, true, false]);
  });
});
