// #480: the Complete Package creation limits. The numbers are written out here from the book (Core PDF p.43, p.79, p.91).
import { describe, it, expect } from 'vitest';
import {
  BASIC_SKILLS, CREATION_BASIC_SKILL_MIN, CREATION_MAX_SKILL_LEVEL, CREATION_ROLE_RANK, CREATION_SKILL_POINTS,
  CREATION_STAT_MAX, CREATION_STAT_MIN, CULTURAL_LANGUAGE, creationProblems, creationSkillFloor, statPointBudget,
} from './creationRules';
import { CHARACTER_STATS } from './catalogGuards';
import { legalBuild, legalSkills, legalStats } from './__fixtures__/legalCharacter';

const LANGUAGE = 'Language (Based on Cultural Origin)';
const mult = (name: string) => (/^martial arts/i.test(name) ? 2 : 1);
const fields = (o: Record<string, unknown>) => creationProblems({ ...legalBuild(), ...o }, mult).map((p) => p.field);
const withLevel = (name: string, level: unknown) => legalSkills().map((s) => (s.name === name ? { ...s, level } : s));
const without = (name: string) => legalSkills().filter((s) => s.name !== name);

describe('creation limits', () => {
  it('the ten STATs', () => {
    expect([...CHARACTER_STATS]).toEqual(['INT', 'REF', 'DEX', 'TECH', 'COOL', 'WILL', 'LUCK', 'MOVE', 'BODY', 'EMP']);
  });

  it('the numbers of the book', () => {
    expect([statPointBudget(undefined), CREATION_STAT_MIN, CREATION_STAT_MAX]).toEqual([62, 2, 8]);
    expect([CREATION_SKILL_POINTS, CREATION_BASIC_SKILL_MIN, CREATION_MAX_SKILL_LEVEL]).toEqual([86, 2, 6]);
    expect(CREATION_ROLE_RANK).toBe(4);
    expect(BASIC_SKILLS).toHaveLength(13);
    expect(CULTURAL_LANGUAGE.level).toBe(4);
    expect([creationSkillFloor('stealth '), creationSkillFloor(LANGUAGE), creationSkillFloor('Handgun')]).toEqual([2, 4, 0]);
  });

  it('a legal build has no problem', () => {
    expect(creationProblems(legalBuild(), mult)).toEqual([]);
    expect(creationProblems(legalBuild({ BODY: 2, EMP: 8 }), mult)).toEqual([]);
  });

  it.each<[string, unknown, string[]]>([
    ['below 2', legalStats({ LUCK: 1 }), ['stats.LUCK']],
    ['above 8', legalStats({ LUCK: 9 }), ['stats.LUCK']],
    ['total 61', { ...legalStats({ LUCK: 5 }), LUCK: 4 }, ['stats']],
    ['total 63', { ...legalStats({ LUCK: 5 }), LUCK: 6 }, ['stats']],
    ['a fraction', { ...legalStats({ LUCK: 5 }), LUCK: 5.5 }, ['stats', 'stats.LUCK']],
    ['a string', { ...legalStats({ LUCK: 5 }), LUCK: '5' }, ['stats', 'stats.LUCK']],
    ['an inherited STAT', Object.assign(Object.create({ LUCK: 5 }), { ...legalStats({ LUCK: 5 }), LUCK: undefined }), ['stats', 'stats.LUCK']],
  ])('STATs: %s', (_label, stats, expected) => {
    expect(fields({ stats })).toEqual(expected);
  });

  it.each<[string, unknown, string[]]>([
    ['level 7', withLevel('Handgun', 7), ['skills', 'skills.Handgun']],
    ['a fraction', withLevel('Handgun', 2.5), ['skills', 'skills']],
    ['Basic Skill at 1', withLevel('Stealth', 1), ['skills', 'skills.Stealth']],
    ['Basic Skill missing', without('Stealth'), ['skills', 'skills.Stealth']],
    ['free language at 3', withLevel(LANGUAGE, 3), [`skills.${LANGUAGE}`]],
    ['free language missing', without(LANGUAGE), [`skills.${LANGUAGE}`]],
    ['85 points', withLevel('Shoulder Arms', 1), ['skills']],
    ['87 points', withLevel('Shoulder Arms', 3), ['skills']],
    ['free language raised without points', withLevel(LANGUAGE, 5), ['skills']],
    ['the same skill in another case', [...legalSkills(), { name: ' handgun', level: 0, stat: 'REF' }], ['skills. handgun']],
    ['an (x2) skill costs two per level', [...without('Shoulder Arms'), { name: 'Martial Arts', level: 2, stat: 'DEX' }], ['skills']],
    ['a specialisation that cannot be read', [...without('Shoulder Arms'), { name: 'martial arts (Kung.Fu)', level: 1, stat: 'DEX' }],
      ['skills.martial arts (Kung.Fu)']],
    ['a specialisation with no text', [...legalSkills(), { name: 'Martial Arts ()', level: 1, stat: 'DEX' }], ['skills', 'skills.Martial Arts ()']],
    ['an unbought catalog row with such a name', [...legalSkills(), { name: 'Science (Bio/Chem)', level: 0, stat: 'INT' }], []],
  ])('skills: %s', (_label, skills, expected) => {
    expect(fields({ skills })).toEqual(expected);
  });

  it('the free language raised with points, and an (x2) skill paid in full, are legal', () => {
    expect(fields({ skills: withLevel(LANGUAGE, 6).filter((s) => s.name !== 'Shoulder Arms') })).toEqual([]);
    expect(fields({ skills: [...without('Shoulder Arms'), { name: 'Martial Arts (Karate)', level: 1, stat: 'DEX' }] })).toEqual([]);
  });

  // #482 (Core PDF p.79)
  it.each([
    ['minor_supporting', 50], ['starting', 62], ['major_supporting', 70], ['minor_hero', 75],
  ] as const)('the %s rank takes exactly %i STAT points', (stat_rank, points) => {
    const stats = legalStats({ LUCK: 5 }, stat_rank);
    expect(Object.values(stats).reduce((a, b) => a + b, 0)).toBe(points);
    expect(fields({ stat_rank, stats })).toEqual([]);
    expect(fields({ stat_rank, stats: { ...stats, LUCK: 4 } })).toEqual(['stats']);
    expect(fields({ stat_rank, stats: { ...stats, LUCK: 6 } })).toEqual(['stats']);
  });

  it('the major_hero rank takes 80, every STAT at 8', () => {
    const stats = legalStats({}, 'major_hero');
    expect(new Set(Object.values(stats))).toEqual(new Set([8]));
    expect(fields({ stat_rank: 'major_hero', stats })).toEqual([]);
    expect(fields({ stat_rank: 'major_hero', stats: { ...stats, LUCK: 7 } })).toEqual(['stats']);
    expect(fields({ stats })).toEqual(['stats']);
  });

  it.each([null, 62, '', 'hero', '__proto__', 'toString', {}])('an unknown STAT rank %s is refused', (stat_rank) => {
    expect(fields({ stat_rank })).toEqual(['stat_rank']);
    expect(statPointBudget(stat_rank)).toBe(62);
  });

  it.each([3, 5, 4.5, '4', undefined, null])('rank %s is refused', (role_ability_rank) => {
    expect(fields({ role_ability_rank })).toEqual(['role_ability_rank']);
  });

  it('never throws on odd input', () => {
    for (const odd of [undefined, null, 7, 'x', [], [null], ['Stealth'], { __proto__: null }, [{ name: '__proto__', level: 1 }]]) {
      expect(creationProblems({ stats: odd, skills: odd, role_ability_rank: odd }, mult).length).toBeGreaterThan(0);
    }
  });
});
