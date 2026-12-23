interface BudgetTrackerProps {
  label: string;
  budget: number;
  spent: number;
}

export function BudgetTracker({ label, budget, spent }: BudgetTrackerProps) {
  const remaining = budget - spent;
  const pct = budget > 0 ? Math.min(100, (spent / budget) * 100) : 0;

  return (
    <div className="space-y-1">
      <div className="flex items-center justify-between text-sm">
        <span className="text-text-muted">{label}</span>
        <span
          className={`font-bold ${
            remaining < 0
              ? 'text-danger'
              : remaining === 0
              ? 'text-neon-green'
              : 'text-neon-cyan'
          }`}
        >
          {spent} / {budget}eb
          {remaining >= 0 ? ` (${remaining}eb left)` : ` (${-remaining}eb over!)`}
        </span>
      </div>
      <div className="w-full h-1.5 bg-surface rounded-full overflow-hidden">
        <div
          className={`h-full transition-all duration-300 rounded-full ${
            remaining < 0 ? 'bg-danger' : pct > 75 ? 'bg-warning' : 'bg-neon-green'
          }`}
          style={{ width: `${Math.min(100, pct)}%` }}
        />
      </div>
    </div>
  );
}
