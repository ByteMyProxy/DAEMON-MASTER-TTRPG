import { useEffect, useRef, useState, useCallback } from 'react';
import { ArrowLeft, Plus, Trash2, Pencil } from 'lucide-react';
import type { LibraryCharacter } from '@shared/types/character';
import type { CampaignMetadata } from '@shared/types/campaign';
import { useCharacterStore } from '@/state/characterStore';
import { useCharacterLibraryStore } from '@/state/characterLibraryStore';
import { useCampaignStore } from '@/state/campaignStore';
import { useCombatStore } from '@/state/combatStore';
import { CampaignCard } from '@/components/dashboard/CampaignCard';
import { useWindowManagerStore } from '@/state/windowManagerStore';
import { useWindowContext } from '@/components/layout/WindowFrame';
import { useGMContextStore } from '@/state/gmContextStore';
import { useInventoryStore } from '@/state/inventoryStore';
import { useFollowCombatStatus } from '@/lib/useFollowCombatStatus';
import { DeleteConfirmDialog } from '@/components/dashboard/DeleteConfirmDialog';
import { CharacterEmptyState } from '@/components/character/CharacterEmptyState';
import { CharacterSheet } from '@/components/character/CharacterSheet';
import { DeleteCharacterDialog } from '@/components/character/DeleteCharacterDialog';
import { UnassignCharacterDialog } from '@/components/character/UnassignCharacterDialog';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { nightMarketChanged } from '@/lib/nightMarket';
import { streetEncounterChanged } from '@/lib/streetEncounterChanges';
import { CharacterCreatePage } from './CharacterCreatePage';
import { CoreGate } from '@/components/onboarding/CoreGate';

interface CharacterPageProps {
  defaultTab?: string
  campaignId?: string
  /** A character of the library. */
  characterId?: string
  /** Changes with every link that is pressed, so the same link works again. */
  opened?: string
}

