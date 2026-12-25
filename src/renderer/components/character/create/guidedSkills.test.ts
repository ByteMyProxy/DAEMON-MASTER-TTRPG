// @vitest-environment jsdom
// #485 (Core PDF p.87-90): the skills of the guided methods, on an invented role list.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { createElement, act, useReducer } from 'react';
import { createRoot } from 'react-dom/client';
import type { Root } from 'react-dom/client';
import { WizardShell } from './WizardShell';
import { GuidedSkills } from './GuidedSkills';
import { buildCharacter } from './buildCharacter';
import { checkCompliance } from './compliance';
import { activeGuidedMethod, buildWizardStateFromCharacter, initialWizardState, wizardReducer } from './wizardState';
import type { WizardState } from './wizardState';
import { TooltipProvider } from '@/components/ui/tooltip';
import { useCatalogStore } from '@/state/catalogStore';
import { setCatalogSnapshot } from '@shared/data/GameDataLoader';
import { validateCharacterData } from '@shared/schemas/character-library';
import { BASIC_SKILLS, CULTURAL_LANGUAGE } from '@shared/data/creationRules';
import { SYNTHETIC_CORE, SYN_ROLE_TEMPLATES } from '@shared/data/__fixtures__/syntheticCatalog';
import type { CreationMethod } from '@shared/data/creationMethods';
import type { CyberpunkRole } from '@shared/types/character';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const skill = (name: string, stat: string, cost_multiplier = 1) => ({ name, stat, category: 'education', description: '[EXAMPLE]', cost_multiplier });
const CATALOG_SKILLS = [
  skill('Handgun', 'REF'), skill('Tactics', 'INT'), skill('Bribery', 'COOL'), skill('Dance', 'DEX'), skill('Riding', 'REF'),
  skill('Science', 'INT'), skill('Autofire', 'REF', 2), skill('Archery', 'REF'),
];
/** Basic Skills at `basic`, then Handgun 5, Science 4 and five more at 6. */
const list = (role: CyberpunkRole, basic: number, last = 'Autofire') => ({
  name: `${role} skill template`, role, kind: 'skills' as const,
  skills: [...BASIC_SKILLS.map((s) => ({ name: s.name, level: basic })), { name: 'Handgun', level: 5 }, { name: 'Science', level: 4 },
    ...['Tactics', 'Bribery', 'Dance', 'Riding', last].map((name) => ({ name, level: 6 }))],
});
/** The STAT tables and starting kits. */
const OTHER_KINDS = SYN_ROLE_TEMPLATES.filter((t) => t.kind !== 'skills');
const CORE = { ...SYNTHETIC_CORE, skills: CATALOG_SKILLS, 'role-templates': [...OTHER_KINDS, list('Solo', 2), list('Media', 3, 'Archery')] };

const apply = (s: WizardState, ...actions: Parameters<typeof wizardReducer>[1][]) => actions.reduce(wizardReducer, s);
const start = (role: CyberpunkRole | undefined, method: CreationMethod): WizardState => apply(
  { ...initialWizardState, character: { ...initialWizardState.character, name: '[EXAMPLE] Vex', role } }, { type: 'SET_METHOD', method });
const levels = (s: WizardState) => Object.fromEntries((s.character.skills ?? []).map((k) => [k.name, k.level]));
const set = (name: string, level: number) => ({ type: 'SET_SKILL' as const, name, level, stat: 'REF' as const });
const pick = (specialisation: string, base = 'Science') => ({ type: 'NAME_SKILL' as const, base, specialisation });
const problems = (s: WizardState) => checkCompliance(s).filter((w) => w.field.startsWith('skills'));

let state: WizardState;
function Step({ from }: { from: WizardState }) {
  const [s, dispatch] = useReducer(wizardReducer, from);
  state = s;
  return createElement(GuidedSkills, { state: s, dispatch, warnings: checkCompliance(s), method: activeGuidedMethod(s)! });
}

