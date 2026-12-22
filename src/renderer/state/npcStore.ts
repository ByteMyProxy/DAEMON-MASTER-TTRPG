import { create } from 'zustand';
import { listNpcs } from '@/lib/api';
import { useCampaignStore } from './campaignStore';
import { isOtherCampaign } from './activeCampaign';
import { useGMContextStore } from './gmContextStore';
import type { NpcRow } from '@shared/types/npc';

interface NpcStore {
  npcs: NpcRow[];
  isLoading: boolean;
  error: string | null;
  fetch: (campaignId: string) => Promise<void>;
  clear: () => void;
  addNpc: (npc: NpcRow) => void;
  updateNpc: (npcId: string, updates: Partial<NpcRow>) => void;
  removeNpc: (npcId: string) => void;
}

export const useNpcStore = create<NpcStore>((set, get) => ({
  npcs: [],
  isLoading: false,
  error: null,

  fetch: async (campaignId: string) => {
    set({ isLoading: true, error: null });
    try {
      const npcs = await listNpcs(campaignId);
      if (isOtherCampaign(campaignId)) return; // the new campaign's own fetch owns the store now
      set({ npcs, isLoading: false });
      useGMContextStore.getState().registerContext('npc', {
        active: true,
        count: npcs.length,
      });
    } catch (err) {
      if (isOtherCampaign(campaignId)) return;
      set({
        error: err instanceof Error ? err.message : 'Failed to fetch NPCs',
        isLoading: false,
      });
    }
  },

  clear: () => {
    set({ npcs: [], isLoading: false, error: null });
    useGMContextStore.getState().unregisterContext('npc');
  },

  addNpc: (npc) => {
    if (isOtherCampaign(npc.campaign_id)) return;
    set((s) => ({ npcs: [...s.npcs, npc] }));
    useGMContextStore.getState().registerContext('npc', {
      active: true,
      count: get().npcs.length,
    });
  },

  updateNpc: (npcId, updates) =>
    set((s) => ({ npcs: s.npcs.map((n) => n.id === npcId ? { ...n, ...updates } : n) })),

  removeNpc: (npcId) =>
    set((s) => ({ npcs: s.npcs.filter((n) => n.id !== npcId) })),
}));

// Campaign-reactive subscription — exact pattern from reputationStore.ts:59-76
let prevCampaignId: string | undefined;
useCampaignStore.subscribe((state) => {
  const campaignId = state.activeCampaign?.id;
  if (campaignId !== prevCampaignId) {
    prevCampaignId = campaignId;
    if (campaignId) {
      useNpcStore.getState().fetch(campaignId);
    } else {
      useNpcStore.getState().clear();
    }
  }
});

// Fire immediately for current state at module load time.
const initialId = useCampaignStore.getState().activeCampaign?.id;
if (initialId) {
  useNpcStore.getState().fetch(initialId);
}

/** Used by entityTokenizer — returns id+name for all campaign NPCs. */
export function getNpcNames(): Array<{ id: string; name: string }> {
  return useNpcStore.getState().npcs.map(({ id, name }) => ({ id, name }));
}
