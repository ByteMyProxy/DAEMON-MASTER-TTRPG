import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { apiClient } from '@/lib/api';
import { useCombatStore } from '@/state/combatStore';
import { useNetrunningStore } from '@/state/netrunningStore';
import { useGmControlled } from '@/components/character/GmControl';
import type { SpeedwareView } from '@shared/data/speedware';

const hours = (n: number) => `${n} hour${n === 1 ? '' : 's'}`;

/** What the Speedware does now, in one line. */
export function speedwareText(s: SpeedwareView): string {
  if (s.kind === 'unreadable') return `${s.name}: its text in the catalog cannot be read, so it gives no Initiative bonus`;
  const bonus = `${s.name} +${s.bonus} to Initiative`;
  if (s.kind === 'always_on') return bonus;
  if (s.active) return `${bonus}, ${s.last_round === undefined ? 'active' : `active through Round ${s.last_round}`}`;
  return s.cooldown_hours > 0 ? `${bonus}, cooling down for ${hours(s.cooldown_hours)}` : `${bonus} once activated`;
}

/** #548: the character's Speedware next to Roll Initiative. `rolled`: their Initiative of this fight is rolled already. */
export function SpeedwareLine({ campaignId, rolled }: { campaignId: string; rolled: boolean }) {
  const speedware = useCombatStore((s) => (s.statusFor === campaignId ? s.status?.speedware : null));
  const gmControlled = useGmControlled(campaignId);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  if (!speedware) return null;
  const ready = speedware.kind === 'activated' && !speedware.active && speedware.cooldown_hours === 0;
  const activate = async () => {
    setBusy(true);
    setError(null);
    try {
      await apiClient.post('/api/game/speedware', { campaign_id: campaignId });
      const dive = useNetrunningStore.getState();
      await Promise.all([useCombatStore.getState().refreshFight(campaignId), dive.state?.active ? dive.fetchState(campaignId) : undefined]);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Change failed');
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
      <span>{speedwareText(speedware)}</span>
      {ready && <Button size="sm" variant="outline" disabled={busy || gmControlled} onClick={() => { void activate(); }}>Activate (Action)</Button>}
      {ready && rolled && <span>It counts for Initiative rolls only, and yours is already rolled.</span>}
      {error && <span role="alert" className="text-danger">{error}</span>}
    </div>
  );
}
