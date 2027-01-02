import { useMemo, useState } from 'react';
import { CatalogNotice } from '@/components/catalog/CatalogNotice';
import { catalogAvailability } from '@/components/catalog/catalogAvailability';
import { BehindGlass, InTheWay } from '@/components/combat/InTheWay';
import { Checkbox } from '@/components/ui/checkbox';
import { ambushStops, isUnseen } from '@/lib/ambush';
import { apiClient } from '@/lib/api';
import { knownMoves, moveResultText, moveText, problemOf } from '@/lib/specialMoves';
import { useCatalogStore } from '@/state/catalogStore';
import { refreshInventoryOf } from '@/state/inventoryStore';
import { actionNow, ATTACK_ERRORS } from '@shared/combat/attackAction';
import { CLOSE_ERRORS } from '@shared/combat/closeCombat';
import { INJURY_ERRORS, INJURY_SIDES, openSides, type InjurySide } from '@shared/combat/injuredParts';
import { shieldProblem } from '@shared/combat/grapple';
import { shieldUp } from '@shared/combat/shield';
import { glassBetween } from '@shared/combat/vehicleTarget';
import { MOVE_ERRORS, SPECIAL_MOVES, isStrike, type SpecialMoveId } from '@shared/combat/specialMoves';
import { getSpecialMoves } from '@shared/data/GameDataLoader';
import type { SpecialMoveResult } from '@shared/types/combat';
import { ActionBar, ChanceLine, GoButton } from './ActionFrame';
import { Chips } from './Chips';
import { firstOf, type MoreProps } from './MoreAction';

/** What is said for one try: another combatant, target or move starts over. */
const NOTHING_SAID: { of: string; reach: boolean; head: boolean; moved: boolean; interpose: boolean; open: boolean; side: InjurySide | '' } = { of: '', reach: true, head: false, moved: false, interpose: false, open: false, side: '' };

