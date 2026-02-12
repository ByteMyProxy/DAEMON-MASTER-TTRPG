import { Trash2, Zap } from 'lucide-react';
import { Card, CardHeader, CardTitle, CardContent, CardFooter } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import type { CampaignMetadata, CampaignTone } from '@shared/types/campaign';

interface CampaignCardProps {
  campaign: CampaignMetadata;
  isActive: boolean;
  onActivate: (id: string) => void;
  onDelete: (id: string) => void;
}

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

const toneVariantMap: Record<CampaignTone, 'gritty' | 'heroic' | 'neon-noir' | 'survival'> = {
  gritty: 'gritty',
  heroic: 'heroic',
  'neon-noir': 'neon-noir',
  survival: 'survival',
};

export function CampaignCard({ campaign, isActive, onActivate, onDelete }: CampaignCardProps) {
  return (
    <Card className={isActive ? 'border-l-2 border-l-neon-cyan shadow-[0_0_10px_rgba(0,240,255,0.15)]' : ''}>
      <CardHeader className="pb-2">
        <div className="flex items-start justify-between">
          <CardTitle className="text-base">{campaign.name}</CardTitle>
          <Badge variant={toneVariantMap[campaign.tone]}>{campaign.tone}</Badge>
        </div>
        {campaign.character_name && (
          <p className="text-sm text-text-muted">{campaign.character_name}</p>
        )}
      </CardHeader>
      <CardContent className="pb-2">
        <div className="flex gap-4 text-xs text-text-muted">
          <span>{campaign.session_count} session{campaign.session_count !== 1 ? 's' : ''}</span>
          <span>{formatLastPlayed(campaign.last_played)}</span>
        </div>
      </CardContent>
      <CardFooter className="gap-2">
        {!isActive && (
          <Button
            variant="outline"
            size="sm"
            onClick={() => onActivate(campaign.id)}
            className="border-neon-cyan/50 text-neon-cyan hover:bg-neon-cyan/10"
          >
            <Zap className="w-3 h-3 mr-1" />
            Activate
          </Button>
        )}
        {isActive && (
          <Badge variant="active">Active</Badge>
        )}
        <Button
          variant="ghost"
          size="sm"
          onClick={() => onDelete(campaign.id)}
          className="ml-auto text-text-muted hover:text-danger hover:bg-danger/10"
        >
          <Trash2 className="w-3 h-3" />
        </Button>
      </CardFooter>
    </Card>
  );
}
