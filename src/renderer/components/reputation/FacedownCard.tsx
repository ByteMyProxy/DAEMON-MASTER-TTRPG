// #626: who lost a Facedown to whom, and what ends it outside the tracker. Reads the combat status.
import { useEffect, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { apiClient } from '@/lib/api';
import { useCombatStore } from '@/state/combatStore';
import { FACEDOWN_ERRORS, facedownText, fearText, type Fear } from '@shared/combat/facedown';

export function FacedownCard({ campaignId }: { campaignId: string }) {
  const view = useCombatStore((s) => (s.statusFor === campaignId ? s.status?.facedown : undefined));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => { void useCombatStore.getState().fetchStatus(campaignId); }, [campaignId]);
  if (!view || (!view.last && view.fears.length === 0)) return null;

  const over = async (fear: Fear) => {
    setBusy(true);
    setError('');
    try {
      await apiClient.post('/api/game/facedown/over', { campaign_id: campaignId, fear_id: fear.id });
    } catch (err) {
      setError(err instanceof Error ? err.message : FACEDOWN_ERRORS.FAILED);
    } finally {
      await useCombatStore.getState().refreshFight(campaignId).catch(() => undefined);
      setBusy(false);
    }
  };

  return (
    <Card>
      <CardHeader className="pb-2"><CardTitle className="text-xs uppercase tracking-wider text-text-muted">Facedowns</CardTitle></CardHeader>
      <CardContent className="space-y-2 font-mono text-xs">
        {view.last && <p className="break-words text-text-muted">{facedownText(view.last)}</p>}
        {view.fears.length === 0 && <p className="italic text-text-muted">Nobody is held back.</p>}
        <ul className="space-y-2">
          {view.fears.map((f) => (
            <li key={f.id} className="flex items-start justify-between gap-2">
              <span className="min-w-0 break-words text-text">{fearText(f)}</span>
              <Button size="sm" variant="outline" disabled={busy} onClick={() => void over(f)} aria-label={`${f.by === 'player' ? `You defeated ${f.name}` : `${f.name} defeated you`}`}>Defeated</Button>
            </li>
          ))}
        </ul>
        {error && <p role="alert" className="text-danger">{error}</p>}
      </CardContent>
    </Card>
  );
}
