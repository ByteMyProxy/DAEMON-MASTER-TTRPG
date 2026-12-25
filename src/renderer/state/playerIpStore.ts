import { create } from 'zustand';
import { apiClient } from '@/lib/api';
import { useCampaignStore } from './campaignStore';
import { useSessionStore } from './sessionStore';
import { isOtherCampaign } from './activeCampaign';

function fetchMomentsIfReady() {
  const campaignId = useCampaignStore.getState().activeCampaign?.id;
  const sessionId = useSessionStore.getState().currentSession?.id;
  if (campaignId && sessionId) {
    void usePlayerIpStore.getState().fetchMoments(campaignId, sessionId);
  }
}

function fetchBeatsIfReady() {
  const campaignId = useCampaignStore.getState().activeCampaign?.id;
  const sessionId = useSessionStore.getState().currentSession?.id;
  if (campaignId && sessionId) {
    void usePlayerIpStore.getState().fetchBeats(campaignId, sessionId);
  }
}

export interface IpMomentEntry {
  playstyle: 'warrior' | 'socializer' | 'explorer' | 'roleplayer';
  tier: 10 | 20 | 30 | 40 | 50 | 60 | 70 | 80;
  note: string;
  created_at: string;
}

export interface IpHistoryEntry {
  id: string;
  campaign_id: string;
  session_id: string | null;
  type: 'earn' | 'spend';
  warrior_ip: number | null;
  socializer_ip: number | null;
  explorer_ip: number | null;
  roleplayer_ip: number | null;
  group_ip: number | null;
  total_ip: number;
  skill_name: string | null;
  skill_level_from: number | null;
  skill_level_to: number | null;
  notes: string | null;
  created_at: string;
}

export interface SessionOutcome {
  tier: number;
  rationale: string;
}

export interface SessionBeatEntry {
  type: 'goal_set' | 'goal_shift' | 'beat_resolved';
  description: string;
  outcome: 'success' | 'partial' | 'failure' | null;
  created_at: string;
}

interface PlayerIpStore {
  moments: IpMomentEntry[];
  history: IpHistoryEntry[];
  lifetimeEarned: number;
  sessionOutcome: SessionOutcome | null;
  beats: SessionBeatEntry[];
  addMoment: (m: IpMomentEntry) => void;
  setSessionOutcome: (outcome: SessionOutcome | null) => void;
  fetchMoments: (campaignId: string, sessionId: string) => Promise<void>;
  fetchHistory: (campaignId: string) => Promise<void>;
  addBeat: (b: SessionBeatEntry) => void;
  fetchBeats: (campaignId: string, sessionId: string) => Promise<void>;
  clear: () => void;
}

export const usePlayerIpStore = create<PlayerIpStore>((set) => ({
  moments: [],
  history: [],
  lifetimeEarned: 0,
  sessionOutcome: null,
  beats: [],

  addMoment: (m) => set((s) => ({ moments: [...s.moments, m] })),
  setSessionOutcome: (outcome) => set({ sessionOutcome: outcome }),
  addBeat: (b) => set((s) => ({ beats: [...s.beats, b] })),

  fetchMoments: async (campaignId, sessionId) => {
    try {
      const data = await apiClient.get<IpMomentEntry[]>(
        `/api/campaigns/${campaignId}/ip/moments?session_id=${sessionId}`
      );
      if (!isOtherCampaign(campaignId)) set({ moments: data });
    } catch {
      // non-fatal — live feed starts from next fence
    }
  },

  fetchHistory: async (campaignId) => {
    try {
      const data = await apiClient.get<{ history: IpHistoryEntry[]; lifetimeEarned: number }>(
        `/api/campaigns/${campaignId}/ip/history`
      );
      if (!isOtherCampaign(campaignId)) set({ history: data.history, lifetimeEarned: data.lifetimeEarned });
    } catch {
      // non-fatal
    }
  },

  fetchBeats: async (campaignId, sessionId) => {
    try {
      const data = await apiClient.get<SessionBeatEntry[]>(
        `/api/campaigns/${campaignId}/beats?session_id=${sessionId}`
      );
      if (!isOtherCampaign(campaignId)) set({ beats: data });
    } catch {
      // non-fatal — live feed starts from next fence
    }
  },

  clear: () => set({ moments: [], history: [], lifetimeEarned: 0, sessionOutcome: null, beats: [] }),
}));

// Campaign-reactive subscription — same pattern as npcStore
let prevCampaignId: string | undefined;
useCampaignStore.subscribe((state) => {
  const campaignId = state.activeCampaign?.id;
  if (campaignId !== prevCampaignId) {
    prevCampaignId = campaignId;
    usePlayerIpStore.getState().clear(); // #742: nothing of the old campaign, its suggested outcome above all
    if (campaignId) {
      void usePlayerIpStore.getState().fetchHistory(campaignId);
      fetchMomentsIfReady();
      fetchBeatsIfReady();
    }
  }
});

// Session-reactive subscription — fetch moments when session becomes available
let prevSessionId: string | undefined;
useSessionStore.subscribe((state) => {
  const sessionId = state.currentSession?.id;
  if (sessionId !== prevSessionId) {
    prevSessionId = sessionId;
    if (sessionId) { fetchMomentsIfReady(); fetchBeatsIfReady(); }
  }
});

const initialId = useCampaignStore.getState().activeCampaign?.id;
if (initialId) {
  void usePlayerIpStore.getState().fetchHistory(initialId);
  fetchMomentsIfReady();
  fetchBeatsIfReady();
}
