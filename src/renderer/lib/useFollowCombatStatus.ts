import { useEffect } from 'react';
import { useCampaignStore } from '@/state/campaignStore';
import { useCharacterStore } from '@/state/characterStore';
import { useCombatStore } from '@/state/combatStore';

/**
 * #487: Combat re-reads its status after every hit, heal and Death Save. An open sheet of that campaign (`campaignId`)
 * re-reads its character then, so the wound tracker and the Death Save never lag behind.
 */
export function useFollowCombatStatus(campaignId: string | null): void {
  useEffect(() => useCombatStore.subscribe((s, prev) => {
    if (!campaignId || !s.status || s.status === prev.status) return;
    if (useCampaignStore.getState().activeCampaign?.id === campaignId) void useCharacterStore.getState().fetchCharacter(campaignId);
  }), [campaignId]);
}
