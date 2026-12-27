import { useState } from 'react';
import { Sparkles, RotateCcw } from 'lucide-react';
import { aiPreviewNpc, createNpc } from '@/lib/api';
import { RoleInput } from './RoleInput';
import { NpcRoleAbilityInput } from './NpcRoleAbilityInput';
import type { NpcRole } from '@shared/data/npcRole';
import type { NpcRow, NpcCreatePayload } from '@shared/types/npc';

type Preview = Partial<NpcCreatePayload>;

export function NpcAICreateFlow({
  campaignId,
  onCreated,
  onCancel,
  onReviewChange,
}: {
  campaignId: string;
  onCreated: (npc: NpcRow) => void;
  onCancel: () => void;
  onReviewChange?: (reviewing: boolean) => void;
}) {
  const [prompt, setPrompt] = useState('');
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [preview, setPreview] = useState<Preview | null>(null);

  // Editable fields shown in review panel
  const [name, setName] = useState('');
  const [relationship, setRelationship] = useState('neutral');
  const [backstory, setBackstory] = useState('');
  const [notes, setNotes] = useState('');
  const [org, setOrg] = useState('');
  const [position, setPosition] = useState('');
  const [role, setRole] = useState<NpcRole>({ role: null, role_ability_rank: null });

  function applyPreview(p: Preview) {
    setPreview(p);
    onReviewChange?.(true);
    setName(p.name ?? '');
    setRelationship(p.relationship ?? 'neutral');
    setBackstory(p.backstory ?? '');
    setNotes(p.notes ?? '');
    setOrg(p.organization ?? '');
    setPosition(p.position ?? '');
    setRole({ role: p.role ?? null, role_ability_rank: p.role_ability_rank ?? null });
  }

  async function handleGenerate() {
    if (!prompt.trim()) return;
    setLoading(true);
    setError(null);
    try {
      const data = await aiPreviewNpc(campaignId, prompt);
      applyPreview(data);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Generation failed');
    } finally {
      setLoading(false);
    }
  }

  async function handleConfirm() {
    if (!name.trim() || !preview) return;
    setSaving(true);
    setError(null);
    try {
      const payload: NpcCreatePayload = {
        ...preview,
        name: name.trim(),
        relationship: relationship as NpcRow['relationship'],
        backstory: backstory.trim() || null,
        notes: notes.trim() || null,
        organization: org.trim() || null,
        position: position.trim() || null,
        ...role,
        created_by: 'ai',
        first_met: preview.first_met ?? new Date().toISOString().slice(0, 10),
        attitude_score: preview.attitude_score ?? 0,
        favors_owed: preview.favors_owed ?? 0,
        last_interaction: null,
        pinned: false,
        tags: preview.tags ?? null,
        personality_traits: preview.personality_traits ?? null,
        plot_hooks: preview.plot_hooks ?? null,
        stats: preview.stats ?? null,
        skills: preview.skills ?? null,
      };
      const npc = await createNpc(campaignId, payload);
      onCreated(npc);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Failed to save NPC');
    } finally {
      setSaving(false);
    }
  }

  if (preview) {
    return (
      <div className="space-y-3">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2 text-neon-cyan/70">
            <Sparkles className="w-4 h-4" />
            <span className="text-xs font-mono uppercase tracking-wider">Review Generated NPC</span>
          </div>
          <button
            className="text-xs text-text-muted hover:text-text flex items-center gap-1"
            onClick={() => { setPreview(null); setError(null); onReviewChange?.(false); }}
            title="Regenerate"
          >
            <RotateCcw className="w-3 h-3" /> Regenerate
          </button>
        </div>

        <div className="space-y-2 overflow-y-auto max-h-[73vh] pr-1">
          <input
            className="w-full bg-muted border border-border px-3 py-1.5 text-sm text-text-primary focus:outline-none focus:border-neon-cyan/40 rounded-sm"
            placeholder="Name *"
            value={name}
            onChange={(e) => setName(e.target.value)}
            maxLength={120}
          />
          <div className="flex gap-2">
            <select
              className="bg-muted border border-border text-text-muted text-xs px-2 py-1.5 rounded-sm focus:outline-none"
              value={relationship}
              onChange={(e) => setRelationship(e.target.value)}
            >
              {(['allied', 'friendly', 'neutral', 'hostile', 'enemy'] as const).map((r) => (
                <option key={r} value={r}>{r}</option>
              ))}
            </select>
            <input
              className="flex-1 bg-muted border border-border px-3 py-1.5 text-xs text-text-muted focus:outline-none focus:border-neon-cyan/40 rounded-sm"
              placeholder="Organization"
              value={org}
              onChange={(e) => setOrg(e.target.value)}
              maxLength={120}
            />
          </div>
          <RoleInput value={position} onChange={(v) => setPosition(v ?? '')} />
          <NpcRoleAbilityInput value={role} onChange={setRole} />
          <textarea
            className="w-full bg-muted border border-border px-3 py-2 text-xs text-text-muted focus:outline-none focus:border-neon-cyan/40 rounded-sm"
            style={{ height: 140, resize: 'vertical' }}
            placeholder="Backstory"
            value={backstory}
            onChange={(e) => setBackstory(e.target.value)}
            maxLength={2000}
          />
          {preview.personality_traits && preview.personality_traits.length > 0 && (
            <div className="flex flex-wrap gap-1">
              {preview.personality_traits.map((t: string, i: number) => (
                <span key={i} className="text-xs px-1.5 py-0.5 border border-border/50 text-text-muted rounded-sm">
                  {t}
                </span>
              ))}
            </div>
          )}
          <textarea
            className="w-full bg-muted border border-border px-3 py-2 text-xs text-text-muted focus:outline-none focus:border-neon-cyan/40 rounded-sm"
            style={{ height: 100, resize: 'vertical' }}
            placeholder="Notes"
            value={notes}
            onChange={(e) => setNotes(e.target.value)}
            maxLength={2000}
          />
        </div>

        {error && <p className="text-xs text-red-400">{error}</p>}
        <div className="flex gap-2 justify-end">
          <button
            className="text-xs text-text-muted hover:text-text px-2 py-1"
            onClick={onCancel}
            disabled={saving}
          >
            Cancel
          </button>
          <button
            disabled={saving || !name.trim()}
            className="text-xs px-3 py-1.5 border border-neon-cyan/40 text-neon-cyan hover:bg-neon-cyan/10 rounded-sm disabled:opacity-50 flex items-center gap-1"
            onClick={() => void handleConfirm()}
          >
            <Sparkles className="w-3 h-3" />
            {saving ? 'Saving...' : 'Confirm & Save'}
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-3">
      <div className="flex items-center gap-2 text-neon-cyan/70">
        <Sparkles className="w-4 h-4" />
        <span className="text-xs font-mono uppercase tracking-wider">AI-Generate NPC</span>
      </div>
      <p className="text-xs text-text-muted">
        Describe the NPC and the GM will flesh them out automatically.
      </p>
      <textarea
        className="w-full bg-muted border border-border px-3 py-2 text-sm text-text-primary focus:outline-none focus:border-neon-cyan/40 rounded-sm resize-none"
        placeholder={`e.g. "A Maelstrom fixer in Rancho Coronado who works as a black-market broker. Paranoid but loyal to paying clients."`}
        value={prompt}
        onChange={(e) => setPrompt(e.target.value)}
        rows={4}
        maxLength={500}
        disabled={loading}
      />
      {error && <p className="text-xs text-red-400">{error}</p>}
      <div className="flex gap-2 justify-end">
        <button
          className="text-xs text-text-muted hover:text-text px-2 py-1"
          onClick={onCancel}
          disabled={loading}
        >
          Cancel
        </button>
        <button
          disabled={loading || !prompt.trim()}
          className="text-xs px-3 py-1.5 border border-neon-cyan/40 text-neon-cyan hover:bg-neon-cyan/10 rounded-sm disabled:opacity-50 flex items-center gap-1"
          onClick={() => void handleGenerate()}
        >
          <Sparkles className="w-3 h-3" />
          {loading ? 'Generating...' : 'Generate'}
        </button>
      </div>
    </div>
  );
}
