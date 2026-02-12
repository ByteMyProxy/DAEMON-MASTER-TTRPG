import { create } from 'zustand';
import { apiClient } from '../lib/api';

interface AppState {
  isConnected: boolean;
  checkHealth: () => Promise<void>;
}

export const useAppStore = create<AppState>((set) => ({
  isConnected: false,
  checkHealth: async () => {
    try {
      await apiClient.get<{ status: string }>('/health');
      set({ isConnected: true });
    } catch {
      set({ isConnected: false });
    }
  },
}));
