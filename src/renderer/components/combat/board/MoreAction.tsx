import { useEffect, useState, type ReactNode } from 'react';
import { loadChoice, rememberLoaded, reloadLabel } from '@/components/combat/MagazineLine';
import { speedwareText } from '@/components/combat/SpeedwareLine';
import { DefensePanel } from '@/components/netrunning/DefensePanel';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Input } from '@/components/ui/input';
import { apiClient } from '@/lib/api';
import { boardable, coatable, drivable, fallenItems, jammedWeapons, reloadable, sleepers, type MoreKey } from '@/lib/moreActions';
import type { Odds } from '@/lib/attackOdds';
import type { OwnSheet } from '@/lib/specialMoves';
import { stabilizeDvFor, stabilizeText, woundLabel } from '@/pages/combatHelpers';
import { useCombatStore, type CombatActionResult } from '@/state/combatStore';
import { refreshInventoryOf, useInventoryStore } from '@/state/inventoryStore';
import { useNetrunningStore } from '@/state/netrunningStore';
import { skillLookupFromList, skillLookupFromMap } from '@shared/combat/combatants';
import { CLOSE_ERRORS } from '@shared/combat/closeCombat';
import { vehicleOf } from '@shared/combat/vehicleTarget';
import { STABILIZE_SKILLS, type StabilizeSkill } from '@shared/combat/rules';
import { TWO_HANDED_WARNING } from '@shared/data/shields';
import type { ClearJamResult, CombatStatus, CombatantView, EncounterView, InventoryWeaponStatus, NpcWeaponKind, StabilizeResult } from '@shared/types/combat';
import { ActionBar, ChanceLine, GoButton } from './ActionFrame';
import { AmbushAction } from './AmbushAction';
import { FacedownAction } from './FacedownAction';
import { Chips, type ActionCard } from './Chips';
import type { RollExtras } from './GrabAction';
import { GrappleAction } from './GrappleAction';
import { RamAction } from './RamAction';
import { NosAction, SpikeAction } from './DrivingUpgrades';
import { SpecialMoveAction } from './SpecialMoveAction';
import { StreetDrugAction } from './StreetDrugAction';
import { StasisAction } from './StasisAction';
import { TraumaTeamAction } from './TraumaTeamAction';
import { AwarenessAction } from './AwarenessAction';

/** What every action besides an attack gets from "Your Action" (#786). */
export interface MoreProps {
  campaignId: string;
  encounter: EncounterView;
  status: CombatStatus | null;
  sheet: OwnSheet;
  actor: CombatantView;
  target?: CombatantView;
  /** The character's weapons in hand, and the one chosen among the cards. */
  weapons: readonly InventoryWeaponStatus[];
  weaponId: string;
  card?: ActionCard;
  /** Why the actor can do nothing at all, whoever plays them (`out`) or because the GM plays them (`gm`); '' when they can. */
  out: string;
  gm: string;
  /** The Action of this Round is used; '' when it is not. */
  used: string;
  extras: RollExtras;
  luck: ReactNode;
  /** #611: the chance of a Melee Attack of the character's at the target, without a weapon's own terms. */
  meleeOdds: (interpose: boolean) => Odds | null;
  busy: boolean;
  /** Sends it, shows the result and reads the fight again; `spend`: the Luck in it. */
  run: (work: () => Promise<{ text: string; result?: CombatActionResult }>, spend?: number) => Promise<void>;
}

/** The first reason that is one. */
export const firstOf = (...reasons: (string | false | null | undefined)[]): string => reasons.find((r): r is string => typeof r === 'string' && r !== '') ?? '';
export const cut = (name: string): string => name.slice(0, 100);
const Hint = ({ children }: { children: ReactNode }) => <p className="text-xs text-muted-foreground">{children}</p>;
const sentence = (text: string | undefined) => (text ? `${text}.` : '');

