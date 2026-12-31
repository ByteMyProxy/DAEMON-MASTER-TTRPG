import { create } from 'zustand';
import { apiClient, ApiError } from '@/lib/api';
import type { CyberpunkCharacter, CharacterSummary, LibraryCharacter } from '@shared/types/character';
import { isOtherCampaign } from './activeCampaign';
import { useCharacterLibraryStore } from './characterLibraryStore';
import { useCombatStore } from './combatStore';
import { usePlaceStore } from './placeStore';

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

interface CharacterState {
  characters: CharacterSummary[];
  /** The campaign whose character this store holds: the one of the open sheet, not always the active campaign (#742). */
  campaignId: string | null;
  activeCharacter: CyberpunkCharacter | null;
  sourceCharacterId: string | null;
  campaignCharacterId: string | null;
  loading: boolean;
  error: string | null;
  fetchCharacters: () => Promise<void>;
  fetchCharacter: (campaignId: string) => Promise<void>;
  /** Reads the character again, only when this store holds the one of that campaign. */
  refreshShown: (campaignId: string) => Promise<void>;
  assignCharacter: (characterId: string, campaignId: string) => Promise<void>;
  unassignCharacter: (campaignId: string) => Promise<void>;
  exportCharacter: (campaignId: string) => Promise<LibraryCharacter>;
  clear: () => void;
  applyCharacterFieldDelta: (field: string, delta: number) => void;
}

/** Goes up whenever a campaign's character may have changed on the server: every reader outside the open sheet reads it again (#742). */
export const useCharacterChanges = create<{ version: number }>(() => ({ version: 0 }));
export const signalCharacterChange = (): void => useCharacterChanges.setState((s) => ({ version: s.version + 1 }));
/** Another character on a campaign: its fight is read again too, since HP, armor and fears (#626) belong to the character. */
function characterReplaced(campaignId: string, removed = false): void {
  signalCharacterChange();
  if (isOtherCampaign(campaignId)) return;
  if (removed) useCombatStore.setState({ status: null, statusFor: null }); // the server has none without a character, and a failed read keeps the old one
  void useCombatStore.getState().refreshFight(campaignId);
  void usePlaceStore.getState().load(campaignId); // they start nowhere (#636)
}

/** The newest `fetchCharacter`: a later read, a change that settled or another campaign makes older answers stale. */
let latestFetch = 0;
/** The newest assign or unassign: a later one or another campaign makes older answers stale, a read of the same campaign does not. */
let latestChange = 0;
/** Another campaign: the old one's character goes at once, so it is never shown or changed as the new one's. */
function showing(campaignId: string | null): void {
  if (campaignId === useCharacterStore.getState().campaignId) return;
  latestFetch++;
  latestChange++;
  useCharacterStore.setState({ campaignId, activeCharacter: null, sourceCharacterId: null, campaignCharacterId: null });
}

