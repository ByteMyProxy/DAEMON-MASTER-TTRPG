// #552: reading cyberweapons and what an implant holds (Core PDF p.116, p.355, p.364-368). Invented [EXAMPLE] texts and dice.
import { describe, it, expect } from 'vitest';
import type { Weapon } from '../types/gamedata.js';
import { classWeapon, coatedWith, fitsHolder, heldIn, loadsOf, readCyberweapon, readHolds, readTakes } from './cyberweapon.js';
import { makeCyberwareLookup } from './cyberwareInstall.js';

const POPUP = 'Cyberarm Option A One-Handed Light, Medium, or Heavy Melee Weapon (any at all) is installed in the arm and folds away.';
const FANGS = 'Teeth. An Excellent Quality Medium Melee Weapon (3d4 damage, 1 ROF) nobody sees. A Vial of Nettle or Bramble (sold apart, pg. 9 ) can be kept and stored behind them.';

describe('a cyberweapon', () => {
  it.each([
    ['Cyberarm Option. Spoons. A Light Melee Weapon (3d4 damage, 2 ROF) that hides.', { melee_class: 'light', damage: '3d4' }],
    ['A tail. A Very Heavy Melee Weapon (5D8, 1 ROF) that hides.', { melee_class: 'very_heavy', damage: '5d8' }],
    ['Hook in the heel. Heavy Melee Weapon. Hides well.', { melee_class: 'heavy' }],
    [FANGS, { melee_class: 'medium', damage: '3d4', excellent: true }],
  ])('%s', (text, want) => expect(readCyberweapon(text)).toEqual(want));

  it.each([undefined, 7, '', POPUP, 'A Poor Quality Light Melee Weapon (3d4 damage, 2 ROF).', 'It cuts like a Light Melee Weapon.', 'Adds +2 to Melee Weapon Skill.', 'A Heavy Weapon.'])(
    'none in %j', (text) => expect(readCyberweapon(text)).toBeUndefined());

  it('takes missing dice from the plain weapon of its class', () => {
    const w = (name: string, more: object) => ({ name, type: 'melee', melee_class: 'light', damage: '3d4', ...more }) as Weapon;
    const rows = [w('a', { type: 'exotic' }), w('b', { source: 'template' }), w('c', { damage: 'none' }), w('d', { melee_class: 'heavy' }), w('e', {})];
    expect(classWeapon(rows, 'light')?.name).toBe('e');
    expect(classWeapon([...rows, w('Light Melee Weapon', { damage: '1d4' })], 'light')?.damage).toBe('1d4');
    expect(classWeapon(rows, 'medium')).toBeUndefined();
  });
});

