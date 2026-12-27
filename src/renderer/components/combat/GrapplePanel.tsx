import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { Checkbox } from '@/components/ui/checkbox';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { LuckSpinner } from '@/components/dice/LuckSpinner';
import { ModifierPicker } from '@/components/dice/ModifierPicker';
import { ambushStops } from '@/lib/ambush';
import { apiClient } from '@/lib/api';
import { ACT_LABELS, GOAL_LABELS, actText, conditionLine, grabGoals, grabItems, grabText, grappleActs } from '@/lib/grapple';
import { luckChanged, luckToSpend, useLuckPoints, useLuckPool } from '@/lib/luckPool';
import { EMPTY_PICKER, buildRequestTerms, type ModifierPickerState } from '@/lib/modifierForm';
import { useCombatStore } from '@/state/combatStore';
import { refreshInventoryOf } from '@/state/inventoryStore';
import { actionNow, ATTACK_ERRORS } from '@shared/combat/attackAction';
import { CLOSE_ERRORS } from '@shared/combat/closeCombat';
import { GRAPPLE_ERRORS, GRAPPLE_PENALTY, type GrabGoal, type GrappleAct } from '@shared/combat/grapple';
import type { CombatStatus, EncounterView, GrabResult, GrappleResult } from '@shared/types/combat';

interface GrapplePanelProps {
  campaignId: string;
  encounter: EncounterView | null;
  status: CombatStatus | null;
  onDone: () => Promise<void>;
}

