import { woundActionPenalty, woundState, type WoundState } from '@shared/combat/rules';
import { seriouslyWoundedAt } from '@shared/rules/derived';
import { woundLabel } from '@/pages/combatHelpers';

const STATE_COLOR: Record<WoundState, string> = {
  full: 'text-[#00f0ff]', light: 'text-[#a8c4d4]', serious: 'text-[#ffb627]', mortal: 'text-[#f03a47]',
};

/**
 * Wound state, the Seriously Wounded threshold and the Action penalty (#487, Core PDF p.80, p.187). The same rules
 * Combat rolls with. Renders nothing for unknown HP.
 */
export function WoundTracker({ hp, showHp = false, painless = false }: {
  hp: { current?: number; max?: number }; showHp?: boolean;
  /** A working Pain Editor (#550, p.361) or a street drug (#612): Seriously Wounded costs nothing. */
  painless?: boolean;
}) {
  const { current, max } = hp;
  if (typeof current !== 'number' || typeof max !== 'number' || !Number.isFinite(current) || !Number.isFinite(max)) return null;
  const state = woundState(current, max);
  const ignored = painless && state === 'serious';
  const penalty = ignored ? 0 : woundActionPenalty(state);
  return (
    <div className="flex flex-wrap items-baseline gap-x-4 gap-y-0.5 text-xs" data-testid="wound-tracker">
      {showHp && <span className="font-bold tabular-nums text-[#a8c4d4]">{current} / {max} HP</span>}
      <span className={`font-bold ${STATE_COLOR[state]}`}>{woundLabel(current, max)}</span>
      <span className="text-[#5a8a9a]">Seriously Wounded below {seriouslyWoundedAt(max)} HP</span>
      <span className={penalty < 0 ? 'text-[#ffb627]' : 'text-[#5a8a9a]'}>
        {penalty < 0 ? `${penalty} to all Actions` : ignored ? 'No wound penalty (ignored)' : 'No wound penalty'}
      </span>
    </div>
  );
}