/** The choices of the card that is picked, in the place of the attack's. */
export function MoreAction({ which, ...props }: MoreProps & { which: MoreKey }) {
  switch (which) {
    case 'shield': return <ShieldAction {...props} />;
    case 'reload': return <ReloadAction {...props} />;
    case 'stasis': return <StasisAction key={props.actor.id} {...props} />;
    case 'trauma': return <TraumaTeamAction {...props} />;
    case 'first_aid': return <FirstAidAction key={props.actor.id} {...props} />;
    case 'grapple': return <GrappleAction {...props} />;
    case 'moves': return <SpecialMoveAction {...props} />;
    case 'pick_up': return <PickUpAction {...props} />;
    case 'jam': return <ClearJamAction {...props} />;
    case 'ambush': return <AmbushAction {...props} />;
    case 'facedown': return <FacedownAction {...props} />;
    case 'awareness': return <AwarenessAction {...props} />;
    case 'speedware': return <SpeedwareAction {...props} />;
    case 'get_up': return <GetUpAction {...props} />;
    case 'vehicle': return <VehicleAction key={props.actor.id} {...props} />;
    case 'ram': return <RamAction key={props.actor.id} {...props} />;
    case 'nos': return <NosAction {...props} />;
    case 'spikes': return <SpikeAction key={props.actor.id} {...props} />;
    case 'board': return <BoardAction key={props.actor.id} {...props} />;
    case 'run': return <RunAction {...props} />;
    case 'wake': return <WakeAction {...props} />;
    case 'coat': return <CoatAction {...props} />;
    case 'drug': return <StreetDrugAction {...props} />;
    case 'fire': return <PutOutAction {...props} />;
    case 'defense': return <DefensePanel campaignId={props.campaignId} fetches={false} />;
    default: return null; // Suppressive Fire and a shell are ways to fire the weapon
  }
}

export const Bar = ({ label, why, busy, onClick }: { label: string; why: string; busy: boolean; onClick: () => void }) => (
  <ActionBar><GoButton label={label} why={why} busy={busy} onClick={onClick} /></ActionBar>
);

/** A shield in hand or out of it (#525); a Popup Shield comes out of its option without an Action. */
function ShieldAction({ campaignId, encounter, status, actor, out, gm, used, busy, run }: MoreProps) {
  const setEquipped = useInventoryStore((s) => s.setEquipped);
  const setNpcShield = useCombatStore((s) => s.setNpcShield);
  const [chosen, setChosen] = useState('');
  const takenBy = (id: string | undefined) => encounter.combatants.find((c) => c.id === id && !c.defeated && !c.unconscious)?.name;
  const characterId = actor.kind === 'player' ? status?.inventory_character_id : null;
  const all = actor.kind === 'player'
    ? (status?.shields ?? []).map((s) => ({
        key: s.inventory_id, name: s.name, current: s.current, max: s.max, up: s.equipped, thief: takenBy(s.taken_by), free: s.held_in !== undefined && !s.dropped && s.current > 0,
        where: s.held_in && !s.equipped && !s.dropped ? `in the ${s.held_in}` : s.dropped ? 'on the ground' : '', broken: !s.equipped && s.usable === false,
        label: s.held_in && !s.dropped ? (s.equipped ? (s.current === 0 ? 'Fold away (Action)' : 'Fold away') : 'Bring out') : s.equipped ? 'Drop (Action)' : s.dropped ? 'Pick up (Action)' : 'Take in hand (Action)',
      }))
    : actor.shield && !actor.shield.kind ? [{
        key: 'own', name: actor.shield.name, current: actor.shield.current, max: actor.shield.max, up: actor.shield.in_hand, thief: takenBy(actor.shield.taken_by), free: false,
        where: '', broken: false, label: actor.shield.in_hand ? 'Drop (Action)' : 'Take in hand (Action)',
      }] : [];
  const shield = all.find((s) => s.key === chosen) ?? all.find((s) => s.up) ?? all[0];
  if (!shield) return null;
  const why = firstOf(out, gm, shield.thief && `${shield.thief} took it: it takes a Grab to get it back.`, shield.broken && 'It cannot come out now.', !shield.free && used);
  const go = () => run(async () => {
    const warnings = characterId ? await setEquipped(characterId, shield.key, !shield.up) : [];
    if (actor.kind === 'npc') await setNpcShield(campaignId, actor.id, !shield.up);
    return { text: `${cut(actor.name)}: ${shield.label.replace(' (Action)', '')}, ${shield.name}${warnings.includes('two_handed_weapon') ? `. ${TWO_HANDED_WARNING}` : ''}` };
  });
  return (
    <>
      <Bar label={shield.label} why={why} busy={busy} onClick={() => void go()} />
      <Chips
        id="more-shield-label" label="Shield" columns="grid-cols-3" value={shield.key} onChange={setChosen}
        chips={all.map((s) => ({ value: s.key, label: s.name, sub: [`HP ${s.current}/${s.max}`, s.current === 0 ? 'destroyed' : s.up ? 'in hand' : s.where].filter(Boolean).join(', ') }))}
      />
      <Hint>In hand it can take all of a hit in place of its owner. It needs a free hand.</Hint>
    </>
  );
}

