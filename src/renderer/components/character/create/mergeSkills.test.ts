import { describe, it, expect } from 'vitest';
import { mergeSkills, needsFullSkillList, MAX_MERGED_SKILLS } from './mergeSkills';
import { initialWizardState, CULTURAL_LANGUAGE } from './wizardState';
import type { Skill } from '@shared/types/gamedata';
import type { CharacterSkill } from '@shared/types/character';

function row(name: string, extra: Partial<Skill> = {}): Skill {
  return { name, stat: 'INT', category: 'education', description: 'x', ...extra };
}

const initialSkills = initialWizardState.character.skills as CharacterSkill[];

describe('mergeSkills', () => {
  it('puts core/base catalog rows before supplement rows (stable)', () => {
    const merged = mergeSkills(
      [row('Supp A', { source: 'black-chrome' }), row('Core A'), row('Core B', { source: 'cyberpunk-red' }), row('Supp B', { source: 'x' })],
      [],
    );
    expect(merged.map(s => s.name)).toEqual(['Core A', 'Core B', 'Supp A', 'Supp B']);
  });

  it('dedupes catalog rows case-insensitively on the resolved name, first (core) wins', () => {
    const merged = mergeSkills(
      [row('handgun', { source: 'black-chrome', stat: 'DEX' }), row('Handgun', { stat: 'REF' })],
      [],
    );
    expect(merged).toEqual([{ name: 'Handgun', level: 0, stat: 'REF' }]);
  });

  it('maps the catalog Language row onto the stored Language (Streetslang) skill: one entry', () => {
    const merged = mergeSkills(
      [row('Language'), row('Language (Streetslang)')],
      [{ name: 'Language (Streetslang)', level: 3, stat: 'INT' }],
    );
    expect(merged).toEqual([{ name: 'Language (Streetslang)', level: 3, stat: 'INT' }]);
  });

  it('matches stored skills case-insensitively and keeps the stored entry', () => {
    const merged = mergeSkills([row('Handgun', { stat: 'REF' })], [{ name: 'handgun', level: 4, stat: 'REF' }]);
    expect(merged).toEqual([{ name: 'handgun', level: 4, stat: 'REF' }]);
  });

  it('handles prototype-named skills safely', () => {
    const merged = mergeSkills(
      [row('__proto__'), row('hasOwnProperty'), row('constructor')],
      [{ name: 'hasOwnProperty', level: 2, stat: 'INT' }, { name: '__proto__', level: 1, stat: 'INT' }],
    );
    expect(merged.map(s => [s.name, s.level])).toEqual([['__proto__', 1], ['hasOwnProperty', 2], ['constructor', 0]]);
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
  });

  it('keeps every state skill, including ones not in the catalog', () => {
    const state: CharacterSkill[] = [
      { name: 'Homebrew Skill', level: 3, stat: 'TECH' },
      { ...CULTURAL_LANGUAGE },
    ];
    const merged = mergeSkills([row('Handgun')], state);
    expect(merged).toEqual([{ name: 'Handgun', level: 0, stat: 'INT' }, ...state]);
  });

  it('caps catalog-derived level-0 entries so the list stays <= 90, never dropping state skills', () => {
    const catalog = Array.from({ length: 120 }, (_, i) => row(`Catalog ${i}`));
    const state: CharacterSkill[] = Array.from({ length: 30 }, (_, i) => ({ name: `State ${i}`, level: 1, stat: 'INT' }));
    const merged = mergeSkills(catalog, state);
    expect(MAX_MERGED_SKILLS).toBe(90);
    expect(merged.length).toBe(90);
    for (const s of state) expect(merged).toContainEqual(s);
    // more state skills than the cap: every state skill kept, no catalog filler
    const many: CharacterSkill[] = Array.from({ length: 95 }, (_, i) => ({ name: `State ${i}`, level: 1, stat: 'INT' }));
    expect(mergeSkills(catalog, many)).toEqual(many);
  });

  it('with an empty catalog returns the same list (no dispatch loop)', () => {
    const merged = mergeSkills([], initialSkills);
    expect(merged.length).toBe(initialSkills.length);
    expect(needsFullSkillList(initialSkills, CULTURAL_LANGUAGE.name) && merged.length > initialSkills.length).toBe(false);
  });
});

describe('needsFullSkillList', () => {
  it('is true for the initial skills (13 basics + cultural language)', () => {
    expect(initialSkills.length).toBe(14);
    expect(needsFullSkillList(initialSkills, CULTURAL_LANGUAGE.name)).toBe(true);
  });

  it('is false once one catalog skill is present', () => {
    expect(needsFullSkillList([...initialSkills, { name: 'Handgun', level: 0, stat: 'REF' }], CULTURAL_LANGUAGE.name)).toBe(false);
  });

  it('knows the free language by its own name (#489)', () => {
    const named = initialSkills.map((s) => (s.name === CULTURAL_LANGUAGE.name ? { ...s, name: 'Language (Examplese)' } : s));
    expect(needsFullSkillList(named, 'Language (Examplese)')).toBe(true);
    expect(needsFullSkillList(named, CULTURAL_LANGUAGE.name)).toBe(false);
  });
});
