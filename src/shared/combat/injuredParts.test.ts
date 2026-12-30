// #533: the pure rules of injuries to one side of the body (Core PDF p.187-189, p.222-223).
import { describe, expect, it } from 'vitest';
import { handsFree } from './closeCombat.js';
import { deadArms, hasWholeLeg, injuryTitle, lostParts, openSides, whatFalls } from './injuredParts.js';
import { hurtByMoving, hurtHands, movingCosts, stoppedByMoving } from './injuryEffects.js';

const of = (name: string, side?: string, more: object = {}) => ({ name, side, treated: false, ...more });

it('names the side when it is known, and what is missing until it is treated', () => {
  expect([injuryTitle(of('Broken Arm', 'left')), injuryTitle(of('Broken Arm')), injuryTitle(of('Broken Arm', 'middle'))]).toEqual(['Broken Arm (left)', 'Broken Arm', 'Broken Arm']);
  expect(lostParts([of('Dismembered Arm', 'left'), of('Lost Eye'), of('Broken Leg', 'left'), of('Dismembered Leg', 'right', { treated: true })])).toEqual(['left arm', 'eye']);
});

it.each<[string, object[], string[]]>([
  ['Broken Arm', [], ['left', 'right']], ['Broken Arm', [of('Broken Arm', 'left')], ['right']], ['Dismembered Arm', [of('Broken Arm', 'left')], ['left', 'right']],
  ['Crushed Fingers', [of('Dismembered Arm', 'left')], ['right']], ['Broken Arm', [of('Dismembered Hand', 'left')], ['left', 'right']],
  ['Broken Leg', [of('Dismembered Leg', 'right'), of('Broken Leg', 'left')], []], ['Broken Leg', [of('Broken Leg', 'left', { treated: true })], ['left', 'right']],
  ['Broken Leg', [of('Broken Leg')], ['left', 'right']], ['Broken Ribs', [], []],
])('%s with %j can come on %j', (name, injuries, sides) => { expect(openSides(name, injuries)).toEqual(sides); });

it('arms, legs and hurt hands go by side', () => {
  const free = (...list: object[]) => handsFree([], false, list as never);
  expect(free(of('Broken Arm', 'left'), of('Dismembered Hand', 'left'))).toBe(1); // one arm, counted once
  expect(free(of('Broken Arm', 'left'), of('Dismembered Hand', 'right'))).toBe(0);
  expect(free(of('Broken Arm'), of('Dismembered Hand'))).toBe(0);
  expect(free(of('Broken Arm', 'left', { quick_fixed: true }))).toBe(2);
  expect(deadArms([of('Broken Arm', 'left'), of('Broken Arm')])).toEqual({ sides: new Set(['left']), unsided: 1 });
  expect([hasWholeLeg([of('Broken Leg', 'left'), of('Dismembered Leg', 'left')]), hasWholeLeg([of('Broken Leg', 'left'), of('Broken Leg', 'right')]), hasWholeLeg([of('Broken Leg'), of('Broken Leg')])]).toEqual([true, false, false]);
  const fingers = of('Crushed Fingers', 'left', { effect: '-4 to all Actions involving that hand.' });
  expect([hurtHands([fingers]), hurtHands([fingers, of('Dismembered Arm', 'left', { effect: 'The Dismembered Arm is gone.' })])]).toEqual([1, 0]);
});

describe('whatFalls', () => {
  const one = (id: string) => ({ id, oneHanded: true, holdable: true });
  const two = { id: 'long', oneHanded: false, holdable: false };
  it.each([
    [[one('a'), one('b')], undefined, 'right', 1, ['a']], [[one('a'), one('b')], undefined, 'left', 1, ['b']], [[one('a')], undefined, 'left', 1, []],
    [[one('a'), one('b')], 's', 'left', 1, ['s']], [[one('a')], 's', 'right', 1, ['a']], [[two], undefined, 'left', 1, ['long']],
    [[two, one('a')], undefined, 'right', 1, ['long', 'a']], [[one('a')], undefined, undefined, 1, ['a']], [[one('a'), one('b')], 's', 'left', 0, ['a', 'b', 's']],
  ] as const)('%j with shield %s, %s hand lost, %d arms left: %j', (weapons, shield, side, arms, fell) => { expect(whatFalls(weapons, shield, side, arms)).toEqual(fell); });
});

it('distances: more than the text says, never for an injury of a minute or one that is held together', () => {
  const ribs = of('Ribs', undefined, { effect: "At the end of every Turn where you move further than 4m/yds on foot, you re-suffer this Critical Injury's Bonus Damage directly to your Hit Points." });
  const dizzy = of('Dizzy', undefined, { effect: 'Whenever you move further than 4m/yds on foot in a Turn, you cannot take a Move Action on your next Turn.' });
  expect([hurtByMoving([ribs, dizzy], 5), hurtByMoving([ribs], 4), hurtByMoving([{ ...ribs, until: {} }], 9), hurtByMoving([{ ...ribs, quick_fixed: true }], 9)]).toEqual([['Ribs'], [], [], []]);
  expect([stoppedByMoving([ribs, dizzy], 5), stoppedByMoving([dizzy], 4)]).toEqual([['Dizzy'], []]);
  expect([movingCosts([ribs, dizzy]).length, movingCosts([{ ...ribs, until: {} }]), movingCosts(undefined)]).toEqual([2, [], []]);
});
