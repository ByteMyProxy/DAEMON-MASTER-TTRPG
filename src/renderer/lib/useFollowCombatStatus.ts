import { useEffect } from 'react';
import { useCampaignStore } from '@/state/campaignStore';
import { useCharacterStore } from '@/state/characterStore';
import { useCombatStore } from '@/state/combatStore';
import { useSessionStore } from '@/state/sessionStore';

/**
 * #487: Combat re-reads its status after every hit, heal and Death Save. An open sheet of that campaign (`campaignId`)
 * re-reads its character then, so the wound tracker and the Death Save never lag behind. #488: also when a session
 * starts, which refills Luck.
 */
export function useFollowCombatStatus(campaignId: string | null): void {
  useEffect(() => {
    if (!campaignId) return;
    const reread = () => {
      if (useCampaignStore.getState().activeCampaign?.id === campaignId) void useCharacterStore.getState().fetchCharacter(campaignId);
    };
    const offStatus = useCombatStore.subscribe((s, prev) => {
      if (s.status && s.status !== prev.status) reread();
    });
    const offSession = useSessionStore.subscribe((s, prev) => {
      if (s.currentSession && s.currentSession.id !== prev.currentSession?.id) reread();
    });
    return () => { offStatus(); offSession(); };
  }, [campaignId]);
}
