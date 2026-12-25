// @vitest-environment jsdom
// #488: the Session Hub shows Luck and Humanity as current / maximum and re-reads them for a new session.
import { it, expect, vi } from 'vitest';

vi.mock('@/lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/api')>();
  return { ...actual, apiClient: { get: vi.fn(), post: vi.fn(), patch: vi.fn(), put: vi.fn(), delete: vi.fn() } };
});
vi.mock('@/components/dashboard/ActiveCampaignHero', () => ({ ActiveCampaignHero: () => null }));
vi.mock('@/components/dashboard/SnapshotManager', () => ({ SnapshotManager: () => null }));

import { createElement, act } from 'react';
import { createRoot } from 'react-dom/client';
import { apiClient } from '@/lib/api';
import { DashboardPage } from './DashboardPage';
import { useCampaignStore } from '@/state/campaignStore';
import { useSessionStore } from '@/state/sessionStore';
import { luckChanged } from '@/lib/luckPool';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

it('Luck and Humanity follow the session', async () => {
  let luck = 1;
  (apiClient as unknown as { get: ReturnType<typeof vi.fn> }).get.mockImplementation(async (url: string) => {
    if (url.startsWith('/api/game/character/')) {
      return { character: { name: '[EXAMPLE] Vee', role: 'Solo', stats: { LUCK: 6, EMP: 5 }, current_luck: luck, humanity: 40 }, source_character_id: null, campaign_character_id: 'c1' };
    }
    if (url.endsWith('/items')) return { items: [] };
    if (url.endsWith('/balance')) return { balance: 10 };
    throw new Error('not needed');
  });
  useCampaignStore.setState({ activeCampaign: { id: 'a' } as never, fetchCampaigns: async () => {}, fetchActiveCampaign: async () => {} } as never);
  useSessionStore.setState({ currentSession: null });
  const host = document.body.appendChild(document.createElement('div'));
  const root = createRoot(host);
  await act(async () => { root.render(createElement(DashboardPage)); });
  expect(host.textContent).toContain('LUCK1 / 6');
  expect(host.textContent).toContain('Humanity40 / 50');
  luck = 6;
  await act(async () => { useSessionStore.setState({ currentSession: { id: 's' } as never }); });
  expect(host.textContent).toContain('LUCK6 / 6');
  luck = 4;
  await act(async () => { luckChanged('a'); }); // #494: a roll spent two
  expect(host.textContent).toContain('LUCK4 / 6');
  await act(async () => { root.unmount(); });
});