/** Not the id of any ammunition. */
const UNLOAD = ' ';

/** The Reload Action (#522), and a round for an empty built-in gun (#553). */
function ReloadAction({ status, actor, weapons, weaponId, card, out, gm, used, busy, run }: MoreProps) {
  const reloadWeapon = useInventoryStore((s) => s.reloadWeapon);
  const [chosen, setChosen] = useState('');
  const [picked, setPicked] = useState({ of: '', name: '' });
  useEffect(() => { weapons.forEach((w) => rememberLoaded(w.inventory_id, w.loaded)); }, [weapons]);
  const guns = reloadable(weapons);
  const needs = (w: InventoryWeaponStatus) => !w.rounds || w.rounds.count < (w.rounds.size ?? 0);
  const gun = guns.find((w) => w.inventory_id === chosen) ?? guns.find((w) => w.inventory_id === weaponId && needs(w)) ?? guns.find(needs) ?? guns[0];
  const characterId = status?.inventory_character_id;
  if (!gun || !characterId) return null;
  const loads = gun.loads ?? [];
  const name = picked.of === gun.inventory_id ? picked.name : '';
  const unload = !gun.battery && name === UNLOAD && (gun.rounds?.count ?? 0) > 0;
  const { choice, wanted } = gun.rounds ? loadChoice(gun, name) : { choice: loads.find((l) => l.name === name) ?? loads[0], wanted: undefined };
  const full = !unload && choice !== undefined && gun.rounds !== undefined && gun.rounds.count >= (gun.rounds.size ?? 0) && choice.name === gun.loaded;
  const why = firstOf(out, gm, unload ? '' : loads.length === 0 ? sentence(card?.problem) || (gun.battery ? 'You own no fuller spare pack.' : 'You own no ammunition for it.') : !choice ? (wanted ? `No more ${wanted}: choose the ammunition.` : 'Choose the ammunition.') : full && 'It is fully loaded.', used);
  const go = () => run(async () => {
    let begun: { done: number; of: number } | undefined; // #602
    if (gun.rounds) begun = (await reloadWeapon(characterId, gun.inventory_id, unload ? null : choice!.item_id))?.reload;
    else {
      await apiClient.post(`/api/inventory/${encodeURIComponent(characterId)}/cyberware/${encodeURIComponent(gun.inventory_id)}/hold`, { item_id: choice!.item_id });
      await refreshInventoryOf(characterId);
    }
    setPicked({ of: '', name: '' });
    return { text: `${cut(actor.name)} ${unload ? `unloads ${gun.name}` : begun ? `reloads ${gun.name}: Action ${begun.done} of ${begun.of}` : `reloads ${gun.name} with ${choice!.name}`}` };
  });
  return (
    <>
      <Bar label={unload || !gun.reload ? `${unload ? 'Unload' : 'Reload'} ${gun.name} (Action)` : `${gun.name}: ${reloadLabel(gun.reload, choice?.name)}`} why={why} busy={busy} onClick={() => void go()} />
      <div className="grid items-start gap-3 @3xl:grid-cols-2">
        <Chips
          id="more-gun-label" label="Weapon" columns="grid-cols-2" value={gun.inventory_id} onChange={setChosen}
          chips={guns.map((w) => ({ value: w.inventory_id, label: w.name, sub: w.rounds ? `${w.rounds.count}/${w.rounds.size} ${w.battery ? 'shots' : 'rounds'}${w.loaded ? `, ${w.loaded}` : ''}` : 'Empty' }))}
        />
        {(loads.length > 0 || (!gun.battery && (gun.rounds?.count ?? 0) > 0)) && (
          <Chips
            id="more-ammo-label" label={gun.battery ? 'Spare pack' : 'Ammunition'} columns="grid-cols-2" value={unload ? UNLOAD : choice?.name ?? ''} onChange={(n) => setPicked({ of: gun.inventory_id, name: n })}
            chips={[...loads.map((l) => ({ value: l.name, label: l.name, sub: l.rounds === undefined ? 'one round' : gun.battery ? `${l.rounds} shots` : `${l.rounds} owned` })), ...(!gun.battery && (gun.rounds?.count ?? 0) > 0 ? [{ value: UNLOAD, label: 'Nothing', sub: 'take the rounds out' }] : [])]}
          />
        )}
      </div>
    </>
  );
}

