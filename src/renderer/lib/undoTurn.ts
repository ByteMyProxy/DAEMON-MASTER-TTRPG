/** #789: takes the Turn that is going on back to its beginning, and shows what the server has now everywhere this window shows a part of it. */
import { apiClient } from '@/lib/api';
import { characterChanged, timePassed } from '@/lib/campaignCharacter';
import { turnKey } from '@/lib/enemyTurn';
import { luckChanged } from '@/lib/luckPool';
import { nightMarketChanged } from '@/lib/nightMarket';
import { isOtherCampaign } from '@/state/activeCampaign';
import { useChatStore } from '@/state/chatStore';
import { useCombatStore } from '@/state/combatStore';
import { useEnemyTurnStore } from '@/state/enemyTurnStore';
import { useIntelRevisionStore } from '@/state/intelRevisionStore';
import { useNetrunningStore } from '@/state/netrunningStore';
import { usePlayerIpStore } from '@/state/playerIpStore';
import { useReputationStore } from '@/state/reputationStore';
import { useSessionStore } from '@/state/sessionStore';
import type { ChatMessage } from '@shared/types/chat';
import type { EncounterView } from '@shared/types/combat';

/** Null when it was done, else why not. */
export async function undoTurn(campaignId: string): Promise<string | null> {
  const board = useCombatStore.getState();
  const view = board.encounter;
  const key = turnKey(view);
  if (!view || !key || view.campaign_id !== campaignId) return null;
  const session = useSessionStore.getState().currentSession;
  let answer: { encounter: EncounterView | null; message?: ChatMessage };
  try {
    answer = await apiClient.post(`/api/game/encounter/${encodeURIComponent(campaignId)}/undo`, {
      expected_active_id: view.active_combatant_id, expected_version: view.turn_version, ...(session?.campaign_id === campaignId ? { session_id: session.id } : {}),
    });
  } catch (err) {
    if (!isOtherCampaign(campaignId)) await board.fetchEncounter(campaignId);
    return err instanceof Error ? err.message : 'The Turn could not be undone';
  }
  if (isOtherCampaign(campaignId)) return null;

  useEnemyTurnStore.getState().startOver();
  if (useCombatStore.getState().encounter?.id === view.id) {
    board.applyEncounter(answer.encounter);
    board.takeBack(key, `The Turn of ${view.combatants.find((c) => c.id === view.active_combatant_id)?.name ?? 'somebody'} was taken back.`);
  }
  luckChanged(campaignId);
  nightMarketChanged();
  // The messages on screen can be those of an older session
  const { messages, loadHistory, receiveMessage } = useChatStore.getState();
  const shown = messages[0]?.session_id;
  const net = useNetrunningStore.getState();
  const ip = usePlayerIpStore.getState();
  ip.setSessionOutcome(null);
  useIntelRevisionStore.getState().bump();
  await Promise.all([
    timePassed(campaignId), characterChanged(campaignId),
    net.fetchState(campaignId), net.fetchDefenses(campaignId), net.fetchArchitectures(campaignId),
    useReputationStore.getState().fetch(campaignId), ip.fetchHistory(campaignId),
    ...(session?.campaign_id === campaignId ? [ip.fetchMoments(campaignId, session.id), ip.fetchBeats(campaignId, session.id)] : []),
    shown ? loadHistory(campaignId, shown) : answer.message && receiveMessage(campaignId, answer.message),
  ]);
  return null;
}
