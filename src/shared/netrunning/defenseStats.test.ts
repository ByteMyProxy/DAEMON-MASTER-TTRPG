// #582 (Core PDF p.214-217, p.344-346, p.374-376): what a Defense row says, read at use time. Invented rows only.
import { describe, it, expect } from 'vitest';
import { carriedOption, defenseRow, loadoutOptions, readArea, readArm, readDefenseRow, readTrap, ARM_PROBLEMS } from './defenseStats.js';
import { readAmmoEffect, readResist, readWeaponFacts } from '../combat/ammoEffects.js';
import { SYN_AMMO, SYN_DEFENSES, SYN_NET_ARCHITECTURE, SYN_WEAPON_MELEE_LIGHT, SYN_WEAPON_MELEE_MEDIUM, SYN_WEAPON_PISTOL } from '../data/__fixtures__/syntheticCatalog.js';
import type { Ammunition, NetArchitectureRow, NetDefenseRow, Weapon } from '../types/gamedata.js';

const [WALKER, SWARM, GUN, FLOOR] = SYN_DEFENSES as NetDefenseRow[];
const LOOKUP = {
  weapons: [SYN_WEAPON_MELEE_LIGHT, SYN_WEAPON_MELEE_MEDIUM, SYN_WEAPON_PISTOL] as unknown as Weapon[],
  ammunition: [SYN_AMMO, { ...SYN_AMMO, name: '[EXAMPLE] Practice Rounds Plus Ammunition', effect: 'They ablate armor by 3 instead of 1.' }] as unknown as Ammunition[],
};

describe('readDefenseRow', () => {
  it('reads the numbers, the loadout and the DV to counter', () => {
    expect(readDefenseRow(WALKER)).toEqual({
      counter_dv: 11, hp: 18, move: 5, combat_number: undefined, perception_dv: undefined, choose: 2,
      options: ['Training Sidearm with 3 Practice Rounds', 'Practice Cleaver', 'Observation camera'],
    });
    expect(readDefenseRow(GUN)).toMatchObject({ hp: 21, combat_number: 11, choose: 1 });
    expect(readDefenseRow(FLOOR)).toMatchObject({ hp: 9, perception_dv: 13, choose: 0, options: [] });
  });

  it('leaves out what it cannot read or what is out of range', () => {
    expect(readDefenseRow({ description: 'Equipped with 9 of the following: • x', data: '0HP 999HP' })).toEqual({
      counter_dv: undefined, hp: undefined, move: undefined, combat_number: undefined, perception_dv: undefined, choose: 0, options: [],
    });
    expect(readDefenseRow({ description: 'Equipped with 3 of the following: • x', data: '9 HP' })).toMatchObject({ choose: 1, options: ['x'], hp: 9 });
  });

  it('finds a row by the meaning of its name', () => {
    const rows = SYN_NET_ARCHITECTURE as unknown as NetArchitectureRow[];
    expect(defenseRow(rows, '[example]  WALKERS')?.name).toBe('[EXAMPLE] Walker');
    expect(defenseRow(rows, 'Lobby floor, roll 1')).toBeUndefined();
  });
});

