// #591 (Core Rulebook PDF p.193): driving into something, and a vehicle out of control that hits something. The server rolls and decides.
import { useId, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Input } from '@/components/ui/input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { apiClient } from '@/lib/api';
import { useCombatStore } from '@/state/combatStore';
import { canJumpAside, COVER_HP_MAX, RAM_ERRORS, ramKind, ramProblem, ramText } from '@shared/combat/ramming';
import { unseenOf } from '@shared/combat/ambush';
import { withLegsOut } from '@shared/combat/injuryEffects';
import { isBoosted, vehicleKey } from '@shared/combat/vehicleTarget';
import type { CombatantView, CombatStatus, EncounterView, RamResult } from '@shared/types/combat';
import { ActionBar, GoButton } from './ActionFrame';
import { Chips } from './Chips';
import { firstOf, type MoreProps } from './MoreAction';

const coverHp = (text: string): number | null => (/^\d{1,4}$/.test(text.trim()) && Number(text) >= 1 && Number(text) <= COVER_HP_MAX ? Number(text) : null);
const driverOf = (encounter: EncounterView, vehicle: CombatantView) => encounter.combatants.find((c) => c.driving?.item === vehicleKey(vehicle));
/** The character's injuries are in the combat status, anybody else's on their row. Nobody dodges what they do not sense, or without a DEX that is known. */
const canDodge = (target: CombatantView, status: CombatStatus | null, { ambush, round }: Pick<EncounterView, 'ambush' | 'round'>) =>
  canJumpAside(target, target.kind === 'player' ? withLegsOut(status?.critical_injuries ?? [], status?.legs_out) : target.critical_injuries)
  && !unseenOf(ambush, round).includes(target.id) && (target.kind === 'player' || target.stats.DEX !== undefined);

type Climb = { id: string; name: string; on: { id: string; name: string } } | null;
/** Who may be on top of the vehicle after it. */
const climbOf = (r: RamResult): Climb => (r.may_be_on_top && r.target.id ? { id: r.target.id, name: r.target.name, on: r.vehicle } : null);

function OnTop({ campaignId, climb, done }: { campaignId: string; climb: NonNullable<Climb>; done: () => void }) {
  const [error, setError] = useState('');
  const up = async () => {
    try {
      await useCombatStore.getState().setCondition(campaignId, climb.id, { aboard: climb.on.id, outside: true });
      done();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed');
    }
  };
  return (
    <div className="flex flex-wrap items-center gap-2 text-sm">
      <span>{climb.name} can be on top of {climb.on.name} now, if they want.</span>
      <Button size="sm" variant="outline" onClick={() => void up()}>On top of it</Button>
      {error && <span className="text-danger" role="alert">{error}</span>}
    </div>
  );
}

const send = (campaignId: string, vehicle: CombatantView, at: CombatantView | number, more: { dodge?: boolean; lost?: boolean; front?: boolean }) =>
  apiClient.post<RamResult>('/api/game/ram', {
    campaign_id: campaignId, vehicle_id: vehicle.id, ...(typeof at === 'number' ? { cover_hp: at } : { target_id: at.id }), ...(more.dodge ? { dodge: true } : {}), ...(more.lost ? { lost_control: true } : {}), ...(more.front ? { front: true } : {}),
  });

function Dodge({ name, checked, onChange }: { name: string; checked: boolean; onChange: (on: boolean) => void }) {
  return (
    <label className="flex items-center gap-2 text-sm">
      <Checkbox checked={checked} onCheckedChange={(v) => onChange(v === true)} />
      {name} tries to dodge (DEX + Evasion)
    </label>
  );
}

/** #595: which side it hits with is the table's word; asked only with a plow. */
function Front({ encounter, vehicle, checked, onChange }: { encounter: EncounterView; vehicle: CombatantView; checked: boolean; onChange: (on: boolean) => void }) {
  const plow = vehicle.vehicle?.kit?.plow;
  if (!plow) return null;
  const boosted = plow.extra !== undefined && isBoosted(vehicle.vehicle, encounter.round, encounter.active_combatant_id);
  return (
    <label className="flex items-center gap-2 text-sm">
      <Checkbox checked={checked} onCheckedChange={(v) => onChange(v === true)} />
      {`With its front: the plow spares ${vehicle.name} and everybody in it${boosted ? `, and NOS adds ${plow.extra} damage` : ''}`}
    </label>
  );
}

