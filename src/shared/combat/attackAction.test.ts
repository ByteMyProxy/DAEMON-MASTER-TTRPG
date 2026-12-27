// #519: one Attack Action per Round (Core Rulebook PDF p.127, p.170-171, p.175-177).
import { describe, it, expect } from 'vitest';
import { ATTACK_ERRORS, OTHER_ACTION, actionNow, attacksLeft, attackRof, nextAttack, readRof, readTurnAction, type TurnAction } from './attackAction.js';

const two = { rof: 2 as const, aimed: false };
const one = { rof: 1 as const, aimed: false };
const aimed = { rof: 2 as const, aimed: true };

describe('nextAttack', () => {
  it('a ROF 2 attack leaves a second one open, and only one', () => {
    const first = nextAttack(null, 3, two) as TurnAction;
    expect(first).toEqual({ round: 3, attacks: 1, more: true });
    const second = nextAttack(first, 3, two) as TurnAction;
    expect(second).toEqual({ round: 3, attacks: 2, more: false });
    expect(nextAttack(second, 3, two)).toEqual({ refused: ATTACK_ERRORS.USED });
  });

  it('a ROF 1 attack is the whole Action, first or second', () => {
    expect(nextAttack(null, 1, one)).toEqual({ round: 1, attacks: 1, more: false });
    expect(nextAttack({ round: 1, attacks: 1, more: false }, 1, two)).toEqual({ refused: ATTACK_ERRORS.USED });
    expect(nextAttack({ round: 1, attacks: 1, more: true }, 1, one)).toEqual({ refused: ATTACK_ERRORS.ROF_ONE });
  });

  it('an Aimed Shot is the whole Action, first or second', () => {
    expect(nextAttack(null, 1, aimed)).toEqual({ round: 1, attacks: 1, more: false });
    expect(nextAttack({ round: 1, attacks: 1, more: true }, 1, aimed)).toEqual({ refused: ATTACK_ERRORS.AIMED });
  });

  it('nothing after another Action', () => {
    expect(nextAttack(OTHER_ACTION(1), 1, two)).toEqual({ refused: ATTACK_ERRORS.USED });
  });
});

it('attacksLeft: how often this attack still fits in the Round (#785)', () => {
  expect([attacksLeft(null, 1, two), attacksLeft(null, 1, one), attacksLeft(null, 1, aimed)]).toEqual([2, 1, 1]);
  expect([attacksLeft({ round: 1, attacks: 1, more: true }, 1, two), attacksLeft({ round: 1, attacks: 1, more: true }, 1, aimed), attacksLeft(OTHER_ACTION(1), 1, two)]).toEqual([1, 0, 0]);
  expect(attacksLeft(null, null, two)).toBeNull(); // nobody counts Rounds
});

it('actionNow: an older Round, no Round and nothing stored say nothing', () => {
  const stored = { round: 2, attacks: 1, more: true } as const;
  expect(actionNow(stored, 2)).toBe(stored);
  expect([actionNow(stored, 3), actionNow(stored, null), actionNow(null, 2)]).toEqual([null, null, null]);
});

describe('readTurnAction', () => {
  it('reads what was written', () => {
    for (const a of [OTHER_ACTION(1), nextAttack(null, 2, two), nextAttack(null, 2, one)]) expect(readTurnAction(JSON.stringify(a))).toEqual(a);
  });
  it.each([
    [null], [''], ['x'], ['[]'], ['null'], ['{}'], ['{"round":0,"attacks":1,"more":true}'], ['{"round":1.5,"attacks":1,"more":true}'],
    ['{"round":1,"attacks":3,"more":true}'], ['{"round":1,"attacks":1,"more":1}'], ['{"round":"1","attacks":1,"more":true}'], ['{"__proto__":{"round":1},"attacks":1,"more":true}'],
  ])('%s is nothing', (json) => { expect(readTurnAction(json)).toBeNull(); });
  it('an open second attack without a first is none', () => {
    expect(readTurnAction('{"round":1,"attacks":0,"more":true}')).toEqual({ round: 1, attacks: 0, more: false });
    expect(readTurnAction('{"round":1,"attacks":2,"more":true}')).toEqual({ round: 1, attacks: 2, more: false });
  });
});

it('attackRof: unarmed attacks come twice, a weapon by its own ROF, an unknown one once', () => {
  expect([attackRof('brawling', undefined), attackRof('martial_arts', 1), attackRof('melee', 2), attackRof('ranged', 1), attackRof('ranged', undefined), attackRof('thrown', 2)]).toEqual([2, 2, 2, 1, 1, 1]);
});

it('readRof: the printed number, else the melee class, else nothing', () => {
  expect([readRof(1, undefined), readRof(2, 'very_heavy'), readRof(3, undefined), readRof(undefined, 'very_heavy'), readRof(undefined, 'heavy')]).toEqual([1, 2, 2, 1, 2]);
  expect([readRof(undefined, undefined), readRof('2', undefined), readRof(0, undefined), readRof(1.5, undefined)]).toEqual([undefined, undefined, undefined, undefined]);
});
