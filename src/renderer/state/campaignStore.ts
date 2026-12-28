import { create } from 'zustand';
import { apiClient, ApiError } from '@/lib/api';
import type { Campaign, CampaignMetadata, CreateCampaignInput, UpdateCampaignInput } from '@shared/types/campaign';

// Deduplication: Shell, DashboardPage, and ChatPanel all call fetchActiveCampaign on mount.
// Share a single in-flight Promise so only one GET hits the server.
let _fetchActiveCampaignInflight: Promise<void> | null = null;

interface CampaignState {
  campaigns: CampaignMetadata[];
  activeCampaign: Campaign | null;
  loading: boolean;
  error: string | null;
  fetchCampaigns: () => Promise<void>;
  fetchActiveCampaign: () => Promise<void>;
  createCampaign: (input: CreateCampaignInput) => Promise<Campaign>;
  /** #643: lines and veils. Rejects when they were not saved; the caller says so. */
  updateCampaign: (id: string, input: UpdateCampaignInput) => Promise<void>;
  deleteCampaign: (id: string) => Promise<void>;
  activateCampaign: (id: string) => Promise<void>;
  deactivateCampaign: () => void;
}

export const useCampaignStore = create<CampaignState>((set, get) => ({
  campaigns: [],
  activeCampaign: null,
  loading: false,
  error: null,

  fetchCampaigns: async () => {
    set({ loading: true, error: null });
    try {
      const campaigns = await apiClient.get<CampaignMetadata[]>('/api/campaigns');
      set({ campaigns, loading: false });
    } catch (err) {
      set({ error: err instanceof Error ? err.message : 'Failed to fetch campaigns', loading: false });
    }
  },

  fetchActiveCampaign: async () => {
    if (_fetchActiveCampaignInflight) return _fetchActiveCampaignInflight;

    const doFetch = async () => {
      try {
        const campaign = await apiClient.get<Campaign>('/api/campaigns/active/current');
        set({ activeCampaign: campaign });
      } catch (err) {
        // 404 means no active campaign — not an error
        if (err instanceof ApiError && err.status === 404) {
          set({ activeCampaign: null });
          return;
        }
        set({ error: err instanceof Error ? err.message : 'Failed to fetch active campaign' });
      } finally {
        _fetchActiveCampaignInflight = null;
      }
    };

    _fetchActiveCampaignInflight = doFetch();
    return _fetchActiveCampaignInflight;
  },

  createCampaign: async (input: CreateCampaignInput) => {
    set({ error: null });
    try {
      const campaign = await apiClient.post<Campaign>('/api/campaigns', input);
      await get().fetchCampaigns();
      return campaign;
    } catch (err) {
      set({ error: err instanceof Error ? err.message : 'Failed to create campaign' });
      throw err;
    }
  },

  updateCampaign: async (id: string, input: UpdateCampaignInput) => {
    const campaign = await apiClient.patch<Campaign>(`/api/campaigns/${encodeURIComponent(id)}`, input);
    // The player may have changed the campaign meanwhile
    set((s) => (s.activeCampaign?.id === id ? { activeCampaign: campaign } : {}));
  },

  deleteCampaign: async (id: string) => {
    set({ error: null });
    try {
      await apiClient.delete(`/api/campaigns/${encodeURIComponent(id)}`);
      const { activeCampaign } = get();
      if (activeCampaign?.id === id) {
        set({ activeCampaign: null });
      }
      await get().fetchCampaigns();
    } catch (err) {
      set({ error: err instanceof Error ? err.message : 'Failed to delete campaign' });
      throw err;
    }
  },

  activateCampaign: async (id: string) => {
    set({ error: null });
    try {
      await apiClient.post(`/api/campaigns/${encodeURIComponent(id)}/activate`);
      await get().fetchActiveCampaign();
    } catch (err) {
      set({ error: err instanceof Error ? err.message : 'Failed to activate campaign' });
      throw err;
    }
  },

  deactivateCampaign: () => {
    set({ activeCampaign: null });
  },
}));
