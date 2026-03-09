import { create } from 'zustand';

interface GMContextState {
  contexts: Record<string, Record<string, unknown>>;
  registerContext:   (windowType: string, data: Record<string, unknown>) => void;
  unregisterContext: (windowType: string) => void;
}

export const useGMContextStore = create<GMContextState>((set) => ({
  contexts: {},
  registerContext: (windowType, data) =>
    set((s) => ({ contexts: { ...s.contexts, [windowType]: data } })),
  unregisterContext: (windowType) =>
    set((s) => {
      const { [windowType]: _, ...rest } = s.contexts;
      return { contexts: rest };
    }),
}));
