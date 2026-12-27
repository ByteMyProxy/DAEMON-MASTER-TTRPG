import { useMemo, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { Checkbox } from '@/components/ui/checkbox';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { CatalogNotice } from '@/components/catalog/CatalogNotice';
import { catalogAvailability } from '@/components/catalog/catalogAvailability';
import { AttackOutcome } from '@/components/combat/AttackOutcome';
import { ambushStops, isUnseen } from '@/lib/ambush';
import { InTheWay } from '@/components/combat/InTheWay';
import { LuckSpinner } from '@/components/dice/LuckSpinner';
import { ModifierPicker } from '@/components/dice/ModifierPicker';
import { apiClient } from '@/lib/api';
import { useCampaignCharacter } from '@/lib/campaignCharacter';
import { luckChanged, luckToSpend, useLuckPoints, useLuckPool } from '@/lib/luckPool';
import { EMPTY_PICKER, buildRequestTerms, type ModifierPickerState } from '@/lib/modifierForm';
import { knownMoves, moveResultText, moveText, problemOf } from '@/lib/specialMoves';
import { useCatalogStore } from '@/state/catalogStore';
import { useCombatStore } from '@/state/combatStore';
import { refreshInventoryOf } from '@/state/inventoryStore';
import { actionNow, ATTACK_ERRORS } from '@shared/combat/attackAction';
import { CLOSE_ERRORS } from '@shared/combat/closeCombat';
import { GRAPPLE_ERRORS, shieldProblem } from '@shared/combat/grapple';
import { shieldUp } from '@shared/combat/shield';
import { MOVE_ERRORS, SPECIAL_MOVES, isStrike, type SpecialMoveId } from '@shared/combat/specialMoves';
import { getSpecialMoves } from '@shared/data/GameDataLoader';
import type { CombatStatus, EncounterView, SpecialMoveResult } from '@shared/types/combat';

interface SpecialMovesProps {
  campaignId: string;
  encounter: EncounterView | null;
  status: CombatStatus | null;
  onDone: () => Promise<void>;
}

/** What is said for one try: another combatant, target or move starts over. */
const NOTHING_SAID = { of: '', reach: true, head: false, moved: false, interpose: false };

/** #527: the Special Moves of the forms somebody knows (Core PDF p.179-181). The server rolls and decides. */
export function SpecialMoves({ campaignId, encounter, status, onDone }: SpecialMovesProps) {
  const addLogEntry = useCombatStore((s) => s.addLogEntry);
  const catalogStatus = useCatalogStore((s) => s.status);
  const catalogVersion = useCatalogStore((s) => s.snapshotVersion);
  const rows = useMemo(() => getSpecialMoves(), [catalogVersion]);
  const own = useCampaignCharacter(campaignId);
  const [actorId, setActorId] = useState('');
  const [targetId, setTargetId] = useState('');
  const [moveChoice, setMove] = useState<SpecialMoveId | ''>('');
  const [saidState, setSaid] = useState(NOTHING_SAID);
  const [picker, setPicker] = useState<ModifierPickerState>(EMPTY_PICKER);
  const [luck, setLuck] = useLuckPoints(campaignId);
  const pool = useLuckPool(campaignId);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [done, setDone] = useState<{ text: string; result: SpecialMoveResult } | null>(null);
  if (!encounter) return null;

  const sheet = { character: own?.character ?? null, chips: own?.skillChips ?? [], status };
  const live = encounter.combatants.filter((c) => !c.defeated);
  const able = live.filter((c) => c.defense_spot === null && knownMoves(c, sheet).length > 0);
  const actor = able.find((c) => c.id === actorId) ?? able.find((c) => c.kind === 'player') ?? able[0];
  if (!actor || live.length < 2) return null; // nobody here has learned one of these forms
  const moves = knownMoves(actor, sheet);
  const move = moves.find((m) => m === moveChoice) ?? moves[0];
  const row = rows.find((r) => r.move === move);
  const others = live.filter((c) => c.id !== actor.id);
  const target = others.find((c) => c.id === targetId) ?? others.find((c) => c.id === actor.grapple?.other) ?? others.find((c) => c.kind !== actor.kind) ?? others[0];
  const key = `${actor.id}/${target.id}/${move}`;
  const said = saidState.of === key ? saidState : { ...NOTHING_SAID, of: key };
  const say = (change: Partial<typeof NOTHING_SAID>) => setSaid({ ...said, ...change });
  const strike = isStrike(move);
  const isPlayer = actor.kind === 'player';
  const action = actionNow(actor.turn_action, encounter.round);
  const problem = actor.unconscious ? GRAPPLE_ERRORS.UNCONSCIOUS
    : (ambushStops(encounter, actor.id, [target.id]) || null) ?? problemOf(move, row, actor, target, sheet, said.moved)
      ?? (SPECIAL_MOVES[move].kind === 'combo' || action === null ? null : strike && action.more ? MOVE_ERRORS.WHOLE_ACTION : ATTACK_ERRORS.USED)
      ?? (said.reach ? null : CLOSE_ERRORS.OUT_OF_REACH);
  const surprised = isUnseen(encounter, target.id); // #528
  const cover = strike && !surprised && !target.unconscious && shieldUp(target.shield) ? target.shield : null;
  const coverProblem = cover && shieldProblem(cover, { kind: 'martial_arts', head: said.head, attackerId: actor.id });
  const interpose = said.interpose && cover !== null && coverProblem === null;

  const go = async () => {
    const built = buildRequestTerms(picker.selected, picker.manual);
    if (!built.ok) { setError(built.error); return; }
    const spend = isPlayer ? luckToSpend(luck, pool) : 0;
    setBusy(true);
    setError('');
    try {
      const result = await apiClient.post<SpecialMoveResult>('/api/game/special-move', {
        campaign_id: campaignId, attacker_id: actor.id, target_id: target.id, move, in_reach: true,
        ...(said.head ? { head: true } : {}), ...(said.moved ? { moved: true } : {}), ...(interpose ? { interpose: true } : {}),
        ...(built.terms.length > 0 ? { modifiers: built.terms } : {}), ...(spend > 0 ? { luck_spent: spend } : {}),
      });
      const text = moveResultText(result, said.head, actor.name, target.name);
      setDone({ text, result });
      addLogEntry(text, campaignId);
      setPicker(EMPTY_PICKER);
      setSaid(NOTHING_SAID);
      if (target.kind === 'player') await refreshInventoryOf(status?.inventory_character_id); // their armor may have lost SP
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
  const check = (label: string, checked: boolean, change: (on: boolean) => Partial<typeof NOTHING_SAID>) => (
    <label className="flex items-center gap-2 text-sm">
      <Checkbox checked={checked} onCheckedChange={(v) => say(change(v === true))} />
      {label}
    </label>
  );

  return (
    <Card>
      <CardContent className="p-4 space-y-3">
        <h3 className="font-semibold">Martial Arts Special Moves</h3>
        <CatalogNotice availability={catalogAvailability(catalogStatus, catalogVersion, rows)} label="Special Moves" />
        <div className="grid grid-cols-2 gap-3">
          <div className="space-y-1">
            <label className="text-xs text-muted-foreground" id="move-actor-label">Who acts</label>
            <Select value={actor.id} onValueChange={(v) => { setActorId(v); setTargetId(''); }}>
              <SelectTrigger aria-labelledby="move-actor-label"><SelectValue /></SelectTrigger>
              <SelectContent>{able.map((c) => <SelectItem key={c.id} value={c.id}>{c.name}{c.kind === 'player' ? ' (you)' : ''}</SelectItem>)}</SelectContent>
            </Select>
          </div>
          <div className="space-y-1">
            <label className="text-xs text-muted-foreground" id="move-target-label">Target</label>
            <Select value={target.id} onValueChange={setTargetId}>
              <SelectTrigger aria-labelledby="move-target-label"><SelectValue /></SelectTrigger>
              <SelectContent>{others.map((c) => <SelectItem key={c.id} value={c.id}>{c.name}{c.kind === 'player' ? ' (you)' : ''}</SelectItem>)}</SelectContent>
            </Select>
          </div>
          <div className="space-y-1 col-span-2">
            <label className="text-xs text-muted-foreground" id="move-move-label">Special Move</label>
            <Select value={move} onValueChange={(v) => setMove(v as SpecialMoveId)}>
              <SelectTrigger aria-labelledby="move-move-label"><SelectValue /></SelectTrigger>
              <SelectContent>{moves.map((m) => <SelectItem key={m} value={m}>{SPECIAL_MOVES[m].name} ({SPECIAL_MOVES[m].form})</SelectItem>)}</SelectContent>
            </Select>
          </div>
        </div>
        {row && (
          <>
            <p className="text-xs text-muted-foreground">{moveText(move, row, said.head)}</p>
            {row.head_injury !== undefined && check('At the head, an Aimed Shot (-8)', said.head, (head) => ({ head }))}
            {row.moved !== undefined && check(`Moved at least ${row.moved} m/yds this Turn`, said.moved, (moved) => ({ moved }))}
            {check(`The target is within reach (${row.reach ?? 2} m/yds)`, said.reach, (reach) => ({ reach }))}
            {cover && <InTheWay shield={cover} problem={coverProblem} checked={interpose} onChange={(on) => say({ interpose: on })} nameOf={(id) => encounter.combatants.find((c) => c.id === id)?.name} />}
            <div className="text-xs"><ModifierPicker state={picker} onChange={setPicker} /></div>
            {isPlayer && <LuckSpinner pool={pool} points={luck} onChange={setLuck} disabled={busy} />}
            {problem && <p className="text-xs text-warning" role="status">{problem}.</p>}
            <Button className="w-full" onClick={() => void go()} disabled={busy || problem !== null || (isPlayer && status?.gm_controlled === true)}>
              {busy ? 'Rolling…' : `${SPECIAL_MOVES[move].name}${SPECIAL_MOVES[move].kind === 'combo' ? '' : ' (Action)'}`}
            </Button>
          </>
        )}
        {error && <p className="text-danger text-sm" role="alert">{error}</p>}
        {done && (done.result.strike ? <AttackOutcome result={done.result.strike} />
          : <p className="rounded border border-border p-3 text-sm font-mono bg-surface/30" aria-live="polite">{done.text}</p>)}
      </CardContent>
    </Card>
  );
}
