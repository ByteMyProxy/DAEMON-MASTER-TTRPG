// @vitest-environment jsdom
// #490 (Core PDF p.45, p.52-54): in the wizard every lifepath table is rolled or chosen on its own and the result is
// saved with the character. Invented rows.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { createElement, act, useReducer } from 'react';
import { createRoot } from 'react-dom/client';
import type { Root } from 'react-dom/client';
import { StepBasics } from './StepBasics';
import { buildCharacter } from './buildCharacter';
import { initialWizardState, wizardReducer, type WizardState } from './wizardState';
import { setCatalogSnapshot } from '@shared/data/GameDataLoader';
import type { StepProps } from './WizardShell';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
(globalThis as { ResizeObserver?: unknown }).ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} };

const table = (name: string, label: string, role?: 'Solo' | 'Tech') => Array.from({ length: 10 }, (_, i) => ({
  table: name, table_label: label, die: 10 as const, roll_min: i + 1, roll_max: i + 1, result: `[EXAMPLE] ${label} ${i + 1}`, ...(role && { role }),
}));

describe('lifepath in the wizard (#490)', () => {
  let container: HTMLElement;
  let root: Root;
  let state: WizardState;
  let send: StepProps['dispatch'];
  function Host({ start }: { start: WizardState }) {
    const [s, dispatch] = useReducer(wizardReducer, start);
    state = s;
    send = dispatch;
    return createElement(StepBasics, { state: s, dispatch, warnings: [] } as unknown as StepProps);
  }
  const mount = (start: WizardState) => act(async () => { root.render(createElement(Host, { start })); });
  const act2 = (f: () => void) => act(async () => { f(); });
  const select = (label: string) => container.querySelector<HTMLSelectElement>(`select[aria-label="${label}"]`)!;
  const pick = (label: string, value: string) => act2(() => {
    select(label).value = value;
    select(label).dispatchEvent(new Event('change', { bubbles: true }));
  });
  const press = (label: string) => act2(() => {
    [...container.querySelectorAll('button')].find((b) => b.getAttribute('aria-label') === label || b.textContent === label)!.click();
  });
  const saved = () => buildCharacter(state).lifepath_record;

  beforeEach(async () => {
    setCatalogSnapshot({ lifepath: [...table('personality', 'Mood'), ...table('enemies_who', 'Who'), ...table('enemies_cause', 'Cause'), ...table('solo_type', 'Kind', 'Solo'), ...table('tech_type', 'Craft', 'Tech'), ...table('tech_your_partner', 'Your pal', 'Tech')] });
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    await mount({ ...initialWizardState, character: { ...initialWizardState.character, role: 'Solo' } });
  });
  afterEach(async () => {
    await act(async () => { root.unmount(); });
    container.remove();
    setCatalogSnapshot({});
    vi.restoreAllMocks();
  });

  it('chooses, re-rolls and clears one table without touching the others', async () => {
    await pick('Mood', '3');
    await press('Roll Kind');
    expect(saved()!.entries).toHaveLength(2);
    const kind = saved()!.entries[1];
    expect(kind).toMatchObject({ table: 'solo_type', role: 'Solo', how: 'rolled' });
    await press('Re-roll Mood');
    expect(saved()!.entries).toHaveLength(2);
    expect(saved()!.entries[0].how).toBe('rolled');
    expect(saved()!.entries[1]).toEqual(kind);
    await pick('Mood', '');
    expect(saved()!.entries).toEqual([kind]);
  });

  it('asks how many enemies there are and who was wronged', async () => {
    await pick('Enemies: how many', '2');
    await pick('Enemy 2: Cause', '4');
    expect(select('Enemy 1: who was wronged?')).toBeNull();
    await pick('Enemy 2: who was wronged?', 'you');
    expect(saved()).toEqual({ counts: { enemies: { count: 2 } }, entries: [{ table: 'enemies_cause', label: 'Cause', n: 2, result: '[EXAMPLE] Cause 4', how: 'chosen', wronged: 'you' }] });
  });

  it('rolling the rest twice adds nothing', async () => {
    await press('Roll what is not decided');
    const once = saved();
    expect(once!.entries.length).toBeGreaterThanOrEqual(2);
    await press('Roll what is not decided');
    expect(saved()).toEqual(once);
  });

  it("a new role drops the old role's results; Clear drops all, a lock keeps them", async () => {
    await press('Roll what is not decided');
    await act2(() => send({ type: 'SET_FIELD', field: 'role', value: 'Tech' }));
    expect(saved()!.entries.map((e) => e.table)).not.toContain('solo_type');
    await act2(() => send({ type: 'TOGGLE_LOCK', field: 'lifepath' }));
    await act2(() => send({ type: 'CLEAR_STEP', step: 0 }));
    expect(saved()).toBeDefined();
    expect(select('Mood').matches(':disabled')).toBe(true);
    await act2(() => send({ type: 'TOGGLE_LOCK', field: 'lifepath' }));
    await act2(() => send({ type: 'CLEAR_STEP', step: 0 }));
    expect(saved()).toBeUndefined();
  });

  it('asks partner or alone and offers only the tables of the answer; another role asks its own (#491)', async () => {
    const question = 'Partner or alone?';
    expect(select(question)).toBeNull();
    await act2(() => send({ type: 'SET_FIELD', field: 'role', value: 'Tech' }));
    expect(select('Craft')).not.toBeNull();
    expect(select('Your pal')).toBeNull();
    await pick(question, 'partner');
    await pick('Your pal', '3');
    expect(saved()).toMatchObject({ branches: { partner: 'partner' }, entries: [{ table: 'tech_your_partner', role: 'Tech' }] });
    await pick(question, 'alone');
    expect(select('Your pal')).toBeNull();
    expect(saved()).toEqual({ branches: { partner: 'alone' }, entries: [] });
    await press(`Re-roll ${question}`);
    expect(['partner', 'alone']).toContain(select(question).value);
    await act2(() => send({ type: 'SET_FIELD', field: 'role', value: 'Solo' }));
    expect(select(question)).toBeNull();
    expect(saved()).toBeUndefined();
  });

  it('a saved character shows it read-only', async () => {
    const lifepath_record = { entries: [{ table: 'personality', label: 'Mood', result: '[EXAMPLE] Calm', how: 'chosen' as const }] };
    await act(async () => { root.render(createElement(Host, { key: 'edit', start: { ...initialWizardState, editing: true, character: { ...initialWizardState.character, lifepath_record } } })); });
    expect(container.textContent).toContain('[EXAMPLE] Calm');
    expect(select('Mood')).toBeNull();
  });
});
