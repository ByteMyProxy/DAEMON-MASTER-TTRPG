// @vitest-environment jsdom
// #557: ordering Bodysculpting on the Cyberware tab. Invented [EXAMPLE] rows.
import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { createElement, act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { BodysculptControls } from './BodysculptControls';
import { sculptResultLine } from './humanityView';
import { setCatalogSnapshot } from '@shared/data/GameDataLoader';
import { SYN_MEDICAL } from '@shared/data/__fixtures__/syntheticCatalog';
import { SCULPT_ERRORS } from '@shared/rules/bodysculpt';

vi.mock('@/components/ui/select', () => ({
  Select: ({ value, onValueChange, children }: { value: string; onValueChange: (v: string) => void; children: unknown }) =>
    createElement('select', { value, onChange: (e: { target: { value: string } }) => onValueChange(e.target.value) }, children as never),
  SelectTrigger: () => null, SelectValue: () => null,
  SelectContent: ({ children }: { children: unknown }) => children,
  SelectItem: ({ value, children }: { value: string; children: unknown }) => createElement('option', { value }, children as never),
}));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

describe('BodysculptControls', () => {
  let container: HTMLElement;
  let root: Root;
  const onSculpt = vi.fn(async () => true);
  beforeEach(() => {
    vi.clearAllMocks();
    setCatalogSnapshot({ 'medical-services': SYN_MEDICAL } as never);
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  });
  afterEach(() => { act(() => { root.unmount(); }); container.remove(); setCatalogSnapshot({}); });
  const show = (more: object = {}) => act(async () => {
    root.render(createElement(BodysculptControls, { balance: 2000, inCampaign: true, disabled: false, onSculpt, ...more }));
  });
  const button = (text: string) => [...container.querySelectorAll('button')].find((b) => b.textContent === text)!;
  const press = (text: string) => act(async () => { button(text).click(); });
  const input = (label: string) => container.querySelector<HTMLInputElement>(`input[aria-label="${label}"]`)!;
  const change = (el: HTMLInputElement | HTMLSelectElement, value: string) => act(async () => {
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), 'value')!.set!.call(el, value);
    el.dispatchEvent(new Event(el.tagName === 'SELECT' ? 'change' : 'input', { bubbles: true }));
  });
  const LOOK = 'What the Bodysculpting changes';

  it('a bought one: the change is asked, the price confirmed, then ordered; the text is gone after it went through', async () => {
    await show();
    expect(button('Start').disabled).toBe(true);
    expect(container.textContent).toContain(SCULPT_ERRORS.CHANGE);
    await change(input(LOOK), 'fox ears');
    await press('Start');
    expect(onSculpt).not.toHaveBeenCalled();
    expect(container.textContent).toContain('pay 440eb and let the hours pass?');
    onSculpt.mockResolvedValueOnce(false);
    await press('Confirm');
    expect(input(LOOK).value).toBe('fox ears'); // refused: nothing to type again
    await press('Start');
    await press('Confirm');
    expect(onSculpt).toHaveBeenLastCalledWith({ type: 'standard', by: 'bought', change: 'fox ears' });
    expect(input(LOOK).value).toBe('');
  });
  it('an exotic one by a Medtech: Humanity Loss unless therapeutic, both numbers needed', async () => {
    await show();
    await change(input(LOOK), 'gills');
    const [kind, who] = [...container.querySelectorAll('select')];
    await change(kind, 'exotic');
    expect(container.textContent).toContain('Humanity Loss 3d6');
    await change(who, 'medtech');
    expect([button('Start').disabled, container.textContent!.includes(SCULPT_ERRORS.MEDTECH)]).toEqual([true, true]);
    await change(input("Surgeon's TECH"), '7');
    await change(input("Surgeon's Surgery level"), '4');
    await act(async () => { container.querySelector<HTMLButtonElement>('[role="checkbox"]')!.click(); });
    expect(container.textContent).toContain('no Humanity Loss');
    await press('Start');
    expect(container.textContent).toContain('the materials are lost');
    await press('Confirm');
    expect(onSculpt).toHaveBeenCalledWith({ type: 'exotic', by: 'medtech', tech: 7, skill_level: 4, therapeutic: true, change: 'gills' });
  });
  it('an open question that the GM takes over is not "working", and can be closed', async () => {
    await show();
    await change(input(LOOK), 'x');
    await press('Start');
    await show({ disabled: true });
    expect([button('Confirm').disabled, button('Cancel').disabled]).toEqual([true, false]);
    await press('Cancel');
    expect(button('Confirm')).toBeUndefined();
  });
  it('without the money, or without the book, nothing can be ordered', async () => {
    await show({ balance: 100 });
    await change(input(LOOK), 'x');
    expect([button('Start').disabled, container.textContent!.includes(SCULPT_ERRORS.FUNDS)]).toEqual([true, true]);
    setCatalogSnapshot({});
    await show({ balance: 5000 });
    expect(container.textContent).toBe('');
  });
  it('the result in one line', () => {
    const base = { type: 'exotic', by: 'medtech', price: 440, balance: 0, change: 'gills', hours: 4, check: { total: 19, dv: 14 }, success: true } as never as Parameters<typeof sculptResultLine>[0];
    expect(sculptResultLine({ ...base, humanity: { dice: [2, 3, 4], rolled: 9, before: 30, after: 21, gm_controlled: false } }))
      .toBe('Exotic Bodysculpting (440eb): the Medtech rolled 19 against DV14. done: gills. Humanity Loss 2 + 3 + 4 = 9. Humanity 30 -> 21. 4 hours passed.');
    expect(sculptResultLine({ ...base, success: false, hours: 0 })).toContain('It failed: the materials are lost and nothing changed.');
  });
});