describe('readArm', () => {
  it('a loaded weapon, a melee weapon, a camera, and what the catalog does not have', () => {
    expect(readArm('Training Sidearm with 3 Practice Rounds', LOOKUP)).toEqual({
      name: 'Training Sidearm with 3 Practice Rounds', kind: 'ranged', damage: '2d6', skill: 'Handgun', rounds: 3, ammo: 'Practice Rounds', effect: { other: true },
    });
    // #599: a second chance needs cyberware of somebody's own, so for a Defense it is the GM's
    const wise = { ...SYN_AMMO, name: 'Wise Rounds Ammunition', effect: 'With it, whenever you miss a shot by 3 or less in single shot mode, you get a second chance to hit. You add 8 to the d10 instead, with the only exception being LUCK.' } as unknown as Ammunition;
    expect(readArm('Training Sidearm with 3 Wise Rounds', { ...LOOKUP, ammunition: [wise] }).effect).toEqual({ other: true });
    expect(readArm('Practice Cleaver', LOOKUP)).toEqual({ name: 'Practice Cleaver', kind: 'melee', damage: '2d6', effect: {} });
    expect(readArm('Observation camera', LOOKUP).problem).toBe(ARM_PROBLEMS.CAMERA);
    const still = { ...SYN_WEAPON_PISTOL, name: 'Hush', type: 'exotic', damage: undefined, exotic_rules: { no_damage: true } } as unknown as Weapon; // #598
    expect(readArm('Hush with 3 Practice Rounds', { ...LOOKUP, weapons: [still] }).problem).toBe(ARM_PROBLEMS.NO_DAMAGE);
    for (const o of ['Training Sidearm', 'Training Sidearm with 3 Unknown Slugs', 'Laser Whip', 'Practice Cleaver with 3 Practice Rounds']) {
      expect(readArm(o, LOOKUP).problem, o).toBe(ARM_PROBLEMS.UNREADABLE);
    }
  });

  it('shells, grenades and rockets hit an area; an exotic fires what its counterpart does and says itself how its damage works (#773)', () => {
    const gun = { ...SYN_WEAPON_PISTOL, name: 'Boomstick', skill: 'Shoulder Arms', damage: '5d6', alt_fire: { shotgun_shell: true } };
    const torch = { ...gun, name: 'Torch', type: 'exotic', alt_fire: undefined, counterpart: 'Boomstick' };
    const fire = { ...SYN_AMMO, name: 'Blazing Ammunition', effect: 'It will ignite the target: they take 2 damage directly to their HP whenever they end their Turn.' };
    const lookup = (...weapons: object[]) => ({ weapons: weapons as Weapon[], ammunition: [...LOOKUP.ammunition, fire] as Ammunition[] });
    expect(readArm('Boomstick with 4 Blazing Shotgun Shells', lookup(gun))).toMatchObject({ area: 'shell', damage: '3d6', effect: { burns: 2 } });
    expect(readArm('Boomstick with 4 Blazing Slugs', lookup(gun))).toMatchObject({ damage: '5d6' });
    expect(readArm('Boomstick with 4 Blazing Slugs', lookup(gun))).not.toHaveProperty('area');
    expect(readArm('Torch with 4 Blazing Shells', lookup(gun, { ...torch, burns: 4, no_critical_injury: true })).effect).toEqual({ burns: 4, noInjury: true });
    expect(readArm('Torch with 4 Blazing Shells', lookup(gun, torch)).effect).toEqual({ other: true }); // an import from before: the GM settles the rest
    expect(readArm('Torch with 4 Blazing Shells', lookup(torch)).problem).toBe(ARM_PROBLEMS.UNREADABLE); // nothing says it fires shells
    expect(readArm('Training Sidearm with 3 Blazing Shells', lookup(SYN_WEAPON_PISTOL)).problem).toBe(ARM_PROBLEMS.UNREADABLE);
    for (const name of ['Grenade Launcher', 'Rocket Launcher']) expect(readArm(`${name} with 2 Blazing Rockets`, lookup({ ...gun, name })), name).toMatchObject({ area: 'blast', damage: '5d6' });
  });

  it('an exotic keeps what its text forbids; one that only fires bursts is the GM\'s (#602)', () => {
    const odd = (exotic_rules: object) => ({ ...LOOKUP, weapons: [{ ...SYN_WEAPON_PISTOL, name: 'Big Gun', type: 'exotic', exotic_rules }] as unknown as Weapon[] });
    const option = 'Big Gun with 3 Practice Rounds';
    expect(readArm(option, odd({ no_aimed: true }))).toMatchObject({ kind: 'ranged', no_aimed: true });
    expect(readArm(option, odd({ min_body: 9, mountable: true }))).not.toHaveProperty('no_aimed');
    const burst = readArm(option, odd({ autofire_only: true, autofire_max: 4 }));
    expect([burst.problem, burst.kind]).toEqual([ARM_PROBLEMS.AUTOFIRE, undefined]);
    expect(carriedOption(GUN, option, odd({ autofire_only: true, autofire_max: 4 }))).toBeUndefined();
    expect(carriedOption(GUN, option, odd({ no_aimed: true }))).toBe(option);
  });

  it('the longest ammunition name wins', () => {
    const lookup = { ...LOOKUP, ammunition: LOOKUP.ammunition.map((a) => ({ ...a, name: a.name.replace('[EXAMPLE] ', '') })) };
    expect(readArm('Training Sidearm with 3 Practice Rounds Plus Slugs', lookup)).toMatchObject({ ammo: 'Practice Rounds Plus Ammunition', effect: { ablate: 3 } });
  });

  it('a row without a list has the one catalog weapon it names', () => {
    expect(loadoutOptions(WALKER, LOOKUP)).toMatchObject({ choose: 2 });
    expect(loadoutOptions(SWARM, LOOKUP)).toEqual({ choose: 1, options: ['Practice Cleaver'] });
    expect(loadoutOptions(FLOOR, LOOKUP)).toEqual({ choose: 0, options: [] });
  });
});

