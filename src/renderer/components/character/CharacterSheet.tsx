import { useState, useEffect, useMemo } from 'react';
import { Tabs, TabsList, TabsTrigger, TabsContent } from '@/components/ui/tabs';
import { OverviewTab } from './tabs/OverviewTab';
import { SkillsTab } from './tabs/SkillsTab';
import { GearTab } from './tabs/GearTab';
import { CyberwareTab } from './tabs/CyberwareTab';
import { StatusTab } from './tabs/StatusTab';
import { CyberDeckTab } from './tabs/CyberDeckTab';
import { MarketPage } from '@/components/market/MarketPage';
import type { CyberpunkCharacter } from '@shared/types/character';
import { getProgramByName } from '@shared/data/GameDataLoader';
import { useCatalogStore } from '@/state/catalogStore';
import { useInventoryRows } from '@/lib/useInventoryRows';
import { showCyberdeckTab } from './tabs/deckView';
import { isGmControlled } from '@shared/rules/cyberpsychosis';
import { GmControlContext, GmControlNotice } from './GmControl';

interface CharacterSheetProps {
  character: CyberpunkCharacter;
  characterId?: string;
  campaignId?: string;
  defaultTab?: string;
  /** Changes with every link to the sheet: `defaultTab` is shown again. */
  opened?: string;
  /** Refetch the character after a Humanity change (cyberware install, therapy; #292). */
  onCharacterChanged?: () => void | Promise<void>;
  /** False hides Humanity Loss install and therapy (campaign view without a campaign character row; #292). */
  hlActionsEnabled?: boolean;
}

const VALID_TABS = ['overview', 'skills', 'gear', 'cyberware', 'cyberdeck', 'status', 'market'] as const;
export type ValidTab = typeof VALID_TABS[number];

function sanitizeTab(tab: string | undefined): ValidTab {
  return VALID_TABS.includes(tab as ValidTab) ? (tab as ValidTab) : 'overview';
}

const ROLE_COLORS: Record<string, string> = {
  Solo: 'neon-cyan',
  Netrunner: 'neon-green',
  Tech: 'amber',
  Medtech: 'neon-green',
  Media: 'primary',
  Rockerboy: 'danger',
  Nomad: 'warning',
  Cop: 'warning',
  Fixer: 'amber',
  Exec: 'primary',
};

function RoleBadge({ role }: { role: string }) {
  const color = ROLE_COLORS[role] ?? 'primary';
  return (
    <span className={`text-xs font-mono uppercase tracking-wider px-2 py-0.5 rounded-none border border-${color}/40 bg-${color}/10 text-${color}`}>
      {role}
    </span>
  );
}

