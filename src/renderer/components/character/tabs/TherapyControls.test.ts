// @vitest-environment jsdom
// #556: ordering therapy on the Cyberware tab. Invented [EXAMPLE] rows.
import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { createElement, act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { TherapyControls } from './TherapyControls';
import { setCatalogSnapshot } from '@shared/data/GameDataLoader';
import { SYN_MEDICAL } from '@shared/data/__fixtures__/syntheticCatalog';
import { THERAPY_ERRORS } from '@shared/rules/therapy';

vi.mock('@/components/ui/select', () => ({
  Select: ({ value, onValueChange, children }: { value: string; onValueChange: (v: string) => void; children: unknown }) =>
    createElement('select', { value, onChange: (e: { target: { value: string } }) => onValueChange(e.target.value) }, children as never),
  SelectTrigger: () => null, SelectValue: () => null,
  SelectContent: ({ children }: { children: unknown }) => children,
  SelectItem: ({ value, children }: { value: string; children: unknown }) => createElement('option', { value }, children as never),
}));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

describe('TherapyControls', () => {
  let container: HTMLElement;
  let root: Root;
  const onTherapy = vi.fn(async () => {});
  beforeEach(() => {
    vi.clearAllMocks();
    setCatalogSnapshot({ 'medical-services': SYN_MEDICAL } as never);
    container = document.createElement('div');
    root = createRoot(container);
  });
  afterEach(() => { act(() => { root.unmount(); }); setCatalogSnapshot({}); });
  const show = (more: object = {}) => act(async () => {
    root.render(createElement(TherapyControls, { addictions: ['[EXAMPLE] Fizz', '[EXAMPLE] Glitter'], balance: 2000, current: 30, max: 60, inCampaign: true, disabled: false, onTherapy, ...more }));
  });
  const start = (label: string) => container.querySelector<HTMLButtonElement>(`button[aria-label="Start therapy: ${label}"]`)!;
  const press = (b: HTMLButtonElement) => act(async () => { b.click(); });
  const confirm = () => [...container.querySelectorAll('button')].find((b) => b.textContent === 'Confirm')!;
  const change = (el: HTMLInputElement | HTMLSelectElement, value: string) => act(async () => {
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), 'value')!.set!.call(el, value);
    el.dispatchEvent(new Event(el.tagName === 'SELECT' ? 'change' : 'input', { bubbles: true }));
  });

  it('a clinic: the price is confirmed first, then ordered', async () => {
    await show();
    await press(start('Standard Humanity Loss'));
    expect(onTherapy).not.toHaveBeenCalled();
    expect(container.textContent).toContain('pay 420eb and let a week pass?');
    await press(confirm());
    expect(onTherapy).toHaveBeenCalledWith({ kind: 'standard', by: 'clinic' });
    expect(confirm()).toBeUndefined();
  });

  it('another Medtech needs both numbers; the warning says what a failure costs', async () => {
    await show();
    await change(container.querySelectorAll('select')[0], 'medtech');
    expect(start('Standard Humanity Loss').disabled).toBe(true);
    expect(container.textContent).toContain(THERAPY_ERRORS.MEDTECH);
    const [tech, level] = [...container.querySelectorAll('input')];
    await change(tech, '6');
    await change(level, '0');
    expect(start('Standard Humanity Loss').disabled).toBe(true);
    await change(level, '4');
    await press(start('Standard Humanity Loss'));
    expect(container.textContent).toContain('pay 90eb');
    expect(container.textContent).toContain('the money and the week are lost');
    await change(tech, '');
    expect(confirm().disabled).toBe(true);
    await change(tech, '6');
    await press(confirm());
    expect(onTherapy).toHaveBeenCalledWith({ kind: 'standard', by: 'medtech', tech: 6, skill_level: 4 });
  });

  it('the chosen addiction is treated, also at full Humanity', async () => {
    await show({ current: 60 });
    expect(start('Standard Humanity Loss').disabled).toBe(true);
    await change(container.querySelectorAll('select')[1], '[EXAMPLE] Glitter');
    await press(start('Addiction'));
    await press(confirm());
    expect(onTherapy).toHaveBeenCalledWith({ kind: 'addiction', by: 'clinic', addiction: '[EXAMPLE] Glitter' });
  });

  it('nothing to treat, no money, no catalog', async () => {
    await show({ addictions: [], balance: 100 });
    expect([start('Addiction').disabled, start('Standard Humanity Loss').disabled]).toEqual([true, true]);
    act(() => setCatalogSnapshot({}));
    await show({ inCampaign: false });
    expect(container.querySelectorAll('button[aria-label^="Start therapy"]')).toHaveLength(0);
  });
});
