// #595 (Core Rulebook PDF p.165-166): what somebody uses while they drive: NOS and the spike strip. The server rolls and decides.
import { useState } from 'react';
import { Checkbox } from '@/components/ui/checkbox';
import { apiClient } from '@/lib/api';
import { trailing } from '@/lib/moreActions';
import { nosText } from '@shared/combat/driving';
import { spikeText, STRIP_ERRORS } from '@shared/combat/spikeStrip';
import { vehicleKey } from '@shared/combat/vehicleTarget';
import type { SpikeResult } from '@shared/types/combat';
import { ActionBar, GoButton } from './ActionFrame';
import { firstOf, type MoreProps } from './MoreAction';

const reason = (problem: string | undefined): string => (problem ? `${problem}.` : '');
const ownOf = ({ encounter, actor }: Pick<MoreProps, 'encounter' | 'actor'>) => encounter.combatants.find((c) => c.vehicle && vehicleKey(c) === actor.driving?.item);

export function NosAction({ campaignId, encounter, actor, card, out, gm, used, busy, run }: MoreProps) {
  const extra = ownOf({ encounter, actor })?.vehicle?.kit?.plow?.extra;
  const go = () => run(async () => {
    await apiClient.post(`/api/game/encounter/${encodeURIComponent(campaignId)}/combatants/${encodeURIComponent(actor.id)}/nos`, {});
    return { text: nosText(actor) };
  });
  return (
    <>
      <ActionBar><GoButton label="Use NOS (Action)" why={firstOf(out, gm, reason(card?.problem), used)} busy={busy} onClick={() => void go()} /></ActionBar>
      <p className="text-xs text-muted-foreground">{`One more Move Action this Turn. The tank is full again after 24 hours.${extra ? ` A ram with the plow in this Turn does ${extra} more damage.` : ''}`}</p>
    </>
  );
}

export function SpikeAction({ campaignId, encounter, actor, card, out, gm, used, busy, run }: MoreProps) {
  const [far, setFar] = useState<readonly string[]>([]); // who is not close behind, said for each
  const own = ownOf({ encounter, actor });
  const behind = own ? trailing(encounter, own) : [];
  const targets = behind.filter((v) => !far.includes(v.id)).map((v) => v.id);
  const go = () => run(async () => ({ text: spikeText(await apiClient.post<SpikeResult>('/api/game/spike-strip', { campaign_id: campaignId, combatant_id: actor.id, targets })) }));
  return (
    <>
      <ActionBar><GoButton label="Lay a spike strip (Action)" why={firstOf(out, gm, reason(card?.problem), used, targets.length === 0 && `${STRIP_ERRORS.NOBODY}.`)} busy={busy} onClick={() => void go()} /></ActionBar>
      <fieldset className="space-y-1 text-sm">
        <legend className="text-xs text-muted-foreground">Who follows closely, on tires</legend>
        {behind.map((v) => (
          <label key={v.id} className="flex items-center gap-2">
            <Checkbox checked={!far.includes(v.id)} onCheckedChange={(on) => setFar(on === true ? far.filter((id) => id !== v.id) : [...far, v.id])} />
            {v.name}
          </label>
        ))}
      </fieldset>
      <p className="text-xs text-muted-foreground">Each of their drivers makes a check, or the strip hits the weak point of their vehicle.</p>
    </>
  );
}
