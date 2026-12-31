import { create } from 'zustand';
import { apiClient } from '@/lib/api';
import { characterChanged, readCampaignCharacter } from '@/lib/campaignCharacter';
import { encounterBody, encounterFailure, encounterPath, type EncounterAnswer } from '@/lib/gmEncounter';
import { useStreetEncounterChanges } from '@/lib/streetEncounterChanges';
import type { EncounterAct, StreetEncounterView } from '@shared/combat/encounterRoll';
import { isOtherCampaign, onCampaignChange } from './activeCampaign';
import { useChatStore } from './chatStore';
import { useCombatStore } from './combatStore';
import { refreshInventoryOf } from './inventoryStore';
import { restoredSince } from './restoreRevisionStore';

/** #638: the street encounter of the active campaign. */
interface StreetEncounterStore {
  /** Whose encounter this is. */
  campaignId: string | null;
  /** Null before the first read; a later read that fails keeps the old one. */
  view: StreetEncounterView | null;
  /** The newest read failed. */
  unread: boolean;
  /** One act at a time. */
  busy: boolean;
  /** Why the last act of the player did nothing. */
  note: string | null;
  load: (campaignId: string) => Promise<void>;
  /** By the player: true once the server did it. `sessionId`: where a roll is written into the chat. */
  act: (act: EncounterAct, sessionId?: string) => Promise<boolean>;
  /** After any act, the GM's too: the line in the chat, the fight it began, the encounter as it is now. */
  follow: (campaignId: string, act: EncounterAct['act'], answer: EncounterAnswer | undefined) => Promise<void>;
}

const EMPTY = { campaignId: null, view: null, unread: false, busy: false, note: null };
/** Counts the reads, so that an answer another one has overtaken is dropped. */
let newest = 0;
/** Counts the acts, so that one from before a campaign switch does not end a later one. */
let acts = 0;

export const useStreetEncounterStore = create<StreetEncounterStore>((set, get) => ({
  ...EMPTY,

  load: async (campaignId) => {
    if (isOtherCampaign(campaignId)) return;
    const mine = ++newest;
    set({ ...(get().campaignId === campaignId ? {} : EMPTY), campaignId });
    try {
      const view = await apiClient.get<StreetEncounterView>(encounterPath(campaignId));
      if (mine === newest) set({ view, unread: false });
    } catch {
      if (mine === newest) set({ unread: true });
    }
  },

  follow: async (campaignId, act, answer) => {
    if (isOtherCampaign(campaignId)) return;
    if (answer?.message) useChatStore.getState().receiveMessage(campaignId, answer.message);
    await Promise.all([
      get().load(campaignId),
      act === 'fight' ? useCombatStore.getState().refreshFight(campaignId) : undefined,
      // Also after a failure: the server may have paid all the same
      act === 'bounty' ? Promise.all([characterChanged(campaignId), readCampaignCharacter(campaignId).then((c) => refreshInventoryOf(c.characterId))]).catch(() => undefined) : undefined,
    ]);
  },

  act: async (act, sessionId) => {
    const { campaignId, busy } = get();
    if (!campaignId || busy) return false;
    const restored = restoredSince();
    const mine = ++acts;
    set({ busy: true, note: null });
    let answer: EncounterAnswer | undefined;
    let note: string | null = null;
    try {
      answer = await apiClient.post<EncounterAnswer>(encounterPath(campaignId, act.act), encounterBody(act, sessionId));
      note = answer.text ?? null;
    } catch (err) {
      note = encounterFailure(err);
    }
    if (restored()) answer = undefined; // what it wrote is gone, or read with everything else
    await get().follow(campaignId, act.act, answer);
    if (mine !== acts) return false;
    set({ busy: false, note: restored() ? null : note });
    return note === null;
  },
}));

onCampaignChange((campaignId) => {
  newest++;
  acts++;
  useStreetEncounterStore.setState(EMPTY);
  if (campaignId) void useStreetEncounterStore.getState().load(campaignId);
});

useStreetEncounterChanges.subscribe(({ campaignId }) => { if (campaignId) void useStreetEncounterStore.getState().load(campaignId); });

// The end of the fight it became ends it, however the fight ends, and so does another character
useCombatStore.subscribe((s, prev) => {
  const { campaignId, load } = useStreetEncounterStore.getState();
  if (!campaignId) return;
  const fightEnded = prev.encounter?.campaign_id === campaignId && s.encounter === null;
  const other = s.statusFor === campaignId && prev.statusFor === campaignId && s.status?.inventory_character_id !== prev.status?.inventory_character_id;
  if (fightEnded || other) void load(campaignId);
});
