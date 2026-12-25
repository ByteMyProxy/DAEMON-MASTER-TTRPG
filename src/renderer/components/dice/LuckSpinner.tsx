import { luckToSpend } from '@/lib/luckPool';
import type { LuckPool } from '@/lib/luckPool';

interface LuckSpinnerProps {
  pool: LuckPool | null;
  points: number;
  onChange: (points: number) => void;
  disabled?: boolean;
}

/** Points of Luck to spend on the next roll (#494), at most what is left. Nothing without a pool. */
export function LuckSpinner({ pool, points, onChange, disabled }: LuckSpinnerProps) {
  if (!pool) return null;
  return (
    <label className="flex items-center gap-2 text-xs text-text-muted">
      Spend LUCK
      <input
        type="number"
        min={0}
        max={pool.left}
        step={1}
        value={luckToSpend(points, pool)}
        onChange={(e) => onChange(luckToSpend(Math.trunc(Number(e.target.value)) || 0, pool))}
        disabled={disabled || pool.left === 0}
        aria-label="Luck to spend on this roll"
        className="w-14 bg-void border border-border px-2 py-1 text-xs text-text-primary focus:outline-none focus:border-neon-green/50 disabled:opacity-50"
      />
      <span>{pool.left} left</span>
    </label>
  );
}
