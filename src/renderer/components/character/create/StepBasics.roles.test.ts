// @vitest-environment jsdom
// #479: the role picker shows each role's concept line and page; the closed trigger shows only the role name.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { createElement, act } from 'react';
import { createRoot } from 'react-dom/client';
import type { Root } from 'react-dom/client';
import { WizardShell } from './WizardShell';
import { setCatalogSnapshot } from '@shared/data/GameDataLoader';
import { CYBERPUNK_ROLES } from '@shared/types/character';
import { ROLE_CONCEPTS } from '@shared/data/roleConcepts';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
// Radix Select calls these; jsdom has none of them.
Object.assign(window.HTMLElement.prototype, {
  scrollIntoView: () => {}, hasPointerCapture: () => false, releasePointerCapture: () => {}, setPointerCapture: () => {},
});
(globalThis as { ResizeObserver?: unknown }).ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} };

describe('role picker (#479)', () => {
  let container: HTMLElement;
  let root: Root;
  const trigger = () => container.querySelector<HTMLElement>('[role="combobox"]')!;
  const options = () => [...document.querySelectorAll<HTMLElement>('[role="option"]')];
  const key = async (el: HTMLElement, k: string) => {
    await act(async () => { el.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true })); });
  };

  beforeEach(async () => {
    setCatalogSnapshot({});
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    await act(async () => { root.render(createElement(WizardShell, { onComplete: vi.fn(), onCancel: vi.fn() })); });
  });
  afterEach(() => {
    act(() => { root.unmount(); });
    document.body.replaceChildren();
  });

  it('lists the ten roles, each named by its role and described by its concept and page', async () => {
    await key(trigger(), 'Enter');
    expect(options()).toHaveLength(10);
    const text = (id: string | null) => document.getElementById(id!)?.textContent;
    expect(options().map((o) => text(o.getAttribute('aria-labelledby')))).toEqual([...CYBERPUNK_ROLES]);
    expect(options().map((o) => text(o.getAttribute('aria-describedby'))))
      .toEqual(CYBERPUNK_ROLES.map((r) => `${ROLE_CONCEPTS[r].concept} (Core PDF p.${ROLE_CONCEPTS[r].page})`));
  });

  it('shows only the role name in the closed trigger after a pick', async () => {
    await key(trigger(), 'Enter');
    await key(options().find((o) => o.textContent!.includes('Medtech'))!, 'Enter');
    expect(options()).toHaveLength(0);
    expect(trigger().textContent).toBe('Medtech');
  });
});
