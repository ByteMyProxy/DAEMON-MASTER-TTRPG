import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { ArrowLeft } from 'lucide-react';
import type { LibraryCharacter } from '@shared/types/character';
import { useCharacterStore } from '@/state/characterStore';
import { useCharacterLibraryStore } from '@/state/characterLibraryStore';
import { useCampaignStore } from '@/state/campaignStore';
import { CharacterCard } from '@/components/character/CharacterCard';
import { CharacterEmptyState } from '@/components/character/CharacterEmptyState';
import { CharacterSheet } from '@/components/character/CharacterSheet';
import { Button } from '@/components/ui/button';

export function CharacterPage() {
  const navigate = useNavigate();
  const { characters, activeCharacter, reputation, corpoHeat, loading, error, fetchCharacters, fetchCharacter, clear } = useCharacterStore();
  const { libraryCharacters, loading: libraryLoading, error: libraryError, fetchLibraryCharacters } = useCharacterLibraryStore();
  const { activeCampaign, activateCampaign, deactivateCampaign } = useCampaignStore();
  const [selectedLibraryChar, setSelectedLibraryChar] = useState<LibraryCharacter | null>(null);

  useEffect(() => {
    fetchCharacters();
    fetchLibraryCharacters();
  }, [fetchCharacters, fetchLibraryCharacters]);

  useEffect(() => {
    if (activeCampaign) {
      fetchCharacter(activeCampaign.id);
    } else {
      clear();
    }
  }, [activeCampaign, fetchCharacter, clear]);

  const displayError = error || libraryError;
  const isLoading = loading || libraryLoading;
  const hasNoCharacters = characters.length === 0 && libraryCharacters.length === 0;
  const showingDetail = activeCampaign || selectedLibraryChar;
  const showingLibrary = !activeCampaign && !selectedLibraryChar;

  return (
    <div className="p-6 space-y-6 h-full overflow-y-auto">
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-3">
          {showingDetail && (
            <Button
              variant="ghost"
              size="sm"
              onClick={() => {
                deactivateCampaign();
                setSelectedLibraryChar(null);
              }}
              className="text-text-muted hover:text-neon-cyan"
            >
              <ArrowLeft className="w-4 h-4 mr-1" />
              Library
            </Button>
          )}
          <h2 className="text-2xl font-bold text-text">
            {showingDetail ? 'Character Sheet' : 'Character Library'}
          </h2>
        </div>
        {showingLibrary && (
          <Button onClick={() => navigate('/character/create')}>
            Create Character
          </Button>
        )}
      </div>

      {displayError && (
        <div className="rounded-md border border-danger/50 bg-danger/10 p-3">
          <p className="text-sm text-danger">{displayError}</p>
        </div>
      )}

      {isLoading && !activeCharacter && hasNoCharacters && (
        <div className="flex items-center justify-center py-20">
          <p className="text-text-muted">Loading characters...</p>
        </div>
      )}

      {activeCampaign && activeCharacter && (
        <CharacterSheet
          character={activeCharacter}
          reputation={reputation}
          corpoHeat={corpoHeat}
        />
      )}

      {activeCampaign && !activeCharacter && !loading && (
        <CharacterEmptyState variant="no-campaign-character" />
      )}

      {selectedLibraryChar && !activeCampaign && (
        <CharacterSheet
          character={selectedLibraryChar.data}
          reputation={null}
          corpoHeat={null}
        />
      )}

      {showingLibrary && characters.length > 0 && (
        <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
          {characters.map((character) => (
            <CharacterCard
              key={character.campaign_id}
              character={character}
              isActive={false}
              onActivate={activateCampaign}
            />
          ))}
        </div>
      )}

      {showingLibrary && libraryCharacters.length > 0 && (
        <>
          {characters.length > 0 && (
            <h3 className="text-lg font-bold text-text mt-4">Character Library</h3>
          )}
          <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
            {libraryCharacters.map((character) => (
              <div
                key={character.id}
                onClick={() => setSelectedLibraryChar(character)}
                className="rounded-lg border border-border bg-surface p-4 hover:border-neon-cyan/50 transition-colors cursor-pointer"
              >
                <h4 className="font-bold text-text">{character.name}</h4>
                <p className="text-sm text-neon-cyan">{character.data.role}</p>
                {character.data.handle && (
                  <p className="text-xs text-text-muted mt-1">"{character.data.handle}"</p>
                )}
                <p className="text-xs text-text-muted mt-2">
                  Created {new Date(character.created_at).toLocaleDateString()}
                </p>
              </div>
            ))}
          </div>
        </>
      )}

      {showingLibrary && !isLoading && hasNoCharacters && (
        <CharacterEmptyState variant="no-characters" />
      )}
    </div>
  );
}
