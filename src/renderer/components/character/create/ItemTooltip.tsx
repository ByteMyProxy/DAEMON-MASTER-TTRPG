import { Tooltip, TooltipTrigger, TooltipContent } from '@/components/ui/tooltip';
import { Badge } from '@/components/ui/badge';
import type { Cyberware } from '@shared/types/gamedata';
import type { Weapon } from '@shared/types/gamedata';

const INSTALL_LABELS: Record<string, { label: string; color: string }> = {
  mall: { label: 'Mall', color: 'text-neon-green' },
  clinic: { label: 'Clinic', color: 'text-warning' },
  hospital: { label: 'Hospital', color: 'text-danger' },
};

export function CyberwareTooltip({
  item,
  children,
}: {
  item: Cyberware;
  children: React.ReactNode;
}) {
  const install = INSTALL_LABELS[item.install] ?? { label: item.install, color: 'text-text-muted' };

  return (
    <Tooltip>
      <TooltipTrigger asChild>{children}</TooltipTrigger>
      <TooltipContent side="top" className="max-w-xs space-y-1.5">
        <div className="font-semibold text-sm text-text">{item.name}</div>
        <p className="text-text-muted">{item.description}</p>
        <div className="flex flex-wrap gap-x-3 gap-y-1 pt-1 border-t border-border/50">
          <span className="text-neon-green font-medium">{item.cost}eb</span>
          <span>HL: {item.humanity_loss}</span>
          <span className={install.color}>Install: {install.label}</span>
          {item.slot_cost !== undefined && item.slot_cost !== 1 && (
            <span>Slots: {item.slot_cost}</span>
          )}
          {item.paired && <span className="text-neon-cyan">Paired (L+R)</span>}
        </div>
        {item.notes && (
          <p className="text-text-muted/70 italic pt-0.5">{item.notes}</p>
        )}
      </TooltipContent>
    </Tooltip>
  );
}

export function WeaponTooltip({
  item,
  children,
}: {
  item: Weapon;
  children: React.ReactNode;
}) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>{children}</TooltipTrigger>
      <TooltipContent side="top" className="max-w-xs space-y-1.5">
        <div className="font-semibold text-sm text-text">{item.name}</div>
        <div className="flex flex-wrap gap-x-3 gap-y-1">
          <span>DMG: {item.damage}</span>
          <span>ROF: {item.rof}</span>
          {item.magazine && <span>Mag: {item.magazine}</span>}
          <span>Skill: {item.skill}</span>
        </div>
        <div className="flex flex-wrap gap-x-3 gap-y-1 pt-1 border-t border-border/50">
          <span className="text-neon-green font-medium">{item.cost}eb</span>
          <Badge variant="outline" className="text-[10px] h-4">
            {item.concealability.replace('_', ' ')}
          </Badge>
        </div>
        {item.notes && (
          <p className="text-text-muted/70 italic pt-0.5">{item.notes}</p>
        )}
      </TooltipContent>
    </Tooltip>
  );
}
