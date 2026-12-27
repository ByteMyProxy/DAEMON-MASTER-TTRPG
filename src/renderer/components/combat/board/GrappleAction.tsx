import { useState } from 'react';
import { ambushStops } from '@/lib/ambush';
import { apiClient } from '@/lib/api';
import { ACT_LABELS, actText, conditionLine, grappleActs } from '@/lib/grapple';
import { GRAPPLE_PENALTY, type GrappleAct } from '@shared/combat/grapple';
import type { GrappleResult } from '@shared/types/combat';
import { ActionBar, GoButton } from './ActionFrame';
import { Chips } from './Chips';
import { firstOf, type MoreProps } from './MoreAction';

/** #526: what whoever holds somebody, or a body, can do with them (Core PDF p.177-178, p.184-185). The Grab itself is a card of its own (#785). */
export function GrappleAction({ campaignId, encounter, actor, card, out, gm, used, busy, run }: MoreProps) {
  const [chosen, setChosen] = useState<GrappleAct | ''>('');
  const nameOf = (id: string) => encounter.combatants.find((c) => c.id === id)?.name ?? '?';
  const acts = grappleActs(actor);
  const act = acts.find((a) => a === chosen) ?? acts[0];
  const free = act === 'release';
  const stopped = act && !free && ambushStops(encounter, actor.id, (act === 'choke' || act === 'throw') && actor.grapple ? [actor.grapple.other] : null);
  const why = firstOf(out, gm, !act && card?.problem && `${card.problem}.`, stopped && `${stopped}.`, !free && used);
  const go = () => run(async () => ({
    text: actText(await apiClient.post<GrappleResult>('/api/game/grapple', { campaign_id: campaignId, combatant_id: actor.id, act }), actor.name, nameOf(actor.grapple?.other ?? '')),
  }));
  const [label, cost] = act ? ACT_LABELS[act].split(' (') : ['Grapple'];
  return (
    <>
      <ActionBar><GoButton label={cost ? `${label} (${cost}` : label} why={why} busy={busy} onClick={() => void go()} /></ActionBar>
      {acts.length > 0 && (
        <Chips
          id="more-grapple-label" label={actor.grapple ? `With ${nameOf(actor.grapple.other)}` : 'With the body'} value={act} onChange={setChosen}
          chips={acts.map((a) => { const [name, price] = ACT_LABELS[a].split(' ('); return { value: a, label: name, sub: price.replace(')', '') }; })}
        />
      )}
      {conditionLine(actor, nameOf) && <p className="text-xs text-warning" role="status">{conditionLine(actor, nameOf)}{actor.grapple ? `. ${GRAPPLE_PENALTY} to every Action of both` : ''}</p>}
      {(act === 'choke' || act === 'throw') && <p className="text-xs text-muted-foreground">No roll: the BODY of whoever holds goes straight to HP{act === 'throw' ? ', the other is Prone and the Grapple ends' : '; three Rounds in a row knock out'}.</p>}
    </>
  );
}
