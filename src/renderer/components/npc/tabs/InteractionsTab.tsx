import { useState, useEffect } from 'react';
import { Plus } from 'lucide-react';
import { listNpcInteractions, addNpcInteraction } from '@/lib/api';
import type { NpcRow, NpcInteractionRow } from '@shared/types/npc';

function formatDate(ts: string): string {
  return new Date(ts).toLocaleDateString(undefined, {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
  });
}

export function InteractionsTab({ npc, campaignId }: { npc: NpcRow; campaignId: string }) {
  const [interactions, setInteractions] = useState<NpcInteractionRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [adding, setAdding] = useState(false);
  const [summary, setSummary] = useState('');
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    listNpcInteractions(campaignId, npc.id)
      .then(setInteractions)
      .catch(() => {})
      .finally(() => setLoading(false));
  }, [campaignId, npc.id]);

  async function handleAdd() {
    if (!summary.trim()) return;
    setSaving(true);
    try {
      const interaction = await addNpcInteraction(campaignId, npc.id, { summary });
      setInteractions((prev) => [interaction, ...prev]);
      setSummary('');
      setAdding(false);
    } finally {
      setSaving(false);
    }
  }

  if (loading) return <div className="p-3 text-text-muted text-sm">Loading...</div>;

  return (
    <div className="p-3 space-y-3">
      <div className="flex items-center justify-between">
        <span className="text-xs text-text-muted">
          {interactions.length} interaction{interactions.length !== 1 ? 's' : ''}
        </span>
        <button
          className="text-xs flex items-center gap-1 text-neon-cyan/70 hover:text-neon-cyan"
          onClick={() => setAdding((a) => !a)}
        >
          <Plus className="w-3 h-3" /> Log
        </button>
      </div>

      {adding && (
        <div className="border border-border rounded-sm p-2 space-y-2 bg-surface/50">
          <textarea
            className="w-full bg-muted border border-border px-2 py-1.5 text-xs text-text focus:outline-none focus:border-neon-cyan/40 rounded-sm resize-none"
            placeholder="What happened in this interaction?"
            value={summary}
            onChange={(e) => setSummary(e.target.value)}
            rows={3}
            maxLength={1000}
          />
          <div className="flex gap-2 justify-end">
            <button
              className="text-xs text-text-muted hover:text-text px-2 py-1"
              onClick={() => { setAdding(false); setSummary(''); }}
            >
              Cancel
            </button>
            <button
              disabled={saving || !summary.trim()}
              className="text-xs px-3 py-1 border border-neon-cyan/40 text-neon-cyan hover:bg-neon-cyan/10 rounded-sm disabled:opacity-50"
              onClick={() => void handleAdd()}
            >
              {saving ? 'Saving...' : 'Log'}
            </button>
          </div>
        </div>
      )}

      {interactions.length === 0 && !adding && (
        <p className="text-xs text-text-muted/50 italic">No interactions logged yet.</p>
      )}

      <div className="space-y-2">
        {interactions.map((ix) => (
          <div
            key={ix.id}
            className="px-2 py-2 rounded-sm bg-surface/50 border border-border/50"
          >
            <p className="text-sm text-text-primary">{ix.summary}</p>
            <span className="text-xs text-text-muted/50 mt-1 block">
              {formatDate(ix.created_at)}
            </span>
          </div>
        ))}
      </div>
    </div>
  );
}
