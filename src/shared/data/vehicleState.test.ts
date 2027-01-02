// #588: SDP of an owned vehicle, how badly it is damaged, and who repairs it. Invented [EXAMPLE] data.
import { describe, it, expect } from 'vitest';
import { SYN_VEHICLE_REPAIR } from './__fixtures__/syntheticCatalog.js';
import { VEHICLE_STATE_ERRORS, damageLevel, hitText, sdpText, startProblem, storedSdp, vehicleRepairRule, vehicleState, vehicleTech } from './vehicleState.js';
import { NO_EFFECTS } from './vehicleEffects.js';
import { isBroken, saleName } from '../rules/selling.js';

describe('vehicleState', () => {
  it('full until something is lost; the live row says how much there can be', () => {
    expect(vehicleState('{}', { sdp: 12 }, NO_EFFECTS)).toEqual({ sdp: { current: 12, max: 12 }, sp: { current: 0, max: 0 }, damage: null, destroyed: false });
    expect(vehicleState({ sdp: 20, current_sdp: 5 }, { sdp: 12 }, NO_EFFECTS)?.sdp).toEqual({ current: 5, max: 12 });
    expect(vehicleState({ sdp: 20 }, null, NO_EFFECTS)?.sdp.max).toBe(20);
    expect(vehicleState({}, {}, NO_EFFECTS)).toBeNull();
  });
  it('untrusted numbers are clamped, and a maximum out of range is none', () => {
    const now = (current_sdp: unknown) => vehicleState({ current_sdp, current_sp: 99 }, { sdp: 12 }, NO_EFFECTS)!;
    expect([-3, 0.9, 7.8, 99, 'x', null, Infinity].map((v) => now(v).sdp.current)).toEqual([0, 0, 7, 12, 12, 12, 12]);
    expect(now(1).sp).toEqual({ current: 0, max: 0 });
    for (const sdp of [0, 0.5, 1e308, -4, '12', null]) expect(vehicleState({ sdp }, null, NO_EFFECTS), String(sdp)).toBeNull();
    expect(vehicleState('{"__proto__":{"sdp":9}}', null, NO_EFFECTS)).toBeNull();
    expect(vehicleState('{bad', null, NO_EFFECTS)).toBeNull();
    expect(vehicleState({}, { sdp: 12, current_sdp: 1 }, NO_EFFECTS)?.sdp.current).toBe(12); // never from the catalog row
  });
  it('#593: what upgrades add, and armor that is worn off is Minor Damage', () => {
    const now = (data: object, sdp = 5, sp = 9) => vehicleState(data, { sdp: 12 }, { sdp, sp });
    expect(now({})).toEqual({ sdp: { current: 17, max: 17 }, sp: { current: 9, max: 9 }, damage: null, destroyed: false });
    expect(now({ current_sp: 8 })).toMatchObject({ sp: { current: 8, max: 9 }, damage: 'minor', destroyed: false });
    expect(now({ current_sdp: 0, current_sp: 0 })).toMatchObject({ damage: 'destroyed', destroyed: true });
    expect(vehicleState({}, { sdp: 900 }, { sdp: 500, sp: 0 })!.sdp.max).toBe(1000); // what the tracker can hold
    expect(sdpText(now({ current_sp: 8 })!)).toBe('SDP 17/17, SP 8/9, Minor Damage');
  });
  it('the owner ruling: up to half is minor, more is major, nothing left is Destroyed', () => {
    expect([12, 11, 6, 5, 1, 0].map((current) => damageLevel({ current, max: 12 }))).toEqual([null, 'minor', 'minor', 'major', 'major', 'destroyed']);
    expect([6, 5].map((current) => damageLevel({ current, max: 11 }))).toEqual(['minor', 'major']);
    expect(damageLevel({ current: 0, max: 1 })).toBe('destroyed');
  });
  it('a Destroyed vehicle cannot be started', () => {
    expect(startProblem({ destroyed: true })).toBe(VEHICLE_STATE_ERRORS.DESTROYED);
    expect(startProblem({ destroyed: false })).toBeNull();
  });
});

describe('vehicleTech', () => {
  const by = (category: unknown, name = '[EXAMPLE] Thing') => vehicleTech(name, { category }, null);
  it.each([
    ['Motorcycle', 'Land Vehicle Tech'], ['Ground Vehicle', 'Land Vehicle Tech'], ['Boat', 'Sea Vehicle Tech'], ['AV', 'Air Vehicle Tech'],
    ['sea vehicles', 'Sea Vehicle Tech'], ['Trucks', 'Land Vehicle Tech'],
  ])('%s', (category, skill) => { expect(by(category)).toBe(skill); });
  it('by its name only when the category says nothing; never a guess', () => {
    expect(by('Vehicle', 'Example Gyrocopter')).toBe('Air Vehicle Tech');
    expect(by(undefined, 'AV-4 Example')).toBe('Air Vehicle Tech');
    expect(by('Boat', 'Example Car')).toBe('Sea Vehicle Tech');
    expect(by('Air and Sea', 'Example Car')).toBeNull();
    expect(by('Vehicle', 'Scrap Cart')).toBeNull();
    expect(by(7, 'Navigator')).toBeNull();
  });
  it('the live row goes before the stored one', () => {
    expect(vehicleTech('x', { category: 'Boat' }, { category: 'Motorcycle' })).toBe('Land Vehicle Tech');
  });
});

it('the repair goes by the damage; without the row there is none', () => {
  expect(vehicleRepairRule('major', SYN_VEHICLE_REPAIR)).toEqual({ rule: { dv: 12, hours: 34 } });
  expect(vehicleRepairRule('major', [])).toEqual({ problem: VEHICLE_STATE_ERRORS.NO_TABLE });
});

it('texts, and what a sale says about a damaged one', () => {
  expect(sdpText({ sdp: { current: 5, max: 12 }, sp: { current: 0, max: 0 }, damage: 'major' })).toBe('SDP 5/12, Major Damage');
  const hit = { inventory_id: 'v', name: 'Scrap Bike', before: 5, after: 0, max: 12, damage: 'destroyed' as const, destroyed: true, repair_ended: true };
  expect(hitText(hit)).toBe('Scrap Bike loses 5 SDP: 0/12 left, Destroyed. It cannot move and is no cover. The repair that was under way is lost.');
  const row = (data: object) => ({ item_name: 'Scrap Bike', item_category: 'vehicles', item_data: JSON.stringify(data), quantity: 1 });
  expect(saleName(row({ current_sdp: 5 }))).toBe('Scrap Bike (5 SDP left)');
  expect(saleName(row({}))).toBe('Scrap Bike');
  expect([0, 0.5, -1, 1].map((current_sdp) => isBroken(row({ current_sdp })))).toEqual([true, true, true, false]); // without any `sdp` in the row
  expect([storedSdp('{}'), storedSdp({ current_sdp: 1e9 })]).toEqual([null, 1000]);
});
