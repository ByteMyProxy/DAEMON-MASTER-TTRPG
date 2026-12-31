// #532: what a Critical Injury does, read from its text. Invented [EXAMPLE] texts in the shape the reader knows.
import { describe, expect, it } from 'vitest';
import { headMultiplier, hurtHands, injuredMove, injuryEffectText, injuryTerms, moveInjuries, openPenalties, withLegsOut, readInjuryEffects, readInvolves } from './injuryEffects.js';
import { INJURY_TERMS } from './rules.js';
import { effectiveStat } from './derivedStats.js';
import { needsHurtHand, grabHurtHand } from './closeCombat.js';

const hurt = (name: string, effect: unknown, more: object = {}) => ({ name, effect, treated: false, body_part: 'body', ...more }) as never;
const ALL = hurt('Bruise', '-3 to all Actions.');
const EYE = hurt('Blinker', '-4 to Ranged Attacks & Perception Checks involving vision.');
const EAR = hurt('Tinnitus', '-1 to Perception Checks involving hearing.');
const ARM = hurt('Knuckles', '-2 to Melee Attacks.');
const HAND = hurt('Fingers', '-4 to all Actions involving that hand.');
const JAW = hurt('Jawbreak', '-5 to all Actions involving speech.');
const LEG = hurt('Limp', '-4 to MOVE (minimum 1).');
const values = (injuries: unknown[], roll: Parameters<typeof injuryTerms>[1]) => injuryTerms(injuries as never, roll).map((t) => [t.source, t.label, t.value]);

describe('reading the text', () => {
  it.each<[string, object]>([
    ['-3 to all Actions.', { penalties: [{ value: -3, on: 'actions' }] }],
    ['−3 to all Actions', { penalties: [{ value: -3, on: 'actions' }] }],
    ['–3  to\nall Actions .', { penalties: [{ value: -3, on: 'actions' }] }],
    ['-4 to Ranged Attacks & Perception Checks involving vision.', { penalties: [{ value: -4, on: 'ranged' }, { value: -4, on: { skill: 'Perception' }, involves: 'vision' }] }],
    ['The Left Arm is gone. You drop any items in that arm\'s hand immediately. Base Death Save Penalty is increased by 1.', { gone: true, drops: true, deathSave: true, penalties: [] }],
    ['-4 to MOVE (minimum 1). You cannot dodge attacks', { move: { value: -4, min: 1 }, noDodge: true, penalties: [] }],
    ['-2 to MOVE', { move: { value: -2, min: 0 }, penalties: [] }],
    ['Next Turn, you cannot take an Action, but you can still take a Move Action.', { noNextAction: true, penalties: [] }],
    ['Aimed Shots to your head multiply the damage of this example by 4 instead of 2.', { headMultiplier: 4, penalties: [] }],
    ['At the end of every Turn where you move further than 7m/yds on foot, you re-suffer this example Bonus Damage directly to your Hit Points.', { hurtsAfter: 7, penalties: [] }],
    ['Whenever you move further than 7 m/yds on foot in a Turn, you cannot take a Move Action on your next Turn. Additionally you take a -1 to Perception Checks involving hearing.', { noMoveAfter: 7, penalties: [{ value: -1, on: { skill: 'Perception' }, involves: 'hearing' }] }],
  ])('%s', (text, effects) => { expect(readInjuryEffects(text)).toEqual(effects); });

  it.each<[string, unknown]>([
    ['a condition nobody knows', '-3 to all Actions while it rains.'],
    ['one unknown statement next to a readable one', '-3 to all Actions. You glow in the dark.'],
    ['a bonus', '+3 to all Actions.'], ['nothing', ''], ['only spaces', '   '], ['no text', undefined], ['a number', 7],
    ['a penalty out of range', '-25 to all Actions.'], ['a zero', '-0 to all Actions.'], ['a multiplier out of range', 'Aimed Shots to your head multiply the damage of this example by 9 instead of 2.'],
    ['a text that is too long', `-3 to all Actions.${' '.repeat(600)}`],
  ])('gives nothing at all for %s', (_what, text) => {
    expect(readInjuryEffects(text)).toBeNull();
    expect(injuryEffectText({ effect: text } as never)).toBeNull();
    expect(values([hurt('X', text)], { kind: 'attack', attackKind: 'ranged' })).toEqual([]);
  });
});