describe('what an implant holds', () => {
  it('reads classes and vials', () => {
    expect(readHolds(POPUP)).toEqual({ what: 'melee', classes: ['light', 'medium', 'heavy'] });
    expect(readHolds(FANGS)).toEqual({ what: 'vial', names: ['Vial of Nettle', 'Vial of Bramble'] });
    for (const text of [undefined, 3, '', 'A One-Handed Launcher is installed.', 'A Vial of Nettle or Bramble is sold apart.']) expect(readHolds(text)).toBeUndefined();
  });

  it('fits by category, class and hands', () => {
    const popup = readHolds(POPUP)!;
    expect(fitsHolder(popup, 'weapons', { melee_class: 'heavy' }, {}, [])).toBe(true);
    expect(fitsHolder(popup, 'weapons', { melee_class: 'medium', hands: 1 }, {}, [])).toBe(true);
    for (const item of [{ melee_class: 'very_heavy' }, { melee_class: 'heavy', hands: 2 }, { type: 'ranged' }, {}]) expect(fitsHolder(popup, 'weapons', item, {}, [])).toBe(false);
    expect(fitsHolder(popup, 'gear', { melee_class: 'heavy' }, {}, [])).toBe(false);
    const fangs = readHolds(FANGS)!;
    expect(fitsHolder(fangs, 'gear', { name: 'vial of bramble' }, {}, [])).toBe(true);
    expect(fitsHolder(fangs, 'gear', { name: 'Vial of Water' }, {}, [])).toBe(false);
    expect(fitsHolder(fangs, 'weapons', { name: 'Vial of Bramble' }, {}, [])).toBe(false);
  });

  it('reads guns with one round, guns and shields of the owner (#553)', () => {
    const [eye, launcher] = ['An eye. Blinker Exotic Weapon, with only a single shot in the clip, hidden.', 'Cyberarm Option. A One-Handed Mud Thrower with only a single grenade in its magazine is there.'];
    expect([readCyberweapon(eye), readHolds(eye)]).toEqual([{ weapon: 'Blinker' }, { what: 'round', weapon: 'Blinker' }]);
    expect([readCyberweapon(launcher), readHolds(launcher)]).toEqual([{ weapon: 'Mud Thrower' }, { what: 'round', weapon: 'Mud Thrower' }]);
    expect(readHolds('A One-Handed Ranged Weapon (any) you bring is permanently installed into the arm.')).toEqual({ what: 'ranged' });
    expect(readHolds('Cyberarm Option. A Tin Shield which is concealed while folded.')).toEqual({ what: 'shield', name: 'Tin Shield' });
    for (const text of ['A Blinker with two shots in the clip.', 'You see a single shot in the clip.', 'It hides a Ranged Weapon.', 'A Tin Shield is sold apart.']) {
      expect([readCyberweapon(text), readHolds(text)], text).toEqual([undefined, undefined]);
    }
  });

  it('the one attachment a built-in gun takes (#872)', () => {
    const gun = 'A One-Handed Mud Thrower with only a single grenade in its magazine';
    const only = (rest: string) => `${gun} that is incompatible with all Weapon Attachments except ${rest}`;
    expect(['Dream Link is installed in the arm.', 'a Dream Link.', 'the Dream-Link, always.'].map((t) => readTakes(only(t)))).toEqual(['Dream Link', 'Dream Link', 'Dream-Link']);
    for (const text of [undefined, 4, '', gun, only('Dream Link and Scope.'), only('Dream Link or Scope is installed.'), only('Dream Link'), only('.'), only(`${'x'.repeat(80)}.`), 'It is compatible with all Weapon Attachments except Dream Link.']) expect(readTakes(text), String(text)).toBeUndefined();
    const rules = (description: string) => makeCyberwareLookup([{ name: 'Arm Gun', requires: 'Cyberarm', description }])('Arm Gun')?.takes;
    expect([rules(only('Dream Link.')), rules(`${gun}.`), rules('A blade. Heavy Melee Weapon. It is incompatible with all Weapon Attachments except Dream Link.')]).toEqual(['Dream Link', undefined, undefined]);
  });

  it('a gun takes what its own text says it fires, a sleeve a one-handed gun, a shield option its shield', () => {
    const blinker = { name: 'Blinker', ammo_type: 'bullet', description: 'A pistol that fires Non-Basic Arrows.' } as Weapon;
    expect(loadsOf(blinker)).toEqual({ type: 'arrow', only: 'non_basic' });
    expect(loadsOf({ ...blinker, description: '[EXAMPLE]' })).toEqual({ type: 'bullet' });
    expect(loadsOf(undefined)).toBeNull();
    const fits = (name: string, bought: string, weapons = [blinker], types = ['arrow', 'bullet']) =>
      fitsHolder({ what: 'round', weapon: 'Blinker' }, 'ammunition', { name, compatible_ammo_types: types }, { ammo_type: bought }, weapons);
    expect([fits('Biting', 'arrow'), fits('Biting', 'bullet'), fits('Basic Ammunition', 'arrow'), fits('Biting', 'arrow', []), fits('Biting', 'arrow', [blinker], ['bullet'])])
      .toEqual([true, false, false, false, false]);
    // #598: an exotic whose text was read takes Basic Ammunition unless it says otherwise
    const read = (exotic_rules: object) => ({ name: 'Blinker', type: 'exotic', ammo_type: 'bullet', description: '', exotic_rules }) as Weapon;
    expect([fits('Biting', 'bullet', [read({})]), fits('Basic Ammunition', 'bullet', [read({})])]).toEqual([false, true]);
    const darts = read({ loads: { type: 'arrow', only: 'non_basic' } });
    expect([fits('Biting', 'arrow', [darts]), fits('Basic Ammunition', 'arrow', [darts])]).toEqual([true, false]);
    const sleeve = (item: object) => fitsHolder({ what: 'ranged' }, 'weapons', item as never, {}, []);
    expect([sleeve({ type: 'ranged', skill: 'Handgun', hands: 1 }), sleeve({ type: 'ranged', skill: 'Handgun', hands: 2 }), sleeve({ type: 'ranged', skill: 'Handgun' }), sleeve({ type: 'melee', hands: 1 })])
      .toEqual([true, false, false, false]);
    const lid = (item: object) => fitsHolder({ what: 'shield', name: 'Tin Shield' }, 'armor', item as never, {}, []);
    expect([lid({ name: 'tin shield', hp: 5 }), lid({ name: 'Wood Shield', hp: 5 }), lid({ name: 'Tin Shield', sp: 5 })]).toEqual([true, false, false]);
  });

  it('is on the rules of the piece', () => {
    const rules = makeCyberwareLookup([{ name: '[EXAMPLE] Fangs', type: 'fashionware', description: FANGS }])('[EXAMPLE] Fangs');
    expect(rules).toMatchObject({ cyberweapon: { melee_class: 'medium' }, holds: { what: 'vial' } });
  });

  it('reads own keys only, and nothing overlong', () => {
    expect(heldIn('{"in_cyberware":"x"}')).toBe('x');
    expect(coatedWith('{"coated_with":"Vial"}')).toBe('Vial');
    for (const bad of [null, '', 'no json', '{"in_cyberware":5}', '{"in_cyberware":""}', JSON.stringify({ in_cyberware: 'x'.repeat(101) })]) expect(heldIn(bad)).toBeNull();
  });

  it('is quick for a long text', () => {
    const start = Date.now();
    for (const unit of ['One-Handed Light, ', 'Vial of ab or ', '. A Very ', ' ', 'One-Handed Light Melee Weapon ']) { readCyberweapon(unit.repeat(100_000)); readHolds(unit.repeat(100_000)); }
    expect(Date.now() - start).toBeLessThan(300);
  });
});