describe('fixed weapons (#583)', () => {
  const [SIDEARM, SAW] = ['Training Sidearm with 6 Practice Rounds', 'Practice Cleaver'];
  const FOG = { name: '[EXAMPLE] Fog', kind: 'emplaced', data: 'DV12 to counter', description: 'Its attack hits everybody in the room at once, who must beat a DV13 Example Skill/ Other Check. Whoever fails is dealt 2d6 damage directly to their HP.' } as unknown as NetDefenseRow;

  it('most Ranged Weapons the catalog can read can be one; a blade or an unknown name only from the list', () => {
    expect(carriedOption(GUN, SIDEARM, LOOKUP)).toBe(SIDEARM);
    for (const bad of [SAW, 'Unknown Gun with 3 Practice Rounds', 'Training Sidearm', `${SIDEARM}${' '.repeat(3)}${'x'.repeat(100)}`]) expect(carriedOption(GUN, bad, LOOKUP), bad).toBeUndefined();
  });

  it('a drone, one without a list and one with an area carry only what their own row says', () => {
    expect(carriedOption(WALKER, SIDEARM, LOOKUP)).toBeUndefined();
    expect(carriedOption(WALKER, ' practice cleaver ', LOOKUP)).toBe(SAW);
    expect(carriedOption(SWARM, SIDEARM, LOOKUP)).toBeUndefined();
    expect(carriedOption(FOG, SIDEARM, LOOKUP)).toBeUndefined();
  });

  it('an area one says what everybody in it resists, the space after the slash left out; it has no weapon', () => {
    expect(readArea(FOG)).toEqual({ dv: 13, skill: 'Example Skill/Other', dice: { count: 2, sides: 6 } });
    expect(loadoutOptions({ ...FOG, description: `${FOG.description} Practice Cleaver` }, LOOKUP)).toEqual({ choose: 0, options: [] });
    for (const row of [WALKER, GUN, SWARM, { ...FOG, kind: 'environmental' as const }, { ...FOG, description: 'It fogs.' }]) expect(readArea(row)).toBeNull();
  });
});

describe('ammunition effects', () => {
  const VENOM = 'These rounds deal no damage. A target hit must beat a DV14 Example Skill/Other Check. Whoever fails is dealt 3d6 damage directly to their HP.';
  const SLUMBER = 'They deal no damage. Anyone meat hit must instead attempt to beat a DV12 Example Skill/ Other Check. Anyone who fails is now Prone ( see pg. 1 ) and Unconscious for 3 minutes or until they are woken by taking damage, or by someone else using an Action that touches them.';
  it.each([
    ['They have no special features.', {}],
    ['They ablate armor by 2 instead of 1.', { ablate: 2 }],
    [VENOM, { noDamage: true, resist: { dv: 14, skill: 'Example Skill/Other', dice: { count: 3, sides: 6 } } }],
    ['They deal no damage. Everybody coughs.', { noDamage: true, other: true }],
    ['They sparkle.', { other: true }],
    // #773
    ['They deal no damage. Anyone with meat eyes must beat a DV12 Example Skill/ Other Check. Anyone who fails suffers the Dull Eye Critical injury ( see pg. 1 ) for the next minute.', { noDamage: true, resist: { dv: 12, skill: 'Example Skill/Other', injuries: ['Dull Eye'], eyes: true } }],
    [`They deal no damage. Everybody must beat a DV12 Example Check. Anyone who fails suffers the ${Array(11).fill('Eye').join(', ')} Critical Injuries for the next minute.`, { noDamage: true, other: true }],
    ['They deal no damage. Everybody must beat a DV12 Example Check. Anyone who fails suffers the Dull Eye and Dull Ear Critical Injuries for the next minute.', { noDamage: true, resist: { dv: 12, skill: 'Example', injuries: ['Dull Eye', 'Dull Ear'] } }],
    ['They deal no damage. Everybody must beat a DV12 Example Check. Anyone who fails suffers the Dull Eye Critical Injury.', { noDamage: true, other: true }], // for how long?
    ['Damage through armor will ignite the target: they take 3 damage directly to their HP whenever they end their Turn.', { burns: 3 }],
    ['Whoever stands in it: they take 3 damage directly to their HP whenever they end their Turn.', { other: true }], // sets nobody on fire
    ['Damage through armor will ignite the target: they take 21 damage directly to their HP whenever they end their Turn.', { other: true }],
    [undefined, { other: true }],
    // #600
    [VENOM.replace('A target hit', 'Anyone meat hit'), { noDamage: true, resist: { dv: 14, skill: 'Example Skill/Other', dice: { count: 3, sides: 6 }, meat: true } }],
    [SLUMBER, { noDamage: true, resist: { dv: 12, skill: 'Example Skill/Other', sleep: { minutes: 3 }, meat: true } }],
    [SLUMBER.replace(' ( see pg. 1 )', ''), { noDamage: true, resist: { dv: 12, skill: 'Example Skill/Other', sleep: { minutes: 3 }, meat: true } }],
    [SLUMBER.replace('Anyone meat', 'Anyone'), { noDamage: true, resist: { dv: 12, skill: 'Example Skill/Other', sleep: { minutes: 3 } } }],
    ...[SLUMBER.replace('for 3', 'for 0'), SLUMBER.replace('for 3', 'for 61'), SLUMBER.replace('taking damage', 'a kiss'), SLUMBER.replace('Prone', 'dizzy'), SLUMBER.replace('DV12', 'DV0')].map((t): [string, object] => [t, { noDamage: true, other: true }]),
  ])('%s', (text, effect) => expect(readAmmoEffect(text)).toEqual(effect));

  it('what an exotic weapon says of its damage (#773)', () => {
    expect(readWeaponFacts('Invented: until an Action helps they take 5 damage to their HP at the end of their turns. Damage dealt by this weapon cannot cause a Critical Injury, never.')).toEqual({ burns: 5, no_critical_injury: true });
    expect(readWeaponFacts('Invented: it glows. They take 0 damage to their HP at the end of their turns.')).toEqual({});
    const from = performance.now();
    for (const part of ['they take 1 damage ', 'fails suffers the ', 'Damage dealt by ', 'fails is now Prone (', 'meat eyes ']) { readWeaponFacts(part.repeat(20_000)); readAmmoEffect(`deal no damage ${part.repeat(20_000)}`); }
    expect(performance.now() - from).toBeLessThan(500);
  });

  it('a check without its damage, or the other way round, is nothing to resist', () => {
    expect(readResist('must beat a DV14 Example Skill Check')).toBeNull();
    expect(readResist('Whoever fails is dealt 3d6 damage directly to their HP')).toBeNull();
  });
});