describe('the terms of a roll', () => {
  const all = [ALL, EYE, EAR, ARM, HAND, JAW, LEG];
  it('count by what is rolled', () => {
    expect(values(all, { kind: 'attack', attackKind: 'ranged' })).toEqual([['injury', 'Bruise', -3], ['injury', 'Blinker', -4]]);
    expect(values(all, { kind: 'attack', attackKind: 'thrown' })).toEqual([['injury', 'Bruise', -3], ['injury', 'Blinker', -4]]);
    for (const attackKind of ['melee', 'brawling', 'martial_arts'] as const) expect(values(all, { kind: 'attack', attackKind })).toEqual([['injury', 'Bruise', -3], ['injury', 'Knuckles', -2]]);
    expect(values(all, { kind: 'defense', skill: 'Evasion' })).toEqual([['injury', 'Bruise', -3]]);
    expect(values(all, { kind: 'skill_check', skill: 'Stealth' })).toEqual([['injury', 'Bruise', -3]]);
    expect(values(all, { kind: 'skill_check' })).toEqual([['injury', 'Bruise', -3]]);
  });

  it('that somebody has to say: both senses when nobody did, exactly what was said otherwise', () => {
    const check = (skill: string, involves?: readonly ('vision' | 'hearing' | 'speech' | 'hand')[]) => values(all, { kind: 'skill_check', skill, involves }).map(([, label]) => label);
    expect(check('perception')).toEqual(['Bruise', 'Blinker', 'Tinnitus']);
    expect(check('Perception', ['hearing'])).toEqual(['Bruise', 'Tinnitus']);
    expect(check('Perception', [])).toEqual(['Bruise']);
    expect(check('Persuasion', ['speech', 'vision'])).toEqual(['Bruise', 'Jawbreak']);
    expect(check('Basic Tech', ['hand'])).toEqual(['Bruise', 'Fingers']);
  });

  it('end with a Quick Fix or a Treatment', () => {
    const roll = { kind: 'skill_check' } as const;
    expect(values([{ ...(ALL as object), quick_fixed: true }], roll)).toEqual([]);
    expect(values([{ ...(ALL as object), treated: true }], roll)).toEqual([]);
    expect(values([], roll)).toEqual([]);
    expect(injuryTerms(undefined, roll)).toEqual([]);
  });

  it('are at most six: the last one holds the rest, at most -10', () => {
    const terms = injuryTerms(Array.from({ length: 12 }, (_, i) => hurt(`Bruise ${i}`, '-3 to all Actions.')), { kind: 'skill_check' });
    expect(terms).toHaveLength(INJURY_TERMS);
    expect(terms.at(-1)).toEqual({ source: 'injury', label: 'Other injuries', value: -10 });
  });
});

it('MOVE: each injury has its own floor, a lower MOVE stays', () => {
  expect([injuredMove(7, [LEG]), injuredMove(3, [LEG]), injuredMove(0, [LEG]), injuredMove(7, [ALL])]).toEqual([3, 1, 0, 7]);
  expect(injuredMove(9, [LEG, hurt('Back', '-2 to MOVE')])).toBe(3);
  expect(moveInjuries([LEG, ALL])).toEqual(['Limp -4']);
  expect(effectiveStat('MOVE', 7, { injuries: [LEG] } as never)).toBe(3);
  expect(effectiveStat('REF', 7, { injuries: [LEG] } as never)).toBe(7);
});

