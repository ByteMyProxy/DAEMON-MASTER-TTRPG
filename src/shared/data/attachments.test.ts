// #604 (Core Rulebook PDF p.343-345): which attachment goes on which weapon. Invented weapons and numbers.
import { describe, expect, it } from 'vitest';
import {
  attachedMelee, attachmentsByWeapon, clipColumn, clipSize, feedWith, FIT_ERRORS, fitProblem, fittedOn, implantFitProblem, isClip, isMadeFor, readUnderbarrel, slotCost, slotsOf, underbarrelOf, usedSlots, type FitWeapon,
} from './attachments.js';
import { EXOTIC_ATTACHMENT } from '../combat/exoticRules.js';

const gun = (name: string, more: object = {}) => ({ name, type: 'ranged', skill: 'Shoulder Arms', ammo_type: 'rifle', magazine: 5, description: '', ...more }) as unknown as FitWeapon;
const RIFLE = gun('Assault Rifle');
const BOW = gun('Long Bow', { skill: 'Archery', ammo_type: 'arrow', magazine: undefined });
const ALL = 'All Non-Exotic Ranged Weapons';
const item = (name: string, more: object = {}) => ({ name, slot_cost: 1, eligible_weapons: [ALL], effect: '[EXAMPLE]', ...more }) as Record<string, unknown>;
const clip = (name: string, size: number, column = 'Drum') =>
  item(name, { eligible_weapons: [`${ALL} except Bows/Crossbows`], effect: `[EXAMPLE] equal to its ${column} entry on the Clip Chart`, clip_sizes: [{ weapon: 'Assault Rifle', size }, { weapon: 'SMG', size: 90 }, { weapon: 'Heavy SMG', size: 95 }] });
const scope = item('Scope');

describe('made for', () => {
  const entry = (text: string) => item('x', { eligible_weapons: [text] });
  it.each([
    [ALL, RIFLE, true], [ALL, BOW, true], ['Ranged Weapons', BOW, true],
    [`${ALL} except Bows/Crossbows`, RIFLE, true], [`${ALL} except Bows/Crossbows`, BOW, false], [`${ALL} except Bows and Crossbows`, BOW, false],
    [`${ALL} fired with the Shoulder Arms Skill`, RIFLE, true], [`${ALL} fired with the Shoulder Arms Skill`, gun('Pistol', { skill: 'Handgun' }), false],
    [`${ALL} fired with the Juggling Skill`, gun('x', { skill: 'Juggling' }), false],
    ['Assault Rifle', RIFLE, true], ['Assault Rifles', RIFLE, true], ['Sniper Rifle', RIFLE, false],
    ['Heavy Pistol', gun('Heavy Pistol'), true], ['Heavy Pistol', gun('Very Heavy Pistol'), false], ['SMG', gun('Heavy SMG'), false],
    ['Heavy Pistol', gun('[EXAMPLE] Popper', { counterpart: 'Heavy Pistol' }), true],
    ['Anything that shoots', RIFLE, false], ['()', RIFLE, false], ['', RIFLE, false],
  ] as const)('%s', (text, weapon, fits) => {
    expect(isMadeFor(entry(text), weapon as FitWeapon)).toBe(fits);
  });

  it('no list, or something else in it: nothing', () => {
    expect(isMadeFor(item('x', { eligible_weapons: undefined }), RIFLE)).toBe(false);
    expect(isMadeFor(item('x', { eligible_weapons: [7, null] }), RIFLE)).toBe(false);
  });
});

describe('the text of an attachment', () => {
  it('says what it is; other wording is nothing (#252)', () => {
    expect([isClip(clip('Drum', 9)), isClip(item('a', { effect: 'Only one clip can be attached to a weapon at a time.' })), isClip(scope), isClip(undefined)]).toEqual([true, true, false, false]);
    expect([clipColumn(clip('a', 9)), clipColumn(clip('a', 9, 'extended')), clipColumn(clip('a', 9, 'Giant'))]).toEqual(['Drum', 'Extended', undefined]);
    const melee = (text: string) => attachedMelee(item('a', { effect: text }));
    expect([melee('this weapon can also be used as a Light Melee Weapon.'), melee('can also be used as a Very Heavy Melee Weapon'), melee('is used as a club')]).toEqual(['light', 'very_heavy', undefined]);
    expect([slotCost(item('a', { slot_cost: 2 })), slotCost(item('a', { slot_cost: 0 })), slotCost(item('a', { slot_cost: '1' })), slotCost(undefined)]).toEqual([2, undefined, undefined, undefined]);
  });
});

