import { create } from 'zustand';

interface GMContextState {
  page: string;
  data: Record<string, unknown>;
  setGMContext: (slice: { page: string; data: Record<string, unknown> }) => void;
}

export const useGMContextStore = create<GMContextState>((set) => ({
  page: 'none',
  data: {},
  setGMContext: (slice) => set({ page: slice.page, data: slice.data }),
}));