it('the head multiplier is 2, or the highest an injury gives', () => {
  const skull = (n: number) => hurt('Any Name', `Aimed Shots to your head multiply the damage of this example by ${n} instead of 2.`);
  expect([headMultiplier([]), headMultiplier([ALL]), headMultiplier([skull(3), skull(4)]), headMultiplier([{ ...(skull(4) as object), quick_fixed: true }])]).toEqual([2, 2, 4, 2]);
  expect(headMultiplier([hurt('Cracked Skull', 'Unreadable.')])).toBe(2);
});

it('a leg that is out of order stands in for what else is wrong with that leg only (#601)', () => {
  const on = (name: string, side: string) => ({ name, side });
  const gone = on('Lost Leg', 'left');
  expect(withLegsOut([on('Sore Leg', 'left'), on('Sore Leg', 'right'), on('Sore Arm', 'left')], [gone])).toEqual([on('Sore Leg', 'right'), on('Sore Arm', 'left'), gone]);
  expect(withLegsOut([gone], [])).toEqual([gone]);
  expect(withLegsOut(undefined, undefined)).toEqual([]);
});

it('a hurt hand matters when the healthy ones are not enough', () => {
  expect([hurtHands([HAND, HAND, ALL]), hurtHands([JAW])]).toEqual([2, 0]);
  const two = { hands: 2, kind: 'ranged' } as const;
  const needs = (weapon: object, arms: number, injuries: unknown[], body = 5) => needsHurtHand(weapon as never, arms, body, injuries as never);
  expect([needs(two, 2, [HAND]), needs({ ...two, hands: 1 }, 2, [HAND]), needs({ ...two, hands: 1 }, 1, [HAND]), needs(two, 2, [ALL])]).toEqual([true, false, true, false]);
  expect([needs({ hands: 2, kind: 'melee' }, 2, [HAND], 8), needs({ hands: 2, kind: 'melee' }, 2, [HAND], 7)]).toEqual([false, true]);
  expect([grabHurtHand(2, [HAND]), grabHurtHand(1, [HAND]), grabHurtHand(1, [])]).toEqual([false, true, false]);
});

it('what the player has to say is asked for the Skill it can matter to', () => {
  expect(openPenalties([ALL, EYE, EAR], 'Perception')).toEqual([{ involves: 'vision', text: '-4 Blinker' }, { involves: 'hearing', text: '-1 Tinnitus' }]);
  expect(openPenalties([ALL, EYE, HAND, hurt('Thumb', '-1 to all Actions involving that hand.')], 'Stealth')).toEqual([{ involves: 'hand', text: '-4 Fingers, -1 Thumb' }]);
  expect(openPenalties([ALL], 'Perception')).toEqual([]);
});

it('says what it applies and what it does not', () => {
  expect(injuryEffectText({ effect: '-4 to MOVE (minimum 1). You cannot dodge attacks. -2 to all Actions involving speech.', death_save_penalty: 1 } as never))
    .toEqual({ applied: ['-2 to all Actions that need speech', '-4 to MOVE (at least 1)', 'Death Saves +1', 'no dodging'], rest: [] });
  expect(injuryEffectText({ effect: 'The Left Arm is gone.' } as never)).toEqual({ applied: ['the part is gone'], rest: [] });
  expect(injuryEffectText({ name: 'Dismembered Arm', side: 'left', effect: 'The Left Arm is gone.' } as never)?.applied).toEqual(['the left arm is gone']);
});

it.each<[unknown, unknown]>([
  [undefined, undefined], [[], []], [['vision', 'hand'], ['vision', 'hand']],
  [['vision', 'vision'], null], [['smell'], null], ['vision', null], [null, null], [[1], null], [['vision', 'hearing', 'speech', 'hand', 'vision'], null],
])('involves %j of a request reads %j', (value, read) => { expect(readInvolves(value)).toEqual(read); });

it.each([null, {}, 'text', [null], [undefined, 3]])('a damaged list %j has no effect and does not throw', (list) => {
  const injuries = list as never;
  expect([injuryTerms(injuries, { kind: 'attack' }), injuredMove(5, injuries), headMultiplier(injuries), hurtHands(injuries), openPenalties(injuries, 'Perception')])
    .toEqual([[], 5, 2, 0, []]);
});
