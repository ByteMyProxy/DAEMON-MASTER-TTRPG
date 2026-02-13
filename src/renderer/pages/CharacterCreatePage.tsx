import { useCallback } from 'react';
import { useNavigate } from 'react-router-dom';
import { useCharacterLibraryStore } from '@/state/characterLibraryStore';
import { WizardShell } from '@/components/character/create/WizardShell';
import type { CyberpunkCharacter } from '@shared/types/character';

export function CharacterCreatePage() {
  const navigate = useNavigate();
  const { createCharacter } = useCharacterLibraryStore();

  const handleComplete = useCallback(
    async (character: Partial<CyberpunkCharacter>) => {
      if (!character.name || !character.role) return;
      try {
        await createCharacter(character as CyberpunkCharacter);
        navigate('/character');
      } catch {
        // Error is set in the store
      }
    },
    [createCharacter, navigate]
  );

  const handleCancel = useCallback(() => {
    navigate('/character');
  }, [navigate]);

  return (
    <div className="bg-void text-text font-mono h-full overflow-y-auto">
      <div className="p-6 space-y-6">
        <h2 className="text-2xl font-bold text-neon-cyan">Create Character</h2>
        <WizardShell onComplete={handleComplete} onCancel={handleCancel} />
      </div>
    </div>
  );
}
