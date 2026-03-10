import { useEffect, useRef, useState } from 'react';
import { ArrowLeft, Plus, Trash2, Pencil } from 'lucide-react';
import type { LibraryCharacter } from '@shared/types/character';
import type { CampaignMetadata } from '@shared/types/campaign';
import { useCharacterStore } from '@/state/characterStore';
import { useCharacterLibraryStore } from '@/state/characterLibraryStore';
import { useCampaignStore } from '@/state/campaignStore';
import { CampaignCard } from '@/components/dashboard/CampaignCard';
import { CreateCampaignDialog } from '@/components/dashboard/CreateCampaignDialog';
import { DeleteConfirmDialog } from '@/components/dashboard/DeleteConfirmDialog';
import { CharacterEmptyState } from '@/components/character/CharacterEmptyState';
import { CharacterSheet } from '@/components/character/CharacterSheet';
import { AssignCharacterDialog } from '@/components/character/AssignCharacterDialog';
import { DeleteCharacterDialog } from '@/components/character/DeleteCharacterDialog';
import { UnassignCharacterDialog } from '@/components/character/UnassignCharacterDialog';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { CharacterCreatePage } from './CharacterCreatePage';

interface CharacterPageProps {
  defaultTab?: string
  campaignId?: string
}

export function CharacterPage({ defaultTab, campaignId: initialCampaignId }: CharacterPageProps = {}) {
  const [wizardState, setWizardState] = useState<{ mode: 'create' | 'edit'; editId?: string } | null>(null);

  const { activeCharacter, libraryCharacterId, reputation, corpoHeat, loading, error, fetchCharacter, clear, exportCharacter, unassignCharacter } = useCharacterStore();
  const { libraryCharacters, loading: libraryLoading, error: libraryError, fetchLibraryCharacters } = useCharacterLibraryStore();
  const { campaigns, activeCampaign, fetchCampaigns, activateCampaign } = useCampaignStore();

  const [selectedCampaignId, setSelectedCampaignId] = useState<string | null>(null);
  const [selectedLibraryChar, setSelectedLibraryChar] = useState<LibraryCharacter | null>(null);
  const [assignTargetId, setAssignTargetId] = useState<string | null>(null);
  const [campaignDeleteTarget, setCampaignDeleteTarget] = useState<CampaignMetadata | null>(null);
  const [createOpen, setCreateOpen] = useState(false);
  const [assignDialogOpen, setAssignDialogOpen] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<LibraryCharacter | null>(null);
  const [unassigning, setUnassigning] = useState(false);
  const [unassignDialogOpen, setUnassignDialogOpen] = useState(false);

  useEffect(() => {
    fetchCampaigns();
    fetchLibraryCharacters();
  }, [fetchCampaigns, fetchLibraryCharacters]);

  useEffect(() => {
    if (selectedCampaignId) {
      fetchCharacter(selectedCampaignId);
    } else {
      clear();
    }
  }, [selectedCampaignId, fetchCharacter, clear]);

  const appliedInitialProps = useRef(false);
  useEffect(() => {
    if (!appliedInitialProps.current && initialCampaignId) {
      setSelectedCampaignId(initialCampaignId);
      appliedInitialProps.current = true;
    }
  }, [initialCampaignId]);

  const displayError = error || libraryError;
  const isLoading = loading || libraryLoading;
  const selectedCampaign = campaigns.find(c => c.id === selectedCampaignId) ?? null;
  const hasNoCharacters = campaigns.length === 0 && libraryCharacters.length === 0;
  const showingCampaignDetail = !!selectedCampaignId;
  const showingLibraryDetail = !selectedCampaignId && !!selectedLibraryChar;
  const showingLibrary = !selectedCampaignId && !selectedLibraryChar;

  async function handleExport() {
    if (!selectedCampaignId) return;
    setExporting(true);
    try {
      await exportCharacter(selectedCampaignId);
    } catch {
      // Error shown via store
    } finally {
      setExporting(false);
    }
  }

  async function handleUnassign() {
    if (!selectedCampaignId) return;
    setUnassigning(true);
    try {
      await unassignCharacter(selectedCampaignId);
      await useCampaignStore.getState().fetchCampaigns();
    } catch {
      // Error shown via store
    } finally {
      setUnassigning(false);
    }
  }

  // Show wizard inline when wizard state is active
  if (wizardState) {
    return (
      <CharacterCreatePage
        editId={wizardState.editId}
        onDone={() => setWizardState(null)}
      />
    );
  }

  return (
    <div className="p-6 space-y-6 h-full overflow-y-auto">
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-3">
          {showingCampaignDetail && (
            <Button
              variant="ghost"
              size="sm"
              onClick={() => setSelectedCampaignId(null)}
              className="text-text-muted hover:text-neon-cyan"
            >
              <ArrowLeft className="w-4 h-4 mr-1" />
              Campaigns
            </Button>
          )}
          {showingLibraryDetail && (
            <Button
              variant="ghost"
              size="sm"
              onClick={() => setSelectedLibraryChar(null)}
              className="text-text-muted hover:text-neon-cyan"
            >
              <ArrowLeft className="w-4 h-4 mr-1" />
              Library
            </Button>
          )}
          <h2 className="text-2xl font-bold text-text">
            {(showingCampaignDetail || showingLibraryDetail) ? 'Character Sheet' : 'Dossier'}
          </h2>
        </div>
        {showingLibrary && (
          <div className="flex gap-2">
            <Button
              variant="outline"
              onClick={() => setCreateOpen(true)}
              className="border-neon-cyan/50 text-neon-cyan hover:bg-neon-cyan/10"
            >
              <Plus className="w-4 h-4 mr-1" />
              New Campaign
            </Button>
            <Button onClick={() => setWizardState({ mode: 'create' })}>
              Create Character
            </Button>
          </div>
        )}
      </div>

      {displayError && (
        <div className="rounded-md border border-danger/50 bg-danger/10 p-3">
          <p className="text-sm text-danger">{displayError}</p>
        </div>
      )}

      {isLoading && !activeCharacter && hasNoCharacters && (
        <div className="flex items-center justify-center py-20">
          <p className="text-text-muted">Loading...</p>
        </div>
      )}

      {/* Campaign character detail view */}
      {showingCampaignDetail && activeCharacter && (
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
            characterId={libraryCharacterId ?? undefined}
            defaultTab={defaultTab}
          />
        </>
      )}

      {showingCampaignDetail && !activeCharacter && !loading && (
        <CharacterEmptyState variant="no-campaign-character" onCreateCharacter={() => setWizardState({ mode: 'create' })} />
      )}

      {/* Library character detail view */}
      {showingLibraryDetail && (
        <CharacterSheet
          character={selectedLibraryChar!.data}
          reputation={null}
          corpoHeat={null}
          characterId={selectedLibraryChar!.id}
        />
      )}

      {/* Campaigns section */}
      {showingLibrary && campaigns.length > 0 && (
        <>
          <h3 className="text-lg font-bold text-text">Campaigns</h3>
          <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
            {campaigns.map((campaign) => (
              <CampaignCard
                key={campaign.id}
                campaign={campaign}
                isActive={activeCampaign?.id === campaign.id}
                onActivate={activateCampaign}
                onDelete={(id) => { const t = campaigns.find(c => c.id === id); if (t) setCampaignDeleteTarget(t); }}
                onViewCharacter={(id) => setSelectedCampaignId(id)}
                onAssign={(id) => { setAssignTargetId(id); setAssignDialogOpen(true); }}
              />
            ))}
          </div>
        </>
      )}

      {/* Character Library section */}
      {showingLibrary && libraryCharacters.length > 0 && (
        <>
          {campaigns.length > 0 && (
            <h3 className="text-lg font-bold text-text mt-4">Character Library</h3>
          )}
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
                      onClick={(e) => { e.stopPropagation(); setWizardState({ mode: 'edit', editId: character.id }); }}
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
        <CharacterEmptyState variant="no-characters" onCreateCharacter={() => setWizardState({ mode: 'create' })} />
      )}

      {/* Dialogs */}
      <CreateCampaignDialog open={createOpen} onOpenChange={setCreateOpen} />
      <DeleteConfirmDialog
        campaign={campaignDeleteTarget}
        open={!!campaignDeleteTarget}
        onOpenChange={(v) => {
          if (!v) {
            if (campaignDeleteTarget?.id === selectedCampaignId) {
              setSelectedCampaignId(null);
            }
            setCampaignDeleteTarget(null);
          }
        }}
      />
      {assignTargetId && (
        <AssignCharacterDialog
          open={assignDialogOpen}
          onOpenChange={setAssignDialogOpen}
          campaignId={assignTargetId}
        />
      )}
      <DeleteCharacterDialog
        character={deleteTarget}
        open={!!deleteTarget}
        onOpenChange={(v) => { if (!v) setDeleteTarget(null); }}
      />
      <UnassignCharacterDialog
        characterName={activeCharacter?.name ?? ''}
        campaignName={selectedCampaign?.name ?? ''}
        open={unassignDialogOpen}
        onOpenChange={setUnassignDialogOpen}
        onConfirm={handleUnassign}
      />
    </div>
  );
}