/** Stabilization of the character (Core PDF p.223-224) by whoever acts: TECH + First Aid or Paramedic. */
function FirstAidAction({ campaignId, status, sheet, actor, card, out, used, busy, run }: MoreProps) {
  const own = actor.kind === 'player';
  const levelOf = own ? skillLookupFromList(sheet.character?.skills) : skillLookupFromMap(actor.skills);
  const [chosen, setChosen] = useState<StabilizeSkill | ''>('');
  const skill = chosen || ((levelOf('Paramedic') ?? 0) > (levelOf('First Aid') ?? 0) ? 'Paramedic' : 'First Aid');
  const [typed, setTyped] = useState<{ tech?: string; level?: string }>({});
  // #531: what is stored counts on the server; only what nobody entered is asked for
  const known = own || levelOf(skill) !== undefined;
  const level = known ? String(levelOf(skill) ?? 0) : typed.level ?? '0';
  const askTech = !own && actor.stats.TECH === undefined;
  const tech = typed.tech ?? '';
  const dv = status ? stabilizeDvFor(status.hp.current, status.hp.max) : null;
  const inRange = (text: string, min: number, max: number) => /^\d{1,2}$/.test(text.trim()) && Number(text) >= min && Number(text) <= max;
  const why = firstOf(out, dv === null && (sentence(card?.problem) || 'Nobody to stabilize.'), !inRange(level, 0, 10) && `The level of ${skill} is 0 to 10.`, askTech && !inRange(tech, 1, 20) && 'Their TECH is not known: type it, 1 to 20.', used);
  const go = () => run(async () => {
    const result = await apiClient.post<StabilizeResult>('/api/game/stabilize', {
      campaign_id: campaignId, combatant_id: actor.id, skill, ...(known ? {} : { skill_level: Number(level) }), ...(askTech ? { actor_tech: Number(tech) } : {}),
    });
    return { text: `${cut(actor.name)}: ${stabilizeText(skill, result)}`, result };
  });
  const field = (id: string, label: string, value: string, change: (text: string) => void) => (
    <div className="space-y-1">
      <label className="text-xs text-muted-foreground" htmlFor={id}>{label}</label>
      <Input id={id} inputMode="numeric" maxLength={2} value={value} onChange={(e) => change(e.target.value)} />
    </div>
  );
  return (
    <>
      <ActionBar>
        <ChanceLine odds={null} other={{ need: dv === null ? 'Not wounded' : `Has to beat DV ${dv}`, numbers: `TECH + ${skill} ${level} + 1d10` }} />
        <GoButton label="Stabilize (Action)" why={why} busy={busy} onClick={() => void go()} />
      </ActionBar>
      <div className="grid items-end gap-3 @3xl:grid-cols-2">
        <Chips id="more-aid-label" label="Skill" columns="grid-cols-2" value={skill} onChange={(s) => { setChosen(s); setTyped({ ...typed, level: undefined }); }} chips={STABILIZE_SKILLS.map((s) => ({ value: s, label: s, sub: `level ${levelOf(s) ?? 0}` }))} />
        <div className="grid grid-cols-2 gap-3">
          {!known && field('more-aid-level', 'Skill level', level, (text) => setTyped({ ...typed, level: text }))}
          {askTech && field('more-aid-tech', 'TECH', tech, (text) => setTyped({ ...typed, tech: text }))}
        </div>
      </div>
      <Hint>{own ? 'You can stabilize yourself.' : `${actor.name} stabilizes your character.`} {status && dv !== null ? `${woundLabel(status.hp.current, status.hp.max)}: DV ${dv}.` : ''} Wounds and other penalties come on top.</Hint>
    </>
  );
}

