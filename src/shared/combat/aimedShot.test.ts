// #521: the pure rule of Aimed Shots at a leg or a held item.
import { describe, expect, it } from 'vitest';
import { ATTACK_AREAS, hasWholeLeg, hitLocation, isAimed, isAreaWeapon, isBrokenLeg, isDropped } from './aimedShot.js';

const leg = (name: string, more: object = {}) => ({ name, treated: false, ...more });

describe('aimed areas', () => {
  it('everything but the body is aimed, and only the head is behind the helmet', () => {
    expect(ATTACK_AREAS.filter(isAimed)).toEqual(['head', 'leg', 'held_item', 'weak_point']);
    expect(ATTACK_AREAS.map(hitLocation)).toEqual(['body', 'head', 'body', 'body', 'body']);
  });

  it('grenades and rockets hit an area; a throw has the same entry of the table and may be a knife', () => {
    expect(isAreaWeapon('ranged', 'Grenade Launcher')).toBe(true);
    expect(isAreaWeapon('ranged', 'Rocket Launcher')).toBe(true);
    expect(isAreaWeapon('thrown', 'Grenade Launcher')).toBe(false);
    expect(isAreaWeapon('ranged', 'Assault Rifle')).toBe(false);
  });

  it('a leg is left until two are broken or gone; a Quick Fix does not mend one, a Treatment does', () => {
    expect(hasWholeLeg([])).toBe(true);
    expect(hasWholeLeg([leg('Broken Leg'), leg('Broken Arm')])).toBe(true);
    expect(hasWholeLeg([leg('broken leg', { quick_fixed: true }), leg('Dismembered Leg')])).toBe(false);
    expect(hasWholeLeg([leg('Broken Leg', { treated: true }), leg('Broken Leg')])).toBe(true);
    expect(hasWholeLeg([{ name: 7 }, {}])).toBe(true);
    expect([isBrokenLeg(' BROKEN LEG'), isBrokenLeg('Broken Arm'), isBrokenLeg(null)]).toEqual([true, false, false]);
  });

  it('only an own `true` puts an item on the ground', () => {
    expect([{ dropped: true }, { dropped: 'yes' }, {}, null, 'dropped', Object.create({ dropped: true })].map(isDropped)).toEqual([true, false, false, false, false, false]);
  });
});
