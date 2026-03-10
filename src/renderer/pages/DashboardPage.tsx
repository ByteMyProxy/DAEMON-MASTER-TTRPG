import { useState, useEffect } from 'react';
import { useWindowManagerStore } from '@/state/windowManagerStore';
import { Card, CardContent } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { useCampaignStore } from '@/state/campaignStore';
import { useSessionStore } from '@/state/sessionStore';
import { useInventoryStore } from '@/state/inventoryStore';
import { CampaignCard } from '@/components/dashboard/CampaignCard';
import { ActiveCampaignHero } from '@/components/dashboard/ActiveCampaignHero';
import { SnapshotManager } from '@/components/dashboard/SnapshotManager';
import { AdjustEBDialog } from '@/components/market/AdjustEBDialog';
import { apiClient } from '@/lib/api';
import type { CyberpunkCharacter, CharacterArmor } from '@shared/types/character';

function isFullArmor(armor: CyberpunkCharacter['armor']): armor is CharacterArmor {
  return !!armor && 'head_sp' in armor;
}

function getArmorSP(armor: CyberpunkCharacter['armor']) {
  if (!armor) return { head: null, body: null };
  if (isFullArmor(armor)) {
    return { head: armor.head_sp, body: armor.body_sp };
  }
  return {
    head: armor.head !== undefined ? { current: armor.head, max: armor.head } : null,
    body: armor.body !== undefined ? { current: armor.body, max: armor.body } : null,
  };
}

function CharacterSnapshot({ character, characterId }: { character: CyberpunkCharacter; characterId?: string }) {
  const { balance, refreshBalance } = useInventoryStore();
  const armor = getArmorSP(character.armor);
  const activeInjuries = character.critical_injuries?.filter(ci => !ci.treated) ?? [];

  useEffect(() => {
    if (characterId) refreshBalance(characterId);
  }, [characterId, refreshBalance]);

  const stats: { label: string; value: string }[] = [];
  if (character.hp) {
    stats.push({ label: 'HP', value: `${character.hp.current ?? '?'} / ${character.hp.max ?? '?'}` });
  }
  if (armor.head) {
    stats.push({ label: 'Head SP', value: `${armor.head.current} / ${armor.head.max}` });
  }
  if (armor.body) {
    stats.push({ label: 'Body SP', value: `${armor.body.current} / ${armor.body.max}` });
  }
  if (character.stats?.LUCK !== undefined) {
    stats.push({ label: 'LUCK', value: String(character.stats.LUCK) });
  }
  if (character.death_save !== undefined) {
    stats.push({ label: 'Death Save', value: String(character.death_save) });
  }
  if (character.humanity !== undefined) {
    stats.push({ label: 'Humanity', value: String(character.humanity) });
  }
  if (characterId && balance !== null) {
    stats.push({ label: 'Eddies', value: `€${balance.toLocaleString()}` });
  } else if (character.money !== undefined) {
    stats.push({ label: 'Eddies', value: `€${character.money.toLocaleString()}` });
  }

  return (
    <Card>
      <CardContent className="p-4 space-y-4">
        <div className="flex items-start justify-between">
          <div>
            <p className="font-bold text-text">{character.name}</p>
            {character.handle && <p className="text-xs text-text-muted">"{character.handle}"</p>}
          </div>
          <Badge>{character.role}</Badge>
        </div>

        {stats.length > 0 && (
          <div className="flex flex-wrap gap-x-6 gap-y-3">
            {stats.map(({ label, value }) => (
              <div key={label}>
                <p className="text-xs text-text-muted uppercase tracking-wider">{label}</p>
                <p className="font-mono text-sm text-text">{value}</p>
              </div>
            ))}
          </div>
        )}

        {activeInjuries.length > 0 && (
          <div className="rounded-md border border-danger/30 bg-danger/10 px-3 py-2">
            <p className="text-xs font-semibold text-danger">
              {activeInjuries.length} Critical Injur{activeInjuries.length === 1 ? 'y' : 'ies'}
            </p>
            <ul className="mt-1 space-y-0.5">
              {activeInjuries.map((ci, i) => (
                <li key={i} className="text-xs text-text-muted">{ci.name}</li>
              ))}
            </ul>
          </div>
        )}
      </CardContent>
    </Card>
  );
}