/** Off the ground again, an Action (#521). */
function PickUpAction({ campaignId, encounter, status, actor, card, out, gm, used, busy, run }: MoreProps) {
  const setEquipped = useInventoryStore((s) => s.setEquipped);
  const pickUpNpcWeapon = useCombatStore((s) => s.pickUpNpcWeapon);
  const [chosen, setChosen] = useState('');
  const items = fallenItems(actor, { encounter, status });
  const item = items.find((i) => i.key === chosen) ?? items.find((i) => !i.takenBy) ?? items[0];
  const why = firstOf(out, gm, item ? item.takenBy && `${item.takenBy} took it: it takes a Grab to get it back.` : sentence(card?.problem), used);
  const go = () => run(async () => {
    const characterId = status?.inventory_character_id;
    const warnings = actor.kind === 'player' && characterId ? await setEquipped(characterId, item.key, true) : [];
    if (actor.kind === 'npc') await pickUpNpcWeapon(campaignId, actor.id, item.key as NpcWeaponKind);
    return { text: `${cut(actor.name)} picks up: ${item.name}${warnings.includes('two_handed_weapon') ? `. ${TWO_HANDED_WARNING}` : ''}` };
  });
  return (
    <>
      <Bar label={`Pick up ${item?.name ?? ''} (Action)`} why={why} busy={busy} onClick={() => void go()} />
      {items.length > 0 && <Chips id="more-item-label" label="Item" columns="grid-cols-3" value={item.key} onChange={setChosen} chips={items.map((i) => ({ value: i.key, label: i.name, sub: i.takenBy ? `taken by ${i.takenBy}` : 'on the ground' }))} />}
      <Hint>It is in hand again afterwards.</Hint>
    </>
  );
}

/** An Action without a check (#470, Core PDF p.343). */
function ClearJamAction({ campaignId, actor, weapons, card, out, gm, used, busy, run }: MoreProps) {
  const clearNpcJam = useCombatStore((s) => s.clearNpcJam);
  const [chosen, setChosen] = useState('');
  const jammed = jammedWeapons(actor, weapons);
  const weapon = jammed.find((w) => w.key === chosen) ?? jammed[0];
  const go = () => run(async () => {
    if (actor.kind === 'npc') await clearNpcJam(campaignId, actor.id, weapon.key as NpcWeaponKind);
    else await apiClient.post<ClearJamResult>('/api/game/clear-jam', { campaign_id: campaignId, inventory_id: weapon.key });
    return { text: `${cut(actor.name)} clears the jam: ${weapon.name}` };
  });
  return (
    <>
      <Bar label="Clear jam (Action)" why={firstOf(out, gm, !weapon && sentence(card?.problem), used)} busy={busy} onClick={() => void go()} />
      {jammed.length > 0 && <Chips id="more-jam-label" label="Weapon" columns="grid-cols-3" value={weapon.key} onChange={setChosen} chips={jammed.map((w) => ({ value: w.key, label: w.name, sub: 'jammed' }))} />}
      <Hint>No check is needed.</Hint>
    </>
  );
}