describe('an underbarrel (#606)', () => {
  const says = (effect: unknown) => readUnderbarrel(item('a', { effect }));
  const text = (weapon: string, size: number | string, unit = 'shots') => `[EXAMPLE]. When wielded in two hands, the weapon can also be used as a ${weapon}, with only ${size} ${unit} in its magazine. It is heavy.`;
  it('is read from its whole sentence; other wording is nothing (#252)', () => {
    expect(says(text('Shotgun', 4))).toEqual({ weapon: 'Shotgun', size: 4 });
    expect(says(text('Grenade Launcher', 3, 'grenades').toUpperCase())).toEqual({ weapon: 'GRENADE LAUNCHER', size: 3 });
    for (const other of [text('Shotgun', 0), text('Shotgun', 100), text('Shotgun', 'two'), text('x'.repeat(61), 4), text('Shotgun', 4).replace('two hands', 'one hand'), text('Shotgun', 4).replace(', with only 4 shots in its magazine', ''), 'can also be used as a Light Melee Weapon.', 7, undefined]) expect(says(other)).toBeUndefined();
  });
  it('a long text takes no long time', () => {
    const start = Date.now();
    says('When wielded in two hands, the weapon can also be used as a '.repeat(5000));
    says(`When wielded in two hands, the weapon can also be used as a ${'a '.repeat(100_000)}`);
    expect(Date.now() - start).toBeLessThan(200);
  });
  it('works as the catalog\'s weapon of that name, with its own magazine; an exotic, an example or one nobody feeds is none', () => {
    const named = (more: object) => underbarrelOf(item('a', { effect: text('Shotgun', 4) }), [gun('Shotgun', { ammo_type: 'slug', alt_fire: { shotgun_shell: true }, ...more }) as never]);
    expect(named({})!.feed).toEqual({ type: 'slug', also: 'shell', size: 4 });
    expect(named({ magazine: undefined })!.feed.size).toBe(4);
    for (const more of [{ type: 'exotic', exotic_rules: {} }, { type: 'melee' }, { skill: 'Melee Weapon' }, { source: 'template' }, { ammo_type: undefined }, { name: 'Other' }]) expect(named(more)).toBeNull();
    expect(underbarrelOf(undefined, [])).toBeNull();
  });
});

describe('what fits', () => {
  it('three slots on a ranged weapon, none on a melee weapon, those of its text on an exotic', () => {
    expect([slotsOf(RIFLE), slotsOf({ type: 'melee' }), slotsOf({ type: 'exotic' }), slotsOf({ type: 'exotic', exotic_rules: { attachment_slots: 1 } } as never)]).toEqual([3, 0, 0, 1]);
    const two = item('Two', { slot_cost: 2 });
    expect(fitProblem(RIFLE, two, [scope])).toBeNull();
    expect(fitProblem(RIFLE, two, [scope, item('Other')])).toBe(FIT_ERRORS.NO_ROOM);
    expect(fitProblem(RIFLE, two, [scope, undefined])).toBe(FIT_ERRORS.NO_ROOM); // one nobody can read takes a slot
    expect(usedSlots([two, undefined, scope])).toBe(4);
  });

  it.each([
    [RIFLE, undefined, [], FIT_ERRORS.NO_ATTACHMENT],
    [undefined, scope, [], FIT_ERRORS.NO_WEAPON],
    [gun('Club', { type: 'melee', skill: 'Melee Weapon' }), scope, [], FIT_ERRORS.NO_SLOTS],
    [gun('Odd', { type: 'exotic' }), scope, [], EXOTIC_ATTACHMENT],
    [gun('Odd', { type: 'exotic', exotic_rules: {} }), scope, [], EXOTIC_ATTACHMENT],
    [RIFLE, scope, [item('SCOPE')], FIT_ERRORS.TWICE],
    [RIFLE, clip('Drum', 9), [clip('Long', 7)], FIT_ERRORS.ONE_CLIP],
    [RIFLE, { ...clip('Drum', 9), clip_sizes: undefined }, [], FIT_ERRORS.NO_CHART],
    [gun('Assault Rifle', { magazine: undefined }), clip('Drum', 9), [], FIT_ERRORS.NO_MAGAZINE],
    [gun('Musket'), clip('Drum', 9), [], FIT_ERRORS.NO_SIZE],
    [RIFLE, clip('Drum', 5), [], FIT_ERRORS.NO_LARGER],
    [RIFLE, item('a', { slot_cost: undefined }), [], FIT_ERRORS.SLOTS_UNKNOWN],
    [BOW, clip('Drum', 9), [], FIT_ERRORS.NOT_MADE_FOR],
  ] as const)('refuses, case %#', (weapon, what, on, why) => {
    expect(fitProblem(weapon as FitWeapon, what as Record<string, unknown>, on as never)).toBe(why);
  });

  it('takes what an exotic says it takes', () => {
    expect(fitProblem(gun('Odd', { type: 'exotic', exotic_rules: { attachment_slots: 1 } }), scope, [])).toBeNull();
  });
});

