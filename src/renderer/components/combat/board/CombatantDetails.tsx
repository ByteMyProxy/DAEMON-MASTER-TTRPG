import { useEffect, useRef, useState, type ComponentProps, type ReactNode } from 'react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogTrigger } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { StreetDrugs } from '@/components/combat/StreetDrugs';
import { DoseForm } from '@/components/combat/Doses';
import { InStasis } from '@/components/combat/Stasis';
import { FallForm } from '@/components/combat/Falling';
import { AttackKindSelect, DamageTargetSelect } from '@/components/combat/DamagePickers';
import { DAMAGE_AMOUNT_ERROR, damageResultText, parseDamageAmount, unitOf, type DamageTarget } from '@/lib/damageText';
import { resultTag } from '@/lib/combatLog';
import { apiClient } from '@/lib/api';
import { ejectText, type EjectResult } from '@shared/combat/vehicleSecurity';
import { WINDOWS_MAX, windowsText } from '@shared/data/vehicleWindows';
import { windowHitText, type WindowHit } from '@shared/data/vehicleState';
import { isWreck, ridersOf, vehicleOf, type VehicleMark } from '@shared/combat/vehicleTarget';
import { activeHazards, HAZARD_CHOICES, hazardResultText, type HazardChoice } from '@/lib/hazards';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { EmpPicks } from '@/components/combat/Emp';
import { outageText } from '@/lib/grapple';
import { COVER_TEXT } from '@/lib/fireModes';
import { OutOfControl } from './RamAction';
import { injuryTitle } from '@shared/combat/injuredParts';
import { INJURY_UNREAD, injuryEffectText } from '@shared/combat/injuryEffects';
import { REPUTATION_LABEL, REPUTATION_RANGE, armorSourceLabel, injuryKey, injuryStatus, readNpcReputation, replacedText, woundLabel } from '@/pages/combatHelpers';
import { queueRows, useCombatStore } from '@/state/combatStore';
import { useNetrunningStore } from '@/state/netrunningStore';
import { useWindowManagerStore } from '@/state/windowManagerStore';
import { COMBATANT_LIMITS } from '@shared/combat/combatants';
import type { AttackKind } from '@shared/combat/rules';
import { formatModifiers } from '@shared/dice/modifiers';
import type { ActiveCriticalInjury } from '@shared/types/character';
import type { CombatantView, CombatStatus, EncounterView } from '@shared/types/combat';

/** The list of contacts, which takes the focus when one of them is removed. */
export const CONTACTS_ID = 'combat-contacts';

interface DetailsProps {
  campaignId: string;
  encounter: EncounterView | null;
  /** Of somebody in the fight; without a fight only the character's own details are left. */
  id: string;
  /** The character's own; null for anybody else. */
  status: CombatStatus | null;
}

/** What the store says about a change it refused without rejecting. */
const storeError = () => useCombatStore.getState().error ?? 'Failed';
const failure = (err: unknown) => (err instanceof Error ? err.message : 'Failed');