function GetUpAction({ campaignId, actor, card, out, gm, used, busy, run }: MoreProps) {
  const go = () => run(async () => {
    await apiClient.post(`/api/game/encounter/${encodeURIComponent(campaignId)}/combatants/${encodeURIComponent(actor.id)}/get-up`);
    return { text: `${cut(actor.name)} gets up` };
  });
  return (
    <>
      <Bar label="Get up (Action)" why={firstOf(out, gm, sentence(card?.problem), used)} busy={busy} onClick={() => void go()} />
      <Hint>No roll is needed.</Hint>
    </>
  );
}

const actPath = (campaignId: string, id: string, act: string) => `/api/game/encounter/${encodeURIComponent(campaignId)}/combatants/${encodeURIComponent(id)}/${act}`;

/** #589 (Core PDF p.129, p.193): starting a vehicle of the character's, or stopping it. */
function VehicleAction({ campaignId, encounter, status, actor, out, gm, used, busy, run }: MoreProps) {
  const [chosen, setChosen] = useState('');
  const [plugs, setPlugs] = useState(false);
  const all = drivable(encounter, status, actor);
  const driving = actor.driving;
  if (driving) {
    const stop = () => run(async () => {
      await apiClient.post(actPath(campaignId, actor.id, 'stop-vehicle'));
      return { text: `${cut(actor.name)} stops ${driving.name}` };
    });
    return (
      <>
        <Bar label={`Stop ${driving.name} (Action)`} why={firstOf(out, gm, used)} busy={busy} onClick={() => void stop()} />
        <Hint>{`MOVE ${driving.move}, whatever lowers their own. ${driving.plugs ? 'They drive with Interface Plugs.' : 'One hand is on the wheel and does nothing else.'} Their place in the queue stays.`}</Hint>
      </>
    );
  }
  const vehicle = all.find((v) => v.key === chosen) ?? all.find((v) => !v.problem) ?? all[0];
  if (!vehicle) return null;
  const start = () => run(async () => {
    await apiClient.post(actPath(campaignId, actor.id, 'start-vehicle'), { ...vehicle.send, ...(plugs ? { plugs } : {}) });
    return { text: `${cut(actor.name)} starts ${vehicle.name}${vehicle.move === null ? '' : `: MOVE ${vehicle.move}`}` };
  });
  return (
    <>
      <Bar label={`Start ${vehicle.name} (Action)`} why={firstOf(out, gm, sentence(vehicle.problem), used)} busy={busy} onClick={() => void start()} />
      <Chips id="more-vehicle-label" label="Vehicle" columns="grid-cols-3" value={vehicle.key} onChange={setChosen} chips={all.map((v) => ({ value: v.key, label: v.name, sub: v.problem ?? `MOVE ${v.move}` }))} />
      <label className="flex items-center gap-2 text-sm">
        <Checkbox checked={plugs} onCheckedChange={(v) => setPlugs(v === true)} />
        With Interface Plugs (no hand on the wheel)
      </label>
      <Hint>{`They have to sit in it already, with its key: getting in is an Action of its own. ${encounter.round === null ? '' : 'From the next Round on they are on top of the queue. '}Nobody Runs while they drive.`}</Hint>
    </>
  );
}

