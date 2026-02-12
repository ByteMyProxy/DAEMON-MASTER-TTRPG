import { create } from 'zustand';
import { apiClient, ApiError } from '@/lib/api';
import type { Session, Snapshot } from '@shared/types/session';

interface SessionState {
  currentSession: Session | null;
  snapshots: Snapshot[];
  loading: boolean;
  error: string | null;
  fetchActiveSession: (campaignId: string) => Promise<void>;
  startSession: (campaignId: string) => Promise<void>;
  endSession: (sessionId: string, summary?: string) => Promise<void>;
  fetchSnapshots: (campaignId: string) => Promise<void>;
  saveSnapshot: (campaignId: string, name: string) => Promise<void>;
  restoreSnapshot: (snapshotId: string) => Promise<void>;
  clearSession: () => void;
}

export const useSessionStore = create<SessionState>((set, get) => ({
  currentSession: null,
  snapshots: [],
  loading: false,
  error: null,

  fetchActiveSession: async (campaignId: string) => {
    try {
      const session = await apiClient.get<Session>(`/api/sessions/active/${campaignId}`);
      set({ currentSession: session });
    } catch (err) {
      // 404 means no active session — not an error
      if (err instanceof ApiError && err.status === 404) {
        set({ currentSession: null });
        return;
      }
      set({ error: err instanceof Error ? err.message : 'Failed to fetch active session' });
    }
  },

  startSession: async (campaignId: string) => {
    set({ error: null });
    try {
      const session = await apiClient.post<Session>('/api/sessions/start', { campaign_id: campaignId });
      set({ currentSession: session });
    } catch (err) {
      set({ error: err instanceof Error ? err.message : 'Failed to start session' });
      throw err;
    }
  },

  endSession: async (sessionId: string, summary?: string) => {
    set({ error: null });
    try {
      await apiClient.post(`/api/sessions/${sessionId}/end`, { summary: summary || '' });
      set({ currentSession: null });
    } catch (err) {
      set({ error: err instanceof Error ? err.message : 'Failed to end session' });
      throw err;
    }
  },

  fetchSnapshots: async (campaignId: string) => {
    set({ loading: true });
    try {
      const snapshots = await apiClient.get<Snapshot[]>(`/api/sessions/snapshots/${campaignId}`);
      set({ snapshots, loading: false });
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

  restoreSnapshot: async (snapshotId: string) => {
    set({ error: null });
    try {
      await apiClient.post(`/api/sessions/snapshots/${snapshotId}/restore`);
    } catch (err) {
      set({ error: err instanceof Error ? err.message : 'Failed to restore snapshot' });
      throw err;
    }
  },

  clearSession: () => {
    set({ currentSession: null, snapshots: [] });
  },
}));
