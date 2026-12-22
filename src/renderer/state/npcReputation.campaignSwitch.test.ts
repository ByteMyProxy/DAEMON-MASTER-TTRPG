// Epic #675 audit run-2 notes: a late NPC or reputation answer of a left campaign never replaces the new campaign's.
import { afterEach, beforeEach, describe, it, expect, vi } from 'vitest';

vi.mock('@/lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/api')>();
  return { ...actual, listNpcs: vi.fn(), apiClient: { get: vi.fn() } };
});

import { apiClient, listNpcs } from '@/lib/api';
import { useCampaignStore } from './campaignStore';
import { useGMContextStore } from './gmContextStore';
import { useNpcStore } from './npcStore';
import { useReputationStore } from './reputationStore';
import type { Campaign } from '@shared/types/campaign';
import type { NpcRow } from '@shared/types/npc';

const LEFT = '11111111-1111-4111-8111-111111111111';
const NOW = '99999999-9999-4999-8999-999999999999';
const npc = (campaign: string) => ({ id: `npc-${campaign}`, campaign_id: campaign, name: '[EXAMPLE]' }) as NpcRow;
const rep = (base: number) => ({ base, faction_modifiers: {}, corpo_heat: { level: 0, consequence_tier: 'none' } });
const activate = (id: string) => useCampaignStore.setState({ activeCampaign: { id } as Campaign });
const settle = () => new Promise((r) => setTimeout(r, 0));

type Pending = { ok: (v: unknown) => void; fail: (e: Error) => void };
let npcCalls: Map<string, Pending>;
let repCalls: Map<string, Pending>;
const held = (calls: () => Map<string, Pending>) => (key: string) =>
  new Promise<never>((ok, fail) => { calls().set(key.split('/').pop() as string, { ok: ok as Pending['ok'], fail }); });

beforeEach(() => {
  npcCalls = new Map();
  repCalls = new Map();
  vi.mocked(listNpcs).mockImplementation(held(() => npcCalls));
  vi.mocked(apiClient.get).mockImplementation(held(() => repCalls));
  activate(LEFT); // each store fetches on a campaign change
  activate(NOW);
});
afterEach(() => { useCampaignStore.setState({ activeCampaign: null }); });

describe.each(['answer', 'failure'])('a late %s for the campaign the player has left', (kind) => {
  it('leaves the NPCs, the reputation and the GM context of the new campaign alone', async () => {
    npcCalls.get(NOW)!.ok([npc(NOW)]);
    repCalls.get(NOW)!.ok(rep(3));
    await settle();
    const context = JSON.stringify(useGMContextStore.getState());

    if (kind === 'answer') {
      npcCalls.get(LEFT)!.ok([npc(LEFT), npc(LEFT)]);
      repCalls.get(LEFT)!.ok(rep(9));
    } else {
      npcCalls.get(LEFT)!.fail(new Error('boom'));
      repCalls.get(LEFT)!.fail(new Error('boom'));
    }
    useNpcStore.getState().addNpc(npc(LEFT)); // created by a GM message of the left campaign
    await useReputationStore.getState().fetch(LEFT); // refetch after its GM reputation change
    await settle();

    expect(useNpcStore.getState()).toMatchObject({ npcs: [npc(NOW)], error: null, isLoading: false });
    expect(useReputationStore.getState()).toMatchObject({ status: rep(3), error: null, isLoading: false });
    expect(JSON.stringify(useGMContextStore.getState())).toBe(context);
  });
});

it('a new NPC of the active campaign is added', () => {
  useNpcStore.setState({ npcs: [] });
  useNpcStore.getState().addNpc(npc(NOW));
  expect(useNpcStore.getState().npcs).toEqual([npc(NOW)]);
});
