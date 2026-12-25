import { describe, it, expect, beforeAll } from 'vitest';
import { randomizeSkills, randomizeStats } from './randomize';
import { skillCreationCost } from './compliance';
import { mergeSkills } from './mergeSkills';
import { initialWizardState, BASIC_SKILL_NAMES, CULTURAL_LANGUAGE } from './wizardState';
import { STAT_RANKS, creationProblems } from '@shared/data/creationRules';
import { setCatalogSnapshot, getSkills, getSkillCostMultiplier } from '@shared/data/GameDataLoader';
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
const CULTURAL_NAME = 'Language (Examplese)';

function fullList(): CharacterSkill[] {
  const named = (initialWizardState.character.skills ?? []).map((s) => (s.name === CULTURAL_LANGUAGE.name ? { ...s, name: CULTURAL_NAME } : s));
  return mergeSkills(getSkills(), named);
}

describe('randomizeSkills (Complete Package, 86 points)', () => {
  beforeAll(() => {
    setCatalogSnapshot({ skills: SKILL_CATALOG });
  });

  it('spends exactly 86 points every run, basics >= 2, nothing above 6, the language raised in some run', () => {
    const languageLevels = new Set<number>();
    for (let i = 0; i < RUNS; i++) {
      const result = randomizeSkills(fullList(), {}, CULTURAL_NAME);
      expect(skillCreationCost(result, CULTURAL_NAME)).toBe(86);
      for (const s of result) {
        if (BASIC_SKILL_NAMES.has(s.name)) expect(s.level).toBeGreaterThanOrEqual(2);
        expect(s.level).toBeLessThanOrEqual(6);
      }
      languageLevels.add(result.find(s => s.name === CULTURAL_NAME)!.level);
    }
    expect([...languageLevels].sort()).toEqual([4, 5, 6]);
  });

  it('puts no points on a skill without its specialty (#496)', () => {
    for (let i = 0; i < RUNS; i++) {
      expect(randomizeSkills(fullList(), {}, CULTURAL_NAME).find((s) => s.name === 'Martial Arts')?.level).toBe(0);
    }
  });

  it('resets unlocked basics to 2 and others to 0 before distributing', () => {
    // An already-spent list must not keep its old levels as a floor
    const maxed = fullList().map(s => (s.name === CULTURAL_NAME ? s : { ...s, level: 6 }));
    for (let i = 0; i < RUNS; i++) {
      expect(skillCreationCost(randomizeSkills(maxed, {}, CULTURAL_NAME), CULTURAL_NAME)).toBe(86);
    }
  });

  it('keeps a locked Handgun 6 and still totals 86', () => {
    const list = fullList().map(s => (s.name === 'Handgun' ? { ...s, level: 6 } : s));
    for (let i = 0; i < RUNS; i++) {
      const result = randomizeSkills(list, { Handgun: true }, CULTURAL_NAME);
      expect(result.find(s => s.name === 'Handgun')?.level).toBe(6);
      expect(skillCreationCost(result, CULTURAL_NAME)).toBe(86);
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
      { ...CULTURAL_LANGUAGE, name: CULTURAL_NAME },
    ];
    // 10 typical x 6 = 60, 2 x2 x 6 x 2 = 24 => 84; plus Perception 6 => 90
    locked.push({ name: 'Perception', level: 6, stat: 'INT' });
    expect(skillCreationCost(locked, CULTURAL_NAME)).toBe(90);
    const locks = Object.fromEntries(locked.map(s => [s.name, true]));
    expect(randomizeSkills(locked, locks, CULTURAL_NAME)).toEqual(locked);
  });

  it('from the initial wizard skills (14 entries) through mergeSkills(getSkills(), ...) reaches 86', () => {
    expect(initialWizardState.character.skills).toHaveLength(14);
    for (let i = 0; i < RUNS; i++) {
      expect(skillCreationCost(randomizeSkills(fullList(), {}, CULTURAL_NAME), CULTURAL_NAME)).toBe(86);
    }
  });
});

describe('the randomizers pass the creation limits (#480)', () => {
  beforeAll(() => {
    setCatalogSnapshot({ skills: SKILL_CATALOG });
  });
  const problems = (stats: unknown, skills: unknown) =>
    creationProblems({ stats, skills, role_ability_rank: 4, cultural_origin: { language: 'Examplese' } }, getSkillCostMultiplier);

  it('every run without locks, and with locks that leave a legal total', () => {
    for (let i = 0; i < RUNS; i++) {
      expect(problems(randomizeStats({}, {}, 62), randomizeSkills(fullList(), {}, CULTURAL_NAME))).toEqual([]);
      const stats = randomizeStats({ REF: 8, EMP: 3 }, { REF: true, EMP: true }, 62);
      expect(stats).toMatchObject({ REF: 8, EMP: 3 });
      const skills = randomizeSkills(fullList().map(s => (s.name === CULTURAL_NAME ? { ...s, level: 5 } : s)), { [CULTURAL_NAME]: true }, CULTURAL_NAME);
      expect(skills.find(s => s.name === CULTURAL_NAME)?.level).toBe(5);
      expect(problems(stats, skills)).toEqual([]);
    }
  });

  it('locks that allow no legal total are kept and reported', () => {
    const low = Object.fromEntries(['INT', 'REF', 'DEX', 'TECH', 'COOL', 'WILL', 'LUCK', 'MOVE', 'BODY'].map(s => [s, 2]));
    const stats = randomizeStats(low, Object.fromEntries(Object.keys(low).map(s => [s, true])), 62);
    expect(stats).toEqual({ ...low, EMP: 8 });
    expect(problems(stats, randomizeSkills(fullList(), {}, CULTURAL_NAME)).map(p => p.field)).toEqual(['stats']);
  });

  it('edit mode leaves a language raised with IP alone', () => {
    const raised = fullList().map(s => (s.name === CULTURAL_NAME ? { ...s, level: 8 } : s));
    expect(randomizeSkills(raised, {}, CULTURAL_NAME, true).find(s => s.name === CULTURAL_NAME)?.level).toBe(8);
  });
});

describe('randomizeStats by rank of character (#482)', () => {
  it.each(STAT_RANKS.map((r) => [r.id, r.points] as const))('%s spends exactly %i points and keeps a lock', (_id, points) => {
    for (let i = 0; i < RUNS; i++) {
      const stats = randomizeStats({ REF: 8 }, { REF: true }, points);
      const values = Object.values(stats);
      expect(values).toHaveLength(10);
      expect(values.reduce((a, b) => a + b, 0)).toBe(points);
      expect(Math.min(...values)).toBeGreaterThanOrEqual(2);
      expect(Math.max(...values)).toBeLessThanOrEqual(8);
      expect(stats.REF).toBe(8);
    }
  });
});
