// #598: what a weapon says of its damage goes before its ammunition (Core PDF p.348-350). Invented data.
import { expect, it } from 'vitest';
import { readAmmoEffect, weaponDamage, weaponEffect } from './ammoEffects';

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

// #599: invented texts in the book's wording (Core PDF p.346-347)
const AGAIN = 'With it, whenever you cause the Odd Splinter Critical Injury, the victim rolls again until it is another. This second injury deals no Bonus Damage.';
const SECOND = 'With it, whenever you miss a shot by 3 or less in single shot mode, you get a second chance to hit. You add 8 to the d10 instead, with the only exception being LUCK.';
it('reads the second injury and the second chance, and leaves other wording to the GM', () => {
  expect(readAmmoEffect(AGAIN)).toEqual({ again: 'Odd Splinter' });
  expect(readAmmoEffect(SECOND)).toEqual({ second: { by: 3, adds: 8 } });
  for (const text of [AGAIN.replace('no Bonus', 'Bonus'), SECOND.replace('LUCK', 'skill'), SECOND.replace('by 3', 'by 30'), SECOND.replace('add 8', 'add 0'), SECOND.replace('single shot', 'any')]) expect(readAmmoEffect(text), text).toEqual({ other: true });
});
