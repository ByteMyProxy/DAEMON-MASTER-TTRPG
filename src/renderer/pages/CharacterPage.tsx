import { useEffect } from 'react';
import { useCharacterStore } from '@/state/characterStore';
import { useCampaignStore } from '@/state/campaignStore';
import { CharacterCard } from '@/components/character/CharacterCard';
import { CharacterEmptyState } from '@/components/character/CharacterEmptyState';
import { CharacterSheet } from '@/components/character/CharacterSheet';

export function CharacterPage() {
  const { characters, activeCharacter, reputation, corpoHeat, loading, error, fetchCharacters, fetchCharacter, clear } = useCharacterStore();
  const { activeCampaign, activateCampaign } = useCampaignStore();

  useEffect(() => {
    fetchCharacters();
  }, [fetchCharacters]);

  useEffect(() => {
    if (activeCampaign) {
      fetchCharacter(activeCampaign.id);
    } else {
      clear();
    }
  }, [activeCampaign, fetchCharacter, clear]);

  return (
    <div className="p-6 space-y-6 h-full overflow-y-auto">
      <h2 className="text-2xl font-bold text-text">Character Sheet</h2>

      {error && (
        <div className="rounded-md border border-danger/50 bg-danger/10 p-3">
          <p className="text-sm text-danger">{error}</p>
        </div>
      )}

      {loading && !activeCharacter && characters.length === 0 && (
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

      {!activeCampaign && characters.length > 0 && (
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

      {!activeCampaign && !loading && characters.length === 0 && (
        <CharacterEmptyState variant="no-characters" />
      )}
    </div>
  );
}
