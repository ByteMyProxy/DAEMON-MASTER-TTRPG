// Issue #252 Phase 2.
// RAW: "Melee weapons use the Melee Weapon Skill to attack" (DEX); "Exotic Weapons: Melee or Ranged" (Core Rulebook).
// RAW ranged Weapon Skills: Handgun, Shoulder Arms, Heavy Weapons, Archery (weapon tables); Autofire is used only
// instead of the weapon's skill for Autofire. "When You Don't Have A Skill": STAT + 1d10, i.e. level 0.
import { describe, it, expect } from 'vitest';
import {
  weaponAttackKinds, attackKindOptions, attackStatName, weaponAttackSkill, rangedSkillChoices, RANGED_WEAPON_SKILLS,
  weaponSkillNotice,
} from './combatHelpers';
import type { CyberpunkCharacter } from '@shared/types/character';

const withSkills = (skills: { name: string; level: number }[]) => ({ name: 'V', skills }) as unknown as CyberpunkCharacter;

describe('weaponAttackKinds', () => {
  it("('Handgun','melee')", () => {
    expect(weaponAttackKinds('Handgun', 'melee')).toEqual(['ranged']);
  });
  it("(undefined,'melee')", () => {
    expect(weaponAttackKinds(undefined, 'melee')).toEqual(['melee']);
    expect(attackStatName('melee')).toBe('DEX');
  });
  it("(undefined,'ranged')", () => {
    expect(weaponAttackKinds(undefined, 'ranged')).toEqual(['ranged']);
  });
  it("(undefined,'exotic') and (undefined, undefined)", () => {
    expect(weaponAttackKinds(undefined, 'exotic')).toEqual(['ranged', 'melee']);
    expect(weaponAttackKinds(undefined, undefined)).toEqual(['ranged', 'melee']);
  });
});

describe('attackKindOptions with weapon type', () => {
  it("(undefined, true, 0, 'melee')", () => {
    expect(attackKindOptions(undefined, true, 0, 'melee')).toEqual(['melee', 'brawling']);
  });
  it("(undefined, true, 2, 'exotic')", () => {
    expect(attackKindOptions(undefined, true, 2, 'exotic')).toEqual(['ranged', 'melee', 'brawling', 'martial_arts']);
  });
  it("('Handgun', true, 0)", () => {
    expect(attackKindOptions('Handgun', true, 0)).toEqual(['ranged', 'brawling']);
  });
});

describe('weaponAttackSkill', () => {
  it("('melee', undefined)", () => {
    expect(weaponAttackSkill('melee', undefined)).toBe('Melee Weapon');
  });
  it("('ranged', undefined)", () => {
    expect(weaponAttackSkill('ranged', undefined)).toBeNull();
    expect(weaponAttackSkill('ranged', 'Pistol')).toBeNull(); // unrecognised text: the server would answer 400
  });
  it("('ranged','Handgun') and ('melee','Melee Weapon')", () => {
    expect(weaponAttackSkill('ranged', 'Handgun')).toBe('Handgun');
    expect(weaponAttackSkill('melee', 'Melee Weapon')).toBe('Melee Weapon');
  });
});

describe('rangedSkillChoices / RANGED_WEAPON_SKILLS', () => {
  it('RANGED_WEAPON_SKILLS', () => {
    expect([...RANGED_WEAPON_SKILLS]).toEqual(['Archery', 'Handgun', 'Heavy Weapons', 'Shoulder Arms']);
  });
  it('character with Handgun 4 and Autofire 3 (Autofire not listed)', () => {
    expect(rangedSkillChoices(withSkills([{ name: 'Handgun', level: 4 }, { name: 'Autofire', level: 3 }]))).toEqual([
      { name: 'Archery', level: 0 }, { name: 'Handgun', level: 4 }, { name: 'Heavy Weapons', level: 0 }, { name: 'Shoulder Arms', level: 0 },
    ]);
  });
  it('character with no skills', () => {
    expect(rangedSkillChoices(withSkills([]))).toEqual([
      { name: 'Archery', level: 0 }, { name: 'Handgun', level: 0 }, { name: 'Heavy Weapons', level: 0 }, { name: 'Shoulder Arms', level: 0 },
    ]);
  });
});

describe('weaponSkillNotice', () => {
  it('(true) catalog row exists without skill', () => {
    expect(weaponSkillNotice(true)).toBe("This weapon's catalog entry lists no skill. Choose the skill to attack with.");
  });
  it('(false) weapon not in catalog', () => {
    expect(weaponSkillNotice(false)).toBe('This weapon is not in the current catalog, so its skill is unknown. Choose the skill to attack with.');
  });
});
