import { Lock, Unlock } from 'lucide-react';

interface LockToggleProps {
  locked: boolean;
  onToggle: () => void;
  size?: 'sm' | 'md';
}

export function LockToggle({ locked, onToggle, size = 'sm' }: LockToggleProps) {
  const iconSize = size === 'sm' ? 'w-3.5 h-3.5' : 'w-4 h-4';
  return (
    <button
      type="button"
      onClick={onToggle}
      className={`p-1 rounded-none transition-colors ${locked ? 'text-neon-cyan hover:text-neon-cyan/80' : 'text-text-muted hover:text-text'}`}
      title={locked ? 'Unlock field' : 'Lock field'}
    >
      {locked ? <Lock className={iconSize} /> : <Unlock className={iconSize} />}
    </button>
  );
}
