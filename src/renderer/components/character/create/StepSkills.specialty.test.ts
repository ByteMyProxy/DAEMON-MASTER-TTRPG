// @vitest-environment jsdom
// #496 (Core PDF p.83-84): a skill learned per specialty gets its name in the wizard; a bare one has no levels. Invented catalog.
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { createElement, act, useReducer } from 'react';
import { createRoot } from 'react-dom/client';
import type { Root } from 'react-dom/client';
import { StepSkills } from './StepSkills';
import { buildCharacter } from './buildCharacter';
import { checkCompliance } from './compliance';
import { buildWizardStateFromCharacter, initialWizardState, wizardReducer } from './wizardState';
import type { WizardState } from './wizardState';
import { TooltipProvider } from '@/components/ui/tooltip';
import { useCatalogStore } from '@/state/catalogStore';
import { setCatalogSnapshot } from '@shared/data/GameDataLoader';
import { BASIC_SKILLS } from '@shared/data/creationRules';
import { legalBuild } from '@shared/data/__fixtures__/legalCharacter';
import type { CyberpunkCharacter } from '@shared/types/character';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const row = (name: string, stat: string, category: string, cost_multiplier = 1) => ({ name, stat, category, description: `[EXAMPLE] ${name}`, cost_multiplier });
const SKILLS = [
  row('Language', 'INT', 'education'), row('Local Expert', 'INT', 'education'), row('Science', 'INT', 'education'),
  row('Martial Arts', 'DEX', 'fighting', 2), row('Handgun', 'REF', 'ranged_weapon'),
];

let state: WizardState;
let dispatch: (a: Parameters<typeof wizardReducer>[1]) => void;
function Step({ from }: { from: WizardState }) {
  const [s, d] = useReducer(wizardReducer, from);
  state = s;
  dispatch = d;
  return createElement(StepSkills, { state: s, dispatch: d, warnings: checkCompliance(s) });
}

describe('specialty skills in the wizard (#496)', () => {
  let container: HTMLElement;
  let root: Root;
  const mount = (from: WizardState = initialWizardState) => act(async () => { root.render(createElement(TooltipProvider, null, createElement(Step, { from }))); });
  const button = (label: string) => container.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`);
  const click = (label: string) => act(async () => { button(label)!.click(); });
  const field = (base: string) => container.querySelector<HTMLInputElement>(`input[aria-label^="${base}: "]`)!;
  const type = (base: string, text: string) => act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(field(base), text);
    field(base).dispatchEvent(new Event('input', { bubbles: true }));
  });
  const add = async (base: string, text: string) => { await type(base, text); await click(`Add ${base} specialty`); };
  const level = (name: string) => state.character.skills!.find((s) => s.name === name)?.level;

  beforeEach(() => {
    setCatalogSnapshot({ skills: SKILLS });
    useCatalogStore.setState({ snapshotVersion: 'v1' } as never);
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  });
  afterEach(() => {
    act(() => { root.unmount(); });
    setCatalogSnapshot({});
    document.body.replaceChildren();
  });

  it('a bare skill has a field and no way up; a named one is raised, twice for two specialties', async () => {
    await mount();
    for (const base of ['Science', 'Martial Arts', 'Language', 'Local Expert']) {
      expect(button(`Raise ${base}`)).toBeNull();
      expect(field(base)).not.toBeNull();
    }
    expect(container.textContent).toContain('Fighting (0)');
    expect(field('Local Expert').placeholder).toBe('Which one neighborhood or community?');
    await add('Science', ' Biology ');
    await add('Science', 'Physics');
    const order = [...container.querySelectorAll('button[aria-label^="Raise "], button[aria-label^="Add "]')].map((b) => b.getAttribute('aria-label'));
    const at = order.indexOf('Raise Science (Biology)');
    expect(order.slice(at, at + 3)).toEqual(['Raise Science (Biology)', 'Raise Science (Physics)', 'Add Science specialty']);
    await click('Raise Science (Biology)');
    await click('Raise Science (Physics)');
    expect(level('Science (Biology)')).toBe(1);
    expect(level('Science (Physics)')).toBe(1);
    act(() => { dispatch({ type: 'SET_SKILL', name: 'Science', level: 1, stat: 'INT' }); });
    expect(level('Science') ?? 0).toBe(0);
    expect(buildCharacter(state).skills.map((s) => s.name)).toEqual(
      expect.arrayContaining(['Science (Biology)', 'Science (Physics)', 'Local Expert (Your Home)']));
    expect(buildCharacter(state).skills.some((s) => s.name === 'Science')).toBe(false);
  });

  it('catalog rows nobody bought do not use up the room for specialties', async () => {
    const skills = Array.from({ length: 99 }, (_, i) => ({ name: `[EXAMPLE] ${i}`, level: 0, stat: 'INT' as const }));
    const add = (s: WizardState, specialisation: string) => wizardReducer(s, { type: 'ADD_SPECIALISED', base: 'Science', specialisation, stat: 'INT' });
    const from = (level: number) => ({ ...initialWizardState, character: { ...initialWizardState.character, skills: skills.map((s) => ({ ...s, level })) } });
    expect(add(add(from(0), 'A'), 'B').character.skills).toHaveLength(101);
    expect(add(add(from(1), 'A'), 'B').character.skills).toHaveLength(100);
  });

  it('(x2) counts for the named skill, which stays in its group', async () => {
    await mount();
    await add('Martial Arts', 'Karate');
    const rows = container.querySelector('[data-specialty="Martial Arts"]')!.parentElement!;
    expect(rows.textContent).toContain('Martial Arts (Karate)2 points per level');
  });

  it('refuses a name that is there already or has other characters; a wrong one can go, its lock with it', async () => {
    await mount();
    await add('Language', 'LangA');
    await type('Language', 'langa');
    expect(button('Add Language specialty')!.disabled).toBe(true);
    expect(container.textContent).toContain('Already on the list');
    await type('Language', 'Lang.A');
    expect(container.textContent).toContain("Letters, numbers, spaces, - and ' only");
    act(() => { dispatch({ type: 'TOGGLE_LOCK', field: 'Language (LangA)' }); });
    await click('Remove Language (LangA)');
    expect(level('Language (LangA)')).toBeUndefined();
    expect(state.locks).not.toHaveProperty('Language (LangA)');
    expect(button('Remove Language (Streetslang)')).toBeNull();
    expect(BASIC_SKILLS.every((s) => level(s.name) === s.level)).toBe(true);
  });

  it('an older character with a bare skill: it can be named or lowered, not raised', async () => {
    const legal = legalBuild();
    const saved = { name: '[EXAMPLE] Vex', role: 'Solo', ...legal, skills: [...legal.skills, { name: 'Science', level: 3, stat: 'INT' }],
      hp: { current: 40, max: 40 }, money: 0, weapons: [], gear: [], cyberware: [] } as unknown as CyberpunkCharacter;
    await mount(buildWizardStateFromCharacter(saved));
    expect(button('Raise Science')!.disabled).toBe(true);
    await click('Lower Science');
    expect(level('Science')).toBe(2);
    await type('Science', 'Biology');
    await click('Name Science specialty');
    expect(level('Science')).toBeUndefined();
    expect(level('Science (Biology)')).toBe(2);
  });
});