export const useCharacterStore = create<CharacterState>((set, get) => ({
  characters: [],
  campaignId: null,
  activeCharacter: null,
  sourceCharacterId: null,
  campaignCharacterId: null,
  loading: false,
  error: null,

  fetchCharacters: async () => {
    set({ loading: true, error: null });
    try {
      const characters = await apiClient.get<CharacterSummary[]>('/api/game/characters');
      set({ characters, loading: false });
    } catch (err) {
      set({ error: err instanceof Error ? err.message : 'Failed to fetch characters', loading: false });
    }
  },

  fetchCharacter: async (campaignId: string) => {
    if (!UUID_REGEX.test(campaignId)) {
      set({ error: 'Invalid campaign ID format', loading: false });
      return;
    }
    showing(campaignId);
    const mine = ++latestFetch;
    set({ loading: true, error: null });
    try {
      const data = await apiClient.get<{
        character: CyberpunkCharacter | null;
        source_character_id: string | null;
        campaign_character_id: string | null;
      }>(`/api/game/character/${encodeURIComponent(campaignId)}`);
      if (mine !== latestFetch) return;
      set({
        activeCharacter: data.character,
        sourceCharacterId: data.source_character_id ?? null,
        campaignCharacterId: data.campaign_character_id ?? null,
        loading: false,
      });
    } catch (err) {
      if (mine !== latestFetch) return;
      set({ error: err instanceof Error ? err.message : 'Failed to fetch character', loading: false });
    }
  },

  refreshShown: async (campaignId) => {
    if (get().campaignId === campaignId && get().activeCharacter) await get().fetchCharacter(campaignId);
  },

  assignCharacter: async (characterId: string, campaignId: string) => {
    if (!UUID_REGEX.test(characterId) || !UUID_REGEX.test(campaignId)) {
      set({ error: 'Invalid ID format', loading: false });
      return;
    }
    showing(campaignId);
    const mine = ++latestChange;
    set({ error: null, loading: true });
    try {
      await apiClient.post(`/api/characters/${encodeURIComponent(characterId)}/assign/${encodeURIComponent(campaignId)}`, {});
      characterReplaced(campaignId);

      // Rehydrate character state after assignment
      // This fetches the updated world-state.json to show assigned character
      const data = await apiClient.get<{
        character: CyberpunkCharacter | null;
        source_character_id: string | null;
        campaign_character_id: string | null;
      }>(`/api/game/character/${encodeURIComponent(campaignId)}`);

      if (mine !== latestChange) return;
      latestFetch++;
      set({
        activeCharacter: data.character,
        sourceCharacterId: data.source_character_id ?? null,
        campaignCharacterId: data.campaign_character_id ?? null,
        loading: false,
      });
    } catch (err) {
      if (mine === latestChange) set({ loading: false });
      // Surface 409 conflict directly -- the caught err is already an ApiError
      // with status, message, and data properties intact from apiClient
      if (err instanceof ApiError && err.status === 409) {
        throw err;
      }
      const errorMessage = err instanceof Error ? err.message : 'Failed to assign character';
      if (mine === latestChange) set({ error: errorMessage });
      throw new Error(errorMessage);
    }
  },

  unassignCharacter: async (campaignId: string) => {
    showing(campaignId);
    const mine = ++latestChange;
    set({ error: null, loading: true });
    try {
      await apiClient.post(`/api/campaigns/${encodeURIComponent(campaignId)}/unassign-character`, {});
      characterReplaced(campaignId, true);
      if (mine !== latestChange) return;
      latestFetch++;
      set({
        activeCharacter: null,
        sourceCharacterId: null,
        campaignCharacterId: null,
        loading: false,
      });
    } catch (err) {
      const errorMessage = err instanceof Error ? err.message : 'Failed to unassign character';
      if (mine === latestChange) set({ error: errorMessage, loading: false });
      throw new Error(errorMessage);
    }
  },

  exportCharacter: async (campaignId: string) => {
    set({ error: null });
    try {
      const newCharacter = await apiClient.post<LibraryCharacter>(
        `/api/campaigns/${encodeURIComponent(campaignId)}/export-character`,
        {}
      );

      // Refresh library after export to show new entry
      const { fetchLibraryCharacters } = useCharacterLibraryStore.getState();
      await fetchLibraryCharacters();

      return newCharacter;
    } catch (err) {
      const errorMessage = err instanceof Error ? err.message : 'Failed to export character';
      set({ error: errorMessage });
      // Propagate to component for toast notification
      throw new Error(errorMessage);
    }
  },

  clear: () => {
    showing(null);
    set({ activeCharacter: null, sourceCharacterId: null, campaignCharacterId: null, loading: false, error: null });
  },

  applyCharacterFieldDelta: (field, delta) =>
    set((s) => {
      if (!s.activeCharacter) return s;
      if (field === 'character.hp') {
        const hp = s.activeCharacter.hp ?? {};
        const max = hp.max ?? Infinity;
        return { activeCharacter: { ...s.activeCharacter, hp: { ...hp, current: Math.max(0, Math.min(max, (hp.current ?? 0) + delta)) } } };
      }
      return s;
    }),
}));
