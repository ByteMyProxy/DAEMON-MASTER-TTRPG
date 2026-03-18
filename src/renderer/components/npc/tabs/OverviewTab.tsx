import { useState, useEffect } from 'react';
import { listNpcRelations } from '@/lib/api';
import type { NpcRow, NpcCreatePayload, NpcRelationRow } from '@shared/types/npc';

export function OverviewTab({
  npc,
  campaignId,
  onUpdate,
}: {
  npc: NpcRow;
  campaignId: string;
  onUpdate: (updates: Partial<NpcCreatePayload>) => Promise<void>;
}) {
  const [notes, setNotes] = useState(npc.notes ?? '');
  const [editingNotes, setEditingNotes] = useState(false);
  const [saving, setSaving] = useState(false);
  const [pinnedRelations, setPinnedRelations] = useState<NpcRelationRow[]>([]);

  useEffect(() => {
    const controller = new AbortController();
    listNpcRelations(campaignId, npc.id)
      .then((rels) => {
        if (!controller.signal.aborted) {
          setPinnedRelations(rels.filter((r) => r.pinned).slice(0, 3));
        }
      })
      .catch(() => {});
    return () => controller.abort();
  }, [campaignId, npc.id]);

  async function saveNotes() {
    setSaving(true);
    try {
      await onUpdate({ notes: notes || null });
      setEditingNotes(false);
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="p-3 space-y-4">
      {/* Backstory */}
      {npc.backstory && (
        <section>
          <h4 className="text-xs font-semibold text-text-muted uppercase tracking-wider mb-1.5">
            Backstory
          </h4>
          <p className="text-sm text-text-primary leading-relaxed">{npc.backstory}</p>
        </section>
      )}

      {/* Personality traits */}
      {npc.personality_traits && npc.personality_traits.length > 0 && (
        <section>
          <h4 className="text-xs font-semibold text-text-muted uppercase tracking-wider mb-1.5">
            Personality
          </h4>
          <div className="flex flex-wrap gap-1.5">
            {npc.personality_traits.map((trait, i) => (
              <span
                key={i}
                className="text-xs px-2 py-0.5 bg-surface border border-border rounded-sm text-text-muted"
              >
                {trait}
              </span>
            ))}
          </div>
        </section>
      )}

      {/* Pinned key relations */}
      {pinnedRelations.length > 0 && (
        <section>
          <h4 className="text-xs font-semibold text-text-muted uppercase tracking-wider mb-1.5">
            Key Relations
          </h4>
          <div className="space-y-1">
            {pinnedRelations.map((rel) => (
              <div key={rel.id} className="flex items-center gap-2 text-xs">
                <span className="text-neon-cyan/50 font-mono">★</span>
                <span className="text-text font-medium">{rel.target_label}</span>
                <span className="text-text-muted/60 font-mono">({rel.relation_type})</span>
              </div>
            ))}
          </div>
        </section>
      )}

      {/* Tags */}
      {npc.tags && npc.tags.length > 0 && (
        <section>
          <h4 className="text-xs font-semibold text-text-muted uppercase tracking-wider mb-1.5">
            Tags
          </h4>
          <div className="flex flex-wrap gap-1.5">
            {npc.tags.map((tag, i) => (
              <span
                key={i}
                className="text-xs px-2 py-0.5 bg-neon-cyan/5 border border-neon-cyan/20 rounded-sm text-neon-cyan/70 font-mono"
              >
                #{tag}
              </span>
            ))}
          </div>
        </section>
      )}

      {/* Favors owed */}
      {npc.favors_owed !== 0 && (
        <section>
          <h4 className="text-xs font-semibold text-text-muted uppercase tracking-wider mb-1.5">
            Favors Owed
          </h4>
          <span
            className={`text-sm font-mono font-bold ${
              npc.favors_owed > 0 ? 'text-neon-cyan' : 'text-red-400'
            }`}
          >
            {npc.favors_owed > 0 ? `+${npc.favors_owed}` : npc.favors_owed}
          </span>
        </section>
      )}

      {/* Notes */}
      <section>
        <div className="flex items-center justify-between mb-1.5">
          <h4 className="text-xs font-semibold text-text-muted uppercase tracking-wider">Notes</h4>
          {!editingNotes && (
            <button
              className="text-xs text-neon-cyan/60 hover:text-neon-cyan"
              onClick={() => {
                setNotes(npc.notes ?? '');
                setEditingNotes(true);
              }}
            >
              Edit
            </button>
          )}
        </div>
        {editingNotes ? (
          <div>
            <textarea
              className="w-full bg-muted border border-neon-cyan/40 px-2 py-1.5 text-sm text-text-primary focus:outline-none rounded-sm resize-none"
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              rows={5}
              maxLength={4000}
            />
            <div className="flex gap-2 justify-end mt-1">
              <button
                className="text-xs text-text-muted hover:text-text px-2 py-1"
                onClick={() => setEditingNotes(false)}
              >
                Cancel
              </button>
              <button
                disabled={saving}
                className="text-xs px-3 py-1 border border-neon-cyan/40 text-neon-cyan hover:bg-neon-cyan/10 rounded-sm disabled:opacity-50"
                onClick={() => void saveNotes()}
              >
                {saving ? 'Saving...' : 'Save'}
              </button>
            </div>
          </div>
        ) : (
          <p className="text-sm text-text-muted whitespace-pre-wrap">
            {npc.notes ? (
              npc.notes
            ) : (
              <span className="italic text-text-muted/50">No notes yet.</span>
            )}
          </p>
        )}
      </section>
    </div>
  );
}
