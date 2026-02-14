import { useCallback, useEffect } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { useCharacterLibraryStore } from '@/state/characterLibraryStore';
import { useCharacterStore } from '@/state/characterStore';
import { useCampaignStore } from '@/state/campaignStore';
import { WizardShell } from '@/components/character/create/WizardShell';
import type { CyberpunkCharacter } from '@shared/types/character';

export function CharacterCreatePage() {
  const { id } = useParams<{ id?: string }>();
  const navigate = useNavigate();
  const { createCharacter, updateCharacter, libraryCharacters, fetchLibraryCharacters } = useCharacterLibraryStore();

  useEffect(() => {
    if (id && libraryCharacters.length === 0) {
      fetchLibraryCharacters();
    }
  }, [id, libraryCharacters.length, fetchLibraryCharacters]);

  const editCharacter = id ? libraryCharacters.find((c) => c.id === id) ?? null : null;

  const handleComplete = useCallback(
    async (character: Partial<CyberpunkCharacter>) => {
      if (!character.name || !character.role) return;
      try {
        if (id && editCharacter) {
          await updateCharacter(id, character as CyberpunkCharacter);
        } else {
          const activeCampaign = useCampaignStore.getState().activeCampaign;
          const newCharacter = await createCharacter(character as CyberpunkCharacter);

          if (activeCampaign && !activeCampaign.character_name && newCharacter) {
            await useCharacterStore.getState().assignCharacter(newCharacter.id, activeCampaign.id);
          }
        }
        navigate('/character');
      } catch {
        // Error is set in the store
      }
    },
    [id, editCharacter, createCharacter, updateCharacter, navigate]
  );

  const handleCancel = useCallback(() => {
    navigate('/character');
  }, [navigate]);

  // If editing, wait for character data to load
  if (id && !editCharacter) {
    return (
      <div className="bg-void text-text font-mono h-full overflow-y-auto">
        <div className="p-6">
          <p className="text-text-muted">Loading character...</p>
        </div>
      </div>
    );
  }

  return (
    <div className="bg-void text-text font-mono h-full overflow-y-auto">
      <div className="p-6 space-y-6">
        <h2 className="text-2xl font-bold text-neon-cyan">
          {id ? 'Edit Character' : 'Create Character'}
        </h2>
        <WizardShell
          onComplete={handleComplete}
          onCancel={handleCancel}
          initialCharacter={editCharacter?.data}
          editMode={!!id}
        />
      </div>
    </div>
  );
}
