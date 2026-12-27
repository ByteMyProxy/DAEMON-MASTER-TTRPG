import type { ReactNode } from 'react';

export interface Chip<T extends string> {
  value: T;
  label: ReactNode;
  /** A second, smaller line; `off` stands there instead. */
  sub?: ReactNode;
  /** Why it cannot be chosen. */
  off?: string;
}

/** #785: a choice of one with everything in sight. The current one is `aria-pressed`. */
export function Chips<T extends string>({ id, label, chips, value, onChange, columns = 'grid-cols-4' }: {
  /** Of the label, for the group and its tests. */
  id: string; label: string; chips: readonly Chip<T>[]; value: T | ''; onChange: (value: T) => void; columns?: string;
}) {
  return (
    <div className="min-w-0 space-y-1">
      <h4 id={id} className="text-xs text-muted-foreground">{label}</h4>
      <div role="group" aria-labelledby={id} className={`grid gap-1.5 ${columns}`}>
        {chips.map((c) => (
          <button
            key={c.value} type="button" aria-pressed={c.value === value} disabled={c.off !== undefined} onClick={() => onChange(c.value)}
            className={`flex min-h-9 min-w-0 flex-col items-center justify-center border px-1 py-0.5 text-center text-sm leading-tight disabled:cursor-default disabled:opacity-60 ${c.value === value ? 'border-primary bg-surface-bright text-accent-foreground' : 'border-border bg-surface-raised enabled:hover:border-input'}`}
          >
            <span className="font-semibold">{c.label}</span>
            {(c.off ?? c.sub) !== undefined && <span className="text-xs text-text-secondary">{c.off ?? c.sub}</span>}
          </button>
        ))}
      </div>
    </div>
  );
}

/** One thing somebody can do now, as a card. */
export interface ActionCard {
  key: string;
  name: string;
  /** Damage, ammunition and what else to know, in this order. */
  info: string;
  /** Attacks like it that are left in this Round; null while nobody counts Rounds. */
  left?: number | null;
  /** Why it cannot be done now. The card can still be chosen: what to do about it is shown then. */
  problem?: string;
}

export function ActionCards({ id = 'attack-action-label', label = 'Actions', compact = false, cards, value, onChange }: {
  id?: string; label?: string; /** Smaller, with either what it does or why it cannot be done. */ compact?: boolean; cards: readonly ActionCard[]; value: string; onChange: (key: string) => void;
}) {
  return (
    <div className="space-y-1">
      <h4 id={id} className="text-xs text-muted-foreground">{label}</h4>
      <div role="group" aria-labelledby={id} className={`grid gap-1.5 ${compact ? 'grid-cols-[repeat(auto-fill,minmax(8rem,1fr))]' : 'grid-cols-[repeat(auto-fill,minmax(10rem,1fr))]'}`}>
        {cards.map((c) => (
          <button
            key={c.key} type="button" aria-pressed={c.key === value} onClick={() => onChange(c.key)}
            className={`flex min-w-0 flex-col gap-0.5 border px-2 text-left text-xs ${c.key === value ? 'border-primary bg-surface-bright' : 'border-border bg-surface-raised hover:border-input'} ${compact ? 'py-1' : 'py-1.5'} ${c.problem ? 'opacity-70' : ''}`}
          >
            <span className={`truncate font-display font-bold leading-tight text-accent-foreground ${compact ? 'text-sm' : 'text-base'}`} title={c.name}>{c.name}</span>
            {!(compact && c.problem) && <span className={`text-text-secondary ${compact ? 'truncate' : ''}`} title={compact ? c.info : undefined}>{c.info}</span>}
            {c.problem ? <span className={`text-warning ${compact ? 'truncate' : ''}`} title={compact ? c.problem : undefined}>{c.problem}</span>
              : c.left !== undefined && c.left !== null && <span className="text-text-secondary">{c.left === 0 ? 'No attack left' : `${c.left} left this Round`}</span>}
          </button>
        ))}
      </div>
    </div>
  );
}
