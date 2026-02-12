import { Card, CardHeader, CardTitle, CardDescription, CardContent } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import type { CharacterSummary } from '@shared/types/character';

interface CharacterCardProps {
  character: CharacterSummary;
  isActive: boolean;
  onActivate: (campaignId: string) => void;
}

export function CharacterCard({ character, isActive, onActivate }: CharacterCardProps) {
  return (
    <Card
      className={`cursor-pointer transition-colors hover:border-neon-cyan/30 ${
        isActive ? 'border-l-2 border-l-neon-cyan shadow-[0_0_10px_rgba(0,240,255,0.15)]' : ''
      }`}
      onClick={() => onActivate(character.campaign_id)}
    >
      <CardHeader className="pb-2">
        <div className="flex items-start justify-between">
          <CardTitle className="text-base">{character.name}</CardTitle>
          <Badge variant="default">{character.role}</Badge>
        </div>
        {character.handle && (
          <CardDescription>{character.handle}</CardDescription>
        )}
      </CardHeader>
      <CardContent>
        <p className="text-xs text-text-muted">{character.campaign_name}</p>
      </CardContent>
    </Card>
  );
}