/** #590 (Core PDF p.192): getting into a vehicle of the fight is an Action; getting out is part of moving. */
function BoardAction({ campaignId, encounter, actor, card, out, gm, used, busy, run }: MoreProps) {
  const setCondition = useCombatStore((s) => s.setCondition);
  const [chosen, setChosen] = useState('');
  const inside = vehicleOf(actor, encounter.combatants);
  const leave = () => run(async () => {
    await setCondition(campaignId, actor.id, { aboard: null });
    return { text: `${cut(actor.name)} gets ${actor.outside ? 'off' : 'out of'} ${cut(inside!.name)}` };
  });
  if (inside && !actor.outside) {
    return (
      <>
        <Bar label={`Get out of ${inside.name}`} why={firstOf(out, gm, sentence(card?.problem))} busy={busy} onClick={() => void leave()} />
        <Hint>No Action: it is part of their movement. {`${actor.glass ? 'The bulletproof glass takes the hits at them.' : 'Ordinary glass is no cover, so inside they are hit like on foot.'}${actor.steered_by ? ` ${actor.steered_by.name} dodges for everybody on it.` : ''}`}</Hint>
      </>
    );
  }
  const all = boardable(encounter, actor);
  const vehicle = all.find((v) => v.id === chosen) ?? all.find((v) => v.id === inside?.id) ?? all.find((v) => !v.problem) ?? all[0];
  if (!vehicle) return null;
  const enter = () => run(async () => {
    await apiClient.post(actPath(campaignId, actor.id, 'board'), { vehicle_id: vehicle.id });
    return { text: `${cut(actor.name)} gets into ${cut(vehicle.name)}` };
  });
  return (
    <>
      <Bar label={`Get into ${vehicle.name} (Action)`} why={firstOf(out, gm, sentence(vehicle.problem), used)} busy={busy} onClick={() => void enter()} />
      <Chips id="more-board-label" label="Vehicle" columns="grid-cols-3" value={vehicle.id} onChange={setChosen} chips={all.map((v) => ({ value: v.id, label: v.name, sub: v.problem }))} />
      {inside && <div><Button size="sm" variant="outline" disabled={busy || out !== ''} onClick={() => void leave()}>Get off {inside.name} (no Action)</Button></div>}
      <Hint>{`Starting it is an Action of its own. ${encounter.combatants.find((c) => c.id === vehicle.id)?.vehicle?.glass ? 'Its bulletproof glass takes the hits at whoever is inside.' : 'Ordinary glass is no cover: inside they are hit like on foot.'}`}</Hint>
    </>
  );
}

/** #589 (Core PDF p.128): the app counts no Move Actions, so this only takes the Action. */
function RunAction({ campaignId, actor, card, out, gm, used, busy, run }: MoreProps) {
  const go = () => run(async () => {
    await apiClient.post(actPath(campaignId, actor.id, 'run'));
    return { text: `${cut(actor.name)} Runs: one more Move Action` };
  });
  return (
    <>
      <Bar label="Run (Action)" why={firstOf(out, gm, sentence(card?.problem), used)} busy={busy} onClick={() => void go()} />
      <Hint>One more Move Action this Turn. No roll is needed.</Hint>
    </>
  );
}

/** #600 (Core PDF p.347): an Action that touches somebody asleep wakes them. */
function WakeAction({ campaignId, encounter, actor, target, out, gm, used, busy, run }: MoreProps) {
  const wake = useCombatStore((s) => s.wake);
  const [chosen, setChosen] = useState('');
  const [far, setFar] = useState('');
  const asleep = sleepers(encounter, actor);
  const who = asleep.find((c) => c.id === chosen) ?? asleep.find((c) => c.id === target?.id) ?? asleep[0];
  if (!who) return null;
  const pair = `${actor.id}/${who.id}`; // said again for every pair
  const go = () => run(async () => {
    await wake(campaignId, actor.id, who.id);
    return { text: `${cut(actor.name)} wakes ${cut(who.name)}` };
  });
  return (
    <>
      <Bar label={`Wake ${who.name} (Action)`} why={firstOf(out, gm, far === pair && `${CLOSE_ERRORS.OUT_OF_REACH}.`, used)} busy={busy} onClick={() => void go()} />
      <Chips id="more-wake-label" label="Who" columns="grid-cols-3" value={who.id} onChange={setChosen} chips={asleep.map((c) => ({ value: c.id, label: c.name, sub: 'asleep' }))} />
      <label className="flex items-center gap-2 text-sm">
        <Checkbox checked={far !== pair} onCheckedChange={(v) => setFar(v === true ? '' : pair)} />
        They are within reach (2 m/yds)
      </label>
      <Hint>No roll is needed. They are still Prone.</Hint>
    </>
  );
}

