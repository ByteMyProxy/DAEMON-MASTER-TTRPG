import { useEffect } from 'react';
import { Card, CardHeader, CardTitle, CardContent } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { useCampaignStore } from '@/state/campaignStore';
import { useCharacterStore } from '@/state/characterStore';
import type { CampaignTone } from '@shared/types/campaign';

const toneVariantMap: Record<CampaignTone, 'gritty' | 'heroic' | 'neon-noir' | 'survival'> = {
  gritty: 'gritty',
  heroic: 'heroic',
  'neon-noir': 'neon-noir',
  survival: 'survival',
};

function formatLastPlayed(date: string | null): string {
  if (!date) return 'Never played';
  const d = new Date(date);
  const now = new Date();
  const diffMs = now.getTime() - d.getTime();
  const diffDays = Math.floor(diffMs / (1000 * 60 * 60 * 24));
  if (diffDays === 0) return 'Today';
  if (diffDays === 1) return 'Yesterday';
  if (diffDays < 30) return `${diffDays} days ago`;
  return d.toLocaleDateString();
}

export function ActiveCampaignHero() {
  const activeCampaign = useCampaignStore((s) => s.activeCampaign);
  const { fetchCharacter } = useCharacterStore();

  // Session restoration is handled by ChatPanel.restoreOnMount (always mounted in Shell).
  // Calling fetchActiveSession here would race against that restore and create duplicate sessions.
  useEffect(() => {
    if (activeCampaign?.id) {
      fetchCharacter(activeCampaign.id);
    }
  }, [activeCampaign?.id, fetchCharacter]);

  if (!activeCampaign) return null;

  return (
    <Card className="border-neon-cyan/30 bg-gradient-to-r from-neon-cyan/5 to-transparent">
      <CardHeader>
        <div className="flex items-start justify-between">
          <div>
            <CardTitle className="text-xl text-neon-cyan">{activeCampaign.name}</CardTitle>
            {activeCampaign.character_name && (
              <p className="text-sm text-text-muted mt-1">Playing as {activeCampaign.character_name}</p>
            )}
          </div>
          <Badge variant={toneVariantMap[activeCampaign.tone]}>{activeCampaign.tone}</Badge>
        </div>
      </CardHeader>
      <CardContent>
        <div className="flex gap-4 text-sm text-text-muted">
          <span>{activeCampaign.session_count} session{activeCampaign.session_count !== 1 ? 's' : ''}</span>
          <span>Last played: {formatLastPlayed(activeCampaign.last_played)}</span>
        </div>
      </CardContent>
    </Card>
  );
}
