// Issue #252 Phase 2.
// RAW: "Melee weapons use the Melee Weapon Skill to attack" (DEX); "Exotic Weapons: Melee or Ranged" (Core Rulebook).
// RAW ranged Weapon Skills: Handgun, Shoulder Arms, Heavy Weapons, Archery (weapon tables); Autofire is used only
// instead of the weapon's skill for Autofire. "When You Don't Have A Skill": STAT + 1d10, i.e. level 0.
import { describe, it, expect } from 'vitest';
import {
  weaponAttackKinds, attackKindOptions, attackStatName, weaponAttackSkill, rangedSkillChoices, RANGED_WEAPON_SKILLS,
  weaponSkillNotice, weaponAttackKind, npcWeaponFor, ammoText, attackBody,
} from './combatHelpers';
import type { CyberpunkCharacter } from '@shared/types/character';

const withSkills = (skills: { name: string; level: number }[]) => ({ name: 'V', skills }) as unknown as CyberpunkCharacter;

describe('thrown weapons (#497)', () => {
  it('Athletics is a throw, with DEX and Athletics', () => {
    expect(weaponAttackKind('Athletics')).toBe('thrown');
    expect(weaponAttackKinds('Athletics', 'ranged')).toEqual(['thrown']);
    expect([attackStatName('thrown'), weaponAttackSkill('thrown', 'Melee Weapon')]).toEqual(['DEX', 'Athletics']);
  });
  it('the request has the distance and the weapon, never a ranged skill or type', () => {
    const body = attackBody({ campaignId: 'c', encounterId: 'e', attackerId: 'a', targetId: 't', kind: 'thrown', damage: '1d6', location: 'body', weaponSkill: 'Handgun', weaponType: 'Pistol', distance: 7, dodge: true, weaponInventoryId: 'w' });
    expect(body).toMatchObject({ attack_kind: 'thrown', distance: 7, dodge: true, weapon_inventory_id: 'w' });
    for (const key of ['weapon_skill', 'weapon_type']) expect(body).not.toHaveProperty(key);
  });
  it('an NPC throws its melee weapon; the log says what is gone', () => {
    const weapons = { ranged: { quality: 'poor', jammed: false }, melee: { quality: 'excellent', jammed: false } };
    expect(npcWeaponFor({ weapons } as never, 'thrown')).toBe(weapons.melee);
    expect(ammoText({ thrown: true })).toContain('no longer in hand');
    expect(ammoText({ thrown: true, ammo: { name: '[EXAMPLE] Boom' }, attack: { hit: false } as never })).toMatch(/^Thrown: \[EXAMPLE\] Boom, used up\. The GM says where it lands\./);
  });
});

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
    expect(attackKindOptions(undefined, true, 0, 'melee')).toEqual(['melee', 'thrown', 'brawling']);
  });
  it("(undefined, true, 2, 'exotic')", () => {
    expect(attackKindOptions(undefined, true, 2, 'exotic')).toEqual(['ranged', 'melee', 'thrown', 'brawling', 'martial_arts']);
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
