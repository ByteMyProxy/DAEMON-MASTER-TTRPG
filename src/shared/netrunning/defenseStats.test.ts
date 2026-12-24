// #582 (Core PDF p.214-217, p.344-346, p.374-376): what a Defense row says, read at use time. Invented rows only.
import { describe, it, expect } from 'vitest';
import { defenseRow, loadoutOptions, readArm, readDefenseRow, ARM_PROBLEMS } from './defenseStats.js';
import { readAmmoEffect, readResist } from '../combat/ammoEffects.js';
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
    expect(readArm('Practice Cleaver', LOOKUP)).toEqual({ name: 'Practice Cleaver', kind: 'melee', damage: '2d6', effect: {} });
    expect(readArm('Observation camera', LOOKUP).problem).toBe(ARM_PROBLEMS.CAMERA);
    for (const o of ['Training Sidearm', 'Training Sidearm with 3 Unknown Slugs', 'Laser Whip', 'Practice Cleaver with 3 Practice Rounds']) {
      expect(readArm(o, LOOKUP).problem, o).toBe(ARM_PROBLEMS.UNREADABLE);
    }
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

describe('ammunition effects', () => {
  const VENOM = 'These rounds deal no damage. A target hit must beat a DV14 Example Skill/Other Check. Whoever fails is dealt 3d6 damage directly to their HP.';
  it.each([
    ['They have no special features.', {}],
    ['They ablate armor by 2 instead of 1.', { ablate: 2 }],
    [VENOM, { noDamage: true, resist: { dv: 14, skill: 'Example Skill/Other', dice: { count: 3, sides: 6 } } }],
    ['They deal no damage. Everybody coughs.', { noDamage: true, other: true }],
    ['They sparkle.', { other: true }],
    [undefined, { other: true }],
  ])('%s', (text, effect) => expect(readAmmoEffect(text)).toEqual(effect));

  it('a check without its damage, or the other way round, is nothing to resist', () => {
    expect(readResist('must beat a DV14 Example Skill Check')).toBeNull();
    expect(readResist('Whoever fails is dealt 3d6 damage directly to their HP')).toBeNull();
  });
});
