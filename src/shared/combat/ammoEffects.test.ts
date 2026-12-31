// #598: what a weapon says of its damage goes before its ammunition (Core PDF p.348-350). Invented data.
import { expect, it } from 'vitest';
import { weaponDamage, weaponEffect } from './ammoEffects';

it('the weapon before the round: its fire, no Critical Injury, no damage', () => {
  const round = { ablate: 3, burns: 2 };
  expect(weaponEffect(round, undefined)).toBe(round); // an ordinary weapon
  expect(weaponEffect(round, { read: true })).toEqual(round); // nothing of its own: the round's fire stays
  expect(weaponEffect(round, { read: true, burns: 5, noInjury: true })).toEqual({ ablate: 3, burns: 5, noInjury: true });
  expect(weaponEffect(round, {})).toEqual({ ablate: 3, other: true }); // its text was not read, so the GM says which fire
  expect(weaponEffect({}, {})).toEqual({});
  expect(weaponEffect({ ablate: 3 }, { read: true, noDamage: true })).toEqual({ ablate: 3, noDamage: true });
});

it('is read from a live row only as it should be there', () => {
  expect(weaponDamage({ type: 'exotic', burns: 4, no_critical_injury: true, exotic_rules: { no_damage: true } })).toEqual({ burns: 4, noInjury: true, read: true, noDamage: true });
  for (const bad of [{ burns: 0 }, { burns: 1.5 }, { burns: 999 }, { no_critical_injury: 'yes' }, { type: 'exotic', exotic_rules: { magazine: 0 } }]) expect(weaponDamage(bad)).toEqual({});
});
