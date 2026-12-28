import { create } from 'zustand';
import { apiClient, ApiError } from '@/lib/api';
import { nightMarketChanged } from '@/lib/nightMarket';
import { luckChanged } from '@/lib/luckPool';
import { isOtherCampaign } from './activeCampaign';
import { useCampaignStore } from './campaignStore';
import type { Session, Snapshot } from '@shared/types/session';

// Deduplication: if multiple callers fire fetchActiveSession concurrently (e.g. on page refresh),
// share a single in-flight Promise per campaign so only one GET/POST hits the server.
let _fetchSessionInflight: { campaignId: string; done: Promise<void> } | null = null;

interface SessionState {
  currentSession: Session | null;
  sessionHistory: Session[];
  resumedFromDate: string | null;   // ISO string of started_at when resuming from a prior day
  browsingSession: Session | null;  // session currently viewed in history drawer
  snapshots: Snapshot[];
  loading: boolean;
  error: string | null;
  fetchActiveSession: (campaignId: string) => Promise<void>;
  startSession: (campaignId: string) => Promise<void>;
  endSession: (sessionId: string, summary?: string, endReason?: 'new_chat' | 'manual') => Promise<void>;
  fetchSnapshots: (campaignId: string) => Promise<void>;
  saveSnapshot: (campaignId: string, name: string) => Promise<void>;
  restoreSnapshot: (snapshotId: string, campaignId: string) => Promise<void>;
  deleteSnapshot: (snapshotId: string, campaignId: string) => Promise<void>;
  fetchSessionHistory: (campaignId: string) => Promise<void>;
  renameSession: (campaignId: string, sessionId: string, name: string) => Promise<void>;
  deleteSession: (campaignId: string, sessionId: string) => Promise<void>;
  dismissResumeBanner: () => void;
  setBrowsingSession: (session: Session | null) => void;
  resumeSession: (session: Session) => Promise<void>;
  clearSession: () => void;
}

