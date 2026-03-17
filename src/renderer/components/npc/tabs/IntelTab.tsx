import type { NpcRow } from '@shared/types/npc';

// Phase 4 stub — intel attribution wired in next phase.
export function IntelTab({ npc: _npc, campaignId: _campaignId }: { npc: NpcRow; campaignId: string }) {
  return (
    <div className="p-3 text-xs text-text-muted/50 italic">
      Intel attribution available in the next update.
    </div>
  );
}