export function CharacterSheet({ character, characterId, campaignId, defaultTab, opened, onCharacterChanged, hlActionsEnabled }: CharacterSheetProps) {
  const [activeTab, setActiveTab] = useState<ValidTab>(sanitizeTab(defaultTab));
  // Cyberdeck tab: Netrunners, or a deck in the inventory (#658; re-read on a tab change, so a deck bought on the
  // Market tab shows after leaving it). Re-evaluated when the catalog snapshot changes (import/toggle without reload).
  const { rows, status: rowsStatus } = useInventoryRows(characterId, activeTab);
  const deckRows = rowsStatus === 'ready' ? rows : undefined;
  const catalogVersion = useCatalogStore((s) => s.snapshotVersion);
  const hasCyberdeck = useMemo(
    () => showCyberdeckTab(character, getProgramByName, deckRows),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- catalogVersion invalidates the catalog read
    [character, catalogVersion, deckRows],
  );
  const [marketCategory, setMarketCategory] = useState<string | undefined>();
  const [marketSearch, setMarketSearch] = useState<string | undefined>();
  const [marketFoundation, setMarketFoundation] = useState<string | undefined>();

  function handleNavigate(tab: ValidTab, category?: string, search?: string, foundation?: string) {
    setActiveTab(tab);
    if (category !== undefined) setMarketCategory(category);
    if (search !== undefined) setMarketSearch(search);
    // Cleared on every navigation without a foundation, so a stale "Buy more" hint is never re-applied.
    setMarketFoundation(foundation);
  }

  useEffect(() => {
    if (defaultTab) setActiveTab(sanitizeTab(defaultTab));
  }, [defaultTab, opened]);

  // The open Cyberdeck tab can disappear (its deck was sold): show the Overview instead of an empty sheet.
  const shownTab = activeTab === 'cyberdeck' && !hasCyberdeck ? 'overview' : activeTab;

  const gmControlled = campaignId !== undefined && characterId !== undefined && isGmControlled(character); // #557

  return (
    <GmControlContext.Provider value={gmControlled}>
    <div className="space-y-4">
      <div className="flex items-center gap-3">
        <h3 className="text-xl font-bold text-primary">{character.name}</h3>
        {character.role && <RoleBadge role={character.role} />}
        {character.handle && (
          <span className="text-xs font-mono uppercase tracking-widest text-text-muted">"{character.handle}"</span>
        )}
      </div>

      <GmControlNotice controlled={gmControlled} />

      <Tabs value={shownTab} onValueChange={(v) => setActiveTab(sanitizeTab(v))}>
        <TabsList>
          <TabsTrigger value="overview" className="uppercase tracking-wider">Overview</TabsTrigger>
          <TabsTrigger value="skills" className="uppercase tracking-wider">Skills</TabsTrigger>
          <TabsTrigger value="gear" className="uppercase tracking-wider">Gear</TabsTrigger>
          <TabsTrigger value="cyberware" className="uppercase tracking-wider">Cyberware</TabsTrigger>
          {hasCyberdeck && <TabsTrigger value="cyberdeck" className="uppercase tracking-wider">Cyberdeck</TabsTrigger>}
          <TabsTrigger value="status" className="uppercase tracking-wider">Status</TabsTrigger>
          {characterId && <TabsTrigger value="market" className="uppercase tracking-wider">Market</TabsTrigger>}
        </TabsList>

        <TabsContent value="overview">
          <OverviewTab character={character} characterId={characterId} campaignId={campaignId} onSaved={hlActionsEnabled === false ? undefined : onCharacterChanged} />
        </TabsContent>
        <TabsContent value="skills">
          <SkillsTab character={character} characterId={characterId} campaignId={campaignId} />
        </TabsContent>
        <TabsContent value="gear">
          <GearTab character={character} characterId={characterId} campaignId={campaignId} onNavigate={handleNavigate} />
        </TabsContent>
        <TabsContent value="cyberware">
          <CyberwareTab
            character={character}
            characterId={characterId}
            campaignId={hlActionsEnabled === false ? undefined : campaignId}
            onNavigate={handleNavigate}
            onCharacterChanged={onCharacterChanged}
            hlActionsEnabled={hlActionsEnabled}
          />
        </TabsContent>
        {hasCyberdeck && (
          <TabsContent value="cyberdeck">
            {campaignId || characterId
              ? <CyberDeckTab character={character} campaignId={campaignId} characterId={characterId} />
              : <p className="text-text-muted text-sm p-4">Cyberdeck management is only available in campaign view.</p>
            }
          </TabsContent>
        )}
        <TabsContent value="status">
          <StatusTab
            key={characterId}
            character={character}
            characterId={characterId}
            campaignId={campaignId}
            onSheetSaved={hlActionsEnabled === false ? undefined : onCharacterChanged}
          />
        </TabsContent>
        {characterId && (
          <TabsContent value="market">
            <MarketPage character={character} campaignId={campaignId} characterId={characterId} initialCategory={marketCategory} initialSearch={marketSearch} initialFoundation={marketFoundation} />
          </TabsContent>
        )}
      </Tabs>
    </div>
    </GmControlContext.Provider>
  );
}
