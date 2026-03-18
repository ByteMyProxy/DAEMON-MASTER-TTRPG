import { useState, useEffect } from 'react';
import { Plus, Trash2, Pin, PinOff, ExternalLink, Eye, EyeOff, Pencil, Check, X } from 'lucide-react';
import { useNpcStore } from '@/state/npcStore';
import { useWindowContext } from '@/components/layout/WindowFrame';
import { listNpcRelations, addNpcRelation, patchNpcRelation, deleteNpcRelation } from '@/lib/api';
import { NpcCreateModal } from '@/components/npc/NpcCreateModal';
import { NpcRelationGraph } from '@/components/npc/NpcRelationGraph';
import type { NpcRow, NpcRelationRow } from '@shared/types/npc';

const RELATION_TYPES = [
  'ally', 'enemy', 'contact', 'rival', 'mentor', 'informant',
  'boss', 'subordinate', 'family', 'romantic', 'other',
] as const;

// ── Inline-editable relation row ─────────────────────────────────────────────

function RelationRow({
  rel,
  campaignId,
  npcId,
  storeNpcs,
  onUpdate,
  onDelete,
  onTogglePin,
  pushHistory,
}: {
  rel: NpcRelationRow;
  campaignId: string;
  npcId: string;
  storeNpcs: NpcRow[];
  onUpdate: (updated: NpcRelationRow) => void;
  onDelete: (rel: NpcRelationRow) => void;
  onTogglePin: (rel: NpcRelationRow) => void;
  pushHistory: (route: string) => void;
}) {
  const [editing, setEditing] = useState(false);
  const [editType, setEditType] = useState(rel.relation_type);
  const [editScore, setEditScore] = useState(rel.attitude_score);
  const [editDesc, setEditDesc] = useState(rel.description ?? '');
  const [editVis, setEditVis] = useState<'public' | 'private'>(rel.visibility as 'public' | 'private');
  const [saving, setSaving] = useState(false);

  function openEdit() {
    setEditType(rel.relation_type);
    setEditScore(rel.attitude_score);
    setEditDesc(rel.description ?? '');
    setEditVis(rel.visibility as 'public' | 'private');
    setEditing(true);
  }

  async function handleSave() {
    setSaving(true);
    try {
      const updated = await patchNpcRelation(campaignId, npcId, rel.id, {
        relation_type: editType,
        attitude_score: editScore,
        description: editDesc || null,
        visibility: editVis,
      });
      onUpdate(updated);
      setEditing(false);
    } finally {
      setSaving(false);
    }
  }

  const resolvedId = rel.target_npc_id
    ?? storeNpcs.find((n) => n.name.toLowerCase().trim() === rel.target_label?.toLowerCase().trim())?.id
    ?? null;

  if (editing) {
    return (
      <div className="px-2 py-2 rounded-sm bg-surface/50 border border-neon-cyan/20 space-y-1.5">
        <span className="text-sm text-text font-medium">{rel.target_label}</span>
        <div className="flex gap-1.5 flex-wrap">
          <select
            className="bg-muted border border-border text-text-muted text-xs px-2 py-1 rounded-sm focus:outline-none focus:border-neon-cyan/40 flex-1 min-w-[100px]"
            value={editType}
            onChange={(e) => setEditType(e.target.value)}
          >
            {RELATION_TYPES.map((t) => <option key={t} value={t}>{t}</option>)}
          </select>
          <div className="flex items-center gap-1">
            <span className="text-xs text-text-muted">Score</span>
            <input
              type="number"
              min={-10}
              max={10}
              className="w-14 bg-muted border border-border text-xs text-center px-1 py-1 rounded-sm focus:outline-none focus:border-neon-cyan/40"
              value={editScore}
              onChange={(e) => setEditScore(Number(e.target.value))}
            />
          </div>
          <button
            type="button"
            onClick={() => setEditVis((v) => v === 'public' ? 'private' : 'public')}
            className={`text-xs px-2 py-0.5 rounded-sm border flex items-center gap-1 transition-colors ${
              editVis === 'private'
                ? 'border-amber-500/50 text-amber-400 bg-amber-500/10'
                : 'border-border text-text-muted hover:text-text'
            }`}
          >
            {editVis === 'private'
              ? <><EyeOff className="w-3 h-3" /> GM Only</>
              : <><Eye className="w-3 h-3" /> Public</>
            }
          </button>
        </div>
        <input
          className="w-full bg-muted border border-border px-2 py-1 text-xs text-text-muted focus:outline-none focus:border-neon-cyan/40 rounded-sm"
          placeholder="Description (optional)"
          value={editDesc}
          onChange={(e) => setEditDesc(e.target.value)}
          maxLength={500}
        />
        <div className="flex gap-1.5 justify-end">
          <button
            className="p-1 text-text-muted hover:text-text transition-colors"
            onClick={() => setEditing(false)}
            title="Cancel"
          >
            <X className="w-3 h-3" />
          </button>
          <button
            disabled={saving}
            className="p-1 text-neon-cyan hover:text-neon-cyan/80 disabled:opacity-40 transition-colors"
            onClick={() => void handleSave()}
            title="Save"
          >
            <Check className="w-3 h-3" />
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="flex items-start gap-2 px-2 py-1.5 rounded-sm bg-surface/50 border border-border/50 group">
      <div className="flex-1 min-w-0">
        <div className="flex items-center gap-1.5 flex-wrap">
          {resolvedId ? (
            <button
              className="text-sm text-neon-cyan/80 hover:text-neon-cyan font-medium truncate flex items-center gap-1"
              onClick={() => pushHistory(`npc:${resolvedId}`)}
              title="Open NPC"
            >
              {rel.target_label}
              <ExternalLink className="w-2.5 h-2.5 flex-shrink-0" />
            </button>
          ) : (
            <span className="text-sm text-text font-medium truncate">{rel.target_label}</span>
          )}
          <span className="text-xs text-text-muted font-mono">({rel.relation_type})</span>
          {rel.attitude_score !== 0 && (
            <span className={`text-xs font-mono font-bold flex-shrink-0 ${
              rel.attitude_score > 0 ? 'text-green-400' : 'text-red-400'
            }`}>
              {rel.attitude_score > 0 ? `+${rel.attitude_score}` : rel.attitude_score}
            </span>
          )}
          {rel.visibility === 'private' && (
            <span className="text-xs text-text-muted/60" title="GM Only">🔒</span>
          )}
        </div>
        {rel.description && (
          <p className="text-xs text-text-muted mt-0.5">{rel.description}</p>
        )}
      </div>
      <div className="flex items-center gap-1 flex-shrink-0 opacity-0 group-hover:opacity-100 transition-opacity">
        <button
          className="p-0.5 text-text-muted hover:text-neon-cyan/80 transition-colors"
          onClick={openEdit}
          title="Edit relation"
        >
          <Pencil className="w-3 h-3" />
        </button>
        <button
          className={`p-0.5 transition-colors ${rel.pinned ? 'text-neon-cyan/70 hover:text-neon-cyan' : 'text-text-muted hover:text-neon-cyan/60'}`}
          onClick={() => onTogglePin(rel)}
          title={rel.pinned ? 'Unpin' : 'Pin'}
        >
          {rel.pinned ? <Pin className="w-3 h-3" /> : <PinOff className="w-3 h-3" />}
        </button>
        <button
          className="p-0.5 text-text-muted hover:text-red-400 transition-colors"
          onClick={() => onDelete(rel)}
          title="Remove relation"
        >
          <Trash2 className="w-3 h-3" />
        </button>
      </div>
    </div>
  );
}

// ── Main tab ─────────────────────────────────────────────────────────────────

export function RelationsTab({ npc, campaignId }: { npc: NpcRow; campaignId: string }) {
  const { pushHistory } = useWindowContext();
  const [relations, setRelations] = useState<NpcRelationRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [adding, setAdding] = useState(false);
  const [viewMode, setViewMode] = useState<'list' | 'graph'>('list');
  const [query, setQuery] = useState('');
  const [targetNpcId, setTargetNpcId] = useState<string | null>(null);
  const [targetLabel, setTargetLabel] = useState('');
  const [relationType, setRelationType] = useState<string>('contact');
  const [attitudeScore, setAttitudeScore] = useState(0);
  const [description, setDescription] = useState('');
  const [visibility, setVisibility] = useState<'public' | 'private'>('public');
  const [saving, setSaving] = useState(false);
  const [showInlineCreate, setShowInlineCreate] = useState(false);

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
    setAttitudeScore(0);
    setDescription('');
    setVisibility('public');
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
        attitude_score: attitudeScore,
        visibility,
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
        <div className="flex items-center gap-2">
          {relations.length > 0 && (
            <button
              className={`text-xs px-2 py-0.5 rounded-sm border transition-colors ${
                viewMode === 'graph'
                  ? 'border-neon-cyan/50 text-neon-cyan bg-neon-cyan/10'
                  : 'border-border text-text-muted hover:text-text'
              }`}
              onClick={() => setViewMode((m) => m === 'list' ? 'graph' : 'list')}
            >
              {viewMode === 'list' ? 'Graph' : 'List'}
            </button>
          )}
          <button
            className="text-xs flex items-center gap-1 text-neon-cyan/70 hover:text-neon-cyan"
            onClick={() => setAdding((a) => !a)}
          >
            <Plus className="w-3 h-3" /> Add
          </button>
        </div>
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
            {query.trim() && !targetNpcId && suggestions.length === 0 && (
              <div className="absolute top-full left-0 right-0 z-10 bg-surface border border-border mt-0.5 rounded-sm shadow-lg">
                <button
                  className="w-full text-left px-2 py-1.5 text-xs text-neon-cyan/70 hover:bg-neon-cyan/10"
                  onClick={() => setShowInlineCreate(true)}
                >
                  + Create &ldquo;{query}&rdquo; as new NPC
                </button>
              </div>
            )}
          </div>
          <div className="flex gap-1.5">
            <select
              className="flex-1 bg-muted border border-border text-text-muted text-xs px-2 py-1 rounded-sm focus:outline-none"
              value={relationType}
              onChange={(e) => setRelationType(e.target.value)}
            >
              {RELATION_TYPES.map((t) => (
                <option key={t} value={t}>{t}</option>
              ))}
            </select>
            <div className="flex items-center gap-1 flex-shrink-0">
              <span className="text-xs text-text-muted">Score</span>
              <input
                type="number"
                min={-10}
                max={10}
                className="w-14 bg-muted border border-border text-xs text-center px-1 py-1 rounded-sm focus:outline-none focus:border-neon-cyan/40"
                value={attitudeScore}
                onChange={(e) => setAttitudeScore(Number(e.target.value))}
              />
            </div>
          </div>
          <input
            className="w-full bg-muted border border-border px-2 py-1 text-xs text-text-muted focus:outline-none rounded-sm"
            placeholder="Description (optional)"
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            maxLength={500}
          />
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => setVisibility((v) => v === 'public' ? 'private' : 'public')}
              className={`text-xs px-2 py-0.5 rounded-sm border flex items-center gap-1 transition-colors ${
                visibility === 'private'
                  ? 'border-amber-500/50 text-amber-400 bg-amber-500/10'
                  : 'border-border text-text-muted hover:text-text'
              }`}
            >
              {visibility === 'private'
                ? <><EyeOff className="w-3 h-3" /> GM Only</>
                : <><Eye className="w-3 h-3" /> Public</>
              }
            </button>
          </div>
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

      {showInlineCreate && (
        <NpcCreateModal
          prefill={{ name: query }}
          onClose={() => setShowInlineCreate(false)}
          onCreated={(newNpc) => {
            setTargetNpcId(newNpc.id);
            setTargetLabel(newNpc.name);
            setQuery(newNpc.name);
            setShowInlineCreate(false);
          }}
        />
      )}

      {relations.length === 0 && !adding && (
        <p className="text-xs text-text-muted/50 italic">No relations logged yet.</p>
      )}

      {viewMode === 'graph' && relations.length > 0 ? (
        <div className="h-64 -mx-3">
          <NpcRelationGraph npc={npc} relations={relations} allNpcs={storeNpcs} />
        </div>
      ) : (
        <div className="space-y-1.5">
          {relations.map((rel) => (
            <RelationRow
              key={rel.id}
              rel={rel}
              campaignId={campaignId}
              npcId={npc.id}
              storeNpcs={storeNpcs}
              onUpdate={(updated) =>
                setRelations((prev) => prev.map((r) => r.id === updated.id ? updated : r))
              }
              onDelete={handleDelete}
              onTogglePin={handleTogglePin}
              pushHistory={pushHistory}
            />
          ))}
        </div>
      )}
    </div>
  );
}
