import { useState } from 'react';
import { X, Sparkles } from 'lucide-react';
import { useCampaignStore } from '@/state/campaignStore';
import { useNpcStore } from '@/state/npcStore';
import { createNpc } from '@/lib/api';
import { NpcAICreateFlow } from './NpcAICreateFlow';
import { RoleInput } from './RoleInput';
import { NpcRoleAbilityInput } from './NpcRoleAbilityInput';
import type { NpcRole } from '@shared/data/npcRole';
import { BlockFacts } from './BlockFacts';
import { StatBlockPicker } from './StatBlockPicker';
import { useStatBlocks } from '@/lib/statBlocks';
import { NPC_ARCHETYPES } from '@/data/npcArchetypes';
import type { NpcRow, NpcCreatePayload, NpcFromBlock } from '@shared/types/npc';
import type { NpcMentionFencePayload } from '@/lib/mechanicsDispatcher';

const RELATIONSHIP_OPTIONS = ['allied', 'friendly', 'neutral', 'hostile', 'enemy'] as const;

type CreateMode = 'manual' | 'ai';

// ── Manual create form ──────────────────────────────────────────────────────

function ManualForm({
  campaignId,
  prefill,
  onCreated,
  onCancel,
}: {
  campaignId: string;
  prefill?: Partial<NpcCreatePayload>;
  onCreated: (npc: NpcRow) => void;
  onCancel: () => void;
}) {
  const today = new Date().toISOString().slice(0, 10);
  const [name, setName] = useState(prefill?.name ?? '');
  const [relationship, setRelationship] = useState<NpcRow['relationship']>(
    prefill?.relationship ?? 'neutral'
  );
  const [org, setOrg] = useState(prefill?.organization ?? '');
  const [position, setPosition] = useState(prefill?.position ?? '');
  const [role, setRole] = useState<NpcRole>({ role: prefill?.role ?? null, role_ability_rank: prefill?.role_ability_rank ?? null });
  const [backstory, setBackstory] = useState(prefill?.backstory ?? '');
  const [notes, setNotes] = useState(prefill?.notes ?? '');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [nameTouched, setNameTouched] = useState(false);
  const [picked, setPicked] = useState(prefill !== undefined);
  const { templates, availability } = useStatBlocks();
  const [blockName, setBlockName] = useState('');
  const block = templates.find((t) => t.name === blockName);

  const fillIn = (from: Partial<NpcCreatePayload>) => {
    setPicked(true);
    setRelationship(from.relationship ?? 'neutral');
    setOrg(from.organization ?? '');
    setPosition(from.position ?? '');
    setBackstory(from.backstory ?? '');
  };

  /** #634: the name follows the block until somebody types one. */
  const chooseBlock = (next: string) => {
    if (name === '' || name === blockName) setName(next);
    if (next !== '' && blockName === '' && prefill === undefined) setRelationship('hostile');
    setBlockName(next);
  };

  async function handleSubmit() {
    if (!name.trim()) return;
    setSaving(true);
    setError(null);
    try {
      const told: Omit<NpcCreatePayload, 'stats' | 'skills'> = {
        name: name.trim(),
        relationship,
        attitude_score: 0,
        organization: org.trim() || null,
        position: position.trim() || null,
        first_met: today,
        last_interaction: null,
        backstory: backstory.trim() || null,
        personality_traits: null,
        plot_hooks: null,
        favors_owed: 0,
        notes: notes.trim() || null,
        created_by: 'manual',
        tags: null,
        pinned: false,
      };
      // The numbers of a block are the server's to look up
      const payload: NpcCreatePayload | NpcFromBlock = block ? { ...told, from_block: block.name } : { ...told, ...role, stats: null, skills: null };
      const npc = await createNpc(campaignId, payload);
      onCreated(npc);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Failed to create NPC');
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="space-y-3">
      {!picked && !block && <ArchetypePicker onSelect={fillIn} />}
      <div className="space-y-2">
        <StatBlockPicker templates={templates} availability={availability} value={block ? blockName : ''} onChange={chooseBlock} none="No stat block (enter by hand)" />
        {block && <BlockFacts block={block.keep} who={block} unread={block.unread} />}
        <input
          className={`w-full bg-muted border px-3 py-1.5 text-sm text-text-primary focus:outline-none rounded-sm ${
            nameTouched && !name.trim()
              ? 'border-red-500/60 focus:border-red-500/60'
              : 'border-border focus:border-neon-cyan/40'
          }`}
          placeholder="Name *"
          value={name}
          onChange={(e) => setName(e.target.value)}
          onBlur={() => setNameTouched(true)}
          maxLength={120}
          autoFocus
        />
        {nameTouched && !name.trim() && (
          <p className="text-xs text-red-400">Name is required</p>
        )}
        <div className="flex gap-2">
          <select
            className="bg-muted border border-border text-text-muted text-xs px-2 py-1.5 rounded-sm focus:outline-none"
            value={relationship}
            onChange={(e) => setRelationship(e.target.value as NpcRow['relationship'])}
          >
            {RELATIONSHIP_OPTIONS.map((r) => (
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
        {!block && <NpcRoleAbilityInput value={role} onChange={setRole} />}
        <textarea
          className="w-full bg-muted border border-border px-3 py-2 text-xs text-text-muted focus:outline-none focus:border-neon-cyan/40 rounded-sm resize-none"
          placeholder="Backstory (optional)"
          value={backstory}
          onChange={(e) => setBackstory(e.target.value)}
          rows={3}
          maxLength={2000}
        />
        <textarea
          className="w-full bg-muted border border-border px-3 py-2 text-xs text-text-muted focus:outline-none focus:border-neon-cyan/40 rounded-sm resize-none"
          placeholder="Notes (optional)"
          value={notes}
          onChange={(e) => setNotes(e.target.value)}
          rows={2}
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
          className="text-xs px-3 py-1.5 border border-neon-cyan/40 text-neon-cyan hover:bg-neon-cyan/10 rounded-sm disabled:opacity-50"
          onClick={() => void handleSubmit()}
        >
          {saving ? 'Creating...' : 'Create'}
        </button>
      </div>
    </div>
  );
}

// ── Archetype picker ────────────────────────────────────────────────────────

function ArchetypePicker({ onSelect }: { onSelect: (prefill: Partial<NpcCreatePayload>) => void }) {
  return (
    <div className="space-y-2">
      <p className="text-xs text-text-muted">Start from a template:</p>
      <div className="flex flex-wrap gap-1.5">
        {NPC_ARCHETYPES.map((a) => (
          <button
            key={a.id}
            className="text-xs px-2 py-1 border border-border text-text-muted hover:border-neon-cyan/40 hover:text-neon-cyan rounded-sm transition-colors"
            onClick={() =>
              onSelect({
                relationship: a.defaults.relationship,
                organization: a.defaults.organization ?? null,
                position: a.defaults.position ?? null,
                backstory: a.defaults.backstory ?? null,
              })
            }
          >
            {a.label}
          </button>
        ))}
      </div>
    </div>
  );
}

// ── NpcCreateModal ──────────────────────────────────────────────────────────

export function NpcCreateModal({
  onClose,
  prefill,
  onCreated: onCreatedProp,
}: {
  onClose: () => void;
  prefill?: Partial<NpcCreatePayload>;
  onCreated?: (npc: NpcRow) => void;
}) {
  const campaignId = useCampaignStore.getState().activeCampaign?.id ?? '';
  const [mode, setMode] = useState<CreateMode>('manual');
  const [aiReviewing, setAiReviewing] = useState(false);

  function handleCreated(npc: NpcRow) {
    useNpcStore.getState().addNpc(npc);
    // Exclusive dismiss: if caller provided onCreated, let them manage dismissal.
    // Otherwise fall back to onClose so existing callers (NpcPage, NpcCreateMentionModal) still work.
    if (onCreatedProp) { onCreatedProp(npc); } else { onClose(); }
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60">
      <div className={`bg-surface border border-border rounded-sm w-full mx-4 shadow-xl transition-all ${aiReviewing ? 'max-w-lg' : 'max-w-md'}`}>
        {/* Header */}
        <div className="flex items-center justify-between px-4 py-3 border-b border-border">
          <span className="text-sm font-semibold text-text-primary">Add NPC</span>
          <div className="flex items-center gap-3">
            {/* Mode toggle */}
            <button
              className={`text-xs flex items-center gap-1 px-2 py-0.5 rounded-sm transition-colors ${
                mode === 'ai'
                  ? 'text-neon-cyan bg-neon-cyan/10 border border-neon-cyan/30'
                  : 'text-text-muted hover:text-neon-cyan'
              }`}
              onClick={() => setMode((m) => (m === 'ai' ? 'manual' : 'ai'))}
            >
              <Sparkles className="w-3 h-3" />
              AI
            </button>
            <button
              className="text-text-muted hover:text-text p-0.5"
              onClick={onClose}
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Body */}
        <div className="p-4 space-y-3">
          {mode === 'ai' ? (
            <NpcAICreateFlow
              campaignId={campaignId}
              onCreated={handleCreated}
              onCancel={() => { setMode('manual'); setAiReviewing(false); }}
              onReviewChange={setAiReviewing}
            />
          ) : (
            <ManualForm
              campaignId={campaignId}
              prefill={prefill}
              onCreated={handleCreated}
              onCancel={onClose}
            />
          )}
        </div>
      </div>
    </div>
  );
}

// ── NpcCreateMentionModal ───────────────────────────────────────────────────
// Slim wrapper used by ChatPanel when an NPC_MENTION fence fires.

export function NpcCreateMentionModal({
  mention,
  onClose,
}: {
  mention: NpcMentionFencePayload;
  onClose: () => void;
}) {
  const prefill: Partial<NpcCreatePayload> = {
    name: mention.name,
    relationship: mention.relationship ?? 'neutral',
    position: mention.role ?? null,
    role: mention.cpr_role ?? null,
    role_ability_rank: mention.role_ability_rank ?? null,
    organization: mention.organization ?? null,
  };
  return <NpcCreateModal prefill={prefill} onClose={onClose} />;
}