/** The card of whoever drives: the board's target, or a piece of cover. */
export function RamAction({ campaignId, encounter, status, actor, target, out, gm, busy, run }: MoreProps) {
  const id = useId();
  const [what, setWhat] = useState<'target' | 'cover'>('target');
  const [hp, setHp] = useState('');
  const [stays, setStays] = useState('');
  const [climb, setClimb] = useState<Climb>(null);
  const [front, setFront] = useState(true); // #595
  const vehicle = encounter.combatants.find((c) => c.vehicle && vehicleKey(c) === actor.driving?.item);
  if (!vehicle) return <p className="text-sm" role="status">{actor.driving?.name ?? 'The vehicle'} is not on the board: add it to the fight first.</p>;
  const cover = coverHp(hp);
  const at = what === 'cover' ? cover : target ?? null;
  const problem = ramProblem(vehicle, what === 'cover' ? null : target ?? null, { driver: actor, round: encounter.round, active: encounter.active_combatant_id, lost: false });
  const canJump = what === 'target' && target !== undefined && canDodge(target, status, encounter);
  const dodge = canJump && stays !== target.id;
  const go = () => run(async () => {
    const result = await send(campaignId, vehicle, at!, { dodge, front: front && vehicle.vehicle?.kit?.plow !== undefined });
    setClimb(climbOf(result));
    return { text: ramText(result) };
  });
  return (
    <>
      <ActionBar>
        <GoButton label={`Ram ${what === 'cover' ? 'the cover' : target?.name ?? ''}`} why={firstOf(out, gm, what === 'target' && !target && 'Choose what it hits as the target.', problem && `${problem}.`, what === 'cover' && cover === null && `${RAM_ERRORS.COVER}.`)} busy={busy} onClick={() => void go()} />
      </ActionBar>
      <Chips id="more-ram-label" label={`${vehicle.name} drives into`} columns="grid-cols-2" value={what} onChange={(v) => setWhat(v as typeof what)} chips={[{ value: 'target', label: target?.name ?? 'The target' }, { value: 'cover', label: 'Cover' }]} />
      {what === 'cover' && (
        <div className="space-y-1">
          <label className="text-xs text-muted-foreground" htmlFor={id}>HP of the cover</label>
          <Input id={id} inputMode="numeric" maxLength={4} value={hp} onChange={(e) => setHp(e.target.value)} className="w-24" />
        </div>
      )}
      {canJump && <Dodge name={target.name} checked={dodge} onChange={(on) => setStays(on ? '' : target.id)} />}
      <Front encounter={encounter} vehicle={vehicle} checked={front} onChange={setFront} />
      {climb && <OnTop campaignId={campaignId} climb={climb} done={() => setClimb(null)} />}
      <p className="text-xs text-muted-foreground">No Action: it is part of the movement. {front && vehicle.vehicle?.kit?.plow ? 'Only what it hits takes the damage, and nobody behind the plow suffers the Critical Injury of a crash.' : 'The same damage goes to both, and everybody in the crash suffers a Critical Injury.'} What hits something out of control is in the details of the vehicle.</p>
    </>
  );
}

const COVER = 'cover';
/** In the details of a vehicle that moves: it is out of control and hits something. */
export function OutOfControl({ campaignId, encounter, vehicle }: { campaignId: string; encounter: EncounterView; vehicle: CombatantView }) {
  const status = useCombatStore((s) => (s.statusFor === campaignId ? s.status : null));
  const [chosen, setChosen] = useState('');
  const [hp, setHp] = useState('');
  const [stays, setStays] = useState(''); // said for one person, never for the next
  const [climb, setClimb] = useState<Climb>(null);
  const [front, setFront] = useState(true); // #595
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const driver = driverOf(encounter, vehicle);
  const open = encounter.combatants.filter((c) => ramProblem(vehicle, c, { driver, round: encounter.round, active: encounter.active_combatant_id, lost: true }) === null);
  const target = open.find((c) => c.id === chosen);
  const canJump = target !== undefined && ramKind(target) === 'person' && canDodge(target, status, encounter);
  const hit = async () => {
    const at = chosen === COVER ? coverHp(hp) : target;
    if (at === null) return setError(RAM_ERRORS.COVER);
    if (at === undefined) return;
    setBusy(true);
    setError('');
    const { setLastResult, refreshFight, logFor } = useCombatStore.getState();
    try {
      const result = await send(campaignId, vehicle, at, { dodge: canJump && stays !== target.id, lost: true, front: front && vehicle.vehicle?.kit?.plow !== undefined });
      setLastResult(null, ramText(result), campaignId, logFor ?? undefined);
      setClimb(climbOf(result));
      setChosen('');
    } catch (err) {
      setError(err instanceof Error ? err.message : RAM_ERRORS.FAILED);
    } finally {
      await refreshFight(campaignId);
      setBusy(false);
    }
  };
  return (
    <div className="space-y-2" role="group" aria-label={`${vehicle.name} out of control`}>
      {vehicle.vehicle?.moving && (
        <>
          <p className="text-muted-foreground">Out of control, it hits:</p>
          <div className="flex flex-wrap items-center gap-2">
            <Select value={chosen} onValueChange={setChosen}>
              <SelectTrigger className="w-44" aria-label={`What ${vehicle.name} hits`}><SelectValue placeholder="Choose" /></SelectTrigger>
              <SelectContent>
                <SelectItem value={COVER}>Cover</SelectItem>
                {open.map((c) => <SelectItem key={c.id} value={c.id}>{c.name}</SelectItem>)}
              </SelectContent>
            </Select>
            {chosen === COVER && <Input inputMode="numeric" maxLength={4} placeholder="HP" value={hp} onChange={(e) => setHp(e.target.value)} className="w-20" aria-label="HP of the cover" />}
            <Button size="sm" variant="outline" disabled={busy || chosen === ''} onClick={() => void hit()}>Hits it</Button>
          </div>
          {canJump && <Dodge name={target.name} checked={stays !== target.id} onChange={(on) => setStays(on ? '' : target.id)} />}
          <Front encounter={encounter} vehicle={vehicle} checked={front} onChange={setFront} />
        </>
      )}
      {climb && <OnTop campaignId={campaignId} climb={climb} done={() => setClimb(null)} />}
      {error && <p className="text-danger" role="alert">{error}</p>}
    </div>
  );
}