/** #527: the Special Moves of the forms whoever acts knows (Core PDF p.179-181). The server rolls and decides. */
export function SpecialMoveAction({ campaignId, encounter, status, sheet, actor, target, out, gm, extras, luck, busy, run }: MoreProps) {
  const catalogStatus = useCatalogStore((s) => s.status);
  const catalogVersion = useCatalogStore((s) => s.snapshotVersion);
  // eslint-disable-next-line react-hooks/exhaustive-deps -- catalogVersion invalidates the catalog read
  const rows = useMemo(() => getSpecialMoves(), [catalogVersion]);
  const [chosen, setChosen] = useState<SpecialMoveId | ''>('');
  const [saidState, setSaid] = useState(NOTHING_SAID);
  const moves = knownMoves(actor, sheet);
  const move = moves.find((m) => m === chosen) ?? moves[0];
  if (!move) return null;
  const row = rows.find((r) => r.move === move);
  const { name, form, kind } = SPECIAL_MOVES[move];
  const key = `${actor.id}/${target?.id ?? ''}/${move}`;
  const said = saidState.of === key ? saidState : { ...NOTHING_SAID, of: key };
  const say = (change: Partial<typeof NOTHING_SAID>) => setSaid({ ...said, ...change });
  const strike = isStrike(move);
  const action = actionNow(actor.turn_action, encounter.round);
  const arms = move === 'grab_escape' && target && row?.injury ? openSides(row.injury, target.critical_injuries) : null; // #533
  const problem = !target ? 'Nobody to try it on' : firstOf(
    ambushStops(encounter, actor.id, [target.id]), problemOf(move, row, actor, target, sheet, said.moved),
    kind !== 'combo' && action !== null && (strike && action.more ? MOVE_ERRORS.WHOLE_ACTION : ATTACK_ERRORS.USED), !said.reach && CLOSE_ERRORS.OUT_OF_REACH,
    arms && said.side !== '' && !arms.includes(said.side) && INJURY_ERRORS.SIDE_TAKEN,
  );
  const cover = strike && target && !isUnseen(encounter, target.id) && !target.unconscious && shieldUp(target.shield) ? target.shield : null; // #528
  const coverProblem = cover && shieldProblem(cover, { kind: 'martial_arts', head: said.head, attackerId: actor.id });
  const glass = strike && target ? glassBetween(target, actor) : null; // #593
  const interpose = said.interpose && cover !== null && coverProblem === null;

  const go = () => target && run(async () => {
    const result = await apiClient.post<SpecialMoveResult>('/api/game/special-move', {
      campaign_id: campaignId, attacker_id: actor.id, target_id: target.id, move, in_reach: true,
      ...(said.head ? { head: true } : {}), ...(said.moved ? { moved: true } : {}), ...(interpose ? { interpose: true } : {}), ...(glass && said.open ? { no_glass: true } : {}), ...(arms && said.side ? { side: said.side } : {}),
      ...(extras.terms.length > 0 ? { modifiers: extras.terms } : {}), ...(extras.spend > 0 ? { luck_spent: extras.spend } : {}),
    });
    setSaid(NOTHING_SAID);
    if (target.kind === 'player') await refreshInventoryOf(status?.inventory_character_id); // their armor may have lost SP
    return { text: moveResultText(result, said.head, actor.name, target.name), result: result.strike ?? undefined };
  }, extras.spend);
  const check = (label: string, checked: boolean, change: (on: boolean) => Partial<typeof NOTHING_SAID>) => (
    <label className="flex items-center gap-2 text-sm">
      <Checkbox checked={checked} onCheckedChange={(v) => say(change(v === true))} />
      {label}
    </label>
  );

  return (
    <>
      <ActionBar>
        <ChanceLine odds={null} other={{ need: row?.dv === undefined ? 'Against DEX + Evasion' : `Has to beat DV ${row.dv}`, numbers: `DEX + ${form} + 1d10` }} />
        {luck}
        <GoButton label={`${name}${kind === 'combo' ? '' : ' (Action)'}`} why={firstOf(out, gm, problem && `${problem}.`, extras.error)} busy={busy} onClick={() => void go()} />
      </ActionBar>
      <Chips id="more-move-label" label="Special Move" columns="grid-cols-3" value={move} onChange={setChosen} chips={moves.map((m) => ({ value: m, label: SPECIAL_MOVES[m].name, sub: SPECIAL_MOVES[m].form }))} />
      <CatalogNotice availability={catalogAvailability(catalogStatus, catalogVersion, rows)} label="Special Moves" />
      {row && (
        <>
          <p className="text-xs text-muted-foreground">{moveText(move, row, said.head)}</p>
          <div className="flex flex-wrap gap-x-5 gap-y-1">
            {check(`The target is within reach (${row.reach ?? 2} m/yds)`, said.reach, (reach) => ({ reach }))}
            {row.head_injury !== undefined && check('At the head, an Aimed Shot (-8)', said.head, (head) => ({ head }))}
            {row.moved !== undefined && check(`Moved at least ${row.moved} m/yds this Turn`, said.moved, (moved) => ({ moved }))}
          </div>
          {arms && arms.length > 0 && (
            <Chips
              id="more-side-label" label="Which arm" columns="grid-cols-3" value={said.side} onChange={(side) => say({ side })}
              chips={[{ value: '' as const, label: 'Rolled' }, ...INJURY_SIDES.map((s) => ({ value: s, label: s === 'left' ? 'Left' : 'Right', ...(arms.includes(s) ? {} : { off: 'Broken or gone' }) }))]}
            />
          )}
          {glass && <BehindGlass glass={glass} open={said.open} onChange={(open) => say({ open })} />}
          {cover && <InTheWay shield={cover} problem={coverProblem} checked={interpose} onChange={(on) => say({ interpose: on })} nameOf={(id) => encounter.combatants.find((c) => c.id === id)?.name} />}
        </>
      )}
    </>
  );
}
