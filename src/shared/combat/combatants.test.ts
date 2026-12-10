// #272 Phase 1 (plan .omc/02_plans/resolved/issue-272.md): shared combatant rules. Invented [EXAMPLE] data only.
import { describe, it, expect } from 'vitest';
import {
  attackSkillLevel, attackStatName, cleanCombatantSkills, cleanCombatantStats, COMBATANT_LIMITS, CPR_STATS,
  defenseMode, DODGE_MIN_REF, evasionLevel, npcArmorSources, RANGED_WEAPON_SKILLS, skillLookupFromList,
  skillLookupFromMap,
} from './combatants.js';
import { effectiveSp } from './armorSources.js';

describe('combatants (#272)', () => {
  it('defenseMode: melee, martial_arts and brawling are always opposed (Core p.759/p.763)', () => {
    expect(defenseMode('melee', false, 5)).toBe('opposed');
    expect(defenseMode('brawling', true, 3)).toBe('opposed');
    expect(defenseMode('martial_arts', true, null)).toBe('opposed');
  });

  it('defenseMode: ranged uses the DV unless dodge is asked and the defender has REF >= 8 (FAQ p.13)', () => {
    expect(DODGE_MIN_REF).toBe(8);
    expect(defenseMode('ranged', false, 9)).toBe('dv');
    expect(defenseMode('ranged', false, null)).toBe('dv');
    expect(defenseMode('ranged', true, 8)).toBe('dodge');
    expect(defenseMode('ranged', true, 7)).toBe('cannot_dodge');
    expect(defenseMode('ranged', true, null)).toBe('stat_missing');
  });

  it('attack STAT and skill: ranged REF + weapon skill, melee DEX + Melee Weapon, brawling DEX + Brawling', () => {
    expect(attackStatName('ranged')).toBe('REF');
    expect(attackStatName('melee')).toBe('DEX');
    expect(attackStatName('brawling')).toBe('DEX');
    expect(attackStatName('martial_arts')).toBe('DEX');

    expect(attackSkillLevel('martial_arts', undefined, skillLookupFromMap({ 'Martial Arts (Karate)': 3, 'Martial Arts': 2 }))).toBe(3);
    expect(attackSkillLevel('ranged', 'Handgun', skillLookupFromMap({ handgun: 5 }))).toBe(5);
    expect(attackSkillLevel('ranged', 'Handgun', skillLookupFromMap({}))).toBe(0);
    expect(attackSkillLevel('ranged', 'Handgun', skillLookupFromMap({ Handgun: 11 }))).toBe(0);
    expect(attackSkillLevel('ranged', 'Bow', skillLookupFromMap({ Bow: 4 }))).toBe(0);
    expect(attackSkillLevel('melee', undefined, skillLookupFromMap({ 'Melee Weapon': 4, Brawling: 2 }))).toBe(4);
    expect(attackSkillLevel('brawling', undefined, skillLookupFromMap({ 'Melee Weapon': 4, Brawling: 2 }))).toBe(2);

    const list = skillLookupFromList([
      { name: ' handgun ', level: 6, stat: 'REF' }, { name: 'Handgun', level: 2, stat: 'REF' },
      { name: 'Evasion', level: 2.5, stat: 'DEX' }, null, { name: 7, level: 3 },
    ]);
    expect(attackSkillLevel('ranged', 'Handgun', list)).toBe(6);
    expect(evasionLevel(list)).toBe(0);
    expect(evasionLevel(skillLookupFromMap({ evasion: 4 }))).toBe(4);
    expect(evasionLevel(skillLookupFromList('not an array'))).toBe(0);
  });

  it('NPC armor sources: head and body become npc ArmorSources with current/max clamped 0-50', () => {
    const sources = npcArmorSources({ head: { current: 4, max: 7 }, body: { current: 11, max: 11 } });
    expect(sources.every((s) => s.kind === 'npc' && s.inventoryId === null)).toBe(true);
    expect(effectiveSp(sources, 'head').current).toBe(4);
    expect(effectiveSp(sources, 'body').current).toBe(11);
    const clamped = npcArmorSources({ head: { current: 60, max: 70 }, body: { current: -3, max: 5 } });
    expect(effectiveSp(clamped, 'head')).toMatchObject({ current: 50, max: 50 });
    expect(effectiveSp(clamped, 'body')).toMatchObject({ current: 0, max: 5 });
  });

  it('STAT and skill bounds refuse out-of-range and prototype-named keys', () => {
    expect(CPR_STATS).toHaveLength(10);
    expect(COMBATANT_LIMITS.stat).toEqual([1, 20]);
    const stats = cleanCombatantStats({ REF: 8, DEX: 21, BODY: 0, COOL: 6.5, LUCK: '7', HAX: 5, ['__proto__']: 3 });
    expect({ ...stats }).toEqual({ REF: 8 });
    expect(Object.getPrototypeOf(stats)).toBeNull();
    const parsed = JSON.parse('{"__proto__": 4, "Evasion": 3, "Handgun": 11, "Brawling": -1, "1bad": 2, "Stealth": 0}');
    const skills = cleanCombatantSkills(parsed);
    expect({ ...skills }).toEqual({ Evasion: 3, Stealth: 0 });
    expect(Object.getPrototypeOf(skills)).toBeNull();
    expect({ ...cleanCombatantStats(null) }).toEqual({});
    expect({ ...cleanCombatantSkills([1, 2]) }).toEqual({});
  });
});
