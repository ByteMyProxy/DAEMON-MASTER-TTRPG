// @vitest-environment jsdom
// #482: the rank of character sets the STAT points in the Stats step.
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { createElement, act, useReducer } from 'react';
import { createRoot } from 'react-dom/client';
import type { Root } from 'react-dom/client';
import { StepStats } from './StepStats';
import { WizardShell } from './WizardShell';
import { TooltipProvider } from '@/components/ui/tooltip';
import { initialWizardState, wizardReducer } from './wizardState';
import type { WizardState } from './wizardState';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
// Radix Select calls these; jsdom has none of them.
Object.assign(window.HTMLElement.prototype, {
  scrollIntoView: () => {}, hasPointerCapture: () => false, releasePointerCapture: () => {}, setPointerCapture: () => {},
});
(globalThis as { ResizeObserver?: unknown }).ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} };

function Step({ start }: { start: WizardState }) {
  const [state, dispatch] = useReducer(wizardReducer, start);
  return createElement(StepStats, { state, dispatch, warnings: [] });
}

describe('rank of character (#482)', () => {
  let container: HTMLElement;
  let root: Root;
  const render = (start: WizardState) => act(async () => { root.render(createElement(Step, { start })); });
  const trigger = () => container.querySelector<HTMLElement>('[role="combobox"]');
  const options = () => [...document.querySelectorAll<HTMLElement>('[role="option"]')];
  const enter = (el: HTMLElement) => act(async () => {
    el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
  });

  beforeEach(() => {
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  });
  afterEach(() => {
    act(() => { root.unmount(); });
    document.body.replaceChildren();
  });

  it('starts at the starting rank; picking another changes the points', async () => {
    await render(initialWizardState);
    expect(trigger()!.textContent).toBe('Starting Character (62 points)');
    expect(container.textContent).toContain('42 / 62');
    expect(container.textContent).toContain('The book recommends Starting Character');
    await enter(trigger()!);
    expect(options()).toHaveLength(5);
    await enter(options().find((o) => o.textContent!.includes('Major Hero'))!);
    expect(container.textContent).toContain('60 / 80');
  });

  it('a saved character has no picker and counts against its own rank', async () => {
    await render({ ...initialWizardState, editing: true, character: { ...initialWizardState.character, stat_rank: 'minor_hero' } });
    expect(trigger()).toBeNull();
    expect(container.textContent).toContain('55 / 75');
  });

  it('Randomize and Clear in the wizard keep the picked rank', async () => {
    const button = (text: string) => [...container.querySelectorAll('button')].find((b) => b.textContent!.trim() === text)!;
    const click = (text: string) => act(async () => { button(text).click(); });
    await act(async () => {
      root.render(createElement(TooltipProvider, null, createElement(WizardShell, { onComplete: () => {}, onCancel: () => {} })));
    });
    await click('Next');
    await enter(trigger()!);
    await enter(options().find((o) => o.textContent!.includes('Major Hero'))!);
    await click('Randomize Stats');
    expect(container.textContent).toContain('Points Remaining: 0 / 80');
    await click('Clear Stats');
    expect(container.textContent).toContain('Points Remaining: 60 / 80');
    await click('Randomize Character');
    expect(container.textContent).toContain('Points Remaining: 0 / 80');
  });
});
