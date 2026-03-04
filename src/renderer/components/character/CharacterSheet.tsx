import { useState, useEffect } from 'react';
import { Tabs, TabsList, TabsTrigger, TabsContent } from '@/components/ui/tabs';
import { Badge } from '@/components/ui/badge';
import { OverviewTab } from './tabs/OverviewTab';
import { SkillsTab } from './tabs/SkillsTab';
import { GearTab } from './tabs/GearTab';
import { CyberwareTab } from './tabs/CyberwareTab';
import { StatusTab } from './tabs/StatusTab';
import { MarketPage } from '@/components/market/MarketPage';
import type { CyberpunkCharacter } from '@shared/types/character';
import type { ReputationState, CorpoHeatState } from '@shared/types/session';

interface CharacterSheetProps {
  character: CyberpunkCharacter;
  reputation: ReputationState | null;
  corpoHeat: CorpoHeatState | null;
  characterId?: string;
  defaultTab?: string;
}

const VALID_TABS = ['overview', 'skills', 'gear', 'cyberware', 'status', 'market'] as const;
type ValidTab = typeof VALID_TABS[number];

function sanitizeTab(tab: string | undefined): ValidTab {
  return VALID_TABS.includes(tab as ValidTab) ? (tab as ValidTab) : 'overview';
}

export function CharacterSheet({ character, reputation, corpoHeat, characterId, defaultTab }: CharacterSheetProps) {
  const [activeTab, setActiveTab] = useState<ValidTab>(sanitizeTab(defaultTab));

  useEffect(() => {
    if (defaultTab) setActiveTab(sanitizeTab(defaultTab));
  }, [defaultTab]);

  return (
    <div className="space-y-4">
      <div className="flex items-center gap-3">
        <h3 className="text-xl font-bold text-text">{character.name}</h3>
        <Badge variant="default">{character.role}</Badge>
        {character.handle && (
          <span className="text-sm text-text-muted">"{character.handle}"</span>
        )}
      </div>

      <Tabs value={activeTab} onValueChange={(v) => setActiveTab(sanitizeTab(v))}>
        <TabsList>
          <TabsTrigger value="overview">Overview</TabsTrigger>
          <TabsTrigger value="skills">Skills</TabsTrigger>
          <TabsTrigger value="gear">Gear</TabsTrigger>
          <TabsTrigger value="cyberware">Cyberware</TabsTrigger>
          <TabsTrigger value="status">Status</TabsTrigger>
          {characterId && <TabsTrigger value="market">Market</TabsTrigger>}
        </TabsList>

        <TabsContent value="overview">
          <OverviewTab character={character} reputation={reputation} corpoHeat={corpoHeat} />
        </TabsContent>
        <TabsContent value="skills">
          <SkillsTab character={character} />
        </TabsContent>
        <TabsContent value="gear">
          <GearTab character={character} characterId={characterId} />
        </TabsContent>
        <TabsContent value="cyberware">
          <CyberwareTab character={character} />
        </TabsContent>
        <TabsContent value="status">
          <StatusTab character={character} characterId={characterId} />
        </TabsContent>
        {characterId && (
          <TabsContent value="market">
            <MarketPage characterId={characterId} />
          </TabsContent>
        )}
      </Tabs>
    </div>
  );
}
