import { create } from 'zustand';

interface IntelRevisionStore {
  revision: number;
  bump: () => void;
}

export const useIntelRevisionStore = create<IntelRevisionStore>((set) => ({
  revision: 0,
  bump: () => set((s) => ({ revision: s.revision + 1 })),
}));
