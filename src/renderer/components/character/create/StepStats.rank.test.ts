// @vitest-environment jsdom
// #501: a Role Ability starts at the starting rank; the GM may allow more, never less (Core PDF p.143).
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { StepStats } from './StepStats';
import { initialWizardState, wizardReducer } from './wizardState';
import { checkCompliance } from './compliance';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let root: Root | undefined;
afterEach(() => { act(() => root?.unmount()); document.body.innerHTML = ''; });

function panel(rank: number | undefined, editing: boolean) {
  const dispatch = vi.fn();
  const state = { ...initialWizardState, editing, character: { ...initialWizardState.character, role: 'Solo' as const, role_ability_rank: rank } };
  const box = document.body.appendChild(document.createElement('div'));
  root = createRoot(box);
  act(() => root!.render(createElement(StepStats, { state, dispatch, warnings: [] })));
  const button = (name: string) => box.querySelector<HTMLButtonElement>(`button[aria-label="${name}"]`)!;
  return { box, dispatch, lower: button('Lower the rank'), raise: button('Raise the rank') };
}
const set = (value: number) => ({ type: 'SET_FIELD', field: 'role_ability_rank', value });

describe('StepStats Role Ability rank', () => {
  it.each([false, true])('never goes below the start, and up (editing: %s)', (editing) => {
    const { lower, raise, dispatch, box } = panel(4, editing);
    expect(lower.disabled).toBe(true);
    act(() => raise.click());
    expect(dispatch).toHaveBeenCalledWith(set(5));
    expect(box.textContent!.includes('starts at rank 4')).toBe(!editing);
  });
  it('stops at 10 and can be taken back', () => {
    const { lower, raise, dispatch } = panel(10, false);
    expect(raise.disabled).toBe(true);
    act(() => lower.click());
    expect(dispatch).toHaveBeenCalledWith(set(9));
  });
  it.each([[undefined, 'not set'], [2, '2']])('a saved rank of %s is shown as it is and can only go to the start', (rank, text) => {
    const { box, lower, raise, dispatch } = panel(rank, true);
    expect(box.textContent).toContain(`Combat Awareness−${text}+`);
    expect(lower.disabled).toBe(true);
    act(() => raise.click());
    expect(dispatch).toHaveBeenCalledWith(set(4));
  });
});

it('a bought Role began at 1, so its rank can go down to that (#503)', () => {
  const dispatch = vi.fn();
  const role_ranks = [{ role: 'Tech' as const, gains: Array.from({ length: 4 }, () => ({})) }, { role: 'Solo' as const, gains: [{}, {}] }];
  const state = { ...initialWizardState, editing: true, character: { ...initialWizardState.character, role: 'Solo' as const, role_ability_rank: 2, role_ranks } };
  const box = document.body.appendChild(document.createElement('div'));
  root = createRoot(box);
  act(() => root!.render(createElement(StepStats, { state, dispatch, warnings: [] })));
  for (const name of ['Lower the rank', 'Raise the rank']) act(() => box.querySelector<HTMLButtonElement>(`button[aria-label="${name}"]`)!.click());
  expect(dispatch.mock.calls).toEqual([[set(1)], [set(3)]]);
});

it('with several Roles nothing in the wizard changes the Role, Clear included, so no rank comes for nothing (#503)', () => {
  const role_ranks = [{ role: 'Solo' as const, gains: Array.from({ length: 4 }, () => ({})) }, { role: 'Nomad' as const, gains: [{}] }];
  const start = { ...initialWizardState, editing: true, character: { ...initialWizardState.character, role: 'Nomad' as const, role_ability_rank: 1, role_ranks } };
  for (const first of [{ type: 'CLEAR_STEP', step: 0 }, { type: 'SET_FIELD', field: 'role', value: 'Solo' }] as const) {
    const after = wizardReducer(wizardReducer(start, first), { type: 'SET_FIELD', field: 'role', value: 'Nomad' });
    expect(after.character).toMatchObject({ role: 'Nomad', role_ability_rank: 1 });
  }
});

it('another Role raises a low rank to the start and keeps a higher one', () => {
  const to = (rank: number | undefined) => wizardReducer(
    { ...initialWizardState, editing: true, character: { ...initialWizardState.character, role: 'Solo', role_ability_rank: rank } },
    { type: 'SET_FIELD', field: 'role', value: 'Tech' },
  ).character.role_ability_rank;
  expect([to(2), to(undefined), to(6)]).toEqual([4, 4, 6]);
});

it('a higher start is a note, a lower or missing one blocks', () => {
  const found = (rank: number | undefined) => checkCompliance({ ...initialWizardState, character: { ...initialWizardState.character, role_ability_rank: rank } })
    .filter((w) => w.field === 'role_ability_rank').map((w) => w.severity);
  expect([found(4), found(6), found(3), found(undefined)]).toEqual([[], ['info'], ['error'], ['error']]);
});
