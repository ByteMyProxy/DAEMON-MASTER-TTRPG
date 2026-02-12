import { Plus } from 'lucide-react';
import { Button } from '@/components/ui/button';

interface EmptyStateProps {
  onCreateClick: () => void;
}

export function EmptyState({ onCreateClick }: EmptyStateProps) {
  return (
    <div className="flex flex-col items-center justify-center py-20">
      <div className="w-16 h-16 rounded-full bg-neon-cyan/10 flex items-center justify-center mb-6">
        <Plus className="w-8 h-8 text-neon-cyan" />
      </div>
      <h2 className="text-xl font-bold text-text mb-2">No Campaigns Yet</h2>
      <p className="text-text-muted text-sm mb-6 text-center max-w-md">
        Create your first campaign to begin your journey through the dark future.
      </p>
      <Button onClick={onCreateClick} className="bg-neon-cyan text-void hover:bg-neon-cyan/80">
        Create Campaign
      </Button>
    </div>
  );
}
