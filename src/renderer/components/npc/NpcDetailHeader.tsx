import { useState } from 'react';
import { Star, Trash2, Edit2, Save, X, ChevronLeft } from 'lucide-react';
import { useWindowContext } from '@/components/layout/WindowFrame';
import { RoleInput } from './RoleInput';
import { NpcRoleAbilityInput } from './NpcRoleAbilityInput';
import { useCampaignCharacter } from '@/lib/campaignCharacter';
import { hasRole } from '@shared/rules/roleRanks';
import { IMPACT_ROLE } from '@shared/rules/charismaticImpact';
import { npcRoleText, type NpcRole } from '@shared/data/npcRole';
import type { NpcRow, NpcCreatePayload } from '@shared/types/npc';

const RELATIONSHIP_OPTIONS = ['allied', 'friendly', 'neutral', 'hostile', 'enemy'] as const;

const RELATIONSHIP_COLORS: Record<NpcRow['relationship'], string> = {
  friendly: 'text-green-400 border-green-500/30',
  allied: 'text-green-400 border-green-500/30',
  neutral: 'text-yellow-400 border-yellow-500/30',
  hostile: 'text-red-400 border-red-500/30',
  enemy: 'text-red-400 border-red-500/30',
};

export function NpcDetailHeader({
  npc,
  campaignId,
  onUpdate,
  onDelete,
}: {
  npc: NpcRow;
  campaignId: string;
  onUpdate: (updates: Partial<NpcCreatePayload>) => Promise<void>;
  onDelete: () => void;
}) {
  const { pushHistory } = useWindowContext();
  const [editing, setEditing] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [name, setName] = useState(npc.name);
  const [relationship, setRelationship] = useState(npc.relationship);
  const [org, setOrg] = useState(npc.organization ?? '');
  const [position, setPosition] = useState(npc.position ?? '');
  const [role, setRole] = useState<NpcRole>({ role: npc.role, role_ability_rank: npc.role_ability_rank });
  const [saving, setSaving] = useState(false);
  const own = useCampaignCharacter(campaignId);
  const canHaveFans = npc.fan || hasRole(own?.character ?? {}, IMPACT_ROLE); // #504

  async function handleSave() {
    setSaving(true);
    try {
      await onUpdate({
        name,
        relationship,
        organization: org || null,
        position: position || null,
        // Only a change: the GM may have entered the Role while this window was open
        ...(role.role !== npc.role || role.role_ability_rank !== npc.role_ability_rank ? role : {}),
      });
      setEditing(false);
    } finally {
      setSaving(false);
    }
  }

  function cancelEdit() {
    setName(npc.name);
    setRelationship(npc.relationship);
    setOrg(npc.organization ?? '');
    setPosition(npc.position ?? '');
    setRole({ role: npc.role, role_ability_rank: npc.role_ability_rank });
    setEditing(false);
  }

  async function handlePinToggle() {
    await onUpdate({ pinned: !npc.pinned });
  }

  return (
    <div className="flex-shrink-0 border-b border-border bg-void/30">
      <button
        className="flex items-center gap-1 px-3 py-1 text-xs text-text-muted/60 hover:text-neon-cyan/80 transition-colors w-full text-left border-b border-border/40"
        onClick={() => pushHistory('npc-list')}
        title="Back to contacts"
      >
        <ChevronLeft className="w-3 h-3" />
        Contacts
      </button>
      <div className="px-3 py-2.5">
      {editing ? (
        <div className="space-y-2">
          <input
            className="w-full bg-muted border border-neon-cyan/40 px-2 py-1.5 text-sm font-bold text-text-primary focus:outline-none rounded-sm"
            value={name}
            onChange={(e) => setName(e.target.value)}
            maxLength={120}
            placeholder="Name"
            autoFocus
          />
          <div className="flex gap-2">
            <select
              className="bg-muted border border-border text-text-muted text-xs px-2 py-1 rounded-sm focus:outline-none"
              value={relationship}
              onChange={(e) => setRelationship(e.target.value as NpcRow['relationship'])}
            >
              {RELATIONSHIP_OPTIONS.map((r) => (
                <option key={r} value={r}>{r}</option>
              ))}
            </select>
            <input
              className="flex-1 bg-muted border border-border px-2 py-1 text-xs text-text-muted focus:outline-none rounded-sm"
              value={org}
              onChange={(e) => setOrg(e.target.value)}
              maxLength={120}
              placeholder="Organization"
            />
          </div>
          <RoleInput value={position} onChange={(v) => setPosition(v ?? '')} />
          <NpcRoleAbilityInput value={role} onChange={setRole} />
          <div className="flex gap-2 justify-end">
            <button
              className="text-xs text-text-muted hover:text-text px-2 py-1 flex items-center gap-1"
              onClick={cancelEdit}
            >
              <X className="w-3 h-3" /> Cancel
            </button>
            <button
              disabled={saving || !name.trim()}
              className="text-xs px-3 py-1 border border-neon-cyan/40 text-neon-cyan hover:bg-neon-cyan/10 rounded-sm disabled:opacity-50 flex items-center gap-1"
              onClick={() => void handleSave()}
            >
              <Save className="w-3 h-3" />
              {saving ? 'Saving...' : 'Save'}
            </button>
          </div>
        </div>
      ) : (
        <div className="flex items-start gap-2">
          <div className="flex-1 min-w-0">
            <div className="flex items-center gap-2 flex-wrap">
              <span className="text-base font-bold text-text truncate">{npc.name}</span>
              <span
                className={`text-xs px-1.5 py-0.5 border rounded-sm font-mono capitalize flex-shrink-0 ${RELATIONSHIP_COLORS[npc.relationship]}`}
              >
                {npc.relationship}
              </span>
              {npc.attitude_score !== 0 && (
                <span
                  className={`text-xs font-mono font-bold flex-shrink-0 ${
                    npc.attitude_score > 0 ? 'text-green-400' : 'text-red-400'
                  }`}
                >
                  {npc.attitude_score > 0 ? `+${npc.attitude_score}` : npc.attitude_score}
                </span>
              )}
            </div>
            {(npc.position || npc.organization) && (
              <div className="text-xs text-text-muted mt-0.5">
                {npc.position && <span>{npc.position}</span>}
                {npc.position && npc.organization && <span> @ </span>}
                {npc.organization && (
                  <span className="text-neon-cyan/60">{npc.organization}</span>
                )}
              </div>
            )}
            {npc.role && <div className="text-xs text-text-muted mt-0.5">{npcRoleText(npc)}</div>}
            {canHaveFans && (
              <label className="flex items-center gap-1.5 text-xs text-text-muted mt-0.5 cursor-pointer">
                <input type="checkbox" checked={npc.fan} onChange={(e) => void onUpdate({ fan: e.target.checked })} className="accent-neon-cyan" />
                A fan of the character (the GM's word)
              </label>
            )}
            {npc.first_met && (
              <div className="text-xs text-text-muted/50 mt-0.5">
                First met: {npc.first_met}
              </div>
            )}
          </div>

          <div className="flex items-center gap-0.5 flex-shrink-0">
            <button
              className={`p-1 rounded transition-colors ${
                npc.pinned ? 'text-neon-cyan' : 'text-text-muted hover:text-neon-cyan'
              }`}
              onClick={() => void handlePinToggle()}
              title={npc.pinned ? 'Unpin' : 'Pin'}
            >
              <Star className="w-3.5 h-3.5" fill={npc.pinned ? 'currentColor' : 'none'} />
            </button>
            <button
              className="p-1 text-text-muted hover:text-neon-cyan rounded transition-colors"
              onClick={() => setEditing(true)}
              title="Edit"
            >
              <Edit2 className="w-3.5 h-3.5" />
            </button>
            {confirmDelete ? (
              <div className="flex items-center gap-1">
                <span className="text-xs text-red-400">Delete?</span>
                <button
                  className="text-xs px-1.5 py-0.5 border border-red-500/40 text-red-400 hover:bg-red-500/10 rounded-sm"
                  onClick={onDelete}
                >
                  Yes
                </button>
                <button
                  className="text-xs text-text-muted hover:text-text px-1.5 py-0.5"
                  onClick={() => setConfirmDelete(false)}
                >
                  No
                </button>
              </div>
            ) : (
              <button
                className="p-1 text-text-muted hover:text-red-400 rounded transition-colors"
                onClick={() => setConfirmDelete(true)}
                title="Delete NPC"
              >
                <Trash2 className="w-3.5 h-3.5" />
              </button>
            )}
          </div>
        </div>
      )}
      </div>
    </div>
  );
}