/** #655: a hit the GM names. It goes through the server's hit function (SP, ablation, injuries), never a client HP write. */
function NpcDamage({ campaignId, id, name, hp, vehicle }: { campaignId: string; id: string; name: string; hp: { current: number; max: number }; /** #590: whose SDP is mended by a repair when it is the character's. */ vehicle?: VehicleMark }) {
  const { damageNpc, healNpc, addLogEntry, logFor } = useCombatStore.getState();
  const unit = unitOf({ vehicle });
  const [amount, setAmount] = useState('');
  const [target, setTarget] = useState<DamageTarget>('body');
  const [attackKind, setAttackKind] = useState<AttackKind>('ranged');
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  const shown = useRef(true);
  useEffect(() => {
    shown.current = true;
    return () => { shown.current = false; };
  }, []);

  const apply = async () => {
    const parsed = parseDamageAmount(amount);
    if (parsed === null) return setError(DAMAGE_AMOUNT_ERROR);
    setError('');
    setPending(true);
    try {
      const result = await damageNpc(campaignId, id, { amount: parsed, target, attackKind });
      addLogEntry(damageResultText(result, name), campaignId, resultTag(result), logFor);
      setAmount('');
    } catch (err) {
      // Closed meanwhile, or the row is gone: the refusal has nowhere else to go
      if (shown.current) setError(failure(err));
      else addLogEntry(`${name.slice(0, 100)}: ${failure(err)}`, campaignId, undefined, logFor);
    } finally {
      setPending(false);
    }
  };
  const heal = async () => {
    setError('');
    if (!await healNpc(campaignId, id, 1)) setError(storeError());
    else addLogEntry(`${name.slice(0, 100)} healed 1 ${unit} (${unit} ${hp.current} → ${Math.min(hp.max, hp.current + 1)})`, campaignId, `+1 ${unit}`, logFor);
  };

  return (
    <form className="space-y-1" aria-label={`Damage to ${name}`} onSubmit={(e) => { e.preventDefault(); void apply(); }}>
      <div className="flex flex-wrap gap-2">
        <Input value={amount} onChange={(e) => setAmount(e.target.value)} placeholder="Amount" aria-label="NPC damage amount" className="w-24" disabled={pending} />
        <DamageTargetSelect value={target} vehicle={vehicle !== undefined} label="NPC damage location" disabled={pending} onChange={setTarget} />
        {target !== 'direct' && <AttackKindSelect value={attackKind} label="NPC damage attack kind" disabled={pending} onChange={setAttackKind} />}
        <Button type="submit" variant="destructive" disabled={pending}>{pending ? '…' : 'Apply damage'}</Button>
        {vehicle?.item === undefined && <Button type="button" variant="outline" disabled={pending || hp.current >= hp.max} onClick={() => void heal()} aria-label={`Heal ${name}`}>+1 {unit}</Button>}
      </div>
      {error && <p className="text-danger text-sm" role="alert">{error}</p>}
    </form>
  );
}

/** #626: what a Facedown asks of an NPC. A STAT goes with the others: the server stores the whole map. */
function NpcFacedown({ campaignId, combatant: { id, name, stats, reputation } }: { campaignId: string; combatant: CombatantView }) {
  const patchCombatant = useCombatStore((s) => s.patchCombatant);
  const [cool, setCool] = useState(String(stats.COOL ?? ''));
  const [known, setKnown] = useState(String(reputation ?? ''));
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  const save = async () => {
    const level = known.trim() === '' ? null : readNpcReputation(known);
    const stat = cool.trim() === '' ? undefined : /^\d{1,2}$/.test(cool.trim()) ? Number(cool) : NaN;
    if (known.trim() !== '' && level === null) return setError(REPUTATION_RANGE);
    if (stat !== undefined && !(stat >= COMBATANT_LIMITS.stat[0] && stat <= COMBATANT_LIMITS.stat[1])) return setError('COOL must be a whole number between 1 and 20');
    setError('');
    setPending(true);
    const { COOL: _old, ...others } = stats;
    if (!(await patchCombatant(campaignId, id, { stats: { ...others, ...(stat === undefined ? {} : { COOL: stat }) }, reputation: level }))) setError(storeError());
    setPending(false);
  };
  return (
    <form className="space-y-1" aria-label={`Facedown numbers of ${name}`} onSubmit={(e) => { e.preventDefault(); void save(); }}>
      <div className="flex flex-wrap items-end gap-2">
        <label className="text-xs text-muted-foreground">COOL<Input value={cool} inputMode="numeric" maxLength={2} className="w-20" onChange={(e) => setCool(e.target.value)} /></label>
        <label className="text-xs text-muted-foreground">{REPUTATION_LABEL}<Input value={known} maxLength={3} className="w-20" onChange={(e) => setKnown(e.target.value)} /></label>
        <Button type="submit" size="sm" variant="outline" disabled={pending}>Save</Button>
      </div>
      {error && <p className="text-danger" role="alert">{error}</p>}
    </form>
  );
}

