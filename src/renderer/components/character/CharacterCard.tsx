import * as ContextMenu from '@radix-ui/react-context-menu';
import { Card, CardHeader, CardTitle, CardDescription, CardContent } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { useWindowManagerStore } from '@/state/windowManagerStore';
import type { CharacterSummary } from '@shared/types/character';

interface CharacterCardProps {
  character: CharacterSummary;
  isActive: boolean;
  onActivate: (campaignId: string) => void;
}

export function CharacterCard({ character, isActive, onActivate }: CharacterCardProps) {
  const openWindow = useWindowManagerStore((s) => s.openWindow)

  return (
    <ContextMenu.Root>
      <ContextMenu.Trigger asChild>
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
      </ContextMenu.Trigger>
      <ContextMenu.Portal>
        <ContextMenu.Content className="z-[9999] min-w-[160px] rounded-none border border-border border-l-2 border-l-amber/50 bg-surface-raised p-1 shadow-xl">
          <ContextMenu.Item
            onSelect={() => openWindow('character', { campaignId: character.campaign_id })}
            className="flex cursor-pointer select-none items-center px-2 py-1.5 text-xs uppercase tracking-wide text-text-muted outline-none hover:bg-border hover:text-text"
          >
            Open Dossier
          </ContextMenu.Item>
        </ContextMenu.Content>
      </ContextMenu.Portal>
    </ContextMenu.Root>
  )
}
