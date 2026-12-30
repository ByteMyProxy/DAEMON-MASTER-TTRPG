import { useState, type ReactNode } from 'react';
import { InStasis } from '@/components/combat/Stasis';
import { Button } from '@/components/ui/button';
import { apiClient } from '@/lib/api';
import { deathSaveText } from '@/pages/combatHelpers';
import { useCombatStore } from '@/state/combatStore';
import { DEATH_TEXT } from '@shared/combat/dying';
import type { CombatStatus, DeathSaveResult, EncounterView } from '@shared/types/combat';

const Notice = ({ label, title, children }: { label: string; title: string; children: ReactNode }) => (
  <section aria-label={label} className="flex flex-wrap items-center gap-x-4 gap-y-2 border border-danger/50 bg-danger/10 px-3 py-2 text-sm">
    <h4 className="font-semibold text-danger">{title}</h4>
    {children}
  </section>
);

/** #531: a Death Save that is due, of the character or of the NPC whose Turn began at 0 HP; what else there is to say about dying, else nothing. */
export function DeathSave({ campaignId, status, encounter = null, onDone }: {
  campaignId: string; status: CombatStatus | null; encounter?: EncounterView | null; onDone: () => Promise<void>;
}) {
  const setLastResult = useCombatStore((s) => s.setLastResult);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<DeathSaveResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const npc = encounter?.combatants.find((c) => c.kind === 'npc' && c.death_save_due);
  const name = npc?.name;

  const send = async (work: () => Promise<void>) => {
    setError(null);
    setResult(null);
    setBusy(true);
    try {
      await work();
      await onDone();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed');
    } finally {
      setBusy(false);
    }
  };
  const roll = () => send(async () => {
    const made = await apiClient.post<DeathSaveResult>('/api/game/death-save', { campaign_id: campaignId, ...(npc ? { combatant_id: npc.id } : {}) });
    setResult(made);
    setLastResult(made, deathSaveText(made), campaignId, encounter?.id);
  });
  const wake = () => send(() => apiClient.post<void>('/api/game/wake', { campaign_id: campaignId }));

  const outcome = (
    <>
      {error && <p className="text-danger" role="alert">{error}</p>}
      {result && <p className={result.survived ? 'text-neon-green' : 'text-danger'} aria-live="polite">{deathSaveText(result)}</p>}
    </>
  );
  const button = <Button size="sm" variant="destructive" onClick={() => void roll()} disabled={busy}>{busy ? 'Rolling…' : 'Roll Death Save'}</Button>;

  if (npc) {
    return (
      <Notice label={`Death Save of ${name}`} title={`${name}: DEATH SAVE`}>
        <p className="text-muted-foreground">Their Turn begins at 0 HP. A failure is death.</p>
        {button}
        {outcome}
      </Notice>
    );
  }
  if (status?.dead) {
    return (
      <Notice label="Death" title="YOUR CHARACTER IS DEAD">
        <p className="text-muted-foreground">{DEATH_TEXT[status.dead]} Undo the Turn or restore a snapshot to take that back, or go on with another character.</p>
        {outcome}
      </Notice>
    );
  }
  if (status?.stasis) { // #540
    return encounter ? (result || error ? <div className="text-sm">{outcome}</div> : null) : (
      <Notice label="Stasis" title="IN STASIS">
        <InStasis campaignId={campaignId} stasis={status.stasis} name="your character" />
      </Notice>
    );
  }
  if (status?.unconscious && !encounter) {
    return (
      <Notice label="Unconscious" title="UNCONSCIOUS">
        <p className="text-muted-foreground">Your character does nothing for a minute. An hour of rest or work ends it too.</p>
        <Button size="sm" variant="outline" onClick={() => void wake()} disabled={busy}>A minute has passed</Button>
        {outcome}
      </Notice>
    );
  }
  if (!status || status.hp.current > 0) return result || error ? <div className="text-sm">{outcome}</div> : null;
  const later = status.death_save_due === false;
  return (
    <Notice label="Death Save" title={later ? 'MORTALLY WOUNDED' : 'DEATH SAVE REQUIRED'}>
      <p className="text-muted-foreground">
        {later && 'The next Death Save is at the start of your next Turn. '}Penalty: +{status.death_save_penalty} to roll. A failure is death. A successful Stabilize (DV15) brings you to 1 HP.
      </p>
      {!later && button}
      {outcome}
    </Notice>
  );
}
