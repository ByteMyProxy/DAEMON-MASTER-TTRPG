import { useState } from 'react';
import { Checkbox } from '@/components/ui/checkbox';
import { ambushText, canTakePart } from '@/lib/ambush';
import { apiClient } from '@/lib/api';
import { CONTROL_ERRORS } from '@shared/rules/cyberpsychosis';
import type { AmbushResult, CombatantView } from '@shared/types/combat';
import { ActionBar, ChanceLine, GoButton } from './ActionFrame';
import { firstOf, type MoreProps } from './MoreAction';

type Side = 'ambusher' | 'victim' | 'none';

/** #528: an ambush before Initiative (Core PDF p.400, FAQ p.3). Who hides from whom is the player's word; the server rolls and decides. */
export function AmbushAction({ campaignId, encounter, status, card, extras, luck, busy, run }: MoreProps) {
  const [picked, setPicked] = useState<ReadonlyMap<string, Side>>(new Map());
  const live = encounter.combatants.filter((c) => canTakePart(c, 'victim'));
  // Without a choice the player's side hides from everybody else
  const sideOf = (c: CombatantView): Side => {
    const side = picked.get(c.id) ?? (c.kind === 'player' ? 'ambusher' : 'victim');
    return side === 'ambusher' && !canTakePart(c, 'ambusher') ? 'none' : side;
  };
  const [ambushers, victims] = (['ambusher', 'victim'] as const).map((side) => live.filter((c) => sideOf(c) === side));
  const player = live.find((c) => c.kind === 'player');
  const rolls = player !== undefined && sideOf(player) !== 'none' && !player.unconscious;
  const spend = rolls ? extras.spend : 0;
  const why = firstOf(card?.problem && `${card.problem}.`, status?.gm_controlled && ambushers.some((c) => c.kind === 'player') && `${CONTROL_ERRORS.GM}.`, ambushers.length === 0 && 'Say who lies in ambush.', victims.length === 0 && 'Say who is ambushed.', rolls && extras.error);
  const go = () => run(async () => ({
    text: ambushText(await apiClient.post<AmbushResult>(`/api/game/encounter/${encodeURIComponent(campaignId)}/ambush`, {
      ambushers: ambushers.map((c) => c.id), victims: victims.map((c) => c.id),
      ...(rolls && extras.terms.length > 0 ? { modifiers: extras.terms } : {}), ...(spend > 0 ? { luck_spent: spend } : {}),
    })),
  }), spend);

  const list = (side: 'ambusher' | 'victim', label: string) => (
    <fieldset className="border border-border p-2 text-sm">
      <legend className="px-1 text-xs text-muted-foreground">{label}</legend>
      <div className="flex flex-wrap gap-x-4 gap-y-1">
        {live.filter((c) => canTakePart(c, side)).map((c) => (
          <label key={c.id} className="flex items-center gap-2">
            <Checkbox checked={sideOf(c) === side} onCheckedChange={(v) => setPicked((m) => new Map(m).set(c.id, v === true ? side : 'none'))} aria-label={`${c.name}: ${label}`} />
            {c.name}{c.kind === 'player' ? ' (you)' : ''}
            {side === 'victim' && c.unconscious && <span className="text-xs text-muted-foreground">Unconscious, notices nothing</span>}
          </label>
        ))}
      </div>
    </fieldset>
  );

  return (
    <>
      <ActionBar>
        <ChanceLine odds={null} other={{ need: 'Everybody rolls', numbers: 'Stealth against Perception; a tie is noticed' }} />
        {rolls && luck}
        <GoButton label="Roll the ambush" why={why} busy={busy} onClick={() => void go()} />
      </ActionBar>
      {!card?.problem && (
        <div className="grid gap-3 @3xl:grid-cols-2">
          {list('ambusher', 'Lie in ambush')}
          {list('victim', 'Are ambushed')}
        </div>
      )}
      <p className="text-xs text-muted-foreground">
        If nobody notices, each who lies in ambush has one attack before Initiative that is not dodged. If one does, everybody rolls Initiative.{rolls && !card?.problem ? ' Modifiers and Luck go into your own roll.' : ''}
      </p>
    </>
  );
}
