import type { Involves } from '@shared/combat/injuryEffects';
import type { OpenPenalty } from '@/lib/involves';

interface InjuryPickerProps {
  open: readonly OpenPenalty[];
  ticked: readonly Involves[];
  onChange: (ticked: Involves[]) => void;
  disabled?: boolean;
}

const ON_CHECK: Record<Involves, string> = { vision: 'this check goes by sight', hearing: 'this check goes by hearing', speech: 'this check needs speech', hand: 'this check needs the hurt hand' };

/** The Critical Injuries that only count for some checks (#532): the app cannot know whether this is one. The others it applies without asking. */
export function InjuryPicker({ open, ticked, onChange, disabled }: InjuryPickerProps) {
  if (open.length === 0) return null;
  return (
    <div className="space-y-1 text-xs text-text-muted" role="group" aria-label="Critical Injuries">
      {open.map(({ involves, text }) => (
        <label key={involves} className="flex items-center gap-2 cursor-pointer">
          <input
            type="checkbox"
            checked={ticked.includes(involves)}
            onChange={(e) => onChange(e.target.checked ? [...ticked, involves] : ticked.filter((t) => t !== involves))}
            disabled={disabled}
            className="accent-neon-green"
          />
          <span>{text}: {ON_CHECK[involves]}</span>
        </label>
      ))}
    </div>
  );
}
