// @vitest-environment jsdom
// #484 (Core PDF p.41, p.74, p.78): the creation method, and STATs rolled on an invented role template.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { createElement, act, useReducer } from 'react';
import { createRoot } from 'react-dom/client';
import type { Root } from 'react-dom/client';
import { StepBasics } from './StepBasics';
import { StepStats } from './StepStats';
import { StepReview } from './StepReview';
import { WizardShell } from './WizardShell';
import { buildCharacter } from './buildCharacter';
import { checkCompliance } from './compliance';
import { buildWizardStateFromCharacter, initialWizardState, wizardReducer } from './wizardState';
import type { WizardState } from './wizardState';
import type { StepProps } from './WizardShell';
import { TooltipProvider } from '@/components/ui/tooltip';
import { useCatalogStore } from '@/state/catalogStore';
import { setCatalogSnapshot } from '@shared/data/GameDataLoader';
import { validateCharacterData } from '@shared/schemas/character-library';
import { CHARACTER_STATS } from '@shared/data/catalogGuards';
import { SYNTHETIC_CORE, SYN_ROLE_TEMPLATES } from '@shared/data/__fixtures__/syntheticCatalog';
import type { CreationMethod } from '@shared/data/creationMethods';
import type { CyberpunkRole } from '@shared/types/character';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
// Radix Select calls these; jsdom has none of them.
Object.assign(window.HTMLElement.prototype, {
  scrollIntoView: () => {}, hasPointerCapture: () => false, releasePointerCapture: () => {}, setPointerCapture: () => {},
});

/** Roll n (1-10): every STAT is n in the Solo table (roll 2 gives 1: 2 is the unrolled value), 11 - n in the Media table. */
const template = (role: CyberpunkRole, value: (n: number) => number) => ({
  name: `${role} STAT template`, role, kind: 'stats' as const,
  rows: Array.from({ length: 10 }, (_, i) => Object.fromEntries(CHARACTER_STATS.map((s) => [s, value(i + 1)]))),
});
/** The skill lists and starting kits. */
const OTHER_KINDS = SYN_ROLE_TEMPLATES.filter((t) => t.kind !== 'stats');
const CORE = { ...SYNTHETIC_CORE, 'role-templates': [template('Solo', (n) => (n === 2 ? 1 : n)), template('Media', (n) => 11 - n), ...OTHER_KINDS] };
const start = (role: CyberpunkRole | undefined, method: CreationMethod): WizardState => wizardReducer(
  { ...initialWizardState, character: { ...initialWizardState.character, name: '[EXAMPLE] Vex', role } },
  { type: 'SET_METHOD', method },
);
const statList = (s: WizardState) => CHARACTER_STATS.map((k) => s.character.stats![k]);
const TEN = [3, 1, 4, 1, 5, 9, 2, 6, 5, 10];

/** The next d10 rolls, through the wizard's own random source. */
function nextRolls(...rolls: number[]) {
  const queue = [...rolls];
  return vi.spyOn(globalThis.crypto, 'getRandomValues').mockImplementation(((a: Uint32Array) => {
    a[0] = (queue.shift() ?? 1) - 1;
    return a;
  }) as never);
}

let state: WizardState;
function Step({ of, from }: { of: React.ComponentType<StepProps>; from: WizardState }) {
  const [s, dispatch] = useReducer(wizardReducer, from);
  state = s;
  return createElement(of, { state: s, dispatch, warnings: checkCompliance(s) });
}

