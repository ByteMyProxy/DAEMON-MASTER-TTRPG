import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { ArrowLeft, Trash2, Pencil } from 'lucide-react';
import type { LibraryCharacter } from '@shared/types/character';
import { useCharacterStore } from '@/state/characterStore';
import { useCharacterLibraryStore } from '@/state/characterLibraryStore';
import { useCampaignStore } from '@/state/campaignStore';
import { CharacterCard } from '@/components/character/CharacterCard';
import { CharacterEmptyState } from '@/components/character/CharacterEmptyState';
import { CharacterSheet } from '@/components/character/CharacterSheet';
import { AssignCharacterDialog } from '@/components/character/AssignCharacterDialog';
import { DeleteCharacterDialog } from '@/components/character/DeleteCharacterDialog';
import { UnassignCharacterDialog } from '@/components/character/UnassignCharacterDialog';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';

export function CharacterPage() {
  const navigate = useNavigate();
  const { characters, activeCharacter, reputation, corpoHeat, loading, error, fetchCharacters, fetchCharacter, clear, exportCharacter, unassignCharacter } = useCharacterStore();
  const { libraryCharacters, loading: libraryLoading, error: libraryError, fetchLibraryCharacters } = useCharacterLibraryStore();
  const { activeCampaign, activateCampaign, deactivateCampaign } = useCampaignStore();
  const [selectedLibraryChar, setSelectedLibraryChar] = useState<LibraryCharacter | null>(null);
  const [assignDialogOpen, setAssignDialogOpen] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<LibraryCharacter | null>(null);
  const [unassigning, setUnassigning] = useState(false);
  const [unassignDialogOpen, setUnassignDialogOpen] = useState(false);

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

  async function handleExport() {
    if (!activeCampaign) return;
    setExporting(true);
    try {
      await exportCharacter(activeCampaign.id);
      // Success feedback shown via store
    } catch {
      // Error shown via store
    } finally {
      setExporting(false);
    }
  }

  async function handleUnassign() {
    if (!activeCampaign) return;
    setUnassigning(true);
    try {
      await unassignCharacter(activeCampaign.id);
      await useCampaignStore.getState().fetchCampaigns();
    } catch {
      // Error shown via store
    } finally {
      setUnassigning(false);
    }
  }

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
        <>
          <div className="flex justify-end gap-2 mb-4">
            <Button
              onClick={() => setUnassignDialogOpen(true)}
              variant="outline"
              className="border-danger/50 text-danger hover:bg-danger/10"
            >
              Unassign Character
            </Button>
            <Button onClick={handleExport} disabled={exporting} variant="outline">
              {exporting ? 'Exporting...' : 'Export to Library'}
            </Button>
          </div>
          <CharacterSheet
            character={activeCharacter}
            reputation={reputation}
            corpoHeat={corpoHeat}
          />
        </>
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
        <>
          <h3 className="text-lg font-bold text-text">Campaign Characters</h3>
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
          </>
      )}

      {showingLibrary && libraryCharacters.length > 0 && (
        <>
          {characters.length > 0 && (
            <h3 className="text-lg font-bold text-text mt-4">Character Library</h3>
          )}
          <div className="flex justify-end mb-4">
            <Button onClick={() => setAssignDialogOpen(true)} disabled={!activeCampaign}>
              Assign to Campaign
            </Button>
          </div>
          <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
            {libraryCharacters.map((character) => (
              <div
                key={character.id}
                onClick={() => setSelectedLibraryChar(character)}
                className="rounded-lg border border-border bg-surface p-4 hover:border-neon-cyan/50 transition-colors cursor-pointer"
              >
                <div className="flex items-start justify-between">
                  <h4 className="font-bold text-text">{character.name}</h4>
                  <div className="flex gap-1">
                    <Badge>{character.data.role}</Badge>
                    {character.origin === 'template' && (
                      <Badge variant="template">Created</Badge>
                    )}
                    {character.origin === 'exported' && (
                      <Badge variant="exported">Exported</Badge>
                    )}
                  </div>
                </div>
                {character.data.handle && (
                  <p className="text-xs text-text-muted mt-1">"{character.data.handle}"</p>
                )}
                <div className="flex items-center justify-between mt-3">
                  <p className="text-xs text-text-muted">
                    Created {new Date(character.created_at).toLocaleDateString()}
                  </p>
                  <div className="flex gap-1">
                    <Button
                      variant="ghost"
                      size="sm"
                      onClick={(e) => { e.stopPropagation(); navigate(`/character/create/${character.id}`); }}
                      className="text-text-muted hover:text-neon-cyan hover:bg-neon-cyan/10 h-7 w-7 p-0"
                    >
                      <Pencil className="w-3 h-3" />
                    </Button>
                    <Button
                      variant="ghost"
                      size="sm"
                      onClick={(e) => { e.stopPropagation(); setDeleteTarget(character); }}
                      className="text-text-muted hover:text-danger hover:bg-danger/10 h-7 w-7 p-0"
                    >
                      <Trash2 className="w-3 h-3" />
                    </Button>
                  </div>
                </div>
              </div>
            ))}
          </div>
        </>
      )}

      {showingLibrary && !isLoading && hasNoCharacters && (
        <CharacterEmptyState variant="no-characters" />
      )}

      <AssignCharacterDialog
        open={assignDialogOpen}
        onOpenChange={setAssignDialogOpen}
        campaignId={activeCampaign?.id || ''}
      />
      <DeleteCharacterDialog
        character={deleteTarget}
        open={!!deleteTarget}
        onOpenChange={(v) => { if (!v) setDeleteTarget(null); }}
      />
      <UnassignCharacterDialog
        characterName={activeCharacter?.name ?? ''}
        campaignName={activeCampaign?.name ?? ''}
        open={unassignDialogOpen}
        onOpenChange={setUnassignDialogOpen}
        onConfirm={handleUnassign}
      />
    </div>
  );
}