// #584: the wording is that of no book row; only the few words the patterns look for are in it
describe('readTrap', () => {
  const counter = 'DV7 Electronics/Security Tech, 1 min to counter.';
  const read = (description: string, kind: NetDefenseRow['kind'] = 'environmental') => readTrap({ kind, description: `${description} ${counter}` });
  const dice = { count: 3, sides: 6 };
  it.each([
    ["Invented: 3d6 damage to the target's body, reduced by armor which it doesn't ablate. It bites again at the end of their next Turn.", { dice, spares: true, again: true }],
    ['Invented: 3d6 damage to the target’s body, reduced by armor which it does not ablate.', { dice, spares: true }],
    ['Invented: 3d6 damage to their body, which is reduced by armor.', { dice }],
    ['Invented: a DV12 Example Check helps. It may have 3d6 damage to their body, which is reduced by armor.', { dice, maybe: true, check: { dv: 12, skill: 'Example' } }],
    ['Invented: a hit in the body with a Very Heavy Melee Weapon. If perceived, crossed with a DV14 Example Check.', { melee: 'very_heavy', check: { dv: 14, skill: 'Example', ifPerceived: true } }],
    ['Invented: a hit in the body with a Light Melee Weapon.', { melee: 'light' }],
    ['Invented: beat a DV 13 Grit/ Bearing Check or suffer the Dull Eye and Dull Ear Critical Injuries for the next minute.', { injuries: ['Dull Eye', 'Dull Ear'], check: { dv: 13, skill: 'Grit/Bearing' } }],
    ['Invented: suffer the Dull Eye Critical Injury for the next minute.', { injuries: ['Dull Eye'] }],
  ])('%s', (text, effect) => expect(read(text)).toEqual(effect));

  it.each([
    'Invented: it holds feet.',
    'Invented: succeed at a DV15 Example Check or fall over.', // a check, but nothing the app keeps
    'Invented: 3d6 damage to their body.', // nothing says how armor counts
    'Invented: 0d6 damage to their body, reduced by armor.',
    'Invented: 21d6 damage to their body, reduced by armor.',
    'Invented: suffer the Dull Eye Critical Injury.', // for how long?
  ])('leaves to the GM: %s', (text) => expect(read(text)).toBeNull());

  it('reads no other kind of Defense, and never the DV to counter it as a check', () => {
    expect(read('Invented: 3d6 damage to their body, reduced by armor.', 'emplaced')).toBeNull();
    expect(read('Invented: 3d6 damage to their body, reduced by armor.')).not.toHaveProperty('check');
    expect(readTrap(FLOOR)).toBeNull();
  });
  it('stays quick on a long text', () => {
    const from = performance.now();
    for (const part of ['suffer the ', 'DV1 A', '1d6 damage ']) read(part.repeat(20_000));
    expect(performance.now() - from).toBeLessThan(500);
  });
});
