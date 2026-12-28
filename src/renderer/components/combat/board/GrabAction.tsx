import { useState, type ReactNode } from 'react';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { ambushStops, isUnseen } from '@/lib/ambush';
import { apiClient } from '@/lib/api';
import { grabOdds, statProblem, type OwnFacts } from '@/lib/attackOdds';
import { GOAL_LABELS, grabGoals, grabItems, grabText } from '@/lib/grapple';
import type { RequestTerm, RollModifier } from '@shared/dice/modifiers';
import { useCombatStore } from '@/state/combatStore';
import { refreshInventoryOf } from '@/state/inventoryStore';
import { isAfraid } from '@shared/combat/facedown';
import { actionNow, ATTACK_ERRORS } from '@shared/combat/attackAction';
import { CLOSE_ERRORS } from '@shared/combat/closeCombat';
import { GRAPPLE_ERRORS, type GrabGoal } from '@shared/combat/grapple';
import type { CombatStatus, CombatantView, EncounterView, GrabResult } from '@shared/types/combat';
import { ActionBar, ChanceLine, GoButton } from './ActionFrame';

/** What the roll takes besides the two of them; `error` when the typed modifier cannot be read. */
export interface RollExtras { terms: RequestTerm[]; resolved: RollModifier[]; spend: number; error: string }

/** Why these two cannot come to a Grab at all; '' when they can. The server decides. */
export function grabStops(attacker: CombatantView | undefined, target: CombatantView | undefined, status: Pick<CombatStatus, 'weapons' | 'shields'> | null): string {
  if (!attacker || !target) return 'Nobody to grab';
  if (attacker.defense_spot !== null || target.defense_spot !== null) return GRAPPLE_ERRORS.DEFENSE;
  return grabGoals(attacker, target, grabItems(attacker, target, status).length).length === 0 ? 'Already in a Grapple' : '';
}

/** #526: a Grab (Core PDF p.177-178): to hold, to take something, or to break a Grapple. The server rolls for both. */
export function GrabAction({ campaignId, encounter, status, facts, attacker, target, stops, inReach, extras, luck, busy, setBusy, setError, onDone, onRefused, onRolled }: {
  campaignId: string; encounter: EncounterView; status: CombatStatus | null; facts: OwnFacts; attacker: CombatantView; target?: CombatantView;
  /** Why the attacker can do nothing at all; '' when they can. */
  stops: string; inReach: boolean; extras: RollExtras; luck: ReactNode;
  busy: boolean; setBusy: (busy: boolean) => void; setError: (error: string | null) => void;
  onDone: () => Promise<void>;
  /** A refusal keeps what was chosen; the Luck is asked for again. */
  onRefused: (spend: number) => void; onRolled: (spend: number) => void;
}) {
  const setLastResult = useCombatStore((s) => s.setLastResult);
  const between = `${attacker.id}/${target?.id ?? ''}`;
  const [choice, setChoice] = useState<{ of: string; goal?: GrabGoal; item?: string }>({ of: '' });
  const chosen = choice.of === between ? choice : { of: between }; // picked for somebody else, maybe in another part of the board
  const items = target ? grabItems(attacker, target, status) : [];
  const item = items.find((i) => i.value === chosen.item) ?? items[0];
  const goals = grabGoals(attacker, target, items.length);
  const goal = goals.find((g) => g === chosen.goal) ?? goals[0];
  const odds = !target || stops || grabStops(attacker, target, status) ? null : extras.error ? { missing: extras.error }
    : grabOdds(attacker, target, { unseen: isUnseen(encounter, target.id), afraid: isAfraid(encounter.fears, attacker.id, [target.id]), modifiers: extras.resolved }, facts);
  const why = stops || grabStops(attacker, target, status)
    || ambushStops(encounter, attacker.id, goal === 'break' || !target ? null : [target.id])
    || (actionNow(attacker.turn_action, encounter.round) !== null ? `${ATTACK_ERRORS.USED}.` : '') || (inReach ? '' : `${CLOSE_ERRORS.OUT_OF_REACH}.`)
    || statProblem(odds);

  const grab = async () => {
    if (!target || !goal || why) return;
    if (extras.error) { setError(extras.error); return; }
    setBusy(true);
    setError(null);
    try {
      const result = await apiClient.post<GrabResult>('/api/game/grab', {
        campaign_id: campaignId, attacker_id: attacker.id, target_id: target.id, goal, in_reach: true, ...(goal === 'take' ? { item: item?.value } : {}),
        ...(extras.terms.length > 0 ? { modifiers: extras.terms } : {}), ...(extras.spend > 0 ? { luck_spent: extras.spend } : {}),
      });
      if (result.item !== undefined) await refreshInventoryOf(status?.inventory_character_id); // it may be the character's
      setLastResult(null, grabText(result, attacker.name, target.name), campaignId, encounter.id);
      setChoice({ of: '' });
      onRolled(extras.spend);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed');
      onRefused(extras.spend);
    } finally {
      await onDone().catch(() => undefined);
      setBusy(false);
    }
  };

  return (
    <>
      <ActionBar><ChanceLine odds={odds} />{luck}<GoButton label={`Grab${target ? ` ${target.name}` : ''}`} why={why} busy={busy} onClick={() => void grab()} /></ActionBar>
      {goal && (
        <div className="grid grid-cols-2 gap-3">
          <div className="space-y-1">
            <label className="text-xs text-muted-foreground" id="grapple-goal-label">To</label>
            <Select value={goal} onValueChange={(v) => setChoice({ ...chosen, goal: v as GrabGoal })}>
              <SelectTrigger aria-labelledby="grapple-goal-label"><SelectValue /></SelectTrigger>
              <SelectContent>{goals.map((g) => <SelectItem key={g} value={g}>{GOAL_LABELS[g]}</SelectItem>)}</SelectContent>
            </Select>
          </div>
          {goal === 'take' && item && (
            <div className="space-y-1">
              <label className="text-xs text-muted-foreground" id="grapple-item-label">Item</label>
              <Select value={item.value} onValueChange={(v) => setChoice({ ...chosen, item: v })}>
                <SelectTrigger aria-labelledby="grapple-item-label"><SelectValue /></SelectTrigger>
                <SelectContent>{items.map((i) => <SelectItem key={i.value} value={i.value}>{i.name}</SelectItem>)}</SelectContent>
              </Select>
            </div>
          )}
        </div>
      )}
      {goal && (
        <p className="text-xs text-muted-foreground">
          DEX + Brawling + 1d10 of both; ties go to whoever is grabbed, and who senses nothing of it rolls nothing. It needs a free hand.
          {goal === 'take' ? ' What is taken is out of their hands; what the taker does with it is for the GM.' : ''}
        </p>
      )}
    </>
  );
}
