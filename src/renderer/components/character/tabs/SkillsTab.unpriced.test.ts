// @vitest-environment jsdom
// #629: a held skill the catalog does not list has no I.P. price: the sheet says so instead of showing the single rate.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { createElement, act } from 'react';
import { createRoot } from 'react-dom/client';
import type { Root } from 'react-dom/client';
import { SkillsTab } from './SkillsTab';
import { useCatalogStore } from '@/state/catalogStore';
import { useWindowManagerStore } from '@/state/windowManagerStore';
import { setCatalogSnapshot } from '@shared/data/GameDataLoader';
import { SKILL_PRICE_UNKNOWN } from '@shared/rules/improvement';
import type { CyberpunkCharacter } from '@shared/types/character';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
vi.mock('@/lib/api', () => ({ apiClient: { get: vi.fn(async () => ({})), post: vi.fn(async () => undefined) }, ApiError: class extends Error {} }));

const CHARACTER = { ip: 500, skills: [{ name: '[EXAMPLE] Homebrew', level: 3, stat: 'INT' }] } as unknown as CyberpunkCharacter;
const row = (name: string) => ({ name, stat: 'INT', category: 'education', description: '[EXAMPLE]' });

describe('a skill without a price on the sheet (#629)', () => {
  let root: Root;
  const show = async (skills: unknown[], character = CHARACTER) => {
    setCatalogSnapshot({ skills });
    const container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    await act(async () => { root.render(createElement(SkillsTab, { character, campaignId: 'c1' })); });
  };
  const notice = () => document.querySelector('[role="status"]');
  const text = () => document.body.textContent ?? '';

  beforeEach(() => { vi.clearAllMocks(); });
  afterEach(() => {
    act(() => { root.unmount(); });
    setCatalogSnapshot({});
    vi.restoreAllMocks();
    document.body.replaceChildren();
  });

  it('shows ? and a notice that opens the Sourcebooks window; the upgrade is off', async () => {
    const openWindow = vi.spyOn(useWindowManagerStore.getState(), 'openWindow').mockImplementation(() => undefined as never);
    await show([row('[EXAMPLE] Other')]);
    expect(notice()!.textContent).toContain('1 skill is not in the loaded catalog');
    const button = document.querySelector<HTMLButtonElement>(`button[title="${SKILL_PRICE_UNKNOWN}"]`)!;
    expect(button.disabled).toBe(true);
    expect(button.previousElementSibling!.textContent).toBe('?');
    expect(text()).not.toContain('MAX');
    expect(text()).not.toContain('80 IP');
    await act(async () => { notice()!.querySelector('button')!.click(); });
    expect(openWindow).toHaveBeenCalledExactlyOnceWith('sourcebooks');
  });

  it('a specialty without its name and without a catalog row asks for the name, and is not at its maximum', async () => {
    const bare = (level: number) => ({ ip: 500, skills: [{ name: 'Science', level, stat: 'INT' }] }) as unknown as CyberpunkCharacter;
    await show([row('[EXAMPLE] Other')], bare(3));
    const button = document.querySelector<HTMLButtonElement>('button[title="name this skill first"]')!;
    expect(button.disabled).toBe(true);
    expect(button.previousElementSibling!.textContent).toBe('—');
    expect(text()).not.toContain('MAX');
    expect(notice()).toBeNull();
    await act(async () => { root.render(createElement(SkillsTab, { character: bare(10), campaignId: 'c1' })); });
    expect(text()).toContain('MAX');
  });

  it('once the catalog has the skill there is a price and the notice goes', async () => {
    await show([row('[EXAMPLE] Other')]);
    expect(notice()).not.toBeNull();
    setCatalogSnapshot({ skills: [row('[EXAMPLE] Homebrew')] });
    await act(async () => { useCatalogStore.setState((s) => ({ snapshotVersion: `${s.snapshotVersion}+` })); });
    expect(notice()).toBeNull();
    expect(text()).toContain('80 IP');
    expect(document.querySelector<HTMLButtonElement>('button[title="Upgrade to 4"]')!.disabled).toBe(false);
  });
});
