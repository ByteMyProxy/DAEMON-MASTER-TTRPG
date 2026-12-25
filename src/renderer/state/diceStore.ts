import { create } from 'zustand';
import type { PlayerRollBlock } from '@shared/types/chat.js';
import { useCampaignStore } from './campaignStore';

export interface SessionRollEntry extends PlayerRollBlock {
  timestamp: string;
  messageId: string;
}

interface DiceState {
  pendingRoll: PlayerRollBlock | null;
  setPendingRoll: (roll: PlayerRollBlock | null) => void;
  pendingIntentText: string | null;
  appendIntentText: (text: string) => void;
  clearIntentText: () => void;
  sessionHistory: SessionRollEntry[];
  addToHistory: (block: PlayerRollBlock) => void;
}

export const useDiceStore = create<DiceState>((set) => ({
  pendingRoll: null,
  setPendingRoll: (roll) => set({ pendingRoll: roll }),
  pendingIntentText: null,
  appendIntentText: (text) => set((s) => ({
    pendingIntentText: s.pendingIntentText ? `${s.pendingIntentText}\n${text}` : text,
  })),
  clearIntentText: () => set({ pendingIntentText: null }),
  sessionHistory: [],
  addToHistory: (block) =>
    set((state) => ({
      sessionHistory: [
        ...state.sessionHistory,
        { ...block, timestamp: new Date().toISOString(), messageId: `session-${Date.now()}` },
      ],
    })),
}));

// #742: a roll belongs to the campaign it was made in; it is never sent to another one's GM.
useCampaignStore.subscribe((s, prev) => {
  if (prev.activeCampaign && s.activeCampaign?.id !== prev.activeCampaign.id) {
    useDiceStore.setState({ pendingRoll: null, pendingIntentText: null, sessionHistory: [] });
  }
});
