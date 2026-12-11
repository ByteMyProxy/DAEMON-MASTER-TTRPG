import { create } from 'zustand';
import { apiClient, ApiError } from '@/lib/api';
import { CREATION_ERRORS } from '@shared/schemas/moneyLimits';
import type { LibraryCharacter, CyberpunkCharacter } from '@shared/types/character';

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
      // #473: the server's fixed budget refusal is shown as is; any other failure keeps the generic text.
      const budget = err instanceof ApiError && err.message === CREATION_ERRORS.BUDGET;
      set({ error: budget ? CREATION_ERRORS.BUDGET : 'Failed to save character. Please try again.', loading: false });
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
      set({ error: 'Failed to update character. Please try again.', loading: false });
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
