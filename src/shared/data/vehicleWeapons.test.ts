// #594: what the weapon upgrades of a vehicle carry, and who can use them. Invented [EXAMPLE] data.
import { describe, expect, it } from 'vitest';
import { GUN_TEXTS, GUN_WEAPONS } from './__fixtures__/vehicleWeapons.js';
import { facingOf, gunSeat, mountOf, onboardWeapon, readVehicleWeapon, weaponOn } from './vehicleWeapons.js';
import { GUNNER_ERRORS, seatProblem, workProblem } from '../combat/vehicleGunner.js';
import type { Weapon } from '../types/gamedata.js';
import type { CombatantView } from '../types/combat.js';

const read = (description: string) => readVehicleWeapon({ description });
const onboard = (text: string) => { const s = read(text); if (s?.kind !== 'onboard') throw new Error('no weapon'); return s; };

describe('readVehicleWeapon', () => {
  it('reads the weapon, its magazine, where it points and what the Family gives', () => {
    expect(read(GUN_TEXTS.burst)).toEqual({ kind: 'onboard', weapon: 'Tin Rifle', facings: ['front'], magazine: 24, autofire_only: true });
    expect(read(GUN_TEXTS.tube)).toEqual({ kind: 'onboard', weapon: 'Tin Rocket Launcher', facings: ['front'], magazine: 2 });
    expect(read(GUN_TEXTS.fire)).toEqual({ kind: 'onboard', weapon: 'Tin Torch', facings: ['front', 'side', 'back'] });
    expect(read(GUN_TEXTS.mount)).toEqual({ kind: 'mount', gifts: ['Tin Coil', 'Tin "Mule" Pipe', 'Lost Gun'] });
  });
  it('carries nothing with other wording, whatever its length', () => {
    for (const text of ['', '[EXAMPLE] A horn.', GUN_TEXTS.tube.replace('two', 'zero'), GUN_TEXTS.burst.replace('front-facing', 'down-facing'), `x ${GUN_TEXTS.fire}`, 'A '.repeat(5000), `A ${'x '.repeat(5000)}you can mount`]) expect(read(text), text.slice(0, 40)).toBeNull();
    expect(readVehicleWeapon({ description: undefined as never })).toBeNull();
    expect(read(GUN_TEXTS.mount.replace(/\[EXAMPLE\] include.*/, ''))).toEqual({ kind: 'mount', gifts: [] });
    const many = read(GUN_TEXTS.mount.replace('Tin Coil', Array.from({ length: 9 }, (_, i) => `G${i}`).join(', ')));
    expect(many).toMatchObject({ gifts: expect.objectContaining({ length: 6 }) });
  });
});

describe('onboardWeapon', () => {
  const weapons = GUN_WEAPONS as unknown as Weapon[];
  it('is the plain catalog weapon in standard quality with the magazine of its text, in no hand', () => {
    const gun = onboardWeapon(onboard(GUN_TEXTS.burst), weapons);
    expect(gun.facts).toMatchObject({ quality: 'standard', damage: '3d6', autofire: 3, limits: { autofire_only: true } });
    expect(gun.facts).not.toHaveProperty('suppressive');
    expect(gun.facts).not.toHaveProperty('hands');
    expect(gun.feed).toMatchObject({ type: 'rifle', size: 24 });
  });
  it('without its weapon in the catalog it attacks with nothing', () => {
    expect(onboardWeapon(onboard(GUN_TEXTS.burst), [])).toMatchObject({ weapon: undefined, feed: null, facts: { damage_missing: true } });
  });
  it('points where it was fitted, if the text still allows that', () => {
    expect([facingOf('{"facing":"back"}', onboard(GUN_TEXTS.fire)), facingOf('{"facing":"back"}', onboard(GUN_TEXTS.burst)), facingOf('{"facing":"up"}', onboard(GUN_TEXTS.fire))]).toEqual(['back', 'front', 'front']);
  });
});

it('links: a weapon is on a mount, a mount on a vehicle; anything that is gone counts as none', () => {
  const row = (id: string, item_category: string, data: object = {}) => ({ id, item_category, item_key: `${item_category}:${id}`, item_data: JSON.stringify(data) });
  const rows = [row('car', 'vehicles'), row('ring', 'gear', { on_vehicle: 'car' }), row('lone', 'gear', { on_vehicle: 'gone' }), row('gun', 'weapons', { on_mount: 'ring' }), row('astray', 'weapons', { on_mount: 'lone' }), row('knife', 'weapons')];
  const of = (id: string) => gunSeat(rows.find((r) => r.id === id)!, rows);
  expect([of('gun')?.seat, of('ring')?.seat, of('lone'), of('astray'), of('knife'), of('car')]).toEqual(['passenger', 'driver', null, null, null, null]);
  expect([mountOf(rows[3], rows)?.id, weaponOn('ring', rows)?.id, weaponOn('car', rows)]).toEqual(['ring', 'gun', undefined]);
});

describe('who can use one', () => {
  const ride = { id: 'r', hp: { current: 9, max: 9 }, defeated: false, vehicle: { item: 'car' } } as unknown as CombatantView;
  const moving = { ...ride, vehicle: { item: 'car', moving: true } } as unknown as CombatantView;
  const driver = { id: 'd', aboard: 'r', driving: { item: 'car' } } as unknown as CombatantView;
  const passenger = { id: 'p', aboard: 'r' } as unknown as CombatantView;
  const onTop = { ...passenger, outside: true } as CombatantView;
  const [hood, ring] = [{ item: 'car', seat: 'driver' }, { item: 'car', seat: 'passenger' }] as const;
  it('fires', () => {
    expect([driver, passenger, onTop].map((w) => [seatProblem(hood, w, [ride]), seatProblem(ring, w, [ride])])).toEqual([[null, GUNNER_ERRORS.PASSENGER], [GUNNER_ERRORS.DRIVER, null], [GUNNER_ERRORS.DRIVER, GUNNER_ERRORS.PASSENGER]]);
    expect([seatProblem(hood, driver, []), seatProblem(hood, driver, [{ ...ride, hp: { current: 0, max: 9 } } as CombatantView])]).toEqual([GUNNER_ERRORS.NOT_HERE, GUNNER_ERRORS.WRECK]);
  });
  it('works on it', () => {
    expect([driver, passenger].map((w) => workProblem(hood, w, [moving]))).toEqual([GUNNER_ERRORS.MOVING, GUNNER_ERRORS.MOVING]);
    expect([driver, passenger, onTop, { id: 'x' } as CombatantView].map((w) => workProblem(ring, w, [moving]))).toEqual([GUNNER_ERRORS.DRIVES, null, GUNNER_ERRORS.INSIDE, GUNNER_ERRORS.INSIDE]);
    expect([workProblem(hood, { id: 'x' } as CombatantView, [ride]), workProblem(hood, { id: 'x' } as CombatantView, [ride], true), workProblem(hood, driver, [], true)]).toEqual([null, GUNNER_ERRORS.INSIDE, GUNNER_ERRORS.INSIDE]);
  });
});