/** #537: what goes on hurting somebody every Turn, begun and ended on the table's word. */
function Hazards({ campaignId, combatant }: { campaignId: string; combatant: CombatantView }) {
  const { changeHazard, addLogEntry, logFor } = useCombatStore.getState();
  const [choice, setChoice] = useState(HAZARD_CHOICES[0].key);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  const { id, name } = combatant;
  const change = async (hazard: HazardChoice['body'], end: boolean) => {
    setError('');
    setPending(true);
    try {
      addLogEntry(hazardResultText(await changeHazard(campaignId, id, hazard, end), end), campaignId, undefined, logFor);
    } catch (err) {
      setError(failure(err));
    } finally {
      setPending(false);
    }
  };
  return (
    <div className="space-y-1" role="group" aria-label={`Hazards of ${name}`}>
      <div className="flex flex-wrap gap-2">
        {activeHazards(combatant).filter((h) => h.end !== null).map((h) => (
          <Button key={h.hazard} size="sm" variant="secondary" disabled={pending} title={h.text} onClick={() => void change({ hazard: h.hazard }, true)}>{h.end}</Button>
        ))}
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <Select value={choice} onValueChange={setChoice}>
          <SelectTrigger className="w-72" aria-label={`Hazard for ${name}`}><SelectValue /></SelectTrigger>
          <SelectContent>{HAZARD_CHOICES.map((h) => <SelectItem key={h.key} value={h.key}>{h.label}</SelectItem>)}</SelectContent>
        </Select>
        <Button size="sm" variant="outline" disabled={pending} onClick={() => void change(HAZARD_CHOICES.find((h) => h.key === choice)!.body, false)}>Start hazard</Button>
      </div>
      {error && <p className="text-danger" role="alert">{error}</p>}
    </div>
  );
}

/** #590: what the table says of a vehicle: whether it moves, who is in it, and that a fire is out. */
function VehicleOnBoard({ campaignId, encounter, vehicle, act }: { campaignId: string; encounter: EncounterView; vehicle: CombatantView; act: (what: Promise<unknown>) => void }) {
  const { setCondition, changeHazard } = useCombatStore.getState();
  const owned = useCombatStore((s) => (s.statusFor === campaignId ? s.status?.vehicles?.find((v) => v.inventory_id === vehicle.vehicle?.item) : undefined));
  const ejects = vehicle.vehicle?.item === undefined || owned?.ejector_seats === true; // #593: of anybody else's the table knows
  const eject = async (id: string, rotor: boolean) => {
    const { setLastResult, refreshFight } = useCombatStore.getState();
    try {
      setLastResult(null, ejectText(await apiClient.post<EjectResult>(`/api/game/encounter/${campaignId}/combatants/${encodeURIComponent(id)}/eject`, rotor ? { rotor } : {})), campaignId, encounter.id);
    } finally {
      await refreshFight(campaignId);
    }
  };
  const riders = ridersOf(vehicle.id, encounter.combatants);
  const moving = vehicle.vehicle?.moving === true;
  const outside = encounter.combatants.filter((c) => c.defense_spot === null && !c.defeated && (c.aboard !== vehicle.id || c.outside) && !c.driving);
  return (
    <div className="space-y-2" role="group" aria-label={`${vehicle.name} on the board`}>
      <div className="flex flex-wrap gap-2">
        <Button size="sm" variant={moving ? 'secondary' : 'outline'} aria-pressed={moving} disabled={!moving && isWreck(vehicle)} onClick={() => act(setCondition(campaignId, vehicle.id, { moving: !moving }))} aria-label={`${vehicle.name}: ${moving ? 'stands still' : 'moves'}`}>Moving</Button>
        {typeof vehicle.burning === 'number' && <Button size="sm" variant="secondary" onClick={() => act(changeHazard(campaignId, vehicle.id, { hazard: 'fire' }, true))}>Fire is out</Button>}
      </div>
      <ul className="space-y-1" aria-label={`In ${vehicle.name}`}>
        {riders.length === 0 && <li className="text-muted-foreground">Nobody is in it.</li>}
        {riders.map((r) => (
          <li key={r.id} className="flex flex-wrap items-center justify-between gap-2">
            <span>{r.name}{r.driving ? ' drives it' : r.outside ? ' is on top of it' : ''}{r.glass ? `, behind window ${r.glass.window} (HP ${r.glass.left}/${r.glass.max})` : ''}</span>
            {ejects && !r.outside && (
              <span className="flex gap-2">
                <Button size="sm" variant="outline" onClick={() => act(eject(r.id, false))} aria-label={`${r.name} is ejected from ${vehicle.name}`}>Eject</Button>
                <Button size="sm" variant="outline" onClick={() => act(eject(r.id, true))} aria-label={`${r.name} is ejected into the rotor of ${vehicle.name}`}>Into the rotor</Button>
              </span>
            )}
            {!r.driving && <Button size="sm" variant="outline" onClick={() => act(setCondition(campaignId, r.id, { aboard: null }))} aria-label={`${r.name} is not in ${vehicle.name}`}>Out</Button>}
          </li>
        ))}
      </ul>
      {outside.length > 0 && (
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-muted-foreground">Already in it (no Action):</span>
          {outside.map((c) => <Button key={c.id} size="sm" variant="outline" onClick={() => act(setCondition(campaignId, c.id, { aboard: vehicle.id }))} aria-label={`${c.name} is in ${vehicle.name}`}>{c.name}</Button>)}
        </div>
      )}
      {vehicle.vehicle?.cloaked && <p>Cloaked while it stands still. Who looks for it rolls in "Care and repairs", Repair.</p>}
      {vehicle.vehicle?.glass && <WindowDamage campaignId={campaignId} vehicle={vehicle} glass={vehicle.vehicle.glass} />}
      {!isWreck(vehicle) && <OutOfControl campaignId={campaignId} encounter={encounter} vehicle={vehicle} />}
    </div>
  );
}