describe('a larger magazine', () => {
  it('goes by the type of the chart with the most words', () => {
    expect([clipSize(clip('a', 9), RIFLE), clipSize(clip('a', 9), gun('SMG')), clipSize(clip('a', 9), gun('Heavy SMG')), clipSize(scope, RIFLE)]).toEqual([9, 90, 95, undefined]);
  });
  it('changes only the size; never smaller, and two of them change nothing', () => {
    expect(feedWith(RIFLE, [scope, clip('a', 9)])).toMatchObject({ type: 'rifle', size: 9 });
    expect([feedWith(RIFLE, [scope]), feedWith(RIFLE, [clip('a', 3)]), feedWith(RIFLE, [clip('a', 9), clip('b', 12)])].map((f) => f?.size)).toEqual([5, 5, 5]);
    expect(feedWith(BOW, [clip('a', 9)])?.size).toBeNull();
    expect(feedWith(undefined, [clip('a', 9)])).toBeNull();
  });
});

describe('which weapon it is on', () => {
  const row = (id: string, item_category: string, data: object = {}) => ({ id, item_category, item_data: JSON.stringify(data) });
  const rows = [row('g', 'weapons'), row('a', 'weapon-attachments', { attached_to: 'g' }), row('b', 'weapon-attachments', { attached_to: 'gone' }), row('c', 'weapon-attachments'), row('d', 'gear', { attached_to: 'g' }), row('e', 'weapon-attachments', { attached_to: 'd' }), row('f', 'weapon-attachments', { attached_to: 7 })];
  it('only an attachment, and only on a weapon that is there', () => {
    expect(rows.map((r) => fittedOn(r, rows)?.id ?? null)).toEqual([null, 'g', null, null, null, null, null]);
    expect([...attachmentsByWeapon(rows)].map(([id, on]) => [id, on.map((r) => r.id)])).toEqual([['g', ['a']]]);
    expect(fittedOn({ id: 'x', item_category: 'weapon-attachments', item_data: 'no json' }, rows)).toBeNull();
  });
});

it('on a gun built into cyberware (#872): the one its text names and nothing that is a weapon or a magazine', () => {
  const link = item('Dream Link™');
  expect(implantFitProblem('Dream Link', link, 0)).toBeNull();
  expect(implantFitProblem('Dream Link', undefined, 0)).toBe(FIT_ERRORS.NO_ATTACHMENT);
  expect(implantFitProblem(undefined, link, 0)).toBe(FIT_ERRORS.NO_SLOTS);
  expect(implantFitProblem('Dream Link', item('Scope'), 0)).toBe(FIT_ERRORS.ONLY_ONE);
  expect(implantFitProblem('Dream Link', link, 1)).toBe(FIT_ERRORS.TWICE);
  for (const effect of ['The weapon can also be used as a Light Melee Weapon.', 'Only one clip can be attached.', 'When wielded in two hands, the weapon can also be used as a Thumper, with only 2 shots in its magazine.']) {
    expect(implantFitProblem('Dream Link', item('Dream Link', { effect }), 0)).toBe(FIT_ERRORS.NOT_MADE_FOR);
  }
  const arm = { id: 'a', item_category: 'cyberware', item_data: '{}' };
  const on = { id: 'l', item_category: 'weapon-attachments', item_data: '{"attached_to":"a"}' };
  expect(fittedOn(on, [arm, on])).toBe(arm);
  expect(attachmentsByWeapon([arm, on]).get('a')).toEqual([on]);
});
