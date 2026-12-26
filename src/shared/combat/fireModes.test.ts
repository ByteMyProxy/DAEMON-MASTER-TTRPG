// #271: what a catalog row says about its ways to fire, and the factor of a burst.
import { describe, expect, it } from 'vitest';
import { FIRE_ERRORS, autofireProblem, autofireTimes, readAltFire } from './fireModes';

describe('readAltFire', () => {
  it('reads both, own keys only', () => {
    expect(readAltFire({ autofire: 4, shotgun_shell: true })).toEqual({ autofire: 4, shells: true });
    expect(readAltFire({ autofire: 3, suppressive_fire: true })).toEqual({ autofire: 3, suppressive: true });
    for (const bad of [null, undefined, 'x', [], {}, { autofire: 1 }, { autofire: 11 }, { autofire: 2.5 }, { autofire: '3' }, { shotgun_shell: 1 }, { suppressive_fire: 'yes' }, Object.create({ autofire: 3 })]) expect(readAltFire(bad)).toEqual({});
  });
});

it('the factor is the margin, between one and what the weapon says', () => {
  expect([[21, 17, 4], [21, 17, 3], [18, 17, 4], [99, 13, 4]].map(([t, dv, max]) => autofireTimes(t, dv, max))).toEqual([4, 3, 1, 4]);
});

it('only a ranged attack that is not aimed', () => {
  expect(autofireProblem('ranged', 'body')).toBeNull();
  expect(autofireProblem('thrown', 'body')).toBe(FIRE_ERRORS.RANGED);
  for (const area of ['head', 'leg', 'held_item'] as const) expect(autofireProblem('ranged', area)).toBe(FIRE_ERRORS.AIMED);
});
