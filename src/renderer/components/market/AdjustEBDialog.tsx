import { useState } from 'react';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogFooter,
} from '@/components/ui/dialog';
import { useInventoryStore } from '@/state/inventoryStore';

interface AdjustEBDialogProps {
  characterId: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

const SOURCE_LABELS: Record<string, string> = {
  gm_grant: 'GM Grant',
  mission_reward: 'Mission Reward',
  correction: 'Correction',
  other: 'Other',
};

export function AdjustEBDialog({ characterId, open, onOpenChange }: AdjustEBDialogProps) {
  const { adjustBalance, fetchTransactions } = useInventoryStore();

  const [mode, setMode] = useState<'add' | 'spend'>('add');
  const [amount, setAmount] = useState('');
  const [description, setDescription] = useState('');
  const [source, setSource] = useState('other');
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  function reset() {
    setMode('add');
    setAmount('');
    setDescription('');
    setSource('other');
    setError(null);
    setLoading(false);
  }

  function handleClose(open: boolean) {
    if (!open) reset();
    onOpenChange(open);
  }

  async function handleSubmit() {
    setError(null);

    const parsed = parseInt(amount, 10);
    if (!amount || isNaN(parsed) || parsed <= 0 || String(parsed) !== amount.trim()) {
      setError('Amount must be a positive whole number.');
      return;
    }
    if (parsed > 100_000) {
      setError('Amount cannot exceed 100,000 eb.');
      return;
    }
    if (!description.trim()) {
      setError('Description is required.');
      return;
    }
    if (description.trim().length > 200) {
      setError('Description must be 200 characters or fewer.');
      return;
    }

    const signed = mode === 'spend' ? -parsed : parsed;

    setLoading(true);
    try {
      await adjustBalance(characterId, signed, description.trim(), source);
      await fetchTransactions(characterId);
      handleClose(false);
    } catch {
      setError('Transaction failed. Check your balance and try again.');
    } finally {
      setLoading(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={handleClose}>
      <DialogContent className="sm:max-w-[400px]">
        <DialogHeader>
          <DialogTitle>Adjust Eurodollars</DialogTitle>
        </DialogHeader>

        <div className="space-y-4 py-2">
          {/* Mode toggle */}
          <div className="flex gap-2">
            <Button
              type="button"
              size="sm"
              variant={mode === 'add' ? 'default' : 'outline'}
              className="flex-1"
              onClick={() => setMode('add')}
            >
              Add EB
            </Button>
            <Button
              type="button"
              size="sm"
              variant={mode === 'spend' ? 'default' : 'outline'}
              className="flex-1"
              onClick={() => setMode('spend')}
            >
              Spend EB
            </Button>
          </div>

          {/* Amount */}
          <div className="space-y-1">
            <label className="text-xs text-text-muted uppercase tracking-wider">Amount (eb)</label>
            <input
              type="number"
              min={1}
              max={100000}
              step={1}
              value={amount}
              onChange={(e) => setAmount(e.target.value)}
              placeholder="e.g. 500"
              className="w-full rounded-md border border-border bg-surface px-3 py-2 text-sm text-text placeholder:text-text-muted focus:outline-none focus:ring-1 focus:ring-neon-cyan"
            />
          </div>

          {/* Description */}
          <div className="space-y-1">
            <label className="text-xs text-text-muted uppercase tracking-wider">
              Description <span className="text-text-muted/60">(max 200)</span>
            </label>
            <input
              type="text"
              maxLength={200}
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder="e.g. Bounty payment for Arasaka job"
              className="w-full rounded-md border border-border bg-surface px-3 py-2 text-sm text-text placeholder:text-text-muted focus:outline-none focus:ring-1 focus:ring-neon-cyan"
            />
          </div>

          {/* Source */}
          <div className="space-y-1">
            <label className="text-xs text-text-muted uppercase tracking-wider">Source</label>
            <select
              value={source}
              onChange={(e) => setSource(e.target.value)}
              className="w-full rounded-md border border-border bg-surface px-3 py-2 text-sm text-text focus:outline-none focus:ring-1 focus:ring-neon-cyan"
            >
              {Object.entries(SOURCE_LABELS).map(([value, label]) => (
                <option key={value} value={value}>{label}</option>
              ))}
            </select>
          </div>

          {error && (
            <p className="text-xs text-danger">{error}</p>
          )}
        </div>

        <DialogFooter>
          <Button type="button" variant="outline" onClick={() => handleClose(false)} disabled={loading}>
            Cancel
          </Button>
          <Button type="button" onClick={handleSubmit} disabled={loading}>
            {loading ? 'Saving...' : mode === 'add' ? 'Add EB' : 'Spend EB'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
