// @vitest-environment jsdom
// #652: a role ability picked in the Dice Tray rolls on the server (wound term). Invented [EXAMPLE] data.
import { describe, it, expect, vi, afterEach } from 'vitest';

vi.mock('@/lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/api')>();
  return { ...actual, apiClient: { get: vi.fn(), post: vi.fn(), patch: vi.fn(), put: vi.fn(), delete: vi.fn() } };
});

import { createElement, act } from 'react';
import { createRoot } from 'react-dom/client';
import { apiClient } from '@/lib/api';
import { DiceTrayPanel } from './DiceTrayPanel';
import { useCampaignStore } from '@/state/campaignStore';
import { ROLE_ABILITIES } from '@shared/types/character';
import { useDiceStore } from '@/state/diceStore';
import { setCatalogSnapshot } from '@shared/data/GameDataLoader';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const api = apiClient as unknown as { get: ReturnType<typeof vi.fn>; post: ReturnType<typeof vi.fn> };
const CAMPAIGN = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';

afterEach(() => { document.body.replaceChildren(); });

describe('Dice Tray role ability (#652)', () => {
  it('posts role_ability with the rank and records the server block', async () => {
    useCampaignStore.setState({ activeCampaign: { id: CAMPAIGN } as never });
    api.get.mockImplementation(async (url: string) => (url === `/api/game/character/${CAMPAIGN}`
      ? { character: { role: 'Media', role_ability_rank: 4, stats: {}, skills: [] }, campaign_character_id: 'c-1' }
      : { items: [] }));
    api.post.mockResolvedValue({
      d10Roll: 5, total: 5, critical: false, fumble: false, stat: 0, skill: 4, modifier: -4,
      applied_modifiers: [{ source: 'wound', label: 'Mortally Wounded', value: -4 }],
    });
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);
    await act(async () => { root.render(createElement(DiceTrayPanel)); });
    act(() => { container.querySelector<HTMLInputElement>('input[type="checkbox"]')!.click(); });
    const select = [...container.querySelectorAll('select')].find((s) => s.textContent!.includes('Credibility'))!;
    act(() => {
      select.value = [...select.options].find((o) => o.textContent!.includes('Credibility'))!.value;
      select.dispatchEvent(new Event('change', { bubbles: true }));
    });
    await act(async () => {
      [...container.querySelectorAll('button')].filter((b) => /roll/i.test(b.textContent!)).at(-1)!.click();
    });
    expect(api.post).toHaveBeenCalledWith('/api/game/roll', { role_ability: true, role: 'Media', skill: 4, campaign_id: CAMPAIGN });
    expect(useDiceStore.getState().sessionHistory.at(-1)).toMatchObject({ total: 5, stat: 0, skill: 4, modifier: -4 });
    act(() => { root.unmount(); });
  });

  it('offers the ability of every Role that is rolled, with its own rank (#503)', async () => {
    useCampaignStore.setState({ activeCampaign: { id: CAMPAIGN } as never });
    const gains = (n: number) => Array.from({ length: n }, () => ({}));
    api.get.mockImplementation(async (url: string) => (url === `/api/game/character/${CAMPAIGN}`
      ? { character: { role: 'Netrunner', role_ability_rank: 1, role_ranks: [{ role: 'Media', gains: gains(6) }, { role: 'Solo', gains: gains(4) }, { role: 'Netrunner', gains: gains(1) }], stats: {}, skills: [] }, campaign_character_id: 'c-1' }
      : { items: [] }));
    const container = document.body.appendChild(document.createElement('div'));
    const root = createRoot(container);
    await act(async () => { root.render(createElement(DiceTrayPanel)); });
    act(() => { container.querySelector<HTMLInputElement>('input[type="checkbox"]')!.click(); });
    const offered = [...container.querySelectorAll('option')].map((o) => o.textContent!);
    expect(offered.some((t) => /Interface.*1/.test(t))).toBe(true);
    expect(offered.some((t) => /Credibility.*6/.test(t))).toBe(true);
    expect(offered.some((t) => t.includes('Combat Awareness'))).toBe(false);
    act(() => { root.unmount(); });
  });

  it.each(['Solo', 'Tech', 'Medtech', 'Exec', 'Lawman', 'Fixer', 'Nomad'] as const)('offers no rank + 1d10 for a %s (#501)', async (role) => {
    useCampaignStore.setState({ activeCampaign: { id: CAMPAIGN } as never });
    api.get.mockImplementation(async (url: string) => (url === `/api/game/character/${CAMPAIGN}`
      ? { character: { role, role_ability_rank: 4, stats: {}, skills: [{ name: 'Brawling', level: 2, stat: 'DEX' }] }, campaign_character_id: 'c-1' }
      : { items: [] }));
    const container = document.body.appendChild(document.createElement('div'));
    const root = createRoot(container);
    await act(async () => { root.render(createElement(DiceTrayPanel)); });
    act(() => { container.querySelector<HTMLInputElement>('input[type="checkbox"]')!.click(); });
    const offered = [...container.querySelectorAll('option')].map((o) => o.textContent!);
    expect(offered.some((o) => o.includes('Brawling'))).toBe(true);
    expect(offered.some((o) => o.includes(ROLE_ABILITIES[role].name))).toBe(false);
    act(() => { root.unmount(); });
  });

  it('#550: a Skill known only from a chip is offered, rolled at level 0, and the chip is named before the roll', async () => {
    useCampaignStore.setState({ activeCampaign: { id: CAMPAIGN } as never });
    setCatalogSnapshot({ skills: [{ name: 'Science', stat: 'INT', category: 'education', description: '[EXAMPLE]' }] } as never);
    api.get.mockImplementation(async (url: string) => (url === `/api/game/character/${CAMPAIGN}`
      ? { character: { role: 'Solo', role_ability_rank: 4, stats: { INT: 6 }, skills: [] }, campaign_character_id: 'c-1', skill_chips: [{ skill: 'Science (Tides)', level: 4 }] }
      : { items: [] }));
    api.post.mockReset().mockResolvedValue({ d10Roll: 5, total: 15, critical: false, fumble: false, stat: 6, skill: 0, modifier: 4, applied_modifiers: [] });
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);
    await act(async () => { root.render(createElement(DiceTrayPanel)); });
    act(() => { container.querySelector<HTMLInputElement>('input[type="checkbox"]')!.click(); });
    const select = [...container.querySelectorAll('select')].find((s) => s.textContent!.includes('Science (Tides)'))!;
    act(() => { select.value = 'Science (Tides)'; select.dispatchEvent(new Event('change', { bubbles: true })); });
    expect(container.textContent).toContain('Skill Chip');
    await act(async () => { [...container.querySelectorAll('button')].filter((b) => /roll/i.test(b.textContent!)).at(-1)!.click(); });
    expect(api.post).toHaveBeenCalledWith('/api/game/roll', { stat_name: 'INT', skill: 0, campaign_id: CAMPAIGN, skill_name: 'Science (Tides)' });
    act(() => { root.unmount(); });
    setCatalogSnapshot({});
  });
});
