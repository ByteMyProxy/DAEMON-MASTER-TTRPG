// @vitest-environment jsdom
// #566: a program Destroyed in a dive left the deck and the inventory, so an open Cyberdeck tab reads both again: a toggle
// on old data would install it again. Invented [EXAMPLE] data; network calls are stubs.
import { it, expect, vi } from 'vitest';

vi.mock('@/lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/api')>();
  return { ...actual, apiClient: { get: vi.fn(), post: vi.fn(), patch: vi.fn(), put: vi.fn(), delete: vi.fn() } };
});

import { createElement, act } from 'react';
import { createRoot } from 'react-dom/client';
import { apiClient } from '@/lib/api';
import { CyberDeckTab } from './CyberDeckTab';
import { useNetrunningStore } from '@/state/netrunningStore';
import type { CyberpunkCharacter } from '@shared/types/character';
import type { NetrunState } from '@shared/types/netrun';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

it('a Destroyed program makes the tab read the loadout and the inventory again', async () => {
  const get = vi.mocked(apiClient.get);
  get.mockResolvedValue({ items: [], balance: 0, loadout: [] });
  const dive = (status: string) => useNetrunningStore.setState({ state: { active: true, programs: [{ id: 'p1', name: '[EXAMPLE] Wall', type: 'defender', active: true, status }] } as unknown as NetrunState });
  dive('rezzed');
  const container = document.createElement('div');
  const root = createRoot(container);
  await act(async () => { root.render(createElement(CyberDeckTab, { character: { gear: [] } as unknown as CyberpunkCharacter, campaignId: 'c', characterId: 'x' })); });
  const urls = () => new Set(get.mock.calls.map(([url]) => url));
  const first = urls();
  expect(first.size).toBeGreaterThanOrEqual(2);
  get.mockClear();
  await act(async () => { dive('destroyed'); });
  expect(urls()).toEqual(first);
  act(() => root.unmount());
});
