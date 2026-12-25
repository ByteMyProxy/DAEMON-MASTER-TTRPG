// @vitest-environment jsdom
// #317: cyberware that comes or goes on the sheet changes what Combat shows, so the page reads the combat status again.
import { it, expect, beforeEach, afterEach, vi } from 'vitest';

vi.mock('@/lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/api')>();
  return { ...actual, apiClient: { get: vi.fn(), post: vi.fn(), patch: vi.fn(), put: vi.fn(), delete: vi.fn() } };
});
vi.mock('@/components/character/CharacterSheet', async () => {
  const { createElement: el } = await import('react');
  return { CharacterSheet: ({ onCharacterChanged }: { onCharacterChanged: () => void }) => el('button', { id: 'changed', onClick: onCharacterChanged }) };
});

import { createElement, act } from 'react';
import { createRoot } from 'react-dom/client';
import type { Root } from 'react-dom/client';
import { apiClient } from '@/lib/api';
import { WindowContext } from '@/components/layout/WindowFrame';
import { useCampaignStore } from '@/state/campaignStore';
import { useOnboardingStore } from '@/state/onboardingStore';
import { CharacterPage } from './CharacterPage';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const B = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const get = apiClient.get as unknown as ReturnType<typeof vi.fn>;
let root: Root;

beforeEach(() => {
  get.mockReset().mockImplementation(async (url: string) => {
    if (url.startsWith('/api/game/character/')) return { character: { name: '[EXAMPLE]', role: 'Solo', stats: {}, skills: [] }, campaign_character_id: 'c', source_character_id: null };
    if (url === '/api/campaigns') return [{ id: A, name: 'A' }, { id: B, name: 'B' }];
    if (url.startsWith('/api/inventory/')) return { items: [], balance: 0 };
    if (/characters/.test(url)) return [];
    return {};
  });
  useCampaignStore.setState({ activeCampaign: { id: A, name: 'A' } as never, campaigns: [{ id: A, name: 'A' }, { id: B, name: 'B' }] as never });
  useOnboardingStore.setState({ signal: { core_rulebook: 'loaded' }, settled: true } as never);
  root = createRoot(document.body.appendChild(document.createElement('div')));
});
afterEach(async () => {
  await act(async () => { root.unmount(); });
  document.body.replaceChildren();
});

it.each([['the active campaign', A, 1], ['another campaign', B, 0]])('a change on the sheet of %s', async (_label, campaignId, reads) => {
  const value = { windowId: 'w', pushHistory: () => {}, navigateHistory: () => {} };
  await act(async () => { root.render(createElement(WindowContext.Provider, { value: value as never }, createElement(CharacterPage, { campaignId }))); });
  get.mockClear();
  await act(async () => { document.querySelector<HTMLButtonElement>('#changed')!.click(); });
  const urls = get.mock.calls.map(([url]) => url as string);
  expect(urls).toContain(`/api/game/character/${campaignId}`);
  expect(urls.filter((u) => u.startsWith('/api/game/combat-status/'))).toHaveLength(reads);
});
