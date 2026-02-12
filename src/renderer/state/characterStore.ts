import { create } from 'zustand';
import { apiClient } from '@/lib/api';
import type { CyberpunkCharacter, CharacterSummary } from '@shared/types/character';
import type { ReputationState, CorpoHeatState } from '@shared/types/session';

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

interface CharacterState {
  characters: CharacterSummary[];
  activeCharacter: CyberpunkCharacter | null;
  reputation: ReputationState | null;
  corpoHeat: CorpoHeatState | null;
  loading: boolean;
  error: string | null;
  fetchCharacters: () => Promise<void>;
  fetchCharacter: (campaignId: string) => Promise<void>;
  clear: () => void;
}

export const useCharacterStore = create<CharacterState>((set) => ({
  characters: [],
  activeCharacter: null,
  reputation: null,
  corpoHeat: null,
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
    set({ loading: true, error: null });
    try {
      const data = await apiClient.get<{
        character: CyberpunkCharacter | null;
        reputation: ReputationState;
        corpo_heat: CorpoHeatState;
      }>(`/api/game/character/${encodeURIComponent(campaignId)}`);
      set({
        activeCharacter: data.character,
        reputation: data.reputation,
        corpoHeat: data.corpo_heat,
        loading: false,
      });
    } catch (err) {
      set({ error: err instanceof Error ? err.message : 'Failed to fetch character', loading: false });
    }
  },

  clear: () => set({
    activeCharacter: null,
    reputation: null,
    corpoHeat: null,
    error: null,
  }),
}));
