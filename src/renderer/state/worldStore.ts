import { create } from 'zustand';
import { listWorldNames } from '@/lib/api';
import { onCampaignChange } from './activeCampaign';
import type { WorldName } from '@shared/world/entries';

interface WorldStore {
  /** #25: the names from the player's books. The same in every campaign; read again with each one. */
  entities: WorldName[];
  /** One request at a time; a failed one keeps the names there are. Never rejects. */
  load: () => Promise<void>;
  getEntityNames: () => Array<Pick<WorldName, 'name' | 'type'>>;
}

let loading: Promise<void> | null = null;

export const useWorldStore = create<WorldStore>((set, get) => ({
  entities: [],

  load: () => {
    loading ??= listWorldNames()
      .then(({ entities }) => {
        const now = get().entities;
        const same = now.length === entities.length && now.every((e, i) => e.id === entities[i].id && e.name === entities[i].name);
        if (!same) set({ entities });
      })
      .catch(() => { /* links are an extra: the chat works without them */ })
      .finally(() => { loading = null; });
    return loading;
  },

  getEntityNames: () => get().entities.map(({ name, type }) => ({ name, type })),
}));

onCampaignChange((campaignId) => {
  if (campaignId) void useWorldStore.getState().load();
});

// The books are read in the background, so there may be more names by the time the player comes back.
if (typeof window !== 'undefined') {
  window.addEventListener('focus', () => { void useWorldStore.getState().load(); });
}
