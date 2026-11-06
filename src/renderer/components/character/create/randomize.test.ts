import { describe, it, expect, beforeAll } from 'vitest';
import { randomizeSkills } from './randomize';
import { skillCreationCost } from './compliance';
import { mergeSkills } from './mergeSkills';
import { initialWizardState, BASIC_SKILL_NAMES, CULTURAL_LANGUAGE } from './wizardState';
import { setCatalogSnapshot, getSkills } from '@shared/data/GameDataLoader';
import type { CharacterSkill } from '@shared/types/character';
import type { Skill } from '@shared/types/gamedata';

// Synthetic catalog: 13 basic skills (catalog names), 7 others, Autofire and Martial Arts (x2).
function catalogRow(name: string, stat: string, category: Skill['category'], cost_multiplier?: number): Skill {
  return { name, stat, category, description: 'x', ...(cost_multiplier ? { cost_multiplier } : {}) };
}
const SKILL_CATALOG: Skill[] = [
  catalogRow('Athletics', 'DEX', 'body'), catalogRow('Brawling', 'DEX', 'fighting'),
  catalogRow('Concentration', 'WILL', 'awareness'), catalogRow('Conversation', 'EMP', 'social'),
  catalogRow('Education', 'INT', 'education'), catalogRow('Evasion', 'DEX', 'fighting'),
  catalogRow('First Aid', 'TECH', 'technique'), catalogRow('Human Perception', 'EMP', 'social'),
  catalogRow('Language', 'INT', 'education'), catalogRow('Local Expert', 'INT', 'education'),
  catalogRow('Perception', 'INT', 'awareness'), catalogRow('Persuasion', 'COOL', 'social'),
  catalogRow('Stealth', 'DEX', 'body'), catalogRow('Autofire', 'REF', 'ranged_weapon', 2),
  catalogRow('Handgun', 'REF', 'ranged_weapon'), catalogRow('Interrogation', 'COOL', 'social'),
  catalogRow('Melee Weapon', 'DEX', 'fighting'), catalogRow('Resist Torture/Drugs', 'WILL', 'body'),
  catalogRow('Shoulder Arms', 'REF', 'ranged_weapon'), catalogRow('Tactics', 'INT', 'education'),
  catalogRow('Martial Arts', 'DEX', 'fighting', 2),
];

const RUNS = 200;
const CULTURAL_NAME = 'Language (Based on Cultural Origin)';

function fullList(): CharacterSkill[] {
  return mergeSkills(getSkills(), initialWizardState.character.skills ?? []);
}

describe('randomizeSkills (Complete Package, 86 points)', () => {
  beforeAll(() => {
    setCatalogSnapshot({ skills: SKILL_CATALOG });
  });

  it('spends exactly 86 points every run, basics >= 2, nothing above 6, cultural language stays 4', () => {
    for (let i = 0; i < RUNS; i++) {
      const result = randomizeSkills(fullList(), {});
      expect(skillCreationCost(result)).toBe(86);
      for (const s of result) {
        if (BASIC_SKILL_NAMES.has(s.name)) expect(s.level).toBeGreaterThanOrEqual(2);
        expect(s.level).toBeLessThanOrEqual(6);
      }
      expect(result.find(s => s.name === CULTURAL_NAME)?.level).toBe(4);
    }
  });

  it('resets unlocked basics to 2 and others to 0 before distributing', () => {
    // An already-spent list must not keep its old levels as a floor
    const maxed = fullList().map(s => (s.name === CULTURAL_NAME ? s : { ...s, level: 6 }));
    for (let i = 0; i < RUNS; i++) {
      expect(skillCreationCost(randomizeSkills(maxed, {}))).toBe(86);
    }
  });

  it('keeps a locked Handgun 6 and still totals 86', () => {
    const list = fullList().map(s => (s.name === 'Handgun' ? { ...s, level: 6 } : s));
    for (let i = 0; i < RUNS; i++) {
      const result = randomizeSkills(list, { Handgun: true });
      expect(result.find(s => s.name === 'Handgun')?.level).toBe(6);
      expect(skillCreationCost(result)).toBe(86);
    }
  });

  it('keeps locks that already total 90 unchanged', () => {
    const locked: CharacterSkill[] = [
      { name: 'Handgun', level: 6, stat: 'REF' }, { name: 'Melee Weapon', level: 6, stat: 'DEX' },
      { name: 'Shoulder Arms', level: 6, stat: 'REF' }, { name: 'Tactics', level: 6, stat: 'INT' },
      { name: 'Interrogation', level: 6, stat: 'COOL' }, { name: 'Resist Torture/Drugs', level: 6, stat: 'WILL' },
      { name: 'Autofire', level: 6, stat: 'REF' }, { name: 'Martial Arts', level: 6, stat: 'DEX' },
      { name: 'Athletics', level: 6, stat: 'DEX' }, { name: 'Brawling', level: 6, stat: 'DEX' },
      { name: 'Evasion', level: 6, stat: 'DEX' }, { name: 'Stealth', level: 6, stat: 'DEX' },
      { ...CULTURAL_LANGUAGE },
    ];
    // 10 typical x 6 = 60, 2 x2 x 6 x 2 = 24 => 84; plus Perception 6 => 90
    locked.push({ name: 'Perception', level: 6, stat: 'INT' });
    expect(skillCreationCost(locked)).toBe(90);
    const locks = Object.fromEntries(locked.map(s => [s.name, true]));
    expect(randomizeSkills(locked, locks)).toEqual(locked);
  });

  it('from the initial wizard skills (14 entries) through mergeSkills(getSkills(), ...) reaches 86', () => {
    expect(initialWizardState.character.skills).toHaveLength(14);
    for (let i = 0; i < RUNS; i++) {
      expect(skillCreationCost(randomizeSkills(fullList(), {}))).toBe(86);
    }
  });
});
