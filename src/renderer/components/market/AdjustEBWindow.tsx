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
  const win = windows.find((w: { componentKey: string; id: string }) => w.componentKey === 'adjustEB');
  if (win) closeWindow(win.id);
}

const INPUT_CLASS =
  'w-full rounded-none border border-[#1a2a3a] bg-[#0a0e14] px-3 py-2 text-sm text-[#a8c4d4] placeholder:text-[#2a4a5a] focus:outline-none focus:border-[#00f0ff]/60 focus:ring-0';

const LABEL_CLASS = 'text-[10px] font-semibold tracking-[0.22em] uppercase text-[#5a8a9a]';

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
    return (
      <div
        className="p-6 text-[10px] tracking-[0.16em] uppercase text-[#2a4a5a]"
        style={{ fontFamily: "'Rajdhani', sans-serif" }}
      >
        No character selected.
      </div>
    );
  }

  return (
    <div className="flex flex-col h-full overflow-y-auto p-4 space-y-3 bg-[#0a0e14]">

      {/* Mode toggle */}
      <div className="flex gap-0 border border-[#1a2a3a]">
        <button
          type="button"
          onClick={() => setMode('add')}
          className={`flex-1 py-2 text-[10px] font-semibold tracking-[0.18em] uppercase transition-colors ${
            mode === 'add'
              ? 'bg-[#00f0ff]/10 text-[#00f0ff] border-r border-[#1a2a3a]'
              : 'bg-transparent text-[#3a6a80] hover:text-[#5a8a9a] border-r border-[#1a2a3a]'
          }`}
          style={{ fontFamily: "'Rajdhani', sans-serif" }}
        >
          Add EB
        </button>
        <button
          type="button"
          onClick={() => setMode('spend')}
          className={`flex-1 py-2 text-[10px] font-semibold tracking-[0.18em] uppercase transition-colors ${
            mode === 'spend'
              ? 'bg-[#ffb627]/10 text-[#ffb627]'
              : 'bg-transparent text-[#3a6a80] hover:text-[#5a8a9a]'
          }`}
          style={{ fontFamily: "'Rajdhani', sans-serif" }}
        >
          Spend EB
        </button>
      </div>

      {/* Amount */}
      <div className="space-y-1">
        <label className={LABEL_CLASS} style={{ fontFamily: "'Rajdhani', sans-serif" }}>
          Amount (EB)
        </label>
        <input
          type="number"
          min={1}
          max={100000}
          step={1}
          value={amount}
          onChange={(e) => setAmount(e.target.value)}
          placeholder="e.g. 500"
          className={INPUT_CLASS}
          style={{ fontFamily: "'JetBrains Mono', monospace" }}
        />
      </div>

      {/* Description */}
      <div className="space-y-1">
        <label className={LABEL_CLASS} style={{ fontFamily: "'Rajdhani', sans-serif" }}>
          Description{' '}
          <span className="text-[#2a4a5a]">(max 200)</span>
        </label>
        <input
          type="text"
          maxLength={200}
          value={description}
          onChange={(e) => setDescription(e.target.value)}
          placeholder="e.g. Bounty payment for Arasaka job"
          className={INPUT_CLASS}
          style={{ fontFamily: "'JetBrains Mono', monospace" }}
        />
      </div>

      {/* Source */}
      <div className="space-y-1">
        <label className={LABEL_CLASS} style={{ fontFamily: "'Rajdhani', sans-serif" }}>
          Source
        </label>
        <select
          value={source}
          onChange={(e) => setSource(e.target.value as SourceType)}
          className={INPUT_CLASS}
          style={{ fontFamily: "'Rajdhani', sans-serif" }}
        >
          {Object.entries(SOURCE_LABELS).map(([value, label]) => (
            <option key={value} value={value}>{label}</option>
          ))}
        </select>
      </div>

      {error && (
        <p
          className="text-[10px] text-[#f03a47]"
          style={{ fontFamily: "'Rajdhani', sans-serif" }}
        >
          {error}
        </p>
      )}

      <div className="flex justify-end gap-2 pt-1">
        <Button type="button" variant="outline" onClick={closeSelf} disabled={loading}>
          Cancel
        </Button>
        <Button
          type="button"
          onClick={handleSubmit}
          disabled={loading}
          className="border border-[#ffb627]/60 text-[#ffb627] bg-[#ffb627]/10 hover:bg-[#ffb627]/20 disabled:opacity-40"
        >
          {loading ? 'Saving...' : mode === 'add' ? 'Add EB' : 'Spend EB'}
        </Button>
      </div>
    </div>
  );
}