export const useSessionStore = create<SessionState>((set, get) => ({
  currentSession: null,
  sessionHistory: [],
  resumedFromDate: null,
  browsingSession: null,
  snapshots: [],
  loading: false,
  error: null,

  fetchActiveSession: async (campaignId: string) => {
    // Deduplicate: if a fetch is already in flight, wait for it instead of firing a second one.
    // This prevents concurrent page-load effects from each creating a new session.
    if (_fetchSessionInflight?.campaignId === campaignId) return _fetchSessionInflight.done;

    const doFetch = async () => {
      try {
        let session: Session;
        try {
          session = await apiClient.get<Session>(`/api/sessions/active/${campaignId}`);
        } catch (err) {
          if (err instanceof ApiError && err.status === 404) {
            // No active session — auto-create one transparently
            session = await apiClient.post<Session>('/api/sessions/start', { campaign_id: campaignId });
            nightMarketChanged();
            if (!isOtherCampaign(campaignId)) set({ currentSession: session, resumedFromDate: null });
            return;
          }
          throw err;
        }

        if (isOtherCampaign(campaignId)) return;
        // Show resume banner only when resuming a session started on a previous calendar day
        const sessionDate = session.started_at.slice(0, 10);
        const today = new Date().toISOString().slice(0, 10);
        const resumedFromDate = sessionDate < today ? session.started_at : null;

        set({ currentSession: session, resumedFromDate });
      } catch (err) {
        if (!isOtherCampaign(campaignId)) set({ error: err instanceof Error ? err.message : 'Failed to fetch session' });
      } finally {
        if (_fetchSessionInflight?.campaignId === campaignId) _fetchSessionInflight = null;
      }
    };

    const done = doFetch();
    _fetchSessionInflight = { campaignId, done };
    return done;
  },

  startSession: async (campaignId: string) => {
    set({ error: null });
    try {
      const session = await apiClient.post<Session>('/api/sessions/start', { campaign_id: campaignId });
      if (!isOtherCampaign(campaignId)) set({ currentSession: session });
      nightMarketChanged(); // #121: a Night Market ends with the game session
    } catch (err) {
      set({ error: err instanceof Error ? err.message : 'Failed to start session' });
      throw err;
    }
  },

  endSession: async (sessionId: string, summary?: string, endReason: 'new_chat' | 'manual' = 'manual') => {
    set({ error: null });
    try {
      await apiClient.post(`/api/sessions/${sessionId}/end`, {
        summary: summary || '',
        end_reason: endReason,
      });
      if (get().currentSession?.id === sessionId) set({ currentSession: null });
      nightMarketChanged();
    } catch (err) {
      set({ error: err instanceof Error ? err.message : 'Failed to end session' });
      throw err;
    }
  },

  fetchSnapshots: async (campaignId: string) => {
    set({ loading: true });
    try {
      const snapshots = await apiClient.get<Snapshot[]>(`/api/sessions/snapshots/${campaignId}`);
      set(isOtherCampaign(campaignId) ? { loading: false } : { snapshots, loading: false });
    } catch (err) {
      set({ error: err instanceof Error ? err.message : 'Failed to fetch snapshots', loading: false });
    }
  },

  saveSnapshot: async (campaignId: string, name: string) => {
    set({ error: null });
    try {
      await apiClient.post('/api/sessions/snapshots', { campaign_id: campaignId, name });
      await get().fetchSnapshots(campaignId);
    } catch (err) {
      set({ error: err instanceof Error ? err.message : 'Failed to save snapshot' });
      throw err;
    }
  },

  restoreSnapshot: async (snapshotId: string, campaignId: string) => {
    set({ error: null });
    try {
      await apiClient.post(`/api/sessions/snapshots/${campaignId}/${snapshotId}/restore`, {});
      luckChanged(campaignId); // #494: the restored pool
      nightMarketChanged(); // #620: and the market of that moment
    } catch (err) {
      set({ error: err instanceof Error ? err.message : 'Failed to restore snapshot' });
      throw err;
    }
  },

  deleteSnapshot: async (snapshotId: string, campaignId: string) => {
    set({ error: null });
    try {
      await apiClient.delete(`/api/sessions/snapshots/${campaignId}/${snapshotId}`);
      get().fetchSnapshots(campaignId);
    } catch (err) {
      set({ error: err instanceof Error ? err.message : 'Failed to delete snapshot' });
      throw err;
    }
  },

  fetchSessionHistory: async (campaignId: string) => {
    try {
      const sessions = await apiClient.get<Session[]>(`/api/sessions/${campaignId}/history`);
      if (!isOtherCampaign(campaignId)) set({ sessionHistory: sessions });
    } catch (err) {
      set({ error: err instanceof Error ? err.message : 'Failed to fetch session history' });
    }
  },

  renameSession: async (campaignId: string, sessionId: string, name: string) => {
    try {
      await apiClient.patch(`/api/sessions/${campaignId}/${sessionId}/rename`, { name });
      const { currentSession, sessionHistory } = get();
      if (currentSession?.id === sessionId) {
        set({ currentSession: { ...currentSession, name, name_locked: true } });
      }
      set({
        sessionHistory: sessionHistory.map(s =>
          s.id === sessionId ? { ...s, name, name_locked: true } : s
        ),
      });
    } catch (err) {
      set({ error: err instanceof Error ? err.message : 'Failed to rename session' });
      throw err;
    }
  },

  deleteSession: async (campaignId: string, sessionId: string) => {
    try {
      await apiClient.delete(`/api/sessions/${campaignId}/${sessionId}`);
      set({ sessionHistory: get().sessionHistory.filter(s => s.id !== sessionId) });
      if (get().browsingSession?.id === sessionId) {
        set({ browsingSession: null });
      }
    } catch (err) {
      // Re-fetch history to reconcile local state with server on failure
      try {
        const history = await apiClient.get<Session[]>(`/api/sessions/${campaignId}/history`);
        if (!isOtherCampaign(campaignId)) set({ sessionHistory: history });
      } catch {
        // If re-fetch also fails, just set the error
      }
      set({ error: err instanceof Error ? err.message : 'Failed to delete session' });
      throw err;
    }
  },

  dismissResumeBanner: () => {
    set({ resumedFromDate: null });
  },

  setBrowsingSession: (session: Session | null) => {
    set({ browsingSession: session });
  },

  resumeSession: async (session: Session) => {
    // Reactivate the session in the DB (clears ended_at so it persists across page refreshes).
    // The backend also ends any currently active session for the campaign atomically.
    try {
      const reactivated = await apiClient.post<Session>(
        `/api/sessions/${session.campaign_id}/${session.id}/reactivate`,
        {}
      );
      if (isOtherCampaign(session.campaign_id)) return;
      set({ currentSession: reactivated, browsingSession: null, resumedFromDate: null });
    } catch (err) {
      // Surface the error — do not silently set an ended session as currentSession
      set({ error: err instanceof Error ? err.message : 'Failed to reactivate session' });
    }
  },

  clearSession: () => {
    set({ currentSession: null, sessionHistory: [], resumedFromDate: null, browsingSession: null, snapshots: [] });
  },
}));

// A session belongs to one campaign: a switch drops the old one, so no message or Improvement Points land in it.
useCampaignStore.subscribe((s, prev) => {
  if (s.activeCampaign?.id !== prev.activeCampaign?.id && prev.activeCampaign) useSessionStore.getState().clearSession();
});
