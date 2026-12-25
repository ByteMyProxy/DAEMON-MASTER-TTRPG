// Epic #478 audit (run-1): every NETRUN_ACTION fence of a GM message acts on the message's own campaign. A campaign
// switch (the real campaignStore.activateCampaign) while fence 1's request is in flight stops the batch: no request
// reaches the newly active campaign and none of the remaining fences runs. Ids are invented.
import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('@/lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/api')>();
  return { ...actual, apiClient: { get: vi.fn(), post: vi.fn(), patch: vi.fn(), put: vi.fn(), delete: vi.fn() } };
});

import { apiClient } from '@/lib/api';
import { dispatchCommittedMessage } from './chatDispatch';
import type { ChatDispatchDeps } from './chatDispatch';
import { dispatchNetrunAction, useNetrunningStore } from '@/state/netrunningStore';
import { useCampaignStore } from '@/state/campaignStore';
import type { Campaign } from '@shared/types/campaign';
import type { ChatMessage } from '@shared/types/chat';
import type { NetrunState } from '@shared/types/netrun';

const A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const B = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const api = apiClient as unknown as { get: ReturnType<typeof vi.fn>; post: ReturnType<typeof vi.fn> };
const dive = { active: true, brain_damage: 0, floors: [], current_floor: 0, encounter_log: [] } as unknown as NetrunState;
const fence = (o: unknown) => `<!--NETRUN_ACTION\n${JSON.stringify(o)}\nNETRUN_ACTION-->`;
const content = `[EXAMPLE] GM ${fence({ action: 'end_turn', payload: {} })} ${fence({ action: 'ice_combat', payload: { action: 'zap' } })}`;

async function run(switchTo: string | null): Promise<string[]> {
  useCampaignStore.setState({ activeCampaign: { id: A } as Campaign });
  useNetrunningStore.setState({ state: dive });
  const urls: string[] = [];
  api.get.mockImplementation(async (url: string) => {
    urls.push(`GET ${url}`);
    if (url === '/api/campaigns/active/current') return { id: switchTo ?? A };
    return { state: dive };
  });
  let switched = false;
  api.post.mockImplementation(async (url: string) => {
    urls.push(`POST ${url}`);
    if (switchTo && !switched && url.startsWith('/api/netrunning/turn/end/')) {
      switched = true;
      await useCampaignStore.getState().activateCampaign(switchTo); // the player switches campaign mid-batch
    }
    return { netrun_state: dive, result: {} };
  });
  const message: ChatMessage = {
    id: `m-${switchTo ?? 'none'}`, campaign_id: A, session_id: 's', role: 'assistant', content, created_at: '2026-01-01T00:00:00Z',
  };
  const deps: ChatDispatchDeps = {
    dispatched: new Set(),
    activeCampaignId: A,
    currentCampaignId: () => useCampaignStore.getState().activeCampaign?.id ?? null,
    mechanics: () => {},
    runCombat: async () => [],
    grantItems: async () => [],
    onCombatOutcomes: () => {},
    netrunAction: dispatchNetrunAction,
    post: async () => ({}),
    createNpc: () => {},
    other: () => {},
  };
  await dispatchCommittedMessage(message, deps);
  return urls;
}

describe('NETRUN_ACTION batch campaign binding (epic #478 audit)', () => {
  beforeEach(() => { api.get.mockReset(); api.post.mockReset(); });

  it('without a switch both fences act on the message campaign', async () => {
    const urls = await run(null);
    expect(urls).toContain(`POST /api/netrunning/turn/end/${A}`);
    expect(urls).toContain(`POST /api/netrunning/ice-action/${A}`);
  });

  it('a campaign switch during fence 1 sends no netrunning request to the new campaign and stops the batch', async () => {
    const urls = await run(B);
    expect(urls).toContain(`POST /api/netrunning/turn/end/${A}`);
    // The store itself reads the run of the campaign that was opened; no fence asks anything of it
    expect(urls.filter((u) => u.includes('/api/netrunning/') && u.includes(B))).toEqual([`GET /api/netrunning/status/${B}`]);
    expect(urls.filter((u) => u.includes('/ice-action/'))).toEqual([]);
  });
});
