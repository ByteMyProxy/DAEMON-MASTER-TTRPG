import { create } from 'zustand';
import { apiClient, ApiError } from '@/lib/api';
import { CREATION_ERRORS } from '@shared/schemas/moneyLimits';
import { VEHICLE_ERRORS } from '@shared/data/vehicles';
import { UNKNOWN_SHIELD_ERROR } from '@shared/data/creationPurchases';
import type { LibraryCharacter, CyberpunkCharacter } from '@shared/types/character';
import { SHEET_ERRORS } from '@shared/data/sheetNotes';
import { ROLE_RANK_ERRORS } from '@shared/rules/roleRanks';

/** #473/#476 (C4): fixed server texts a refused create shows as is (a Set of known texts; never a server message). */
const CREATE_REFUSALS: ReadonlySet<string> = new Set([
  CREATION_ERRORS.BUDGET, CREATION_ERRORS.TOO_MANY_ITEMS, CREATION_ERRORS.RULES, CREATION_ERRORS.PATRON, CREATION_ERRORS.KIT, CREATION_ERRORS.QUALITY,
  SHEET_ERRORS.HP_MAX,
  UNKNOWN_SHIELD_ERROR, VEHICLE_ERRORS.CREATION,
]);

interface CharacterLibraryState {
  libraryCharacters: LibraryCharacter[];
  loading: boolean;
  error: string | null;
  fetchLibraryCharacters: () => Promise<void>;
  createCharacter: (data: CyberpunkCharacter) => Promise<LibraryCharacter>;
  updateCharacter: (id: string, data: CyberpunkCharacter) => Promise<LibraryCharacter>;
  deleteCharacter: (id: string) => Promise<void>;
}

export const useCharacterLibraryStore = create<CharacterLibraryState>((set, get) => ({
  libraryCharacters: [],
  loading: false,
  error: null,

  fetchLibraryCharacters: async () => {
    set({ loading: true, error: null });
    try {
      const libraryCharacters = await apiClient.get<LibraryCharacter[]>('/api/characters');
      set({ libraryCharacters, loading: false });
    } catch (err) {
      console.error('fetchLibraryCharacters:', err);
      set({ error: 'Failed to load characters. Please try again.', loading: false });
    }
  },

  createCharacter: async (data: CyberpunkCharacter) => {
    set({ loading: true, error: null });
    try {
      const created = await apiClient.post<LibraryCharacter>('/api/characters', { data });
      set((state) => ({
        libraryCharacters: [...state.libraryCharacters, created],
        loading: false,
      }));
      return created;
    } catch (err) {
      console.error('createCharacter:', err);
      // #473/#476: the server's fixed creation refusals are shown as is; any other failure keeps the generic text.
      const known = err instanceof ApiError && CREATE_REFUSALS.has(err.message);
      set({ error: known ? (err as ApiError).message : 'Failed to save character. Please try again.', loading: false });
      throw err;
    }
  },

  updateCharacter: async (id: string, data: CyberpunkCharacter) => {
    set({ loading: true, error: null });
    try {
      const updated = await apiClient.put<LibraryCharacter>(
        `/api/characters/${encodeURIComponent(id)}`,
        { data }
      );
      set((state) => ({
        libraryCharacters: state.libraryCharacters.map((c) =>
          c.id === id ? updated : c
        ),
        loading: false,
      }));
      return updated;
    } catch (err) {
      console.error('updateCharacter:', err);
      const known = err instanceof ApiError && [ROLE_RANK_ERRORS.LOW, ROLE_RANK_ERRORS.SEVERAL].find((text) => text === err.message);
      set({ error: known || 'Failed to update character. Please try again.', loading: false });
      throw err;
    }
  },

  deleteCharacter: async (id: string) => {
    set({ loading: true, error: null });
    try {
      await apiClient.delete(`/api/characters/${encodeURIComponent(id)}`);
      set((state) => ({
        libraryCharacters: state.libraryCharacters.filter((c) => c.id !== id),
        loading: false,
      }));
    } catch (err) {
      console.error('deleteCharacter:', err);
      set({ error: 'Failed to delete character. Please try again.', loading: false });
      throw err;
    }
  },
}));