/** #593: one window of bulletproof glass loses HP on the table's word; an attack does it by itself. */
function WindowDamage({ campaignId, vehicle, glass }: { campaignId: string; vehicle: CombatantView; glass: NonNullable<VehicleMark['glass']> }) {
  const [window, setWindow] = useState(1);
  const [amount, setAmount] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const hit = async () => {
    const parsed = parseDamageAmount(amount);
    if (parsed === null) return setError(DAMAGE_AMOUNT_ERROR);
    setError('');
    setBusy(true);
    const { addLogEntry, refreshFight, logFor } = useCombatStore.getState();
    try {
      addLogEntry(windowHitText(await apiClient.post<WindowHit>('/api/game/vehicle-damage', { campaign_id: campaignId, vehicle_id: vehicle.id, window, amount: parsed })), campaignId, undefined, logFor);
      setAmount('');
    } catch (err) {
      setError(failure(err));
    } finally {
      await refreshFight(campaignId);
      setBusy(false);
    }
  };
  return (
    <form className="space-y-1" aria-label={`Bulletproof glass of ${vehicle.name}`} onSubmit={(e) => { e.preventDefault(); void hit(); }}>
      <p>{`Bulletproof glass, HP ${glass.max} per window${windowsText(glass) ? ` (${windowsText(glass)})` : ''}.`}</p>
      <div className="flex flex-wrap gap-2">
        <select className="bg-transparent border border-border py-1 pl-2 pr-8" aria-label="Window" value={window} disabled={busy} onChange={(e) => setWindow(Number(e.target.value))}>
          {Array.from({ length: WINDOWS_MAX }, (_, i) => <option key={i} value={i + 1}>window {i + 1}</option>)}
        </select>
        <Input value={amount} onChange={(e) => setAmount(e.target.value)} placeholder="HP lost" aria-label="HP the window loses" className="w-24" disabled={busy} />
        <Button type="submit" size="sm" variant="outline" disabled={busy}>Damage window</Button>
      </div>
      {error && <p className="text-danger" role="alert">{error}</p>}
    </form>
  );
}

/** The card with the button that had the focus is gone. */
const focusContacts = () => { setTimeout(() => document.getElementById(CONTACTS_ID)?.focus()); };

const INJURY_COLORS = { active: 'border-danger text-danger', 'quick-fixed': 'border-warning text-warning', treated: 'border-neon-green text-neon-green' } as const;

function Injury({ injury }: { injury: ActiveCriticalInjury }) {
  const state = injuryStatus(injury);
  const penalty = state === 'active' ? injury.death_save_penalty ?? 0 : 0;
  const does = state === 'active' ? injuryEffectText(injury) : null; // #532
  return (
    <li className="space-y-0.5 text-sm">
      <div className="flex flex-wrap items-center gap-2">
        <span className={state === 'active' ? 'text-danger' : 'text-muted-foreground line-through'}>{injuryTitle(injury)}</span>
        <span className="text-xs text-muted-foreground">({injury.body_part})</span>
        {injury.until && <span className="text-xs text-warning">for a minute (until Round {injury.until.round})</span>}
        <Badge variant="outline" className={`text-xs ${INJURY_COLORS[state]}`}>{state}</Badge>
        {injury.replaced_by && <span className="text-xs text-muted-foreground">{replacedText(injury).slice(2)}</span>}
        {penalty > 0 && <span className="text-xs text-danger">+{penalty} Death Save</span>}
      </div>
      <p className="text-xs text-muted-foreground">{injury.effect}</p>
      {does && does.applied.length > 0 && <p className="text-xs">Applied: {does.applied.join('; ')}.</p>}
      {does && does.rest.length > 0 && <p className="text-xs text-warning">Not applied by the app: {does.rest.join('; ')}.</p>}
      {(injury.quick_fix || injury.treatment) && (
        <p className="text-xs text-muted-foreground">
          {[injury.quick_fix && `Quick Fix: ${injury.quick_fix}`, injury.treatment && `Treatment: ${injury.treatment}`].filter(Boolean).join(' · ')}
        </p>
      )}
    </li>
  );
}

