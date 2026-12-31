// #597: bullets are sold by the calibre a weapon's magazine names (Core PDF p.342, p.345). Invented data.
import { describe, expect, it } from 'vitest';
import {
  ammoFamily, ammoHoldingText, ammoRoundsPerPurchase, ammoTypeText, calibreOf, isAmmoType, isBuyableAmmo, purchasableAmmoTypes, sameAmmo,
} from './ammoUnit';
import { AMMO_TYPES, BULLET_CALIBRES, WEAPON_AMMO_TYPES } from './catalogGuards';
import { firesRound, loadsOf } from './cyberweapon';
import { ammoName } from './magazine';

const lot = { name: 'Practice', cost: 10, cost_unit: 'per_10_units', compatible_ammo_types: ['bullet', 'slug', 'grenade'] };

describe('calibres', () => {
  it('the four sizes of the book, next to the types an ammunition row lists', () => {
    expect(BULLET_CALIBRES).toEqual(['medium_pistol', 'heavy_pistol', 'very_heavy_pistol', 'rifle']);
    expect(WEAPON_AMMO_TYPES).toEqual([...BULLET_CALIBRES, ...AMMO_TYPES]);
    expect([...BULLET_CALIBRES, 'bullet'].map((t) => ammoFamily(t as never))).toEqual(Array(5).fill('bullet'));
    expect(ammoFamily('slug')).toBe('slug');
    expect(['rifle', 'bullet', 'Rifle', '__proto__', null].map(isAmmoType)).toEqual([true, true, false, false, false]);
  });

  it('a lot is bought for one calibre; a plain bullet keeps its size and price but is not sold any more', () => {
    expect(purchasableAmmoTypes(lot)).toEqual([...BULLET_CALIBRES, 'slug', 'grenade']);
    expect(['rifle', 'bullet', 'grenade', 'arrow'].map((t) => ammoRoundsPerPurchase(lot, t))).toEqual([10, 10, 1, null]);
    expect(['rifle', 'slug', 'bullet', 'arrow', undefined].map((t) => isBuyableAmmo(lot, t))).toEqual([true, true, false, false, false]);
    expect(ammoRoundsPerPurchase({ ...lot, compatible_ammo_types: ['rifle'] }, 'rifle')).toBeNull();
  });

  it('a calibre goes with itself, and with a bullet nobody gave a size', () => {
    expect(sameAmmo('rifle', 'rifle')).toBe(true);
    expect(sameAmmo('rifle', 'heavy_pistol')).toBe(false);
    expect([sameAmmo('rifle', 'bullet'), sameAmmo('bullet', 'rifle')]).toEqual([true, true]);
    expect([sameAmmo('slug', 'bullet'), sameAmmo('slug', 'rifle'), sameAmmo('bullet', 'arrow')]).toEqual([false, false, false]);
  });

  it('fits a weapon by its calibre', () => {
    const fits = (type: string, bought: unknown, also?: string) => firesRound({ type, also, nonBasic: false } as never, lot, { ammo_type: bought });
    expect(fits('heavy_pistol', 'heavy_pistol')).toBe(true);
    expect(fits('heavy_pistol', 'rifle')).toBe(false);
    expect(fits('rifle', 'very_heavy_pistol')).toBe(false);
    expect([fits('rifle', 'bullet'), fits('bullet', 'rifle')]).toEqual([true, true]);
    expect([fits('slug', 'bullet'), fits('arrow', 'arrow'), fits('rifle', undefined), fits('rifle', '__proto__')]).toEqual([false, false, false, false]);
    expect(firesRound({ type: 'rifle', nonBasic: false }, { ...lot, compatible_ammo_types: ['slug'] }, { ammo_type: 'rifle' })).toBe(false);
  });

  it("a weapon's prose never takes its calibre away, another kind of round in it still counts", () => {
    expect(loadsOf({ ammo_type: 'heavy_pistol', description: '[EXAMPLE] It fires bullets.' })).toEqual({ type: 'heavy_pistol', nonBasic: false });
    expect(loadsOf({ ammo_type: 'rifle', description: '[EXAMPLE] It fires Non-Basic Bullets.' })).toEqual({ type: 'rifle', nonBasic: true });
    expect(loadsOf({ ammo_type: 'heavy_pistol', description: '[EXAMPLE] It fires arrows.' })).toEqual({ type: 'arrow', nonBasic: false });
  });

  it.each([
    ['m pistol', 'medium_pistol'], ['medium pistol', 'medium_pistol'], ['h pistol', 'heavy_pistol'], ['heavy pistol', 'heavy_pistol'],
    ['vh pistol', 'very_heavy_pistol'], ['very heavy pistol', 'very_heavy_pistol'], ['rifle', 'rifle'],
    ['pistol', undefined], ['smg', undefined], ['pistol rifle', undefined], ['heavy slug', undefined],
  ])('reads %s', (words, calibre) => {
    expect(calibreOf(words.split(' '))).toBe(calibre);
  });

  it('is shown in words', () => {
    expect(ammoTypeText('very_heavy_pistol')).toBe('very heavy pistol');
    expect(ammoHoldingText({ rounds_per_unit: 10, ammo_type: 'heavy_pistol' }, 2)).toBe('20 rounds, heavy pistol');
    const name = (ammo_type: string) => ammoName({ item_name: 'Practice', item_data: JSON.stringify({ ammo_type }) });
    expect(['medium_pistol', 'shell', 'bullet', 'arrow'].map(name)).toEqual(['Practice (medium pistol)', 'Practice (shell)', 'Practice', 'Practice']);
  });
});
