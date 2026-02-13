import { create } from 'zustand';
import { apiClient } from '@/lib/api';
import type { LibraryCharacter, CyberpunkCharacter } from '@shared/types/character';

interface CharacterLibraryState {
  libraryCharacters: LibraryCharacter[];
  loading: boolean;
  error: string | null;
  fetchLibraryCharacters: () => Promise<void>;
  createCharacter: (data: CyberpunkCharacter) => Promise<LibraryCharacter>;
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
      set({ error: 'Failed to save character. Please try again.', loading: false });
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
