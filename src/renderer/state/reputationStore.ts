import { create } from 'zustand';
import { apiClient } from '@/lib/api';
import type { ReputationStatus, HeatConsequenceTier } from '@shared/types/reputation';
import { useCampaignStore } from './campaignStore';
import { isOtherCampaign, onCampaignChange } from './activeCampaign';
import { useGMContextStore } from './gmContextStore';

interface ReputationStore {
  status: ReputationStatus | null;
  isLoading: boolean;
  error: string | null;
  fetch: (campaignId: string) => Promise<void>;
  clear: () => void;
}

export const useReputationStore = create<ReputationStore>((set) => ({
  status: null,
  isLoading: false,
  error: null,

  fetch: async (campaignId: string) => {
    if (isOtherCampaign(campaignId)) return; // a GM change that settles after a campaign switch
    set({ isLoading: true, error: null });
    try {
      const status = await apiClient.get<ReputationStatus>(
        `/api/game/reputation-status/${encodeURIComponent(campaignId)}`
      );
      if (isOtherCampaign(campaignId)) return; // the new campaign's own fetch owns the store now
      set({ status, isLoading: false });

      // gmContext 'reputation' slice registered at store level (not page-scoped)
      // so the AI GM always has heat/rep context regardless of which page is open.
      // This is intentional divergence from CharacterPage/CombatPage/WorldPage which
      // register in useEffect (page-scoped). Framework designed to support #135 Beat Chart.
      useGMContextStore.getState().registerContext('reputation', {
        level: status.base, // the deed is in [WORLD STATE]; the open windows share a small size limit
        negative: status.negative === true,
        factionReps: Object.entries(status.faction_modifiers).map(([faction, modifier]) => ({
          faction,
          modifier,
        })),
        corpoHeat: status.corpo_heat.level,
        consequenceTier: status.corpo_heat.consequence_tier as HeatConsequenceTier,
        // Future: session heat events, rep trajectory for Beat Chart (#135)
      });
    } catch (err) {
      if (isOtherCampaign(campaignId)) return;
      set({
        error: err instanceof Error ? err.message : 'Failed to fetch reputation status',
        isLoading: false,
      });
    }
  },

  clear: () => {
    set({ status: null, isLoading: false, error: null });
    useGMContextStore.getState().unregisterContext('reputation');
  },
}));

onCampaignChange((campaignId) => {
  useReputationStore.getState().clear();
  if (campaignId) void useReputationStore.getState().fetch(campaignId);
});

// Fire immediately for current state at module load time.
const initialId = useCampaignStore.getState().activeCampaign?.id;
if (initialId) {
  useReputationStore.getState().fetch(initialId);
}
