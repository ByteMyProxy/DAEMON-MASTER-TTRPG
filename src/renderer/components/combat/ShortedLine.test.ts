// @vitest-environment jsdom
// #555: the Combat window names what is out, and the rows are read again when an outage ends by itself. Invented data.
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createElement, act } from 'react';
import { createRoot, type Root } from 'react-dom/client';

vi.mock('@/lib/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/api')>()), apiClient: { get: vi.fn(), post: vi.fn(), patch: vi.fn(), delete: vi.fn() },
}));
import { apiClient } from '@/lib/api';
import { useCampaignStore } from '@/state/campaignStore';
import { useCombatStore } from '@/state/combatStore';
import { useInventoryStore } from '@/state/inventoryStore';
import type { ShortedView } from '@shared/types/combat';
import { ShortedLine, shortedText } from './ShortedLine';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const CAMPAIGN = '11111111-1111-4111-8111-111111111111';
const fetchInventory = vi.fn(async () => {});
const answer = (shorted: ShortedView[]) => vi.mocked(apiClient.get).mockResolvedValueOnce({ inventory_character_id: 'c', shorted });
const read = () => act(async () => { await useCombatStore.getState().fetchStatus(CAMPAIGN); });
let root: Root;
let container: HTMLElement;
beforeEach(() => {
  vi.clearAllMocks();
  useCampaignStore.setState({ activeCampaign: { id: CAMPAIGN } } as never);
  useCombatStore.setState({ status: null, statusFor: null });
  useInventoryStore.setState({ characterId: 'c', fetchInventory } as never);
  container = document.createElement('div');
  root = createRoot(container);
  act(() => { root.render(createElement(ShortedLine, { campaignId: CAMPAIGN })); });
});
afterEach(() => { act(() => { root.unmount(); }); });

it('names each piece, with its last Round when Rounds count', () => {
  expect(shortedText([{ id: 'a', name: '[EXAMPLE] Arm', last_round: 23 }, { id: 'b', name: '[EXAMPLE] Eye' }]))
    .toBe('Shorted out: [EXAMPLE] Arm (until the end of Round 23), [EXAMPLE] Eye');
});
it('shows the line while something is out, and reads the inventory again only when that changed', async () => {
  const arm = { id: 'a', name: '[EXAMPLE] Arm', last_round: 23 };
  answer([arm]);
  await read();
  expect(container.textContent).toContain('[EXAMPLE] Arm');
  answer([arm]);
  await read();
  expect(fetchInventory).not.toHaveBeenCalled();
  answer([]);
  await read();
  expect(container.textContent).toBe('');
  expect(fetchInventory).toHaveBeenCalledExactlyOnceWith('c');
});