describe('guided skills (#485)', () => {
  let container: HTMLElement;
  let root: Root;
  const render = (el: React.ReactElement) => act(async () => { root.render(createElement(TooltipProvider, null, el)); });
  const click = (el: HTMLElement) => act(async () => { el.click(); });
  const button = (label: string) => [...container.querySelectorAll('button')].find((b) => (b.getAttribute('aria-label') ?? b.textContent!.trim()) === label);
  const names = () => [...container.querySelectorAll('tr[data-skill]')].map((tr) => tr.getAttribute('data-skill'));
  const cell = (name: string, column: number) => container.querySelectorAll(`tr[data-skill="${name}"] td`)[column].textContent;
  const type = (text: string) => act(async () => {
    const input = container.querySelector<HTMLInputElement>('input[aria-label="Which Science?"]')!;
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, text);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });

  beforeEach(() => {
    setCatalogSnapshot(CORE);
    useCatalogStore.setState({ status: 'ready', snapshotVersion: 'test-1' } as never);
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  });
  afterEach(() => {
    act(() => { root.unmount(); });
    vi.restoreAllMocks();
    setCatalogSnapshot({});
    document.body.replaceChildren();
  });

  it('(#499) a skill shows its description in a row of its own, a choose-one skill too', async () => {
    await render(createElement(Step, { from: start('Solo', 'edgerunner') }));
    for (const name of ['Handgun', 'Science']) {
      await click(button(`About ${name}`)!);
      const below = container.querySelector(`tr[data-skill="${name}"]`)!.nextElementSibling!;
      expect([below.querySelector('td')!.colSpan, below.textContent]).toEqual([5, '[EXAMPLE]']);
    }
    await click(button('About Science')!);
    expect(container.querySelector('td[colspan]')).toBeNull();
  });

  it('Streetrat: the role list read-only, saved as is with the named specialisation', async () => {
    await render(createElement(Step, { from: start('Solo', 'streetrat') }));
    expect(names()).toEqual([...list('Solo', 2).skills.map((s) => s.name), CULTURAL_LANGUAGE.name]);
    expect([cell('Handgun', 0), cell('Handgun', 2)]).toEqual(['5', 'REF']);
    expect(container.querySelectorAll('button:not([aria-label^="About "])')).toHaveLength(0);
    expect(container.textContent).not.toContain('Points Remaining');
    expect(problems(state)).toMatchObject([{ severity: 'error', message: 'Name the Science skill' }]);
    await type('Biology');
    expect(problems(state)).toEqual([]);
    const built = buildCharacter(apply(state, { type: 'SET_KIT_CHOICE', part: 'weapons', entry: 0, option: 0 }));
    expect(built.skills!.map((s) => [s.name, s.level])).toEqual([
      ...list('Solo', 2).skills.map((s) => [s.name === 'Science' ? 'Science (Biology)' : s.name, s.level]), [CULTURAL_LANGUAGE.name, 4]]);
    expect(built.skills!.find((s) => s.name === 'Dance')!.stat).toBe('DEX');
    expect(validateCharacterData(JSON.parse(JSON.stringify(built)))).toBe(true);
    // the saved character has the normal skill editor
    const saved = buildWizardStateFromCharacter(built);
    expect(levels(apply(saved, set('Handgun', 7))).Handgun).toBe(7);
  });

  it('the specialisation: an unusable text leaves it open and says why; the typed text stays', async () => {
    await render(createElement(Step, { from: start('Solo', 'streetrat') }));
    expect(container.textContent).toContain('Choose one');
    await type('Bio/chem');
    expect(levels(state)).toHaveProperty('Science', 4);
    expect(container.textContent).toContain('Letters, numbers, spaces');
    await type('Bio chem ');
    expect(levels(state)).toHaveProperty(['Science (Bio chem)'], 4);
    await type('');
    expect(levels(state)).toHaveProperty('Science', 4);
    expect(document.querySelectorAll('tr[data-skill="Science"]')).toHaveLength(1);
  });

  it('Edgerunner: starts at 2, buys the listed skills only, 2 to 6, (x2) skills at double cost', async () => {
    await render(createElement(Step, { from: start('Solo', 'edgerunner') }));
    expect(new Set(Object.values(levels(state)))).toEqual(new Set([2, 4])); // 4: the free language
    expect(container.textContent).toContain('44 / 86'); // 21 x 2 spent: Autofire counts twice
    expect(button('Lower Handgun')!.disabled).toBe(true);
    await click(button('Raise Autofire')!);
    expect(container.textContent).toContain('42 / 86');
    for (let i = 0; i < 4; i++) await click(button('Raise Handgun')!);
    expect(levels(state).Handgun).toBe(6);
    expect(button('Raise Handgun')!.disabled).toBe(true);
    expect(button(`Raise ${CULTURAL_LANGUAGE.name}`)).toBeUndefined();
    expect(names()).not.toContain('Archery');
  });

  it('the reducer refuses what the page does not offer', () => {
    const s = start('Solo', 'edgerunner');
    expect(apply(s, set('Archery', 4))).toBe(s);
    expect(apply(s, set(CULTURAL_LANGUAGE.name, 6))).toBe(s);
    expect([levels(apply(s, set('Handgun', 9))).Handgun, levels(apply(s, set('Handgun', 0))).Handgun]).toEqual([6, 2]);
    expect(apply(s, pick('Oak', 'Handgun'))).toBe(s);
    expect(apply(s, pick('Oak', 'Martial Arts'))).toBe(s);
    const rat = start('Solo', 'streetrat');
    expect(apply(rat, set('Handgun', 6))).toBe(rat);
    expect(levels(apply(rat, { type: 'CLEAR_STEP', step: 2 }))).toEqual(levels(rat));
  });

  it('a new role reads its own list and keeps what the two share; Clear and a new method start over', () => {
    const s = apply(start('Solo', 'edgerunner'), pick('Biology'), set('Science (Biology)', 5), set('Autofire', 6));
    const media = apply(s, { type: 'SET_FIELD', field: 'role', value: 'Media' });
    expect(levels(media)).toMatchObject({ 'Science (Biology)': 5, Archery: 2 });
    expect(levels(media)).not.toHaveProperty('Autofire');
    expect(levels(apply(s, { type: 'CLEAR_STEP', step: 0 }, { type: 'SET_FIELD', field: 'role', value: 'Media' })).Archery).toBe(2);
    expect(levels(apply(s, { type: 'CLEAR_STEP', step: 2 }))).toMatchObject({ 'Science (Biology)': 2, Autofire: 2 });
    const rat = apply(media, { type: 'SET_METHOD', method: 'streetrat' });
    expect(levels(rat)).toMatchObject({ Athletics: 3, 'Science (Biology)': 4, Archery: 6 });
    const back = apply({ ...rat, locks: { Archery: true, name: true } }, { type: 'SET_METHOD', method: 'complete-package' });
    expect(back.character.skills).toEqual(initialWizardState.character.skills);
    expect(back.locks).toEqual({ name: true });
  });

  it('says what is missing: no role, no list for the role, a listed skill the catalog lacks', async () => {
    const show = async (from: WizardState) => { await render(createElement(Step, { key: Math.random(), from })); return container.textContent; };
    expect(await show(start(undefined, 'streetrat'))).toContain('Pick a role in Basics first');
    expect(await show(start('Tech', 'streetrat'))).toContain('no skill template for Tech');
    setCatalogSnapshot({ ...CORE, skills: CATALOG_SKILLS.filter((s) => s.name !== 'Dance') });
    expect(await show(start('Solo', 'streetrat'))).toContain('does not list every skill of the Solo template');
    expect(problems(state).length).toBeGreaterThan(0);
  });

  it('a list imported again can be read again', async () => {
    await render(createElement(Step, { from: apply(start('Solo', 'streetrat'), pick('Biology')) }));
    await act(async () => {
      const solo = list('Solo', 4);
      setCatalogSnapshot({ ...CORE, 'role-templates': [...OTHER_KINDS, { ...solo, skills: [...solo.skills].reverse() }] });
      useCatalogStore.setState({ snapshotVersion: 'test-2' } as never);
    });
    // until then the rows keep their own names, also when the new list has another order
    expect([cell('Science', 0), cell('Handgun', 0)]).toEqual(['4', '5']);
    expect(container.querySelectorAll('input')).toHaveLength(1);
    await click(button('Read the template again')!);
    expect(levels(state)).toMatchObject({ Athletics: 4, 'Science (Biology)': 4 });
    expect(button('Read the template again')).toBeUndefined();
  });

  it.each(['streetrat', 'edgerunner'] as const)('the shell shows the %s list; random skills stay on it and spend every point', async (method) => {
    const done = vi.fn();
    await render(createElement(WizardShell, { onComplete: done, onCancel: vi.fn() }));
    await click(container.querySelector<HTMLInputElement>(`input[value="${method}"]`)!);
    const option = (el: Element) => act(async () => { el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })); });
    Object.assign(window.HTMLElement.prototype, { scrollIntoView: () => {}, hasPointerCapture: () => false, releasePointerCapture: () => {} });
    await option([...container.querySelectorAll('[role="combobox"]')].find((c) => c.textContent!.includes('Select a role'))!);
    await option([...document.querySelectorAll('[role="option"]')].find((o) => o.textContent!.includes('Solo'))!);
    await click(button('Next')!);
    await click(button('Next')!);
    expect(names()).toHaveLength(21);
    expect(button('Randomize Skills') !== undefined).toBe(method === 'edgerunner');
    expect(button('Clear Skills') !== undefined).toBe(method === 'edgerunner');
    await click(button('Randomize Character')!);
    expect(names()).toHaveLength(21);
    if (method === 'edgerunner') expect(container.textContent).toContain('0 / 86');
    else expect(cell('Handgun', 0)).toBe('5');
  });
});
