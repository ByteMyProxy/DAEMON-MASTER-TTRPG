import { useState } from 'react';
import { FacedownChoice } from '@/components/combat/FacedownChoice';
import { apiClient } from '@/lib/api';
import { useCombatStore } from '@/state/combatStore';
import { FACEDOWN_ERRORS, facedownText, type Facedown, type FacedownCall } from '@shared/combat/facedown';

/** #626: rolls the Facedown the GM's newest message calls, shows both rolls, and asks a player who lost what they do. */
export function FacedownButton({ campaignId, messageId, call, newest }: { campaignId: string; messageId: string; call: FacedownCall; newest: boolean }) {
  // Before the status is read nobody knows whether this one was rolled; the server decides anyway
  const view = useCombatStore((s) => (s.statusFor === campaignId ? s.status?.facedown : undefined));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const rolled = view?.last?.message_id === messageId ? view.last : null;

  const roll = async () => {
    setBusy(true);
    setError('');
    try {
      const made = await apiClient.post<Facedown>('/api/game/facedown', { campaign_id: campaignId, message_id: messageId });
      const { encounter, addLogEntry } = useCombatStore.getState();
      if (encounter?.campaign_id === campaignId) addLogEntry(facedownText(made), campaignId);
    } catch (err) {
      setError(err instanceof Error ? err.message : FACEDOWN_ERRORS.FAILED);
    } finally {
      await useCombatStore.getState().refreshFight(campaignId).catch(() => undefined);
      setBusy(false);
    }
  };

  if (rolled) {
    return (
      <div className="mt-2 space-y-2">
        <p role="status" className="break-words font-mono text-xs text-text-muted">{facedownText(rolled)}{rolled.choice && rolled.outcome === 'npc' ? `. You ${rolled.choice === 'stand' ? 'stand firm' : 'back down'}` : ''}</p>
        <FacedownChoice campaignId={campaignId} />
      </div>
    );
  }
  if (!newest || !view || view.done === messageId) return null;
  return (
    <div className="mt-2 flex flex-wrap items-center gap-3">
      <button
        type="button" onClick={() => void roll()} disabled={busy}
        className="max-w-full break-words border border-neon-green/50 px-3 py-1.5 font-mono text-xs text-neon-green transition-colors hover:bg-neon-green/10 disabled:cursor-not-allowed disabled:opacity-50"
      >
        {busy ? 'Rolling…' : `Facedown with ${call.opponent}: roll COOL + Reputation`}
      </button>
      {error && <span role="alert" className="text-xs text-red-400">{error}</span>}
    </div>
  );
}
