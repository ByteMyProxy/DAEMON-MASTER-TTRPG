import type { SkillBonusView } from '@shared/data/skillBonus';

interface SkillBonusPickerProps {
  /** The bonuses of the Skill that is rolled (`bonusesFor`). */
  bonuses: readonly SkillBonusView[];
  /** Names of the pieces whose condition this check meets. */
  claimed: readonly string[];
  onChange: (claimed: string[]) => void;
  disabled?: boolean;
}

/**
 * What the character's cyberware (#549) and carried gear (#608) add to a check. The server adds the bonuses itself; one for certain checks only
 * has to be ticked, since the app cannot know whether, say, the check includes sight.
 */
export function SkillBonusPicker({ bonuses, claimed, onChange, disabled }: SkillBonusPickerProps) {
  if (bonuses.length === 0) return null;
  return (
    <div className="space-y-1 text-xs text-text-muted" aria-label="Equipment bonuses">
      {bonuses.map((b, i) => (b.when === undefined ? (
        <div key={`${b.name}-${i}`}>+{b.value} {b.name}</div>
      ) : (
        <label key={`${b.name}-${i}`} className="flex items-center gap-2 cursor-pointer">
          <input
            type="checkbox"
            checked={claimed.includes(b.name)}
            onChange={(e) => onChange(e.target.checked ? [...claimed, b.name] : claimed.filter((n) => n !== b.name))}
            disabled={disabled}
            className="accent-neon-green"
          />
          <span>+{b.value} {b.name}: {b.when}</span>
        </label>
      )))}
    </div>
  );
}
