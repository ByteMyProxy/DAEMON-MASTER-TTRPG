import { AlertTriangle } from 'lucide-react';
import type { ComplianceWarning } from './compliance';

interface ComplianceBadgeProps {
  warnings: ComplianceWarning[];
  field?: string;
}

export function ComplianceBadge({ warnings, field }: ComplianceBadgeProps) {
  const filtered = field ? warnings.filter((w) => w.field === field) : warnings;
  if (filtered.length === 0) return null;

  return (
    <div className="space-y-0.5">
      {filtered.map((w, i) => (
        <div key={i} className="flex items-center gap-1 text-xs">
          <AlertTriangle className={`w-3 h-3 flex-shrink-0 ${w.severity === 'warning' ? 'text-yellow-400' : 'text-neon-cyan'}`} />
          <span className={w.severity === 'warning' ? 'text-yellow-400' : 'text-neon-cyan'}>{w.message}</span>
        </div>
      ))}
    </div>
  );
}
