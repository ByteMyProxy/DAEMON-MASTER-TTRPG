import { useEffect, useRef, useState } from 'react';
import { apiClient } from '@/lib/api';
import { characterChanged } from '@/lib/campaignCharacter';
import { useCombatStore } from '@/state/combatStore';
import type { TraumaResult } from '@shared/types/humanity';

/** What the dice took, in one line. */
export const traumaLine = (r: TraumaResult): string =>
  `${r.event}: rolled ${r.dice.join(' + ')} = ${r.rolled}. Humanity ${r.before} -> ${r.after}.`;

/** #557: the Humanity Loss of an event in the GM's newest message. The player takes it, the server rolls. */
export function HumanityLossButton({ campaignId, messageId, event, newest }: { campaignId: string; messageId: string; event: string; newest: boolean }) {
  // Before the status is read nobody knows whether this one was taken; the server decides anyway
  const known = useCombatStore((s) => s.statusFor === campaignId && s.status !== null);
  const taken = useCombatStore((s) => s.statusFor === campaignId && s.status?.trauma_message_id === messageId);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);

  // A restored snapshot can rewind the loss: the server then offers this message again, and so does the button
  const wasTaken = useRef(taken);
  useEffect(() => {
    if (wasTaken.current && known && !taken) setDone(null);
    if (known) wasTaken.current = taken;
  }, [known, taken]);

  const take = async () => {
    setBusy(true);
    setError(null);
    try {
      setDone(traumaLine(await apiClient.post<TraumaResult>('/api/game/humanity-loss', { campaign_id: campaignId, message_id: messageId })));
      await Promise.all([characterChanged(campaignId), useCombatStore.getState().fetchStatus(campaignId)]).catch(() => undefined);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Roll failed');
    } finally {
      setBusy(false);
    }
  };

  if (done) return <p role="status" className="mt-2 text-xs font-mono text-red-400">{done} Tell the GM how you take it.</p>;
  if (taken) return <p className="mt-2 text-xs font-mono text-text-muted">Humanity Loss taken: {event}</p>;
  if (!newest || !known) return null;
  return (
    <div className="mt-2 flex flex-wrap items-center gap-3">
      <button
        type="button" onClick={() => void take()} disabled={busy}
        className="px-3 py-1.5 text-xs border border-red-400/50 text-red-400 hover:bg-red-400/10 transition-colors font-mono disabled:opacity-50 disabled:cursor-not-allowed"
      >
        {busy ? 'Rolling…' : `Roll Humanity Loss: ${event}`}
      </button>
      {error && <span role="alert" className="text-xs text-red-400">{error}</span>}
    </div>
  );
}