/** #600 (Core PDF p.356): a vial goes on a Light Melee Weapon. */
function CoatAction({ status, actor, weapons, weaponId, card, out, gm, used, busy, run }: MoreProps) {
  const coatWeapon = useInventoryStore((s) => s.coatWeapon);
  const [picked, setPicked] = useState({ weapon: '', vial: '' });
  const characterId = status?.inventory_character_id;
  const blades = coatable(weapons);
  const vials = status?.vials ?? [];
  const blade = blades.find((w) => w.inventory_id === picked.weapon) ?? blades.find((w) => w.inventory_id === weaponId) ?? blades[0];
  const vial = vials.find((v) => v.item_id === picked.vial) ?? (vials.length === 1 ? vials[0] : undefined);
  const go = () => run(async () => {
    await coatWeapon(characterId!, blade.inventory_id, vial!.item_id);
    return { text: `${cut(actor.name)} coats ${blade.name} with a ${vial!.name}` };
  });
  return (
    <>
      <Bar label={`Coat ${blade?.name ?? ''} (Action)`} why={firstOf(out, gm, !characterId && 'No character.', !blade && sentence(card?.problem), !vial && 'Choose the vial.', used)} busy={busy} onClick={() => void go()} />
      <div className="grid items-start gap-3 @3xl:grid-cols-2">
        {blade && <Chips id="more-blade-label" label="Weapon" columns="grid-cols-2" value={blade.inventory_id} onChange={(weapon) => setPicked({ ...picked, weapon })} chips={blades.map((w) => ({ value: w.inventory_id, label: w.name }))} />}
        <Chips id="more-vial-label" label="Vial" columns="grid-cols-2" value={vial?.item_id ?? ''} onChange={(v) => setPicked({ ...picked, vial: v })} chips={vials.map((v) => ({ value: v.item_id, label: v.name, sub: `${v.quantity} owned` }))} />
      </div>
      <Hint>It uses up the vial. For 30 minutes a hit deals the poison in place of weapon damage.</Hint>
    </>
  );
}

/** Whatever burns on them, a cyberdeck too; also while the GM plays the character. */
function PutOutAction({ campaignId, actor, card, out, used, busy, run }: MoreProps) {
  const putOut = useCombatStore((s) => s.putOut);
  const go = () => run(async () => {
    await putOut(campaignId, actor.id);
    await useNetrunningStore.getState().fetchState(campaignId); // the deck of an ended run may have burned
    return { text: `${cut(actor.name)} puts out the fire` };
  });
  return (
    <>
      <Bar label="Put out the fire (Action)" why={firstOf(out, sentence(card?.problem), used)} busy={busy} onClick={() => void go()} />
      <Hint>It hurts at the end of each of their Turns until it is out.</Hint>
    </>
  );
}

function SpeedwareAction({ campaignId, status, actor, card, out, gm, used, busy, run }: MoreProps) {
  const speedware = status?.speedware;
  if (!speedware) return null;
  const go = () => run(async () => {
    await apiClient.post('/api/game/speedware', { campaign_id: campaignId });
    return { text: `${cut(actor.name)} activates ${speedware.name}` };
  });
  return (
    <>
      <Bar label={`Activate ${speedware.name} (Action)`} why={firstOf(out, gm, sentence(card?.problem), used)} busy={busy} onClick={() => void go()} />
      <Hint>{speedwareText(speedware)}.{actor.initiative !== null ? ' It counts for Initiative rolls only, and yours is already rolled.' : ''}</Hint>
    </>
  );
}
