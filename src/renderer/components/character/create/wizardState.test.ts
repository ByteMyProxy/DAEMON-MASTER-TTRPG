import { describe, it, expect } from 'vitest';
import {
  CREATION_MAX_SKILL_LEVEL,
  CULTURAL_LANGUAGE,
  BASIC_SKILL_NAMES,
  initialWizardState,
  wizardReducer,
  buildWizardStateFromCharacter,
} from './wizardState';
import type { CyberpunkCharacter, CharacterSkill } from '@shared/types/character';

const CULTURAL_NAME = 'Language (Based on Cultural Origin)';

describe('wizardState creation skill rules', () => {
  it('CREATION_MAX_SKILL_LEVEL is 6', () => {
    expect(CREATION_MAX_SKILL_LEVEL).toBe(6);
  });

  it('CULTURAL_LANGUAGE is the free Level 4 INT language', () => {
    expect(CULTURAL_LANGUAGE).toEqual({ name: CULTURAL_NAME, level: 4, stat: 'INT' });
  });

  it('initial state has the 13 basic skills at 2 plus the cultural language at 4', () => {
    const skills = initialWizardState.character.skills as CharacterSkill[];
    expect(skills).toHaveLength(14);
    expect(skills.filter(s => BASIC_SKILL_NAMES.has(s.name))).toHaveLength(13);
    expect(skills.filter(s => BASIC_SKILL_NAMES.has(s.name)).every(s => s.level === 2)).toBe(true);
    expect(skills).toContainEqual({ name: CULTURAL_NAME, level: 4, stat: 'INT' });
  });

  it('step-2 clear keeps the cultural language at 4, resets basics to 2 and others to 0', () => {
    const state = {
      ...initialWizardState,
      character: {
        ...initialWizardState.character,
        skills: [
          { name: 'Athletics', level: 5, stat: 'DEX' },
          { name: 'Handgun', level: 3, stat: 'REF' },
          { name: CULTURAL_NAME, level: 4, stat: 'INT' },
        ] as CharacterSkill[],
      },
    };
    const cleared = wizardReducer(state, { type: 'CLEAR_STEP', step: 2 });
    expect(cleared.character.skills).toEqual([
      { name: 'Athletics', level: 2, stat: 'DEX' },
      { name: 'Handgun', level: 0, stat: 'REF' },
      { name: CULTURAL_NAME, level: 4, stat: 'INT' },
    ]);
  });

  it('edit-mode fallback (no stored skills) adds the cultural language; stored skills are not given one', () => {
    const base = { name: 'V', role: 'Solo', stats: initialWizardState.character.stats } as CyberpunkCharacter;
    const fallback = buildWizardStateFromCharacter({ ...base, skills: [] });
    expect(fallback.character.skills).toHaveLength(14);
    expect(fallback.character.skills).toContainEqual({ name: CULTURAL_NAME, level: 4, stat: 'INT' });

    const stored = buildWizardStateFromCharacter({ ...base, skills: [{ name: 'Handgun', level: 4, stat: 'REF' }] });
    expect(stored.character.skills).toEqual([{ name: 'Handgun', level: 4, stat: 'REF' }]);
  });
});