const Injuries = ({ injuries }: { injuries: readonly ActiveCriticalInjury[] }) => (injuries.length === 0 ? null : (
  <div className="space-y-1">
    <h4 className="text-muted-foreground">Critical Injuries</h4>
    <ul className="space-y-2">{injuries.map((injury, i) => <Injury key={`${injuryKey(injury)}:${i}`} injury={injury} />)}</ul>
    {injuries.some((i) => injuryStatus(i) === 'active' && injuryEffectText(i) === null) && <p className="text-xs text-warning">{INJURY_UNREAD}</p>}
  </div>
));

type Armor = CombatantView['armor'];

/** HP and armor; of the character with where the SP come from. */
function Vitals({ hp, armor, status, vehicle, children }: { vehicle?: boolean; hp: { current: number; max: number } | null; armor: Armor; status: CombatStatus | null; children?: ReactNode }) {
  const source = (where: 'head' | 'body') => status && armorSourceLabel(armor[where], status.armor[`${where}_source`], status.armor.sources);
  if (vehicle) { // #590
    return (
      <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1">
        <dt className="text-muted-foreground">SDP</dt>
        <dd className="font-semibold">{hp ? `${hp.current}/${hp.max}${hp.current === 0 ? ', Destroyed: no cover, does not move' : ''}` : 'unknown'}</dd>
        <dt className="text-muted-foreground">SP</dt>
        <dd><b>{armor.body.current}/{armor.body.max}</b></dd>
      </dl>
    );
  }
  return (
    <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1">
      <dt className="text-muted-foreground">HP</dt>
      <dd className="font-semibold">{hp ? `${hp.current}/${hp.max}, ${woundLabel(hp.current, hp.max)}` : 'unknown'}</dd>
      {(['head', 'body'] as const).map((where) => (
        <div key={where} className="contents">
          <dt className="text-muted-foreground">{where === 'head' ? 'Head SP' : 'Body SP'}</dt>
          <dd><b>{armor[where].current}/{armor[where].max}</b> {source(where) && <span className="text-xs text-muted-foreground">{source(where)}</span>}</dd>
        </div>
      ))}
      {children}
    </dl>
  );
}

const armorOf = (status: CombatStatus): Armor => ({ head: status.armor.head_sp, body: status.armor.body_sp });

/** The character while no fight is running: what is treated and repaired then. */
const OwnState = ({ status }: { status: CombatStatus }) => (
  <div className="space-y-4 text-sm">
    <Vitals hp={status.hp} armor={armorOf(status)} status={status} />
    {status.critical_injuries.length === 0 && <p className="text-muted-foreground">No Critical Injuries.</p>}
    <Injuries injuries={status.critical_injuries} />
  </div>
);

