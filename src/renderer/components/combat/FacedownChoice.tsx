import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { apiClient } from '@/lib/api';
import { useCombatStore } from '@/state/combatStore';
import { FACEDOWN_ERRORS, openChoice, type FacedownChoice as Choice } from '@shared/combat/facedown';

/** #626: the player lost a Facedown: what does the character do (Core PDF p.195)? Nothing said: they stand firm. Nothing is shown without such a choice. */
export function FacedownChoice({ campaignId }: { campaignId: string }) {
  const view = useCombatStore((s) => (s.statusFor === campaignId ? s.status?.facedown : undefined));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const lost = openChoice(view);
  if (!lost) return null;

  const choose = async (choice: Choice) => {
    setBusy(true);
    setError('');
    try {
      await apiClient.post('/api/game/facedown/choice', { campaign_id: campaignId, id: lost.id, choice });
    } catch (err) {
      setError(err instanceof Error ? err.message : FACEDOWN_ERRORS.FAILED);
    } finally {
      await useCombatStore.getState().refreshFight(campaignId).catch(() => undefined);
      setBusy(false);
    }
  };

  return (
    <section aria-label="Facedown lost" className="flex flex-wrap items-center gap-x-4 gap-y-2 border border-warning/50 bg-warning/10 px-3 py-2 text-sm">
      <p className="min-w-0 break-words"><b className="text-warning">You lost the Facedown to {lost.name}.</b> Back down, or stand firm and take -2 on Actions against them until you have defeated them once.</p>
      <span className="flex gap-2">
        <Button size="sm" variant="outline" disabled={busy} onClick={() => void choose('back_down')}>Back down</Button>
        <Button size="sm" variant="outline" disabled={busy} onClick={() => void choose('stand')}>Stand firm (-2)</Button>
      </span>
      {error && <p className="text-danger" role="alert">{error}</p>}
    </section>
  );
}