export function DashboardPage() {
  const { openWindow } = useWindowManagerStore();
  const { campaigns, activeCampaign, loading, error, fetchCampaigns, fetchActiveCampaign, activateCampaign } = useCampaignStore();
  const { currentSession } = useSessionStore();
  const [snapshotCharacter, setSnapshotCharacter] = useState<CyberpunkCharacter | null>(null);
  const [libraryCharacterId, setLibraryCharacterId] = useState<string | null>(null);
  const [adjustOpen, setAdjustOpen] = useState(false);

  useEffect(() => {
    fetchCampaigns();
    fetchActiveCampaign();
  }, [fetchCampaigns, fetchActiveCampaign]);

  useEffect(() => {
    if (activeCampaign?.id) {
      apiClient.get<{ character: CyberpunkCharacter | null; library_character_id: string | null }>(
        `/api/game/character/${encodeURIComponent(activeCampaign.id)}`
      )
        .then(data => {
          setSnapshotCharacter(data.character);
          setLibraryCharacterId(data.library_character_id);
        })
        .catch(() => {
          setSnapshotCharacter(null);
          setLibraryCharacterId(null);
        });
    } else {
      setSnapshotCharacter(null);
      setLibraryCharacterId(null);
    }
  }, [activeCampaign?.id]);

  return (
    <div className="p-6 space-y-6 h-full overflow-y-auto">
      <h2 className="text-2xl font-bold text-text">Session Hub</h2>

      {error && (
        <div className="rounded-md border border-danger/50 bg-danger/10 p-3">
          <p className="text-sm text-danger">{error}</p>
        </div>
      )}

      {loading && campaigns.length === 0 && (
        <div className="flex items-center justify-center py-20">
          <p className="text-text-muted">Loading...</p>
        </div>
      )}

      {/* State 1: Active campaign — session hub */}
      {activeCampaign && (
        <div className="space-y-4">
          <ActiveCampaignHero />
          {snapshotCharacter && (
            <CharacterSnapshot character={snapshotCharacter} characterId={libraryCharacterId ?? undefined} />
          )}
          {libraryCharacterId && (
            <div className="flex gap-2">
              <Button size="sm" variant="outline" onClick={() => setAdjustOpen(true)}>
                Adjust EB
              </Button>
              <Button
                size="sm"
                variant="outline"
                onClick={() => openWindow('character', { defaultTab: 'market', campaignId: activeCampaign.id })}
              >
                Night Market
              </Button>
              <AdjustEBDialog
                characterId={libraryCharacterId}
                open={adjustOpen}
                onOpenChange={setAdjustOpen}
              />
            </div>
          )}
          {currentSession && <SnapshotManager />}
        </div>
      )}

      {/* State 2: Campaigns exist, none active */}
      {!activeCampaign && campaigns.length > 0 && !loading && (
        <div className="space-y-4">
          <p className="text-text-muted">No active campaign. Activate one to begin.</p>
          <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
            {campaigns.map((campaign) => (
              <CampaignCard
                key={campaign.id}
                campaign={campaign}
                isActive={false}
                onActivate={activateCampaign}
              />
            ))}
          </div>
        </div>
      )}

      {/* State 3: No campaigns — onboarding */}
      {!loading && campaigns.length === 0 && (
        <div className="flex flex-col items-center justify-center py-20 space-y-4">
          <p className="text-text-muted">No campaigns yet.</p>
          <Button onClick={() => openWindow('character')}>
            Go to Dossier
          </Button>
        </div>
      )}
    </div>
  );
}