describe('creation method (#484)', () => {
  let container: HTMLElement;
  let root: Root;
  const render = (el: React.ReactElement) => act(async () => { root.render(createElement(TooltipProvider, null, el)); });
  const click = (el: HTMLElement) => act(async () => { el.click(); });
  const buttons = () => [...container.querySelectorAll('button')];
  const roll = () => buttons().find((b) => /^(Roll 1d10|Read the)/.test(b.textContent!.trim()));
  const radio = (value: string) => container.querySelector<HTMLInputElement>(`input[value="${value}"]`)!;
  const marked = () => [...container.querySelectorAll('tbody tr')].flatMap((tr, i) =>
    [...tr.querySelectorAll('td')].flatMap((td, column) => (td.hasAttribute('data-rolled') ? [[i + 1, column]] : [])));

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

  it('starts as the Complete Package; a guided method can be picked with templates in the catalog', async () => {
    await render(createElement(Step, { of: StepBasics, from: initialWizardState }));
    expect(radio('complete-package').checked).toBe(true);
    await click(radio('streetrat'));
    expect(state.character.creation_method).toBe('streetrat');
    expect(radio('streetrat').checked).toBe(true);
  });

  it('without templates the guided methods are disabled with a reason and the Complete Package stays open', async () => {
    // a book imported before #485 has the STAT tables only, before #486 no kits
    for (const rows of [[], [template('Solo', (n) => n)], SYN_ROLE_TEMPLATES.filter((t) => !t.kind.startsWith('kit'))]) {
      setCatalogSnapshot({ ...CORE, 'role-templates': rows });
      await render(createElement(Step, { key: rows.length, of: StepBasics, from: initialWizardState }));
      expect([radio('streetrat').disabled, radio('edgerunner').disabled, radio('complete-package').disabled]).toEqual([true, true, false]);
      expect(container.textContent).toContain('the Complete Package works without them');
    }
  });

  it('a saved character shows no method choice', async () => {
    await render(createElement(Step, { of: StepBasics, from: { ...initialWizardState, editing: true } }));
    expect(container.querySelector('input[name="creation-method"]')).toBeNull();
  });

  it('Streetrat: one roll gives the whole row and is shown; nothing can be edited or rolled again', async () => {
    const random = nextRolls(7);
    await render(createElement(Step, { of: StepStats, from: start('Solo', 'streetrat') }));
    expect(checkCompliance(state).filter((w) => w.field === 'stats')).toMatchObject([{ severity: 'error' }]);
    await click(roll()!);
    expect(random).toHaveBeenCalledTimes(1);
    expect(statList(state)).toEqual(Array(10).fill(7));
    expect(container.textContent).toContain('Rolled 7');
    expect(marked()).toEqual(CHARACTER_STATS.map((_, column) => [7, column]));
    expect(buttons().filter((b) => ['+', '−'].includes(b.textContent!.trim())).map((b) => b.getAttribute('aria-label'))).toEqual(['Lower the rank', 'Raise the rank']); // the Role Ability's (#501)
    expect(roll()).toBeUndefined();
    expect(container.textContent).not.toContain('Points Remaining');
    expect(checkCompliance(state).filter((w) => w.field.startsWith('stat'))).toEqual([]);
  });

  it('Edgerunner: each STAT has its own roll in its own column', async () => {
    const random = nextRolls(...TEN);
    await render(createElement(Step, { of: StepStats, from: start('Solo', 'edgerunner') }));
    await click(roll()!);
    expect(random).toHaveBeenCalledTimes(10);
    expect(statList(state)).toEqual(TEN.map((n) => (n === 2 ? 1 : n)));
    expect(container.textContent).toContain('Rolled 3, 1, 4, 1, 5, 9, 2, 6, 5, 10');
    expect(marked().sort((a, b) => a[1] - b[1])).toEqual(TEN.map((n, column) => [n, column]));
  });

  it('asks for a role first, and says when the role has no template', async () => {
    await render(createElement(Step, { of: StepStats, from: start(undefined, 'streetrat') }));
    expect(container.textContent).toContain('Pick a role in Basics first');
    act(() => { root.unmount(); });
    root = createRoot(container);
    await render(createElement(Step, { of: StepStats, from: start('Tech', 'streetrat') }));
    expect(container.textContent).toContain('no STAT template for Tech');
    expect(roll()).toBeUndefined();
  });

  it('the roll stands: a second roll, a STAT edit or Clear changes nothing; a new role reads its own table', () => {
    const rolled = wizardReducer(start('Solo', 'streetrat'), { type: 'ROLL_STATS', rolls: [7] });
    expect(statList(wizardReducer(rolled, { type: 'ROLL_STATS', rolls: [2] }))).toEqual(Array(10).fill(7));
    expect(wizardReducer(rolled, { type: 'SET_STAT', stat: 'INT', value: 8 })).toBe(rolled);
    expect(wizardReducer(rolled, { type: 'CLEAR_STEP', step: 1 })).toBe(rolled);
    expect(statList(wizardReducer(rolled, { type: 'SET_FIELD', field: 'role', value: 'Media' }))).toEqual(Array(10).fill(4));
  });

  it('another method starts the STATs over, without the rank or STAT locks; each method keeps its one roll', () => {
    const bought = { ...initialWizardState, locks: { INT: true, name: true },
      character: { ...initialWizardState.character, stat_rank: 'minor_hero' as const, stats: { ...initialWizardState.character.stats!, INT: 8 } } };
    const next = wizardReducer(bought, { type: 'SET_METHOD', method: 'edgerunner' });
    expect(statList(next)).toEqual(Array(10).fill(2));
    expect([next.character.stat_rank, next.locks, next.statRolls]).toEqual([undefined, { name: true }, undefined]);
    // switching away and back shows the first roll again: no second chance
    let s = wizardReducer(start('Solo', 'streetrat'), { type: 'ROLL_STATS', rolls: [7] });
    for (const method of ['complete-package', 'edgerunner', 'streetrat'] as const) {
      s = wizardReducer(s, { type: 'SET_METHOD', method });
      expect(statList(s)).toEqual(Array(10).fill(method === 'streetrat' ? 7 : 2));
    }
    expect(statList(wizardReducer(s, { type: 'ROLL_STATS', rolls: [3] }))).toEqual(Array(10).fill(7));
    expect(wizardReducer(next, { type: 'SET_METHOD', method: 'edgerunner' })).toBe(next);
    const saved = { ...bought, editing: true };
    expect(wizardReducer(saved, { type: 'SET_METHOD', method: 'streetrat' })).toBe(saved);
  });

  it('the method is saved and read back; the default is saved as absent', async () => {
    const armed = wizardReducer(start('Solo', 'streetrat'), { type: 'SET_KIT_CHOICE', part: 'weapons', entry: 0, option: 0 });
    const built = buildCharacter(wizardReducer(armed, { type: 'ROLL_STATS', rolls: [7] }));
    expect(built.creation_method).toBe('streetrat');
    expect(validateCharacterData(JSON.parse(JSON.stringify(built)))).toBe(true);
    const saved = buildWizardStateFromCharacter(built);
    expect(buildCharacter(saved).creation_method).toBe('streetrat');
    // a saved character is edited like any other: no roll, no template check
    expect(wizardReducer(saved, { type: 'SET_STAT', stat: 'INT', value: 8 }).character.stats!.INT).toBe(8);
    expect(checkCompliance({ ...saved, character: { ...saved.character, role: 'Tech' } }).filter((w) => w.field === 'stats')).toEqual([]);
    const back = wizardReducer(start('Solo', 'streetrat'), { type: 'SET_METHOD', method: 'complete-package' });
    expect(buildCharacter(back).creation_method).toBeUndefined();
    await render(createElement(Step, { of: StepReview, from: saved }));
    expect(container.textContent).toContain('Method: Streetrat');
  });

  it('the shell hides Randomize and Clear for rolled STATs; Randomize Character rolls once', async () => {
    nextRolls(7, 2);
    await render(createElement(WizardShell, { onComplete: vi.fn(), onCancel: vi.fn() }));
    await click(radio('streetrat'));
    const named = (label: string) => buttons().find((b) => b.textContent!.trim() === label);
    await click(buttons()[1]);
    expect(named('Randomize Stats')).toBeUndefined();
    expect(named('Clear Stats')).toBeUndefined();
    expect(named('Randomize Character')).toBeDefined();
    // no role yet: nothing to roll on, so no hidden roll
    await click(named('Randomize Character')!);
    expect(container.textContent).toContain('Pick a role in Basics first');
    await click(named('Back')!);
    const enter = (el: Element) => act(async () => { el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })); });
    await enter([...container.querySelectorAll('[role="combobox"]')].find((c) => c.textContent!.includes('Select a role'))!);
    await enter([...document.querySelectorAll('[role="option"]')].find((o) => o.textContent!.includes('Solo'))!);
    await click(named('Next')!);
    expect(container.textContent).not.toMatch(/Rolled \d/);
    nextRolls(7);
    await click(named('Randomize Character')!);
    expect(container.textContent).toContain('Rolled 7');
    nextRolls(3);
    await click(named('Randomize Character')!);
    expect(container.textContent).toContain('Rolled 7');
  });

  it('a new template after the roll is read with the same roll', async () => {
    nextRolls(7);
    await render(createElement(Step, { of: StepStats, from: start('Solo', 'streetrat') }));
    await click(roll()!);
    expect(document.activeElement!.textContent).toBe('Rolled 7');
    await act(async () => {
      setCatalogSnapshot({ ...CORE, 'role-templates': [template('Solo', () => 4)] });
      useCatalogStore.setState({ snapshotVersion: 'test-2' } as never);
    });
    expect(checkCompliance(state).some((w) => w.field === 'stats')).toBe(true);
    expect(roll()!.textContent).toContain('Read the template again');
    await click(roll()!);
    expect(statList(state)).toEqual(Array(10).fill(4));
    expect(roll()).toBeUndefined();
  });

  it('editing a saved rolled character shows no point pool and never redistributes the STATs', async () => {
    const saved = buildCharacter(wizardReducer(start('Solo', 'streetrat'), { type: 'ROLL_STATS', rolls: [7] }));
    await render(createElement(WizardShell, { onComplete: vi.fn(), onCancel: vi.fn(), initialCharacter: saved, editMode: true }));
    await click(buttons()[1]);
    expect(container.textContent).toContain('STATs rolled at creation');
    expect(container.textContent).not.toContain('Points Remaining');
    expect(buttons().some((b) => b.textContent!.trim() === 'Randomize Stats')).toBe(false);
    const values = () => [...container.querySelectorAll('.text-neon-cyan.text-lg')].map((e) => e.textContent);
    const before = values();
    await click(buttons().find((b) => b.textContent!.trim() === 'Randomize Character')!);
    expect(before.length).toBeGreaterThan(0);
    expect(values()).toEqual(before);
    // 70 points are over the 62 pool, yet advancement can still raise a STAT
    expect(buttons().filter((b) => b.textContent!.trim() === '+').every((b) => !b.disabled)).toBe(true);
  });
});
