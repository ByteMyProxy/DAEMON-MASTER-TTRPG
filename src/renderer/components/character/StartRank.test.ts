// @vitest-environment jsdom
// #501: a missing Role Ability rank on the sheet. Invented data; the network is a stub.
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

vi.mock('@/lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/api')>();
  return { ...actual, apiClient: { get: vi.fn(), post: vi.fn(), patch: vi.fn(), put: vi.fn(), delete: vi.fn() } };
});

import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { ApiError, apiClient } from '@/lib/api';
import { OverviewTab } from './tabs/OverviewTab';
import { setCatalogSnapshot } from '@shared/data/GameDataLoader';
import type { CyberpunkCharacter } from '@shared/types/character';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const ID = '11111111-1111-4111-8111-111111111111';
const post = vi.mocked(apiClient.post);
let box: HTMLElement;
let root: Root;
const saved = vi.fn();
const show = async (rank: number | undefined) => {
  const character = { name: '[EXAMPLE] V', role: 'Solo', stats: {}, skills: [], ip: 5000, role_ability_rank: rank } as unknown as CyberpunkCharacter;
  await act(async () => { root.render(createElement(OverviewTab, { character, characterId: ID, campaignId: ID, onSaved: saved })); });
};
const setButton = () => [...box.querySelectorAll('button')].find((b) => b.textContent === 'Set rank');

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(apiClient.get).mockResolvedValue({ items: [] });
  setCatalogSnapshot({});
  box = document.body.appendChild(document.createElement('div'));
  root = createRoot(box);
});
afterEach(() => { act(() => root.unmount()); box.remove(); });

it('a missing rank is "Not set", has no price, and is set once', async () => {
  await show(undefined);
  expect(box.textContent).toContain('Not set');
  expect(box.textContent).not.toContain('60 IP');
  expect(box.querySelector('button[title^="Upgrade"]')).toBeNull();
  const select = box.querySelector<HTMLSelectElement>('select[aria-label="Starting rank"]')!;
  expect([...select.options].map((o) => o.value)).toEqual(['4', '5', '6', '7', '8', '9', '10']);
  act(() => { select.value = '5'; select.dispatchEvent(new Event('change', { bubbles: true })); });
  post.mockResolvedValue({});
  await act(async () => { setButton()!.click(); });
  expect(post).toHaveBeenCalledWith(`/api/characters/${ID}/role-rank`, { rank: 5 });
  expect(saved).toHaveBeenCalledTimes(1);
});

it('a rank below the start can be raised to it, a usable one shows nothing of this', async () => {
  await show(2);
  expect(box.textContent).toContain('Nobody starts below rank 4');
  post.mockRejectedValue(new ApiError(409, '[EXAMPLE] refused'));
  await act(async () => { setButton()!.click(); });
  expect(box.querySelector('[role="alert"]')!.textContent).toBe('[EXAMPLE] refused');
  await show(4);
  expect(setButton()).toBeUndefined();
  expect(box.querySelector('button[title="Upgrade to rank 5"]')).not.toBeNull();
});
