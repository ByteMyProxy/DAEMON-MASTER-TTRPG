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
import { apiClient } from '@/lib/api';
import { useCharacterChanges } from '@/state/characterStore';
import { useInventoryRows } from '@/lib/useInventoryRows';
import { useCharacterTrackers } from '@/lib/useCharacterTrackers';
import { trackerText } from '@/lib/trackers';
import type { CyberpunkCharacter, CharacterArmor } from '@shared/types/character';
import type { CombatStatus } from '@shared/types/combat';

type SpPair = { current: number; max: number };

function getArmorSP(armor: CharacterArmor | undefined): { head: SpPair | null; body: SpPair | null } {
  if (!armor) return { head: null, body: null };
  return { head: armor.head_sp, body: armor.body_sp };
}

/**
 * With an active campaign the SP comes only from combat status (inventory sources, #270); a failed fetch shows "—",
 * never the stale world-state copy. Without a campaign, the character's own armor.
 */
function CharacterSnapshot({ character, characterId, campaignId }: { character: CyberpunkCharacter; characterId?: string; campaignId?: string }) {
  const { balance, refreshBalance } = useInventoryStore();
  const trackers = useCharacterTrackers(character, useInventoryRows(characterId));
  const [combatArmor, setCombatArmor] = useState<{ head: SpPair; body: SpPair } | null>(null);
  const armor = campaignId ? combatArmor : getArmorSP(character.armor);
  const activeInjuries = character.critical_injuries?.filter(ci => !ci.treated) ?? [];

  useEffect(() => {
    if (characterId) refreshBalance(characterId);
  }, [characterId, refreshBalance]);

  useEffect(() => {
    setCombatArmor(null);
    if (!campaignId) return;
    let cancelled = false;
    apiClient.get<CombatStatus>(`/api/game/combat-status/${encodeURIComponent(campaignId)}`)
      .then(status => {
        if (!cancelled) setCombatArmor({ head: status.armor.head_sp, body: status.armor.body_sp });
      })
      .catch(() => {
        if (!cancelled) setCombatArmor(null);
      });
    return () => { cancelled = true; };
  }, [campaignId]);

  const stats: { label: string; value: string }[] = [];
  if (character.hp) {
    stats.push({ label: 'HP', value: `${character.hp.current ?? '?'} / ${character.hp.max ?? '?'}` });
  }
  if (campaignId) {
    stats.push({ label: 'Head SP', value: armor?.head ? `${armor.head.current} / ${armor.head.max}` : '—' });
    stats.push({ label: 'Body SP', value: armor?.body ? `${armor.body.current} / ${armor.body.max}` : '—' });
  } else {
    if (armor?.head) {
      stats.push({ label: 'Head SP', value: `${armor.head.current} / ${armor.head.max}` });
    }
    if (armor?.body) {
      stats.push({ label: 'Body SP', value: `${armor.body.current} / ${armor.body.max}` });
    }
  }
  if (trackers.luck) {
    stats.push({ label: 'LUCK', value: trackerText(trackers.luck) });
  }
  if (character.death_save !== undefined) {
    stats.push({ label: 'Death Save', value: String(character.death_save) });
  }
  if (trackers.humanity) {
    stats.push({ label: 'Humanity', value: trackerText(trackers.humanity) });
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
          <div className="rounded-none border border-danger/30 bg-danger/10 px-3 py-2">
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
  const luckVersion = useCharacterChanges((s) => s.version);
  const [snapshotCharacter, setSnapshotCharacter] = useState<CyberpunkCharacter | null>(null);
  const [sourceCharacterId, setSourceCharacterId] = useState<string | null>(null);
  const [campaignCharacterId, setCampaignCharacterId] = useState<string | null>(null);
  useEffect(() => {
    fetchCampaigns();
    fetchActiveCampaign();
  }, [fetchCampaigns, fetchActiveCampaign]);

  useEffect(() => {
    let cancelled = false;
    if (activeCampaign?.id) {
      apiClient.get<{ character: CyberpunkCharacter | null; source_character_id: string | null; campaign_character_id: string | null }>(
        `/api/game/character/${encodeURIComponent(activeCampaign.id)}`
      )
        .then(data => {
          if (cancelled) return;
          setSnapshotCharacter(data.character);
          setSourceCharacterId(data.source_character_id);
          setCampaignCharacterId(data.campaign_character_id);
        })
        .catch(() => {
          if (cancelled) return;
          setSnapshotCharacter(null);
          setSourceCharacterId(null);
          setCampaignCharacterId(null);
        });
    } else {
      setSnapshotCharacter(null);
      setSourceCharacterId(null);
    }
    return () => { cancelled = true; };
  }, [activeCampaign?.id, currentSession?.id, luckVersion]); // a new session refills Luck (#488), a roll spends it (#494)

  return (
    <div className="p-6 space-y-6 h-full overflow-y-auto">
      <h2 className="text-2xl font-bold text-text">Session Hub</h2>

      {error && (
        <div className="rounded-none border border-danger/50 bg-danger/10 p-3">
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
            <CharacterSnapshot
              character={snapshotCharacter}
              characterId={(campaignCharacterId ?? sourceCharacterId) ?? undefined}
              campaignId={activeCampaign.id}
            />
          )}
          {(campaignCharacterId ?? sourceCharacterId) && (
            <div className="flex gap-2">
              <Button size="sm" variant="outline" onClick={() => openWindow('adjustEB', { characterId: campaignCharacterId ?? sourceCharacterId })}>
                Adjust EB
              </Button>
              <Button
                size="sm"
                variant="outline"
                onClick={() => openWindow('character', { defaultTab: 'market', campaignId: activeCampaign.id })}
              >
                Night Market
              </Button>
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
