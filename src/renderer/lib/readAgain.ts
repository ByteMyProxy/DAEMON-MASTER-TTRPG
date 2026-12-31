import { characterChanged, timePassed } from '@/lib/campaignCharacter';
import { nightMarketChanged } from '@/lib/nightMarket';
import { isOtherCampaign } from '@/state/activeCampaign';
import { useCampaignStore } from '@/state/campaignStore';
import { useCharacterStore } from '@/state/characterStore';
import { useChatStore } from '@/state/chatStore';
import { useCombatStore } from '@/state/combatStore';
import { useEnemyTurnStore } from '@/state/enemyTurnStore';
import { useIntelRevisionStore } from '@/state/intelRevisionStore';
import { useMissionStore } from '@/state/missionStore';
import { useNetrunningStore } from '@/state/netrunningStore';
import { useNpcStore } from '@/state/npcStore';
import { usePlaceStore } from '@/state/placeStore';
import { usePlayerIpStore } from '@/state/playerIpStore';
import { useReputationStore } from '@/state/reputationStore';
import { useRestoreRevisionStore } from '@/state/restoreRevisionStore';
import { useSessionStore } from '@/state/sessionStore';

/** Everything of the campaign that is on screen and that a Turn can change (#789). `session`: the one that is being played. */
export async function readAgain(campaignId: string, session: string | undefined): Promise<void> {
  nightMarketChanged();
  useIntelRevisionStore.getState().bump();
  const net = useNetrunningStore.getState();
  const ip = usePlayerIpStore.getState();
  await Promise.all([
    timePassed(campaignId), characterChanged(campaignId),
    net.fetchState(campaignId), net.fetchDefenses(campaignId), net.fetchArchitectures(campaignId),
    useReputationStore.getState().fetch(campaignId), useMissionStore.getState().load(campaignId), usePlaceStore.getState().load(campaignId), ip.fetchHistory(campaignId),
    ...(session ? [ip.fetchMoments(campaignId, session), ip.fetchBeats(campaignId, session)] : []),
  ]);
}

/** #812: a restored snapshot can also change who is played, the sessions, the people, the journal and the fight itself. */
export async function readRestored(campaignId: string): Promise<void> {
  if (isOtherCampaign(campaignId)) return; // the campaign on screen has nothing to do with it
  const board = useCombatStore.getState();
  useRestoreRevisionStore.getState().bump(); // the server is done: whoever reads now reads the restored campaign
  useEnemyTurnStore.getState().startOver();
  board.forgetLog();
  useCombatStore.setState({ status: null, statusFor: null }); // the server has none without a character, and a failed read keeps the old one
  usePlayerIpStore.getState().clear();
  useSessionStore.setState({ browsingSession: null });
  await useCampaignStore.getState().fetchActiveCampaign();
  if (isOtherCampaign(campaignId)) return;
  await useSessionStore.getState().fetchActiveSession(campaignId);
  if (isOtherCampaign(campaignId)) return;
  const current = useSessionStore.getState().currentSession;
  const session = current?.campaign_id === campaignId ? current.id : undefined;
  const sheet = useCharacterStore.getState();
  await Promise.all([
    readAgain(campaignId, session), useCampaignStore.getState().fetchCampaigns(),
    useSessionStore.getState().fetchSessionHistory(campaignId), useNpcStore.getState().fetch(campaignId),
    // The sheet of a campaign that had nobody
    sheet.campaignId === campaignId && !sheet.activeCharacter ? sheet.fetchCharacter(campaignId) : undefined,
    session ? useChatStore.getState().loadHistory(campaignId, session) : undefined,
  ]);
  if (isOtherCampaign(campaignId)) return;
  board.forgetLog('A snapshot was restored.'); // the log of this fight as well: it can hold what came after the snapshot
}
