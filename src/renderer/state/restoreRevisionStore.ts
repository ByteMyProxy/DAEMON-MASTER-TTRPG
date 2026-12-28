import { create } from 'zustand';

/** #812: counts the restored snapshots. Windows that read the campaign on their own (`READS_ITSELF`) begin anew with each one. */
export const useRestoreRevisionStore = create<{ revision: number; bump: () => void }>((set) => ({
  revision: 0,
  bump: () => set((s) => ({ revision: s.revision + 1 })),
}));

const READS_ITSELF: ReadonlySet<string> = new Set(['journal', 'npc']);

/** The React key of a window's content. */
export function useContentKey(componentKey: string): string {
  const revision = useRestoreRevisionStore((s) => s.revision);
  return READS_ITSELF.has(componentKey) ? `restored-${revision}` : 'content';
}

/** For text that is saved a moment after it was typed: true once a restore came between, and then it is not saved. */
export function restoredSince(): () => boolean {
  const { revision } = useRestoreRevisionStore.getState();
  return () => useRestoreRevisionStore.getState().revision !== revision;
}
