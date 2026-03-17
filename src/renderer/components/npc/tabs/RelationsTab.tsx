import { useState, useEffect } from 'react';
import { Plus, Trash2, Pin, PinOff, ExternalLink } from 'lucide-react';
import { useNpcStore } from '@/state/npcStore';
import { useWindowContext } from '@/components/layout/WindowFrame';
import { listNpcRelations, addNpcRelation, patchNpcRelation, deleteNpcRelation } from '@/lib/api';
import type { NpcRow, NpcRelationRow } from '@shared/types/npc';

const RELATION_TYPES = [
  'ally', 'enemy', 'contact', 'rival', 'mentor', 'informant',
  'boss', 'subordinate', 'family', 'romantic', 'other',
] as const;

export function RelationsTab({ npc, campaignId }: { npc: NpcRow; campaignId: string }) {
  const { pushHistory } = useWindowContext();
  const [relations, setRelations] = useState<NpcRelationRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [adding, setAdding] = useState(false);
  const [query, setQuery] = useState('');
  const [targetNpcId, setTargetNpcId] = useState<string | null>(null);
  const [targetLabel, setTargetLabel] = useState('');
  const [relationType, setRelationType] = useState<string>('contact');
  const [description, setDescription] = useState('');
  const [saving, setSaving] = useState(false);

  // A2: filter self from typeahead — pull stable array reference, filter outside selector
  const storeNpcs = useNpcStore((s) => s.npcs);
  const allNpcs = storeNpcs.filter((n) => n.id !== npc.id);
  const suggestions = query.trim() && !targetNpcId
    ? allNpcs.filter((n) => n.name.toLowerCase().includes(query.toLowerCase())).slice(0, 5)
    : [];

  useEffect(() => {
    listNpcRelations(campaignId, npc.id)
      .then(setRelations)
      .catch(() => {})
      .finally(() => setLoading(false));
  }, [campaignId, npc.id]);

  function resetForm() {
    setQuery('');
    setTargetNpcId(null);
    setTargetLabel('');
    setRelationType('contact');
    setDescription('');
  }

  async function handleAdd() {
    const label = targetNpcId
      ? (allNpcs.find((n) => n.id === targetNpcId)?.name ?? targetLabel)
      : targetLabel;
    if (!label.trim()) return;
    setSaving(true);
    try {
      const rel = await addNpcRelation(campaignId, npc.id, {
        target_npc_id: targetNpcId,
        target_label: label,
        relation_type: relationType,
        description: description || null,
        attitude_score: 0,
        visibility: 'public',
        pinned: false,
      });
      setRelations((prev) => [...prev, rel]);
      setAdding(false);
      resetForm();
    } finally {
      setSaving(false);
    }
  }

  async function handleTogglePin(rel: NpcRelationRow) {
    try {
      const updated = await patchNpcRelation(campaignId, npc.id, rel.id, { pinned: !rel.pinned });
      setRelations((prev) => {
        const next = prev.map((r) => r.id === rel.id ? updated : r);
        return [...next].sort((a, b) => Number(b.pinned) - Number(a.pinned));
      });
    } catch { /* non-critical */ }
  }

  async function handleDelete(rel: NpcRelationRow) {
    if (!confirm(`Remove relation with "${rel.target_label}"?`)) return;
    try {
      await deleteNpcRelation(campaignId, npc.id, rel.id);
      setRelations((prev) => prev.filter((r) => r.id !== rel.id));
    } catch { /* non-critical */ }
  }

  if (loading) return <div className="p-3 text-text-muted text-sm">Loading...</div>;

  return (
    <div className="p-3 space-y-3">
      <div className="flex items-center justify-between">
        <span className="text-xs text-text-muted">
          {relations.length} relation{relations.length !== 1 ? 's' : ''}
        </span>
        <button
          className="text-xs flex items-center gap-1 text-neon-cyan/70 hover:text-neon-cyan"
          onClick={() => setAdding((a) => !a)}
        >
          <Plus className="w-3 h-3" /> Add
        </button>
      </div>

      {adding && (
        <div className="border border-border rounded-sm p-2 space-y-2 bg-surface/50">
          <div className="relative">
            <input
              className="w-full bg-muted border border-border px-2 py-1 text-xs text-text focus:outline-none focus:border-neon-cyan/40 rounded-sm"
              placeholder="Search NPC or type a name..."
              value={targetNpcId ? (allNpcs.find((n) => n.id === targetNpcId)?.name ?? '') : query}
              onChange={(e) => {
                setQuery(e.target.value);
                setTargetNpcId(null);
                setTargetLabel(e.target.value);
              }}
              maxLength={120}
            />
            {suggestions.length > 0 && (
              <div className="absolute top-full left-0 right-0 z-10 bg-surface border border-border mt-0.5 rounded-sm shadow-lg">
                {suggestions.map((n) => (
                  <button
                    key={n.id}
                    className="w-full text-left px-2 py-1.5 text-xs text-text hover:bg-neon-cyan/10"
                    onClick={() => {
                      setTargetNpcId(n.id);
                      setQuery(n.name);
                      setTargetLabel(n.name);
                    }}
                  >
                    {n.name}
                  </button>
                ))}
              </div>
            )}
          </div>
          <select
            className="w-full bg-muted border border-border text-text-muted text-xs px-2 py-1 rounded-sm focus:outline-none"
            value={relationType}
            onChange={(e) => setRelationType(e.target.value)}
          >
            {RELATION_TYPES.map((t) => (
              <option key={t} value={t}>{t}</option>
            ))}
          </select>
          <input
            className="w-full bg-muted border border-border px-2 py-1 text-xs text-text-muted focus:outline-none rounded-sm"
            placeholder="Description (optional)"
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            maxLength={500}
          />
          <div className="flex gap-2 justify-end items-center">
            {!targetLabel.trim() && (
              <span className="text-xs text-text-muted/50 italic flex-1">Name required to add</span>
            )}
            <button
              className="text-xs text-text-muted hover:text-text px-2 py-1"
              onClick={() => { setAdding(false); resetForm(); }}
            >
              Cancel
            </button>
            <button
              disabled={saving || !targetLabel.trim()}
              className="text-xs px-3 py-1 border border-neon-cyan/40 text-neon-cyan hover:bg-neon-cyan/10 rounded-sm disabled:opacity-50"
              onClick={() => void handleAdd()}
            >
              {saving ? 'Saving...' : 'Add'}
            </button>
          </div>
        </div>
      )}

      {relations.length === 0 && !adding && (
        <p className="text-xs text-text-muted/50 italic">No relations logged yet.</p>
      )}

      <div className="space-y-1.5">
        {relations.map((rel) => (
          <div
            key={rel.id}
            className="flex items-start gap-2 px-2 py-1.5 rounded-sm bg-surface/50 border border-border/50 group"
          >
            <div className="flex-1 min-w-0">
              <div className="flex items-center gap-1.5 flex-wrap">
                {rel.target_npc_id ? (
                  <button
                    className="text-sm text-neon-cyan/80 hover:text-neon-cyan font-medium truncate flex items-center gap-1"
                    onClick={() => pushHistory(`npc:${rel.target_npc_id}`)}
                    title="Open NPC"
                  >
                    {rel.target_label}
                    <ExternalLink className="w-2.5 h-2.5 flex-shrink-0" />
                  </button>
                ) : (
                  <span className="text-sm text-text font-medium truncate">{rel.target_label}</span>
                )}
                <span className="text-xs text-text-muted font-mono">({rel.relation_type})</span>
                {rel.visibility === 'private' && (
                  <span className="text-xs text-text-muted/60" title="Private">🔒</span>
                )}
              </div>
              {rel.description && (
                <p className="text-xs text-text-muted mt-0.5">{rel.description}</p>
              )}
            </div>
            <div className="flex items-center gap-1 flex-shrink-0 opacity-0 group-hover:opacity-100 transition-opacity">
              <button
                className={`p-0.5 transition-colors ${rel.pinned ? 'text-neon-cyan/70 hover:text-neon-cyan' : 'text-text-muted hover:text-neon-cyan/60'}`}
                onClick={() => void handleTogglePin(rel)}
                title={rel.pinned ? 'Unpin' : 'Pin'}
              >
                {rel.pinned ? <Pin className="w-3 h-3" /> : <PinOff className="w-3 h-3" />}
              </button>
              <button
                className="p-0.5 text-text-muted hover:text-red-400 transition-colors"
                onClick={() => void handleDelete(rel)}
                title="Remove relation"
              >
                <Trash2 className="w-3 h-3" />
              </button>
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}
