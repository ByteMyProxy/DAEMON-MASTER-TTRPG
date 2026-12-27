import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { ambushStops } from '@/lib/ambush';
import { apiClient } from '@/lib/api';
import { ACT_LABELS, actText, conditionLine, grappleActs } from '@/lib/grapple';
import { currentPair } from '@/pages/combatHelpers';
import { useCombatStore } from '@/state/combatStore';
import { useNetrunningStore } from '@/state/netrunningStore';
import { actionNow, ATTACK_ERRORS } from '@shared/combat/attackAction';
import { GRAPPLE_ERRORS, GRAPPLE_PENALTY, type GrappleAct } from '@shared/combat/grapple';
import type { CombatStatus, EncounterView, GrappleResult } from '@shared/types/combat';

interface GrapplePanelProps {
  campaignId: string;
  encounter: EncounterView | null;
  status: CombatStatus | null;
  onDone: () => Promise<void>;
}

/** #526: what whoever acts can do in a Grapple, with a body in hand or on the ground (Core PDF p.177-178, p.184-185). The Grab itself is an Action card (#785). */
export function GrapplePanel({ campaignId, encounter, status, onDone }: GrapplePanelProps) {
  const setLastResult = useCombatStore((s) => s.setLastResult);
  const actorId = useCombatStore((s) => s.actorId);
  const targetId = useCombatStore((s) => s.targetId);
  const defenses = useNetrunningStore((s) => s.defenses);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const { attacker: actor } = currentPair(encounter, actorId, targetId, defenses);
  if (!encounter || !actor) return null;
  const nameOf = (id: string) => encounter.combatants.find((c) => c.id === id)?.name ?? '?';
  const acts = grappleActs(actor);
  if (acts.length === 0 && !actor.prone && !actor.grapple) return error ? <p className="text-sm text-danger" role="alert">{error}</p> : null;
  const used = actionNow(actor.turn_action, encounter.round) !== null;
  const off = busy || actor.unconscious || (actor.kind === 'player' && status?.gm_controlled === true);
  const actStops = (a: GrappleAct) => (a === 'release' ? '' : ambushStops(encounter, actor.id, (a === 'choke' || a === 'throw') && actor.grapple ? [actor.grapple.other] : null));
  const stopped = acts.map(actStops).find((t) => t !== '');

  const run = async (what: () => Promise<string>) => {
    setBusy(true);
    setError('');
    try {
      setLastResult(null, await what(), campaignId, encounter.id);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed');
    } finally {
      await onDone().catch(() => undefined);
      setBusy(false);
    }
  };
  const doAct = (act: GrappleAct) => void run(async () =>
    actText(await apiClient.post<GrappleResult>('/api/game/grapple', { campaign_id: campaignId, combatant_id: actor.id, act }), actor.name, nameOf(actor.grapple?.other ?? '')));
  const getUp = () => void run(async () => {
    await apiClient.post(`/api/game/encounter/${encodeURIComponent(campaignId)}/combatants/${encodeURIComponent(actor.id)}/get-up`);
    return `${actor.name.slice(0, 100)} gets up`;
  });

  return (
    <Card>
      <CardContent className="space-y-3 p-4">
        <h3 className="font-semibold">{actor.grapple || acts.length > 0 ? 'Grapple' : 'On the ground'}: {actor.name}</h3>
        <p className="text-xs text-warning" role="status">{conditionLine(actor, nameOf)}{actor.grapple ? `. ${GRAPPLE_PENALTY} to every Action of both` : ''}</p>
        {actor.unconscious ? <p className="text-xs text-warning" role="status">{GRAPPLE_ERRORS.UNCONSCIOUS}: no Action.</p>
          : used && <p className="text-xs text-warning" role="status">{ATTACK_ERRORS.USED}.</p>}
        <div className="flex flex-wrap gap-2">
          {acts.map((a) => <Button key={a} size="sm" variant="outline" disabled={off || (used && a !== 'release') || actStops(a) !== ''} onClick={() => doAct(a)}>{ACT_LABELS[a]}</Button>)}
          {actor.prone && <Button size="sm" variant="outline" disabled={off || used} onClick={getUp}>Get up (Action)</Button>}
        </div>
        {stopped && <p className="text-xs text-warning" role="status">{stopped}.</p>}
        {error && <p className="text-sm text-danger" role="alert">{error}</p>}
      </CardContent>
    </Card>
  );
}
