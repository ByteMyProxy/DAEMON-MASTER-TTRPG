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

  it('step-2 clear resets the cultural language to 4, basics to 2 and others to 0', () => {
    const state = {
      ...initialWizardState,
      character: {
        ...initialWizardState.character,
        skills: [
          { name: 'Athletics', level: 5, stat: 'DEX' },
          { name: 'Handgun', level: 3, stat: 'REF' },
          { name: CULTURAL_NAME, level: 6, stat: 'INT' },
        ] as CharacterSkill[],
      },
    };
    const cleared = wizardReducer(state, { type: 'CLEAR_STEP', step: 2 });
    expect(cleared.character.skills).toEqual([
      { name: 'Athletics', level: 2, stat: 'DEX' },
      { name: 'Handgun', level: 0, stat: 'REF' },
      { name: CULTURAL_NAME, level: 4, stat: 'INT' },
    ]);
    // Editing keeps the level (it may have been raised with IP).
    const edited = wizardReducer({ ...state, editing: true }, { type: 'CLEAR_STEP', step: 2 });
    expect(edited.character.skills).toContainEqual({ name: CULTURAL_NAME, level: 6, stat: 'INT' });
  });

  it('step-1 clear gives a new character the starting rank 4 and keeps a saved rank (#480)', () => {
    const state = { ...initialWizardState, character: { ...initialWizardState.character, role_ability_rank: 7 } };
    expect(wizardReducer(state, { type: 'CLEAR_STEP', step: 1 }).character.role_ability_rank).toBe(4);
    expect(wizardReducer({ ...state, editing: true }, { type: 'CLEAR_STEP', step: 1 }).character.role_ability_rank).toBe(7);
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

// #489: the origin names the free Language skill.
describe('SET_ORIGIN (#489)', () => {
  const start = (skills: CharacterSkill[], over: Partial<typeof initialWizardState> = {}) =>
    ({ ...initialWizardState, ...over, character: { ...initialWizardState.character, skills } });
  const set = (state: typeof initialWizardState, language: string) => wizardReducer(state, { type: 'SET_ORIGIN', origin: { language } });
  const free = { name: CULTURAL_NAME, level: 5, stat: 'INT' };

  it('renames the skill and its lock, again on a second choice, and back when the choice is dropped', () => {
    const first = set(start([free], { locks: { [CULTURAL_NAME]: true } }), 'Examplese');
    expect(first.character.skills).toEqual([{ ...free, name: 'Language (Examplese)' }]);
    expect(first.locks).toEqual({ 'Language (Examplese)': true });
    const second = set(first, 'Otherish');
    expect(second.character.skills).toEqual([{ ...free, name: 'Language (Otherish)' }]);
    const none = wizardReducer(second, { type: 'SET_ORIGIN', origin: undefined });
    expect(none.character.skills).toEqual([free]);
    expect(none.locks).toEqual({ [CULTURAL_NAME]: true });
  });

  it('a bought language is never dropped: that choice is refused; an unbought row gives way', () => {
    const bought = start([free, { name: 'language (examplese)', level: 2, stat: 'INT' }]);
    expect(set(bought, 'Examplese')).toBe(bought);
    const next = set(start([free, { name: 'language (examplese)', level: 0, stat: 'INT' }]), 'Examplese');
    expect(next.character.skills).toEqual([{ ...free, name: 'Language (Examplese)' }]);
  });

  it('a saved character with a named language keeps it', () => {
    const saved = buildWizardStateFromCharacter({
      name: 'V', role: 'Solo', stats: initialWizardState.character.stats, cultural_origin: { language: 'Examplese' },
      skills: [{ ...free, name: 'Language (Examplese)' }],
    } as CyberpunkCharacter);
    expect(set(saved, 'Otherish')).toBe(saved);
  });
});

// #477 C1/R-A9/C3: the reducer applies the component's re-key lists by exact name; it reads no catalog.
describe('wizardState cyberlimb re-keying (#477)', () => {
  const cw = (name: string, extra: Record<string, unknown> = {}) =>
    ({ name, type: 'cyberlimbs', humanity_cost: 0, active: true, ...extra });
  const withCyberware = (cyberware: ReturnType<typeof cw>[]) => ({
    ...initialWizardState,
    character: { ...initialWizardState.character, cyberware },
  });
  const limbBuild = () => withCyberware([
    cw('Cyberarm', { location: 'left' }),
    cw('Standard Hand', { installed_in: 'Cyberarm:left' }),
    cw('[EXAMPLE] Knuckle Spurs', { installed_in: 'Cyberarm:left' }),
    cw('[EXAMPLE] Claw Kit', { installed_in: 'Cyberarm:left' }),
    cw('[EXAMPLE] Chrome Skin', { installed_in: 'Cyberarm:left' }),
    cw('[EXAMPLE] Talon Kit', { installed_in: 'Cyberleg:left' }),
  ]);

  it('REMOVE_CYBERWARE_CASCADE re-keys the listed children to the natural limb and removes the rest', () => {
    const next = wizardReducer(limbBuild(), {
      type: 'REMOVE_CYBERWARE_CASCADE', foundationName: 'Cyberarm', location: 'left',
      rekeyNatural: ['Standard Hand', '[EXAMPLE] Knuckle Spurs'],
    });
    expect(next.character.cyberware).toEqual([
      cw('Standard Hand', { installed_in: 'natural-arm:left' }),
      cw('[EXAMPLE] Knuckle Spurs', { installed_in: 'natural-arm:left' }),
      cw('[EXAMPLE] Talon Kit', { installed_in: 'Cyberleg:left' }),
    ]);
  });

  it('REMOVE_CYBERWARE_CASCADE without rekeyNatural removes every child as before', () => {
    const next = wizardReducer(limbBuild(), { type: 'REMOVE_CYBERWARE_CASCADE', foundationName: 'Cyberarm', location: 'left' });
    expect(next.character.cyberware).toEqual([cw('[EXAMPLE] Talon Kit', { installed_in: 'Cyberleg:left' })]);
  });

  it('ADD_CYBERWARE with rekeyIntoLimb moves only the listed natural-arm:left entries into the added arm', () => {
    const state = withCyberware([
      cw('[EXAMPLE] Knuckle Spurs', { installed_in: 'natural-arm:left' }),
      cw('Standard Hand', { installed_in: 'natural-arm:left' }),
      cw('[EXAMPLE] Claw Kit', { installed_in: 'natural-arm:right' }),
      cw('[EXAMPLE] Talon Kit', { installed_in: 'natural-leg:left' }),
    ]);
    const next = wizardReducer(state, {
      type: 'ADD_CYBERWARE', cyberware: cw('Cyberarm', { location: 'left' }),
      rekeyIntoLimb: ['[EXAMPLE] Knuckle Spurs', '[EXAMPLE] Claw Kit', '[EXAMPLE] Talon Kit'],
    });
    expect(next.character.cyberware).toEqual([
      cw('[EXAMPLE] Knuckle Spurs', { installed_in: 'Cyberarm:left' }),
      cw('Standard Hand', { installed_in: 'natural-arm:left' }),
      cw('[EXAMPLE] Claw Kit', { installed_in: 'natural-arm:right' }),
      cw('[EXAMPLE] Talon Kit', { installed_in: 'natural-leg:left' }),
      cw('Cyberarm', { location: 'left' }),
    ]);
  });
});