export function CharacterPage({ defaultTab, campaignId: linkedCampaignId, characterId: linkedCharacterId, opened }: CharacterPageProps = {}) {
  const [wizardState, setWizardState] = useState<{ mode: 'create' | 'edit'; editId?: string } | null>(null);

  const { campaignId: heldCampaignId, activeCharacter, sourceCharacterId, campaignCharacterId, loading, error, fetchCharacter, clear, exportCharacter, unassignCharacter } = useCharacterStore();
  const { libraryCharacters, loading: libraryLoading, error: libraryError, fetchLibraryCharacters } = useCharacterLibraryStore();
  const { campaigns, activeCampaign, fetchCampaigns, activateCampaign } = useCampaignStore();

  const [selectedCampaignId, setSelectedCampaignId] = useState<string | null>(null);
  const [selectedLibraryChar, setSelectedLibraryChar] = useState<LibraryCharacter | null>(null);
  const [campaignDeleteTarget, setCampaignDeleteTarget] = useState<CampaignMetadata | null>(null);
  const openWindow = useWindowManagerStore((s) => s.openWindow);

  const { windowId, pushHistory } = useWindowContext();
  const historyEntry = useWindowManagerStore(s => {
    const w = s.windows.find(win => win.id === windowId);
    if (!w || w.historyIndex < 0) return null;
    return w.history[w.historyIndex] ?? null;
  });
  const { registerContext, unregisterContext } = useGMContextStore();
  const { items: inventoryItems, fetchInventory } = useInventoryStore();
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
  // Another window assigned a character to another campaign: this page goes back to the one it shows.
  useEffect(() => {
    if (selectedCampaignId && useCharacterStore.getState().campaignId !== selectedCampaignId) void fetchCharacter(selectedCampaignId);
  }, [heldCampaignId, selectedCampaignId, fetchCharacter]);

  // Push initial 'library' history entry once on mount — only for fresh windows.
  // Restored windows already have a history stack; unconditionally pushing 'library'
  // would append to it (not prepend), making historyEntry === 'library' and
  // resetting the view back to the library list instead of the restored route.
  useEffect(() => {
    const w = useWindowManagerStore.getState().windows.find((win) => win.id === windowId);
    if (w && w.historyIndex >= 0) return; // restored window — preserve existing history
    pushHistory('library');
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // Each link (`openWindow`) is followed once, the first one too (#117). The shown route is asked for now, since the effect
  // above may have pushed one; the same route is not pushed again. A character that is gone changes nothing.
  const followed = useRef<string | null>(null);
  useEffect(() => {
    const char = useCharacterLibraryStore.getState().libraryCharacters.find((c) => c.id === linkedCharacterId);
    const route = linkedCampaignId ? `campaign:${linkedCampaignId}` : char ? `lib:${char.id}` : null;
    const link = `${route}/${opened ?? ''}`;
    if (!route || followed.current === link) return;
    followed.current = link;
    setSelectedCampaignId(linkedCampaignId ?? null); // the campaign shown can have been cleared under its own route
    setSelectedLibraryChar(linkedCampaignId ? null : char ?? null);
    const w = useWindowManagerStore.getState().windows.find((win) => win.id === windowId);
    if (w?.history[w.historyIndex] !== route) pushHistory(route);
  }, [linkedCampaignId, linkedCharacterId, opened]); // eslint-disable-line react-hooks/exhaustive-deps

  // Sync view from back/forward navigation
  useEffect(() => {
    if (historyEntry === null) return;
    if (historyEntry === 'library') {
      setSelectedCampaignId(null);
      setSelectedLibraryChar(null);
    } else if (historyEntry.startsWith('campaign:')) {
      setSelectedCampaignId(historyEntry.slice('campaign:'.length));
      setSelectedLibraryChar(null);
    } else if (historyEntry.startsWith('lib:')) {
      const charId = historyEntry.slice('lib:'.length);
      const char = useCharacterLibraryStore.getState().libraryCharacters.find(c => c.id === charId);
      if (char) {
        setSelectedLibraryChar(char);
        setSelectedCampaignId(null);
      }
    }
  }, [historyEntry]);

  const navigateToCampaign = useCallback((id: string | null) => {
    setSelectedCampaignId(id);
    pushHistory(id ? `campaign:${id}` : 'library');
  }, [pushHistory]);

  const navigateToLibraryChar = useCallback((char: LibraryCharacter | null) => {
    setSelectedLibraryChar(char);
    pushHistory(char ? `lib:${char.id}` : 'library');
  }, [pushHistory]);

  // Fetch inventory when a campaign character is loaded so GM context includes gear
  const characterIdForInventory = campaignCharacterId ?? sourceCharacterId;
  useEffect(() => {
    if (characterIdForInventory) void fetchInventory(characterIdForInventory);
  }, [characterIdForInventory, fetchInventory]);

  // Register active campaign character in GM context for AI awareness; another campaign's sheet is not for this GM (#742)
  const forGM = useCampaignStore((s) => s.activeCampaign?.id) === selectedCampaignId;
  useEffect(() => {
    if (!activeCharacter || !forGM) {
      unregisterContext('character');
      return;
    }

    // Group equipped items by category for the GM
    const equipped = inventoryItems.filter(i => i.equipped === 1 && i.character_id === characterIdForInventory);
    const equippedByCategory = equipped.reduce<Record<string, string[]>>((acc, item) => {
      (acc[item.item_category] ??= []).push(item.item_name);
      return acc;
    }, {});

    registerContext('character', {
      name: activeCharacter.name,
      role: activeCharacter.role,
      handle: activeCharacter.handle,
      stats: activeCharacter.stats,
      hp: activeCharacter.hp,
      money: activeCharacter.money,
      ...(Object.keys(equippedByCategory).length > 0 && { equipped: equippedByCategory }),
    });
    return () => { unregisterContext('character'); };
  }, [activeCharacter, forGM, characterIdForInventory, inventoryItems, registerContext, unregisterContext]);

  // #292: install and therapy change Humanity on the server; refetch the character shown, and the fight (#317:
  // an open Attack form follows a Cyberarm or a BODY implant that came or went).
  const refreshCampaignCharacter = useCallback(async () => {
    if (!selectedCampaignId) return;
    nightMarketChanged(); // a therapy or an operation takes its time (#121)
    streetEncounterChanged(selectedCampaignId); // #638
    await fetchCharacter(selectedCampaignId);
    if (useCampaignStore.getState().activeCampaign?.id === selectedCampaignId) await useCombatStore.getState().refreshFight(selectedCampaignId);
  }, [selectedCampaignId, fetchCharacter]);
  useFollowCombatStatus(selectedCampaignId);
  const refreshLibraryCharacter = useCallback(async () => {
    const id = selectedLibraryChar?.id;
    if (!id) return;
    await fetchLibraryCharacters();
    const fresh = useCharacterLibraryStore.getState().libraryCharacters.find((c) => c.id === id);
    if (fresh) setSelectedLibraryChar(fresh);
  }, [selectedLibraryChar?.id, fetchLibraryCharacters]);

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
      <CoreGate feature="Character creation" onBack={() => setWizardState(null)}>
        <CharacterCreatePage
          editId={wizardState.editId}
          onDone={() => setWizardState(null)}
        />
      </CoreGate>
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
              onClick={() => navigateToCampaign(null)}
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
              onClick={() => navigateToLibraryChar(null)}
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
              onClick={() => openWindow('createCampaign')}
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
        <div className="rounded-none border border-danger/50 bg-danger/10 p-3">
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
          <CoreGate feature="Character sheets">
            <CharacterSheet
              character={activeCharacter}
              characterId={characterIdForInventory ?? undefined}
              campaignId={selectedCampaignId ?? undefined}
              defaultTab={defaultTab}
              opened={opened}
              onCharacterChanged={refreshCampaignCharacter}
              hlActionsEnabled={campaignCharacterId != null}
            />
          </CoreGate>
        </>
      )}

      {showingCampaignDetail && !activeCharacter && !loading && (
        <CharacterEmptyState variant="no-campaign-character" campaignId={selectedCampaignId ?? undefined} onCreateCharacter={() => setWizardState({ mode: 'create' })} />
      )}

      {/* Library character detail view */}
      {showingLibraryDetail && (
        <CoreGate feature="Character sheets">
          <CharacterSheet
            key={selectedLibraryChar!.id}
            character={selectedLibraryChar!.data}
            characterId={selectedLibraryChar!.id}
            onCharacterChanged={refreshLibraryCharacter}
          />
        </CoreGate>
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
                onViewCharacter={(id) => navigateToCampaign(id)}
                onAssign={(id) => openWindow('assignCharacter', { campaignId: id })}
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
                onClick={() => navigateToLibraryChar(character)}
                className="rounded-none border border-border bg-surface p-4 hover:border-neon-cyan/50 transition-colors cursor-pointer"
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
