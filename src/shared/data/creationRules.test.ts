// #480: the Complete Package creation limits. The numbers are written out here from the book (Core PDF p.43, p.79, p.91).
import { describe, it, expect } from 'vitest';
import {
  BASIC_SKILLS, CREATION_BASIC_SKILL_MIN, CREATION_MAX_SKILL_LEVEL, CREATION_ROLE_RANK, CREATION_SKILL_POINTS,
  CREATION_STAT_MAX, CREATION_STAT_MIN, CULTURAL_LANGUAGE, creationProblems, creationSkillFloor, statPointBudget,
} from './creationRules';
import { CHARACTER_STATS } from './catalogGuards';
import type { GuidedTemplates } from './creationMethods';
import type { CharacterStats } from '../types/character';
import { legalBuild, legalSkills, legalStats } from './__fixtures__/legalCharacter';

const LANGUAGE = 'Language (Examplese)';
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
    expect([creationSkillFloor('stealth ', LANGUAGE), creationSkillFloor(LANGUAGE, LANGUAGE), creationSkillFloor('Handgun', LANGUAGE)]).toEqual([2, 4, 0]);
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
    ['an (x2) skill costs two per level', [...without('Shoulder Arms'), { name: 'Martial Arts (Karate)', level: 2, stat: 'DEX' }], ['skills']],
    ['a bare specialty skill (#496)', [...without('Shoulder Arms'), { name: ' science', level: 2, stat: 'INT' }], ['skills. science']],
    ['the same, not bought', [...legalSkills(), { name: 'Science', level: 0, stat: 'INT' }], []],
    ['two languages beside the free one', [...without('Shoulder Arms'), ...['A', 'B'].map((l) => ({ name: `Language (Lang${l})`, level: 1, stat: 'INT' }))], []],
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

  it.each([3, 11, 4.5, '4', undefined, null])('rank %s is refused', (role_ability_rank) => {
    expect(fields({ role_ability_rank })).toEqual(['role_ability_rank']);
  });

  it.each([4, 5, 10])('rank %s is a start the GM may allow (#501)', (role_ability_rank) => {
    expect(fields({ role_ability_rank })).toEqual([]);
  });

  // #484 (Core PDF p.74, p.78). An invented template: every STAT of roll n is 2 + (n - 1) % 4 (2 to 5), LUCK one higher.
  const TABLE = Array.from({ length: 10 }, (_, n) =>
    Object.fromEntries(CHARACTER_STATS.map((s) => [s, 2 + (n % 4) + (s === 'LUCK' ? 1 : 0)])) as unknown as CharacterStats);
  // #485 (p.87-90): an invented list. At these levels it costs 13 x 4 + 6 x 2 + 2 + 5 x 4 = 86 points.
  const LIST = [
    ...BASIC_SKILLS.map((s) => ({ name: s.name, level: 4 })), { name: 'Martial Arts', level: 6 }, { name: 'Science', level: 2 },
    ...['Accounting', 'Bribery', 'Deduction', 'Forgery'].map((name) => ({ name, level: 4 })), { name: 'Handgun', level: 4 },
  ];
  const listSkills = (change: Record<string, number | undefined> = {}) => {
    const levels = { ...Object.fromEntries(LIST.map((s) => [s.name, s.level])), 'Martial Arts': undefined, Science: undefined,
      'Martial Arts (Karate)': 6, 'Science (Biology)': 2, [LANGUAGE]: 4, Riding: 0, ...change };
    return Object.entries(levels).flatMap(([name, level]) => (level === undefined ? [] : [{ name, level, stat: 'INT' }]));
  };
  const guidedFields = (o: Record<string, unknown>, tableOf: (role: unknown) => GuidedTemplates = (role) => (role === 'Solo' ? { stats: TABLE, skills: LIST } : {})) =>
    creationProblems({ ...legalBuild(), role: 'Solo', skills: listSkills(), ...o }, mult, tableOf).map((p) => p.field);
  const skillFields = (creation_method: string, skills: unknown) => guidedFields({ creation_method, stats: TABLE[0], skills });

  it('Streetrat has exactly the role list at its levels, plus the free language', () => {
    const f = (change: Record<string, number | undefined>) => skillFields('streetrat', listSkills(change));
    expect(f({})).toEqual([]);
    expect(f({ Handgun: 5 })).toEqual(['skills.Handgun']);
    expect(f({ Handgun: 3 })).toEqual(['skills.Handgun']);
    expect(f({ Handgun: undefined })).toEqual(['skills.Handgun']);
    expect(f({ Archery: 1 })).toEqual(['skills.Archery']);
    expect(f({ [LANGUAGE]: 5 })).toEqual([`skills.${LANGUAGE}`]);
    expect(f({ [LANGUAGE]: undefined })).toEqual([`skills.${LANGUAGE}`]);
    // a choose-one skill needs one name: not the bare base, not two of them
    expect(f({ 'Science (Biology)': undefined, Science: 2 })).toEqual(['skills.Science']);
    expect(f({ 'Science (Biology)': undefined })).toEqual(['skills.Science']);
    expect(f({ 'Science (Physics)': 2 })).toEqual(['skills.Science (Physics)']);
    expect(f({ Science: 2 })).toEqual(['skills.Science']); // the bare base beside the named one
    expect(f({ 'Martial Arts': 6 })).toEqual(['skills.Martial Arts']);
    expect(f({ 'Science (Biology)': 6 })).toEqual(['skills.Science']);
    expect(skillFields('streetrat', legalBuild().skills)).toContain('skills.Shoulder Arms');
  });

  it('Edgerunner spends the 86 points on the role list only, 2 to 6 each', () => {
    const f = (change: Record<string, number | undefined>) => skillFields('edgerunner', listSkills(change));
    expect(f({})).toEqual([]);
    expect(f({ Handgun: 6, Forgery: 2 })).toEqual([]);
    expect(f({ 'Martial Arts (Karate)': 5, Handgun: 6 })).toEqual([]); // (x2)
    expect(f({ Handgun: 5 })).toEqual(['skills']);
    expect(f({ Handgun: 3 })).toEqual(['skills']);
    expect(f({ Handgun: 7, Forgery: 2, Bribery: 3 })).toEqual(['skills.Handgun']);
    expect(f({ Handgun: 1, Forgery: 6, Bribery: 5 })).toEqual(['skills.Handgun']);
    expect(f({ Science: 6 })).toEqual(['skills.Science']);
    expect(f({ Archery: 2, Handgun: 2 })).toEqual(['skills', 'skills.Archery']); // points spent off the list do not count
    expect(f({ [LANGUAGE]: 6, Handgun: 2 })).toEqual(['skills', `skills.${LANGUAGE}`]);
  });

  it('a guided method without the skill list is refused; odd skill input never throws', () => {
    for (const creation_method of ['streetrat', 'edgerunner']) {
      expect(guidedFields({ creation_method, stats: TABLE[0] }, () => ({ stats: TABLE }))).toEqual(['skills']);
      for (const odd of [undefined, null, 7, 'x', [], [null], ['Stealth'], [{ name: '__proto__', level: 1 }], [{ name: 'Handgun', level: '4' }]]) {
        expect(skillFields(creation_method, odd).length).toBeGreaterThan(0);
      }
    }
  });

  it('Streetrat takes one whole row, whatever its total; Edgerunner takes each STAT from its own column', () => {
    const mixed = { ...TABLE[0], INT: 5, LUCK: 6 };
    expect(guidedFields({ creation_method: 'streetrat', stats: TABLE[2] })).toEqual([]);
    expect(guidedFields({ creation_method: 'streetrat', stats: mixed })).toEqual(['stats']);
    expect(guidedFields({ creation_method: 'edgerunner', stats: mixed })).toEqual([]);
    // 6 is in the LUCK column only
    expect(guidedFields({ creation_method: 'edgerunner', stats: { ...TABLE[0], INT: 6 } })).toEqual(['stats']);
    expect(guidedFields({ creation_method: 'edgerunner', stats: legalStats() })).toEqual(['stats']);
    // the point-buy total does not apply to a template, and a template does not apply to the point buy
    expect(guidedFields({ stats: TABLE[2] })).toEqual(['stats']);
  });

  it('a guided method needs the role template, takes no rank, and keeps the other limits', () => {
    for (const creation_method of ['streetrat', 'edgerunner']) {
      expect(guidedFields({ creation_method, stats: TABLE[0], role: 'Media' })).toEqual(['stats', 'skills']);
      expect(fields({ creation_method, stats: TABLE[0] })).toEqual(['stats', 'skills']);
      expect(guidedFields({ creation_method, stats: TABLE[0], stat_rank: 'starting' })).toEqual(['stat_rank']);
      expect(guidedFields({ creation_method, stats: TABLE[0], role_ability_rank: 3 })).toEqual(['role_ability_rank']);
      for (const stats of [undefined, null, 'x', [], Object.create(TABLE[0])]) {
        expect(guidedFields({ creation_method, stats })).toEqual(['stats']);
      }
    }
  });

  // #489 (p.45-46)
  it.each<[string, unknown]>([
    ['no origin', undefined], ['no language', { region: '[EXAMPLE] Region', language: '' }], ['Streetslang', { language: 'streetslang' }],
    ['an unusable name', { language: 'A/B' }], ['not an object', 'Examplese'], ['null', null],
  ])('a new character must name a native language: %s', (_label, cultural_origin) => {
    const unnamed = legalSkills().map((s) => (s.name === LANGUAGE ? { ...s, name: CULTURAL_LANGUAGE.name } : s));
    expect(fields({ cultural_origin, skills: unnamed })).toEqual(['cultural_origin']);
  });

  it('only the named language is free: another one at 4 costs its points', () => {
    expect(fields({ cultural_origin: { language: 'Otherish' } })).toEqual(['skills', 'skills.Language (Otherish)']);
    expect(fields({ skills: [...legalSkills(), { name: 'Language (Otherish)', level: 4, stat: 'INT' }] })).toEqual(['skills']);
  });

  it('complete-package equals no method; an unknown one is refused', () => {
    expect(fields({ creation_method: 'complete-package' })).toEqual([]);
    for (const creation_method of [null, '', 'Streetrat', '__proto__', {}]) {
      expect(fields({ creation_method })).toEqual(['creation_method']);
    }
  });

  it('never throws on odd input', () => {
    for (const odd of [undefined, null, 7, 'x', [], [null], ['Stealth'], { __proto__: null }, [{ name: '__proto__', level: 1 }]]) {
      expect(creationProblems({ stats: odd, skills: odd, role_ability_rank: odd }, mult).length).toBeGreaterThan(0);
    }
  });
});
