// @vitest-environment jsdom
// #496: a stored bare specialty skill is named on the sheet before it can be raised with IP.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { createElement, act } from 'react';
import { createRoot } from 'react-dom/client';
import type { Root } from 'react-dom/client';
import { SkillsTab } from './SkillsTab';
import { apiClient } from '@/lib/api';
import { useCampaignStore } from '@/state/campaignStore';
import { setCatalogSnapshot } from '@shared/data/GameDataLoader';
import type { CyberpunkCharacter } from '@shared/types/character';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
vi.mock('@/lib/api', () => ({ apiClient: { get: vi.fn(async () => ({})), post: vi.fn(async () => undefined) }, ApiError: class extends Error {} }));

const CHARACTER = { ip: 500, skills: [{ name: 'Science', level: 3, stat: 'INT' }] } as unknown as CyberpunkCharacter;

describe('naming a skill on the sheet (#496)', () => {
  let root: Root;
  const field = () => document.querySelector<HTMLInputElement>('input[aria-label="Science: Which field?"]');
  const nameButton = () => [...document.querySelectorAll('button')].find((b) => b.textContent === 'Name');

  beforeEach(async () => {
    vi.clearAllMocks();
    setCatalogSnapshot({ skills: [{ name: 'Science', stat: 'INT', category: 'education', description: '[EXAMPLE]' }] });
    useCampaignStore.setState({ activeCampaign: { id: 'c1' } } as never);
    const container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    await act(async () => { root.render(createElement(SkillsTab, { character: CHARACTER })); });
  });
  afterEach(() => {
    act(() => { root.unmount(); });
    useCampaignStore.setState({ activeCampaign: null } as never);
    setCatalogSnapshot({});
    document.body.replaceChildren();
  });

  it('the upgrade is off, the name goes to the server', async () => {
    expect(document.querySelector<HTMLButtonElement>('button[title="name this skill first"]')!.disabled).toBe(true);
    expect(nameButton()!.disabled).toBe(true);
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(field()!, 'Biology');
      field()!.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await act(async () => { nameButton()!.click(); });
    expect(apiClient.post).toHaveBeenCalledExactlyOnceWith('/api/campaigns/c1/ip/name-skill', { skill_name: 'Science', specialisation: 'Biology' });
  });
});
