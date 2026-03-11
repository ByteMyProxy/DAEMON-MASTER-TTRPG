import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { useInventoryStore } from '@/state/inventoryStore';
import { useWindowManagerStore } from '@/state/windowManagerStore';

interface AdjustEBWindowProps {
  characterId?: string;
}

const VALID_SOURCES = ['gm_grant', 'mission_reward', 'correction', 'other'] as const;
type SourceType = typeof VALID_SOURCES[number];

const SOURCE_LABELS: Record<SourceType, string> = {
  gm_grant: 'GM Grant',
  mission_reward: 'Mission Reward',
  correction: 'Correction',
  other: 'Other',
};

function closeSelf() {
  const { windows, closeWindow } = useWindowManagerStore.getState();
  const win = windows.find((w) => w.componentKey === 'adjustEB');
  if (win) closeWindow(win.id);
}

export function AdjustEBWindow({ characterId }: AdjustEBWindowProps) {
  const { adjustBalance, fetchTransactions } = useInventoryStore();

  const [mode, setMode] = useState<'add' | 'spend'>('add');
  const [amount, setAmount] = useState('');
  const [description, setDescription] = useState('');
  const [source, setSource] = useState<SourceType>('other');
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  async function handleSubmit() {
    if (!characterId) return;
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
    if (!(VALID_SOURCES as readonly string[]).includes(source)) {
      setError('Invalid source type.');
      return;
    }

    const signed = mode === 'spend' ? -parsed : parsed;

    setLoading(true);
    try {
      await adjustBalance(characterId, signed, description.trim(), source);
      await fetchTransactions(characterId);
      closeSelf();
    } catch {
      setError('Transaction failed. Check your balance and try again.');
    } finally {
      setLoading(false);
    }
  }

  const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  if (!characterId || !UUID_RE.test(characterId)) {
    return <div className="p-6 text-sm text-text-muted">No character selected.</div>;
  }

  return (
    <div className="flex flex-col h-full overflow-y-auto p-6 space-y-4">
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
          onChange={(e) => setSource(e.target.value as SourceType)}
          className="w-full rounded-md border border-border bg-surface px-3 py-2 text-sm text-text focus:outline-none focus:ring-1 focus:ring-neon-cyan"
        >
          {Object.entries(SOURCE_LABELS).map(([value, label]) => (
            <option key={value} value={value}>{label}</option>
          ))}
        </select>
      </div>

      {error && <p className="text-xs text-danger">{error}</p>}

      <div className="flex justify-end gap-2 pt-2">
        <Button type="button" variant="outline" onClick={closeSelf} disabled={loading}>
          Cancel
        </Button>
        <Button type="button" onClick={handleSubmit} disabled={loading}>
          {loading ? 'Saving...' : mode === 'add' ? 'Add EB' : 'Spend EB'}
        </Button>
      </div>
    </div>
  );
}
