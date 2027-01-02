import { Checkbox } from '@/components/ui/checkbox';
import type { GlassView } from '@shared/combat/vehicleTarget';
import type { ShieldView } from '@shared/types/combat';

/** #593: the bulletproof window the target sits behind takes a hit, unless it is open or not in the way. */
export function BehindGlass({ glass, open, onChange }: { glass: GlassView; open: boolean; onChange: (open: boolean) => void }) {
  return (
    <label className="flex items-center gap-2 text-sm">
      <Checkbox checked={!open} onCheckedChange={(v) => onChange(v !== true)} />
      {`The bulletproof glass of ${glass.vehicle} is in the way (window ${glass.window}, HP ${glass.left}/${glass.max}): it takes all of a hit`}
    </label>
  );
}

/** The target puts what they hold in the way: a shield, a body, or a person (#525, #526). `problem`: why it does not stop this attack. */
export function InTheWay({ shield, problem, checked, onChange, nameOf }: {
  shield: ShieldView; problem: string | null; checked: boolean; onChange: (on: boolean) => void; nameOf: (id: string) => string | undefined;
}) {
  if (problem) return <p className="text-xs text-muted-foreground" role="status">{problem}.</p>;
  const human = shield.kind === 'human';
  return (
    <label className="flex items-center gap-2 text-sm">
      <Checkbox checked={checked} onCheckedChange={(v) => onChange(v === true)} />
      {human
        ? `The target sees it coming and holds ${nameOf(shield.of ?? '') ?? 'somebody'} in the way, who takes a hit instead`
        : `The target puts the ${shield.kind === 'corpse' ? 'body' : 'shield'} in the way (${shield.name}, HP ${shield.current}/${shield.max}): it takes all of a hit`}
    </label>
  );
}