/** #526: Grab, and what the attacker in a Grapple does with it (Core PDF p.177-178, p.184-185). The server rolls and decides. */
export function GrapplePanel({ campaignId, encounter, status, onDone }: GrapplePanelProps) {
  const addLogEntry = useCombatStore((s) => s.addLogEntry);
  const [actorId, setActorId] = useState('');
  const [targetId, setTargetId] = useState('');
  const [goalChoice, setGoal] = useState<GrabGoal | ''>('');
  const [itemChoice, setItem] = useState('');
  const [reach, setReach] = useState({ of: '', ok: true });
  const [picker, setPicker] = useState<ModifierPickerState>(EMPTY_PICKER);
  const [luck, setLuck] = useLuckPoints(campaignId);
  const pool = useLuckPool(campaignId);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [done, setDone] = useState('');
  if (!encounter) return null;

  const live = encounter.combatants.filter((c) => !c.defeated && c.defense_spot === null);
  const actor = live.find((c) => c.id === actorId) ?? live.find((c) => c.kind === 'player') ?? live[0];
  if (!actor || encounter.combatants.length < 2) return null;
  const nameOf = (id: string) => encounter.combatants.find((c) => c.id === id)?.name ?? '?';
  const others = live.filter((c) => c.id !== actor.id);
  // Whoever is held goes for whoever holds them, unless something else is chosen
  const target = others.find((c) => c.id === targetId) ?? others.find((c) => c.id === actor.grapple?.other) ?? others.find((c) => c.kind !== actor.kind) ?? others[0];
  const items = target ? grabItems(actor, target, status) : [];
  const item = items.find((i) => i.value === itemChoice) ?? items[0];
  const goals = grabGoals(actor, target, items.length);
  const goal = goals.find((g) => g === goalChoice) ?? goals[0];
  const pair = `${actor.id}/${target?.id ?? ''}`;
  const inReach = reach.of === pair ? reach.ok : true;
  const isPlayer = actor.kind === 'player';
  const gmPlays = isPlayer && status?.gm_controlled === true;
  const acts = grappleActs(actor);
  const used = actionNow(actor.turn_action, encounter.round) !== null;
  const line = conditionLine(actor, nameOf);
  const off = busy || gmPlays || actor.unconscious;
  const ambushed = ambushStops(encounter, actor.id, goal === 'break' || !target ? null : [target.id]); // #528
  const actStops = (a: GrappleAct) => a !== 'release' && ambushStops(encounter, actor.id, (a === 'choke' || a === 'throw') && actor.grapple ? [actor.grapple.other] : null) !== '';

  const run = async (what: () => Promise<string>, spend = 0) => {
    setBusy(true);
    setError('');
    try {
      const text = await what();
      setDone(text);
      addLogEntry(text, campaignId);
      setPicker(EMPTY_PICKER);
      setGoal('');
      setItem('');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed');
    } finally {
      await onDone().catch(() => undefined);
      if (spend > 0) {
        setLuck(0);
        luckChanged(campaignId);
      }
      setBusy(false);
    }
  };
  const grab = () => {
    if (!target || !goal) return;
    const built = buildRequestTerms(picker.selected, picker.manual);
    if (!built.ok) { setError(built.error); return; }
    const spend = isPlayer ? luckToSpend(luck, pool) : 0;
    void run(async () => {
      const result = await apiClient.post<GrabResult>('/api/game/grab', {
        campaign_id: campaignId, attacker_id: actor.id, target_id: target.id, goal, in_reach: true, ...(goal === 'take' ? { item: item?.value } : {}),
        ...(built.terms.length > 0 ? { modifiers: built.terms } : {}), ...(spend > 0 ? { luck_spent: spend } : {}),
      });
      if (result.item !== undefined) await refreshInventoryOf(status?.inventory_character_id); // it may be the character's
      return grabText(result, actor.name, target.name);
    }, spend);
  };
  const doAct = (act: GrappleAct) => void run(async () =>
    actText(await apiClient.post<GrappleResult>('/api/game/grapple', { campaign_id: campaignId, combatant_id: actor.id, act }), actor.name, nameOf(actor.grapple?.other ?? '')));
  const getUp = () => void run(async () => {
    await apiClient.post(`/api/game/encounter/${encodeURIComponent(campaignId)}/combatants/${encodeURIComponent(actor.id)}/get-up`);
    return `${actor.name.slice(0, 100)} gets up`;
  });

  return (
    <Card>
      <CardContent className="p-4 space-y-3">
        <h3 className="font-semibold">Grab and Grapple</h3>
        <div className="grid grid-cols-2 gap-3">
          <div className="space-y-1">
            <label className="text-xs text-muted-foreground" id="grapple-actor-label">Who acts</label>
            <Select value={actor.id} onValueChange={(v) => { setActorId(v); setTargetId(''); setGoal(''); }}>
              <SelectTrigger aria-labelledby="grapple-actor-label"><SelectValue /></SelectTrigger>
              <SelectContent>{live.map((c) => <SelectItem key={c.id} value={c.id}>{c.name}{c.kind === 'player' ? ' (you)' : ''}</SelectItem>)}</SelectContent>
            </Select>
          </div>
          <div className="space-y-1">
            <label className="text-xs text-muted-foreground" id="grapple-target-label">Grabs</label>
            <Select value={target?.id ?? ''} onValueChange={(v) => { setTargetId(v); setGoal(''); }}>
              <SelectTrigger aria-labelledby="grapple-target-label"><SelectValue placeholder="Nobody" /></SelectTrigger>
              <SelectContent>{others.map((c) => <SelectItem key={c.id} value={c.id}>{c.name}{c.kind === 'player' ? ' (you)' : ''}</SelectItem>)}</SelectContent>
            </Select>
          </div>
          {goal && (
            <div className="space-y-1">
              <label className="text-xs text-muted-foreground" id="grapple-goal-label">To</label>
              <Select value={goal} onValueChange={(v) => setGoal(v as GrabGoal)}>
                <SelectTrigger aria-labelledby="grapple-goal-label"><SelectValue /></SelectTrigger>
                <SelectContent>{goals.map((g) => <SelectItem key={g} value={g}>{GOAL_LABELS[g]}</SelectItem>)}</SelectContent>
              </Select>
            </div>
          )}
          {goal === 'take' && item && (
            <div className="space-y-1">
              <label className="text-xs text-muted-foreground" id="grapple-item-label">Item</label>
              <Select value={item.value} onValueChange={setItem}>
                <SelectTrigger aria-labelledby="grapple-item-label"><SelectValue /></SelectTrigger>
                <SelectContent>{items.map((i) => <SelectItem key={i.value} value={i.value}>{i.name}</SelectItem>)}</SelectContent>
              </Select>
            </div>
          )}
        </div>
        {line && <p className="text-xs text-warning" role="status">{line}{actor.grapple ? `. ${GRAPPLE_PENALTY} to every Action of both` : ''}</p>}
        {actor.unconscious && <p className="text-xs text-warning" role="status">{GRAPPLE_ERRORS.UNCONSCIOUS}: no Action.</p>}
        {used && !actor.unconscious && <p className="text-xs text-warning" role="status">{ATTACK_ERRORS.USED}.</p>}
        {ambushed && <p className="text-xs text-warning" role="status">{ambushed}.</p>}
        {(acts.length > 0 || actor.prone) && (
          <div className="flex flex-wrap gap-2">
            {acts.map((a) => <Button key={a} size="sm" variant="outline" disabled={off || (used && a !== 'release') || actStops(a)} onClick={() => doAct(a)}>{ACT_LABELS[a]}</Button>)}
            {actor.prone && <Button size="sm" variant="outline" disabled={off || used} onClick={getUp}>Get up (Action)</Button>}
          </div>
        )}
        {goal && target && (
          <>
            <div className="text-xs"><ModifierPicker state={picker} onChange={setPicker} /></div>
            {isPlayer && <LuckSpinner pool={pool} points={luck} onChange={setLuck} disabled={busy} />}
            <label className="flex items-center gap-2 text-sm">
              <Checkbox checked={inReach} onCheckedChange={(v) => setReach({ of: pair, ok: v === true })} />
              The one to grab is within reach (2 m/yds)
            </label>
            {!inReach && <p className="text-xs text-warning" role="status">{CLOSE_ERRORS.OUT_OF_REACH}.</p>}
            <p className="text-xs text-muted-foreground">
              DEX + Brawling + 1d10 of both; ties go to whoever is grabbed, and who senses nothing of it rolls nothing. It needs a free hand.
              {goal === 'take' ? ' What is taken is out of their hands; what the taker does with it is for the GM.' : ''}
            </p>
            <Button className="w-full" onClick={grab} disabled={off || used || ambushed !== '' || !inReach || (goal === 'take' && !item)}>{busy ? 'Rolling…' : 'Grab (Action)'}</Button>
          </>
        )}
        {error && <p className="text-danger text-sm" role="alert">{error}</p>}
        {done && <p className="rounded border border-border p-3 text-sm font-mono bg-surface/30" aria-live="polite">{done}</p>}
      </CardContent>
    </Card>
  );
}