/** Everything about one combatant, and what the table sets by hand. */
export function CombatantDetails({ campaignId, encounter, id, status, close }: DetailsProps & { encounter: EncounterView; close: (leave?: boolean) => void }) {
  const store = useCombatStore.getState();
  const openWindow = useWindowManagerStore((s) => s.openWindow);
  const [error, setError] = useState('');
  const row = queueRows(encounter).find((r) => r.id === id);
  const combatant = encounter.combatants.find((c) => c.id === id);
  if (!row || !combatant) return null;
  const { name } = row;
  const isPlayer = row.kind === 'player';
  /** `false`: refused, and the store says why. */
  const act = (what: Promise<unknown>, then?: () => void) => {
    setError('');
    what.then((done) => { if (done === false) setError(storeError()); else then?.(); }).catch((err: unknown) => setError(failure(err)));
  };
  const putOut = async () => {
    await store.putOut(campaignId, id);
    void useNetrunningStore.getState().fetchState(campaignId); // the player's own can be the fire of a deck too
  };
  const own = isPlayer ? status : null;
  const inside = vehicleOf(combatant, encounter.combatants); // #590

  return (
    <div className="space-y-4 text-sm">
      <Vitals hp={combatant.hp && row.hp} vehicle={combatant.vehicle !== undefined} armor={own ? armorOf(own) : combatant.armor} status={own}>
        {row.initiative !== null && (
          <>
            <dt className="text-muted-foreground">Initiative</dt>
            <dd>
              {row.initiative}
              {row.applied_modifiers.length > 0 && <span className="text-xs text-muted-foreground"> ({formatModifiers(row.applied_modifiers)})</span>}
              {row.tie_breaks.length > 0 && <span className="text-xs text-muted-foreground"> Tie-break rolls: {row.tie_breaks.join(', ')}</span>}
            </dd>
          </>
        )}
      </Vitals>
      {row.lowered.length > 0 && <p className="text-xs text-muted-foreground">Lowered for an hour: {row.lowered.join(', ')}</p>}

      {!isPlayer && <NpcDamage campaignId={campaignId} id={id} name={name} hp={row.hp} vehicle={combatant.vehicle} />}
      {combatant.vehicle && !row.defeated && <VehicleOnBoard campaignId={campaignId} encounter={encounter} vehicle={combatant} act={act} />}
      {inside && <p>{combatant.outside ? `On top of ${inside.name}.` : `In ${inside.name}${combatant.driving ? ', driving it' : ''}. ${combatant.glass ? `The bulletproof glass (window ${combatant.glass.window}, HP ${combatant.glass.left}/${combatant.glass.max}) takes the hits at them; damage typed here got past it.` : 'No glass of it is cover for them.'}`}</p>}

      {!isPlayer && !row.defense && <NpcFacedown key={`${combatant.stats.COOL ?? ''}/${combatant.reputation ?? ''}`} campaignId={campaignId} combatant={combatant} />}
      {encounter.fears?.filter((f) => f.by === id).map((f) => (
        <p key={f.of} className="text-warning">Lost a Facedown: -2 on Actions against {encounter.combatants.find((c) => c.id === f.of)?.name ?? '?'}, until they have defeated them once.</p>
      ))}

      {row.condition && <p className="text-warning" role="status">{row.condition}</p>}
      <div className="flex flex-wrap gap-2">
        {row.burning && !row.defense && <Button size="sm" variant="outline" onClick={() => act(putOut())} aria-label={`${name} puts out the fire`}>Put out (Action)</Button>}
        {!row.defeated && !row.defense && (combatant.stasis ? [] : ['prone', 'unconscious'] as const).map((k) => (
          <Button
            key={k} size="sm" variant={row[k] ? 'secondary' : 'outline'} aria-pressed={row[k]}
            onClick={() => act(store.setCondition(campaignId, id, { [k]: !row[k] }))}
            aria-label={`${name}: ${row[k] ? `no longer ${k}` : k}`}
          >{k === 'prone' ? 'Prone' : 'Unconscious'}</Button>
        ))}
        {/* #600: what the app does not roll: sleeping gas, an NPC's own sleep arrow; and who has nothing of flesh */}
        {!row.defeated && !row.defense && !combatant.stasis && (combatant.asleep || !combatant.unconscious) && (
          <Button
            size="sm" variant={combatant.asleep ? 'secondary' : 'outline'} aria-pressed={combatant.asleep === true}
            onClick={() => act(store.setCondition(campaignId, id, { asleep: !combatant.asleep }))}
            aria-label={`${name}: ${combatant.asleep ? 'no longer asleep' : 'asleep'}`}
          >Asleep</Button>
        )}
        {!isPlayer && !row.defense && !row.defeated && (
          <Button
            size="sm" variant={combatant.machine ? 'secondary' : 'outline'} aria-pressed={combatant.machine === true} title="Nothing of them is flesh: poison, biotoxin and sleep do nothing"
            onClick={() => act(store.setCondition(campaignId, id, { machine: !combatant.machine }))}
            aria-label={`${name}: ${combatant.machine ? 'no longer a machine' : 'a machine'}`}
          >Machine</Button>
        )}
        {!(isPlayer && row.dead) && <Button // #531: a dead character stays dead
          size="sm" variant={row.defeated ? 'secondary' : 'outline'} aria-pressed={row.defeated}
          onClick={() => act(store.patchCombatant(campaignId, id, { defeated: !row.defeated }))}
          aria-label={row.defeated ? `Mark ${name} not defeated` : `Mark ${name} defeated`}
        >{row.defeated ? (combatant.vehicle ? 'Back in the fight' : 'Revive') : combatant.vehicle ? 'Out of the fight' : 'Defeated'}</Button>}
        {!isPlayer && !combatant.vehicle && !row.defeated && <Button size="sm" variant="outline" onClick={() => { close(true); openWindow('world', { npcName: name }); }}>Open in World</Button>}
        {!isPlayer && <Button size="sm" variant="outline" className="text-danger" onClick={() => act(store.removeNpc(campaignId, id), focusContacts)} aria-label={`Remove ${name}`}>Remove from the fight</Button>}
      </div>

      {combatant.outage && (isPlayer
        ? <EmpPicks campaignId={campaignId} characterId={own?.inventory_character_id ?? null} text={outageText(combatant) || ''} over={() => act(store.setCondition(campaignId, id, { outage: false }))} />
        : <Button size="sm" variant="outline" onClick={() => act(store.setCondition(campaignId, id, { outage: false }))} aria-label={`${name}: the EMP is over`}>EMP is over</Button>)}
      {combatant.stasis && <InStasis campaignId={campaignId} stasis={combatant.stasis} name={name} patientId={id} />}
      {!row.defense && !row.defeated && <Hazards campaignId={campaignId} combatant={combatant} />}
      {!row.defense && !row.defeated && <FallForm campaignId={campaignId} name={name} combatantId={id} npc={!isPlayer} />}
      {!row.defense && !row.defeated && !(combatant.machine && !combatant.drugged?.length) && <DoseForm campaignId={campaignId} name={name} combatantId={id} drugged={combatant.drugged} />}
      {!row.defense && !row.defeated && <StreetDrugs campaignId={campaignId} name={name} combatantId={id} drugs={combatant.street_drugs} given={isPlayer} />}

      {row.shield && !row.shield.kind && (
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span>
            {row.shield.name} HP {row.shield.current}/{row.shield.max}
            {row.shield.current === 0 ? ' destroyed' : row.shield.in_hand ? ' in hand: in cover' : ' not in hand'}
          </span>
          {!isPlayer && !row.defeated && (
            <Button size="sm" variant="outline" onClick={() => act(store.setNpcShield(campaignId, id, !row.shield?.in_hand))} aria-label={`${name} ${row.shield.in_hand ? 'drops the shield' : 'takes the shield'}`}>
              {row.shield.in_hand ? 'Drop (Action)' : 'Take in hand (Action)'}
            </Button>
          )}
        </div>
      )}
      {row.mustTakeCover && (
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="text-warning" role="status">{COVER_TEXT}.</span>
          <Button size="sm" variant="outline" onClick={() => act(store.setCover(campaignId, id, false))} aria-label={`${name} is in cover`}>In cover</Button>
        </div>
      )}
      {!row.mustTakeCover && !row.defeated && !row.defense && ( // #523: the GM settles it for somebody without a known WILL
        <Button size="sm" variant="outline" onClick={() => act(store.setCover(campaignId, id, true))} aria-label={`${name} has to take cover`}>Has to take cover</Button>
      )}
      {error && <p className="text-danger" role="alert">{error}</p>}

      <Injuries injuries={own ? own.critical_injuries : combatant.critical_injuries} />
    </div>
  );
}

/** A button that opens the details of one combatant. */
export function DetailsButton({ campaignId, encounter, id, status, title, ...button }: DetailsProps & ComponentProps<typeof Button>) {
  const [open, setOpen] = useState(false);
  const leaving = useRef(false);
  const name = encounter?.combatants.find((c) => c.id === id)?.name ?? title ?? '?';
  return (
    <Dialog open={open} onOpenChange={(on) => { leaving.current = false; setOpen(on); }}>
      <DialogTrigger asChild><Button size="sm" variant="ghost" {...button} /></DialogTrigger>
      <DialogContent
        className="max-h-[90vh] overflow-y-auto" aria-describedby={undefined}
        onCloseAutoFocus={(e) => { if (leaving.current) e.preventDefault(); }} // the window that was opened keeps the focus
      >
        <DialogHeader><DialogTitle className="break-words">{name}</DialogTitle></DialogHeader>
        {encounter ? (
          <CombatantDetails campaignId={campaignId} encounter={encounter} id={id} status={status} close={(leave) => { leaving.current = leave === true; setOpen(false); }} />
        ) : status && <OwnState status={status} />}
      </DialogContent>
    </Dialog>
  );
}
