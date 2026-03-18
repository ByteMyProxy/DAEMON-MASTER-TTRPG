import { UserX } from 'lucide-react';

const ARCHETYPES = [
  { label: 'Street Thug',   hint: 'Hostile, no org' },
  { label: 'Fixer',         hint: 'Neutral contact' },
  { label: 'Corporate',     hint: 'Organization-aligned' },
  { label: 'Netrunner',     hint: 'Solo tech specialist' },
  { label: 'Nomad',         hint: 'Road tribe contact' },
] as const;

interface NpcEmptyStateProps {
  onCreateClick: (archetype?: string) => void;
}

export function NpcEmptyState({ onCreateClick }: NpcEmptyStateProps) {
  return (
    <div className="flex flex-col items-center justify-center h-full px-6 py-12 text-center">
      <UserX className="w-12 h-12 text-text-muted/40 mb-4" />
      <h2 className="text-lg font-semibold text-text mb-1">No contacts on record.</h2>
      <p className="text-sm text-text-muted mb-8 max-w-xs">
        Your network is dark. Add a contact manually or pick an archetype to get started.
      </p>

      <div className="grid grid-cols-2 gap-2 w-full max-w-sm mb-6">
        {ARCHETYPES.map(({ label, hint }) => (
          <button
            key={label}
            className="flex flex-col items-start px-3 py-2.5 rounded-sm border border-border/50 hover:border-neon-cyan/40 hover:bg-neon-cyan/5 transition-colors text-left"
            onClick={() => onCreateClick(label)}
          >
            <span className="text-sm font-medium text-text">{label}</span>
            <span className="text-xs text-text-muted">{hint}</span>
          </button>
        ))}
      </div>

      <button
        className="text-sm text-neon-cyan hover:text-neon-cyan/80 border border-neon-cyan/30 hover:border-neon-cyan/50 px-4 py-2 rounded-sm transition-colors"
        onClick={() => onCreateClick()}
      >
        + Add contact manually
      </button>
    </div>
  );
}
