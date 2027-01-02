import { Star } from 'lucide-react';
import { useWindowContext } from '@/components/layout/WindowFrame';
import { useCampaignStore } from '@/state/campaignStore';
import { useNpcStore } from '@/state/npcStore';
import { updateNpc } from '@/lib/api';
import { npcRoleText } from '@shared/data/npcRole';
import type { NpcRow } from '@shared/types/npc';

const RELATIONSHIP_COLORS: Record<NpcRow['relationship'], string> = {
  friendly: 'bg-green-500/20 text-green-400 border border-green-500/30',
  allied:   'bg-green-500/20 text-green-400 border border-green-500/30',
  neutral:  'bg-yellow-500/20 text-yellow-400 border border-yellow-500/30',
  hostile:  'bg-red-500/20 text-red-400 border border-red-500/30',
  enemy:    'bg-red-500/20 text-red-400 border border-red-500/30',
};

function attitudeClass(score: number): string {
  if (score > 0) return 'text-green-400';
  if (score < 0) return 'text-red-400';
  return 'text-text-muted';
}

function attitudeLabel(score: number): string {
  if (score > 0) return `+${score}`;
  return String(score);
}

function recencyLabel(ts: string | null): string {
  if (!ts) return '';
  const diff = Date.now() - new Date(ts).getTime();
  const days = Math.floor(diff / 86400000);
  if (days === 0) return 'today';
  if (days === 1) return '1d ago';
  if (days < 30) return `${days}d ago`;
  const weeks = Math.floor(days / 7);
  if (weeks < 8) return `${weeks}w ago`;
  return `${Math.floor(days / 30)}mo ago`;
}

export function NpcCard({ npc }: { npc: NpcRow }) {
  const { pushHistory } = useWindowContext();
  const campaignId = useCampaignStore.getState().activeCampaign?.id ?? '';

  async function handlePinToggle(e: React.MouseEvent) {
    e.stopPropagation();
    if (!campaignId) return;
    useNpcStore.getState().updateNpc(npc.id, { pinned: !npc.pinned });
    try {
      await updateNpc(campaignId, npc.id, { pinned: !npc.pinned });
    } catch {
      // Revert optimistic update on failure
      useNpcStore.getState().updateNpc(npc.id, { pinned: npc.pinned });
    }
  }

  return (
    <div
      className="flex items-center gap-3 px-3 py-2 rounded-sm bg-surface/50 border border-border/50 hover:border-neon-cyan/30 hover:bg-surface/80 cursor-pointer transition-colors group"
      onClick={() => pushHistory(`npc:${npc.id}`)}
    >
      {/* Relationship dot */}
      <div className={`w-2 h-2 rounded-full flex-shrink-0 ${
        npc.relationship === 'friendly' || npc.relationship === 'allied'
          ? 'bg-green-500'
          : npc.relationship === 'hostile' || npc.relationship === 'enemy'
          ? 'bg-red-500'
          : 'bg-yellow-500'
      }`} />

      {/* Name + org */}
      <div className="flex-1 min-w-0">
        <div className="text-sm font-medium text-text truncate">{npc.name}</div>
        {(npc.organization || npc.role || npc.fan) && (
          <div className="text-xs text-text-muted truncate">{[npc.organization, npcRoleText(npc), npc.fan && 'Fan'].filter(Boolean).join(' · ')}</div>
        )}
      </div>

      {/* Relationship pill */}
      <span className={`text-xs px-1.5 py-0.5 rounded-sm font-mono capitalize flex-shrink-0 ${RELATIONSHIP_COLORS[npc.relationship]}`}>
        {npc.relationship}
      </span>

      {/* Attitude score */}
      <span className={`text-xs font-mono font-bold w-8 text-right flex-shrink-0 ${attitudeClass(npc.attitude_score)}`}>
        {attitudeLabel(npc.attitude_score)}
      </span>

      {/* Last interaction */}
      {npc.last_interaction && (
        <span className="text-xs text-text-muted w-14 text-right flex-shrink-0">
          {recencyLabel(npc.last_interaction)}
        </span>
      )}

      {/* Pin toggle */}
      <button
        className={`p-1 rounded transition-colors flex-shrink-0 ${
          npc.pinned
            ? 'text-neon-cyan'
            : 'text-text-muted/0 group-hover:text-text-muted hover:text-neon-cyan'
        }`}
        onClick={handlePinToggle}
        title={npc.pinned ? 'Unpin' : 'Pin'}
      >
        <Star className="w-3.5 h-3.5" fill={npc.pinned ? 'currentColor' : 'none'} />
      </button>
    </div>
  );
}
