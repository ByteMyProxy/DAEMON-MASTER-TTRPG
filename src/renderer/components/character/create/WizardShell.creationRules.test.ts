// @vitest-environment jsdom
// #480: a new character that breaks a creation limit cannot be finished (no confirm); Review says what is wrong.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { createElement, act } from 'react';
import { createRoot } from 'react-dom/client';
import type { Root } from 'react-dom/client';
import { WizardShell } from './WizardShell';
import { setCatalogSnapshot } from '@shared/data/GameDataLoader';
import { creationProblems } from '@shared/data/creationRules';
import { legalBuild } from '@shared/data/__fixtures__/legalCharacter';
import type { CyberpunkCharacter } from '@shared/types/character';
import type { Skill } from '@shared/types/gamedata';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

// Radix Select calls these; jsdom has none of them.
Object.assign(window.HTMLElement.prototype, {
  scrollIntoView: () => {}, hasPointerCapture: () => false, releasePointerCapture: () => {}, setPointerCapture: () => {},
});

const LANGUAGE = 'Language (Based on Cultural Origin)';
const SKILLS = ['Handgun', 'Shoulder Arms', 'Tactics', 'Interrogation'].map((name) =>
  ({ name, stat: 'REF', category: 'education', description: '[EXAMPLE]' }) as Skill);

describe('WizardShell creation limits (#480)', () => {
  let container: HTMLElement;
  let root: Root;
  const onComplete = vi.fn();
  const confirm = vi.fn(() => true);

  const mount = (initialCharacter?: CyberpunkCharacter) => act(async () => {
    root.render(createElement(WizardShell, { onComplete, onCancel: vi.fn(), initialCharacter, editMode: !!initialCharacter }));
  });
  const buttons = () => [...container.querySelectorAll('button')];
  const click = (b: HTMLElement) => act(async () => { b.click(); });
  const dot = (step: number) => click(buttons()[step]);
  const button = (label: string) => buttons().find((b) => b.textContent!.trim().startsWith(label)) as HTMLButtonElement;
  const content = () => container.querySelector('.min-h-\\[300px\\]') as HTMLElement;
  const enter = (el: Element) => act(async () => {
    el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
  });
  const fill = (input: HTMLInputElement, value: string) => act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
  const nameAndRole = async () => {
    const input = content().querySelector<HTMLInputElement>('input:not([type="radio"])')!;
    await fill(input, '[EXAMPLE] Vex');
    const language = content().querySelector<HTMLSelectElement>('select[aria-label="Native language"]')!;
    await act(async () => { language.value = '#other'; language.dispatchEvent(new Event('change', { bubbles: true })); });
    await fill(content().querySelector<HTMLInputElement>('input[aria-label="Which language?"]')!, 'Examplese');
    await enter(content().querySelector('[role="combobox"]')!);
    await enter([...document.querySelectorAll('[role="option"]')].find((o) => o.textContent!.includes('Medtech'))!);
  };
  const rankPanel = () => [...content().querySelectorAll('h4')].find((h) => h.textContent === 'Role Ability')!.parentElement!;

  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubGlobal('confirm', confirm);
    setCatalogSnapshot({ skills: SKILLS });
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  });
  afterEach(() => {
    act(() => { root.unmount(); });
    setCatalogSnapshot({});
    container.remove();
    vi.unstubAllGlobals();
  });

  it('the untouched wizard: Create is disabled, Review lists the problems, no confirm', async () => {
    await mount();
    await dot(6);
    expect(content().textContent).toContain('Stats total is 20/62 (under by 42)');
    expect(content().textContent).toContain('Skill points used: 26/86 (under by 60)');
    expect(content().textContent).toContain('Name is required');
    expect(content().textContent).toContain('Pick a role');
    expect(content().textContent).toContain('5 to fix before you can finish');
    expect(button('Create Character').disabled).toBe(true);
    await click(button('Create Character'));
    expect(onComplete).not.toHaveBeenCalled();
    expect(confirm).not.toHaveBeenCalled();
  });

  it('a randomized character with a name and role can be created and passes the server check', async () => {
    await mount();
    await nameAndRole();
    await click(button('Randomize Character'));
    await dot(6);
    expect(button('Create Character').disabled).toBe(false);
    await click(button('Create Character'));
    expect(onComplete).toHaveBeenCalledTimes(1);
    expect(onComplete.mock.calls[0][0]).toMatchObject({ name: '[EXAMPLE] Vex', role: 'Medtech' });
    expect(creationProblems(onComplete.mock.calls[0][0] as CyberpunkCharacter, () => 1)).toEqual([]);
    expect(confirm).not.toHaveBeenCalled();
  });

  it('the free language goes 4, 5, 6 and back to 4, no further', async () => {
    await mount();
    await dot(2);
    const button = (label: string) => content().querySelector<HTMLButtonElement>(`button[aria-label="${label} ${LANGUAGE}"]`)!;
    const row = () => button('Raise')?.parentElement!.parentElement as HTMLElement;
    const level = () => row().querySelector('.text-neon-cyan.font-bold')!.textContent;
    const minus = () => button('Lower');
    const plus = () => button('Raise');
    if (!row()) for (const b of [...content().querySelectorAll('button')].filter((x) => /Education|Uncategor|Other/i.test(x.textContent!))) await click(b);
    expect(level()).toBe('4');
    expect(minus().disabled).toBe(true);
    await click(plus()); await click(plus());
    expect(level()).toBe('6');
    expect(plus().disabled).toBe(true);
    await click(minus()); await click(minus());
    expect(level()).toBe('4');
    expect(minus().disabled).toBe(true);
  });

  const SAVED = {
    name: '[EXAMPLE] Vex', role: 'Solo', ...legalBuild(), hp: { current: 40, max: 40 }, money: 0,
    weapons: [], gear: [], cyberware: [],
  } as unknown as CyberpunkCharacter;

  it('a saved character past the limits can still be saved, and its rank edited', async () => {
    await mount({ ...SAVED, role_ability_rank: 7, skills: [{ name: 'Handgun', level: 8, stat: 'REF' }] });
    await dot(1);
    expect(rankPanel().querySelectorAll('button')).toHaveLength(2);
    await dot(6);
    await click(button('Save Changes'));
    expect(onComplete).toHaveBeenCalledTimes(1);
    expect(onComplete.mock.calls[0][0]).toMatchObject({ role_ability_rank: 7, skills: [{ name: 'Handgun', level: 8 }] });
    expect(confirm).not.toHaveBeenCalled();
  });
});
