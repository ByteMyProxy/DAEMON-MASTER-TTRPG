import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { apiClient } from '@/lib/api';
import { useCombatStore } from '@/state/combatStore';
import type { CombatStatus, DeathSaveResult } from '@shared/types/combat';

/** The Death Save of a character at 0 HP; nothing while they have HP. */
export function DeathSave({ campaignId, status, onDone }: { campaignId: string; status: CombatStatus | null; onDone: () => Promise<void> }) {
  const setLastResult = useCombatStore((s) => s.setLastResult);
  const fight = useCombatStore((s) => s.encounter?.id);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<DeathSaveResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  if (!status || status.hp.current > 0) return null;

  const roll = async () => {
    setError(null);
    setResult(null);
    setBusy(true);
    try {
      const made = await apiClient.post<DeathSaveResult>('/api/game/death-save', { campaign_id: campaignId });
      setResult(made);
      setLastResult(made, `Death Save: rolled ${made.roll}, must roll under ${made.target} — ${made.survived ? 'SURVIVED' : 'FAILED'}`, campaignId, fight);
      await onDone();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed');
    } finally {
      setBusy(false);
    }
  };

  return (
    <section aria-label="Death Save" className="flex flex-wrap items-center gap-x-4 gap-y-2 border border-danger/50 bg-danger/10 px-3 py-2 text-sm">
      <h4 className="font-semibold text-danger">DEATH SAVE REQUIRED</h4>
      <p className="text-muted-foreground">Penalty: +{status.death_save_penalty} to roll. A successful Stabilize (DV15) brings you to 1 HP.</p>
      <Button size="sm" variant="destructive" onClick={() => void roll()} disabled={busy}>{busy ? 'Rolling…' : 'Roll Death Save'}</Button>
      {error && <p className="text-danger" role="alert">{error}</p>}
      {result && <p className={result.survived ? 'text-neon-green' : 'text-danger'} aria-live="polite">Rolled {result.roll}, must roll under {result.target} — {result.survived ? 'SURVIVED' : 'FAILED'}</p>}
    </section>
  );
}
