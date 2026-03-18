import { useState, useEffect } from 'react';
import { Plus, Pencil, Trash2, Check, X } from 'lucide-react';
import { listNpcInteractions, addNpcInteraction, patchNpcInteraction, deleteNpcInteraction } from '@/lib/api';
import type { NpcRow, NpcInteractionRow } from '@shared/types/npc';

function formatDate(ts: string): string {
  return new Date(ts).toLocaleDateString(undefined, {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
  });
}

function InteractionRow({
  ix,
  campaignId,
  npcId,
  onUpdated,
  onDeleted,
}: {
  ix: NpcInteractionRow;
  campaignId: string;
  npcId: string;
  onUpdated: (updated: NpcInteractionRow) => void;
  onDeleted: (id: string) => void;
}) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(ix.summary);
  const [saving, setSaving] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);

  async function handleSave() {
    if (!draft.trim() || draft.trim() === ix.summary) { setEditing(false); return; }
    setSaving(true);
    try {
      const updated = await patchNpcInteraction(campaignId, npcId, ix.id, draft.trim());
      onUpdated(updated);
      setEditing(false);
    } finally {
      setSaving(false);
    }
  }

  async function handleDelete() {
    await deleteNpcInteraction(campaignId, npcId, ix.id);
    onDeleted(ix.id);
  }

  return (
    <div className="px-2 py-2 rounded-sm bg-surface/50 border border-border/50 group">
      {editing ? (
        <div className="space-y-1.5">
          <textarea
            className="w-full bg-muted border border-neon-cyan/40 px-2 py-1.5 text-xs text-text focus:outline-none rounded-sm resize-none"
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            rows={3}
            maxLength={1000}
            autoFocus
          />
          <div className="flex gap-1.5 justify-end">
            <button
              className="p-1 text-text-muted hover:text-text"
              onClick={() => { setDraft(ix.summary); setEditing(false); }}
              title="Cancel"
            >
              <X className="w-3 h-3" />
            </button>
            <button
              disabled={saving || !draft.trim()}
              className="p-1 text-neon-cyan hover:text-neon-cyan/80 disabled:opacity-40"
              onClick={() => void handleSave()}
              title="Save"
            >
              <Check className="w-3 h-3" />
            </button>
          </div>
        </div>
      ) : (
        <>
          <div className="flex items-start gap-1 justify-between">
            <p className="text-sm text-text-primary flex-1 min-w-0">{ix.summary}</p>
            <div className="flex items-center gap-0.5 flex-shrink-0 opacity-0 group-hover:opacity-100 transition-opacity ml-1">
              <button
                className="p-0.5 text-text-muted hover:text-neon-cyan transition-colors"
                onClick={() => { setDraft(ix.summary); setEditing(true); setConfirmDelete(false); }}
                title="Edit"
              >
                <Pencil className="w-3 h-3" />
              </button>
              {confirmDelete ? (
                <>
                  <span className="text-xs text-red-400 ml-1">Delete?</span>
                  <button
                    className="text-xs px-1 text-red-400 hover:text-red-300"
                    onClick={() => void handleDelete()}
                  >Yes</button>
                  <button
                    className="text-xs px-1 text-text-muted hover:text-text"
                    onClick={() => setConfirmDelete(false)}
                  >No</button>
                </>
              ) : (
                <button
                  className="p-0.5 text-text-muted hover:text-red-400 transition-colors"
                  onClick={() => setConfirmDelete(true)}
                  title="Delete"
                >
                  <Trash2 className="w-3 h-3" />
                </button>
              )}
            </div>
          </div>
          <span className="text-xs text-text-muted/50 mt-1 block">
            {formatDate(ix.created_at)}
          </span>
        </>
      )}
    </div>
  );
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
            autoFocus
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
          <InteractionRow
            key={ix.id}
            ix={ix}
            campaignId={campaignId}
            npcId={npc.id}
            onUpdated={(updated) =>
              setInteractions((prev) => prev.map((i) => i.id === updated.id ? updated : i))
            }
            onDeleted={(id) =>
              setInteractions((prev) => prev.filter((i) => i.id !== id))
            }
          />
        ))}
      </div>
    </div>
  );
}
