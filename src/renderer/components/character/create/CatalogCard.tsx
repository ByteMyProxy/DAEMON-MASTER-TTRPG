import { Plus, Minus } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';

interface CatalogCardProps {
  name: string;
  cost: number;
  selected?: boolean;
  disabled?: boolean;
  onAdd?: () => void;
  onRemove?: () => void;
  notes?: string;
  children: React.ReactNode;
}

export function CatalogCard({
  name,
  cost,
  selected,
  disabled,
  onAdd,
  onRemove,
  notes,
  children,
}: CatalogCardProps) {
  return (
    <div
      className={`rounded-none border p-3 transition-colors ${
        selected
          ? 'border-neon-cyan bg-neon-cyan/5'
          : 'border-border bg-surface hover:bg-surface/80'
      }`}
    >
      <div className="flex items-start justify-between gap-2">
        <div className="flex-1 min-w-0">
          <div className="flex items-center gap-2 flex-wrap">
            <span className="text-sm font-semibold truncate">{name}</span>
            <Badge variant="outline" className="text-xs text-neon-green border-neon-green/50">
              {cost}eb
            </Badge>
          </div>
          <div className="mt-1 text-xs text-text-muted space-y-0.5">{children}</div>
          {notes && (
            <p className="mt-1 text-xs text-text-muted/70 italic">{notes}</p>
          )}
        </div>
        <div className="flex-shrink-0">
          {onAdd && !selected && (
            <Button
              variant="ghost"
              size="sm"
              onClick={onAdd}
              disabled={disabled}
              className="h-7 w-7 p-0"
              title="Add"
            >
              <Plus className="w-4 h-4" />
            </Button>
          )}
          {onRemove && selected && (
            <Button
              variant="ghost"
              size="sm"
              onClick={onRemove}
              className="h-7 w-7 p-0 text-danger hover:text-danger"
              title="Remove"
            >
              <Minus className="w-4 h-4" />
            </Button>
          )}
        </div>
      </div>
    </div>
  );
}
