/** #786: everything somebody can do besides an attack or a Grab, as cards. Pure; the server decides. */
import type { ActionCard } from '@/components/combat/board/Chips';
import { grappleActs } from '@/lib/grapple';
import { callProblem, isHurt } from '@shared/combat/traumaCall';
import { DRIVING_ERRORS, drivingText } from '@shared/combat/driving';
import { trailProblem } from '@shared/combat/spikeStrip';
import { boardProblem, isBoosted, isWreck, vehicleKey, vehicleOf, VEHICLE_TARGET_ERRORS } from '@shared/combat/vehicleTarget';
import { startProblem } from '@shared/data/vehicleState';
import { speedwareReady } from '@shared/data/speedware';
import type { AwarenessView } from '@shared/rules/combatAwareness';
import { readLiving } from '@shared/rules/living';
import { TIER_TEXT, type TraumaTier } from '@shared/rules/traumaTeam';
import type { CombatStatus, CombatantView, EncounterView, InventoryWeaponStatus, NpcWeaponKind } from '@shared/types/combat';

export type MoreKey = 'shield' | 'reload' | 'suppressive' | 'shell' | 'first_aid' | 'grapple' | 'moves' | 'get_up' | 'pick_up' | 'jam' | 'fire' | 'speedware' | 'ambush' | 'facedown' | 'defense' | 'stasis' | 'trauma' | 'wake' | 'coat' | 'drug' | 'vehicle' | 'ram' | 'nos' | 'spikes' | 'board' | 'run' | 'awareness';

export const CARE_TARGET = 'Choose who it is for as the target.';

export interface MoreFacts {
  /** #540: the actor is a Medtech, who alone operates stasis gear. */
  medtech?: boolean;
  /** #505: the Combat Awareness of the player's character, if a Solo. */
  awareness?: AwarenessView | null;
  /** #542: the Trauma Team coverage of the player's character. */
  coverage?: TraumaTier;
  encounter: EncounterView;
  status: CombatStatus | null;
  /** The character's weapons in hand; empty for anybody else. */
  weapons: readonly InventoryWeaponStatus[];
  /** The Special Moves the actor knows. */
  moves: number;
  /** A weapon in hand that can fire so, and why it cannot now; absent: none can. */
  fire: Partial<Record<'suppressive' | 'shell', { name: string; problem?: string }>>;
  /** Defenses of NET Architectures in play; `due`: one waits for its attack or still hurts somebody. */
  defenses: { count: number; due: boolean };
}

/** The coverage of this month, from the sheet. */
export const traumaTier = (character: object | null | undefined): TraumaTier | undefined => readLiving((character as { living?: unknown } | null | undefined)?.living)?.trauma_team?.tier;

/** Something on the ground, or in the hands of whoever took it. */
export interface Fallen { key: string; name: string; takenBy?: string }

const NPC_WEAPONS: readonly NpcWeaponKind[] = ['ranged', 'melee'];
const npcWeaponName = (kind: NpcWeaponKind) => `${kind === 'ranged' ? 'Ranged' : 'Melee'} weapon`;

/** What the actor lost hold of. `takenBy`: the name of whoever holds it now; it takes a Grab to get it back. */
export function fallenItems(actor: CombatantView, { encounter, status }: Pick<MoreFacts, 'encounter' | 'status'>): Fallen[] {
  const holder = (id: string | undefined) => encounter.combatants.find((c) => c.id === id && !c.defeated && !c.unconscious)?.name;
  const rows = actor.kind === 'player'
    ? (status?.inventory_character_id ? [...(status.weapons ?? []), ...(status.shields ?? [])] : []).filter((i) => i.dropped).map((i) => ({ key: i.inventory_id, name: i.name, taken_by: i.taken_by }))
    : NPC_WEAPONS.filter((k) => actor.weapons?.[k].dropped).map((k) => ({ key: k, name: npcWeaponName(k), taken_by: actor.weapons![k].taken_by }));
  return rows.map(({ key, name, taken_by }) => ({ key, name, takenBy: holder(taken_by) }));
}

/** The weapons in hand that are jammed. */
export const jammedWeapons = (actor: CombatantView, weapons: readonly InventoryWeaponStatus[]): { key: string; name: string }[] => (actor.kind === 'player'
  ? weapons.filter((w) => w.jammed).map((w) => ({ key: w.inventory_id, name: w.name }))
  : NPC_WEAPONS.filter((k) => actor.weapons?.[k].jammed && !actor.weapons[k].dropped).map((k) => ({ key: k, name: npcWeaponName(k) })));

/** The weapons that take a Reload: with a magazine, or a built-in gun that is empty; none that lies on the ground. */
export const reloadable = (weapons: readonly InventoryWeaponStatus[]): InventoryWeaponStatus[] =>
  weapons.filter((w) => !w.dropped && (w.rounds ? w.rounds.size !== null : w.empty === true));
/** #600: the Light Melee Weapons in hand that a vial can go on. */
export const coatable = (weapons: readonly InventoryWeaponStatus[]): InventoryWeaponStatus[] => weapons.filter((w) => w.coatable && !w.dropped);
/** #600: whom somebody else can wake. */
export const sleepers = (encounter: EncounterView, actor: CombatantView): CombatantView[] => encounter.combatants.filter((c) => c.asleep && !c.defeated && c.id !== actor.id);
const canTake = (w: InventoryWeaponStatus) => (w.loads?.length ?? 0) > 0;

/** `key` is what `Driving.item` names; `send`: how the server is told. */
export interface Startable { key: string; name: string; move: number | null; send: { inventory_id: string } | { vehicle_id: string }; problem?: string }

/** #589: the character's vehicles, then those of others in the fight (#590), and why this actor cannot start one. */
export function drivable(encounter: EncounterView, status: Pick<CombatStatus, 'vehicles'> | null, actor: Pick<CombatantView, 'aboard' | 'outside'>): Startable[] {
  const there = encounter.combatants.filter((c) => c.vehicle);
  const of = (v: Omit<Startable, 'problem'>, wreck: boolean, row: CombatantView | undefined): Startable => {
    const driver = encounter.combatants.find((c) => c.driving?.item === v.key);
    const problem = wreck || row?.defeated ? 'Destroyed' : v.move === null ? 'MOVE unknown' : driver ? `${driver.name} drives it`
      : row && encounter.round !== null && (actor.aboard !== row.id || actor.outside) ? 'Get in first' : undefined;
    return { ...v, ...(problem ? { problem } : {}) };
  };
  return [
    ...(status?.vehicles ?? []).map((v) => of({ key: v.inventory_id, name: v.name, move: v.move, send: { inventory_id: v.inventory_id } }, startProblem(v) !== null, there.find((c) => c.vehicle!.item === v.inventory_id))),
    ...there.filter((c) => c.vehicle!.item === undefined && !c.defeated).map((c) => of({ key: c.id, name: c.name, move: c.vehicle!.move ?? null, send: { vehicle_id: c.id } }, isWreck(c), c)),
  ];
}

const NO_ENTRY: Readonly<Record<string, string>> = { [VEHICLE_TARGET_ERRORS.ABOARD]: 'In it already', [VEHICLE_TARGET_ERRORS.DRIVES]: 'Stop driving first', [VEHICLE_TARGET_ERRORS.HELD]: 'In a Grapple, or cannot move', [VEHICLE_TARGET_ERRORS.DESTROYED]: 'Destroyed' };

/** #590: the vehicles of the fight somebody can get into, and why not into one. */
export const boardable = (encounter: EncounterView, actor: CombatantView): { id: string; name: string; problem?: string }[] =>
  encounter.combatants.filter((c) => c.vehicle && !c.defeated).map((c) => {
    const problem = boardProblem(actor, c);
    return { id: c.id, name: c.name, ...(problem ? { problem: NO_ENTRY[problem] ?? problem } : {}) };
  });

/** #595: the vehicles that can drive over a strip behind this one. */
export const trailing = (encounter: EncounterView, own: CombatantView): CombatantView[] => encounter.combatants.filter((c) => trailProblem(c, vehicleKey(own), encounter.combatants) === null);

const count = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** The cards for this actor, always in the same order. One that never matters to them is left out; one that is not possible now says why. */
export function moreCards(actor: CombatantView, facts: MoreFacts): ActionCard[] {
  const { encounter, status, weapons } = facts;
  const player = actor.kind === 'player';
  const defense = actor.defense_spot !== null;
  const rolled = encounter.round !== null;
  const cards: ActionCard[] = [];
  const add = (key: MoreKey, name: string, info: string, problem?: string) => { cards.push({ key, name, info, problem }); };

  if (player ? (status?.shields?.length ?? 0) > 0 : actor.shield && !actor.shield.kind) {
    const up = player ? status!.shields.find((s) => s.equipped) : actor.shield!.in_hand ? actor.shield! : undefined;
    add('shield', 'Shield', up ? `In hand, HP ${up.current}/${up.max}` : 'Not in hand');
  }
  const guns = reloadable(weapons);
  if (guns.length > 0) {
    const [first] = guns;
    const full = guns.every((w) => w.rounds && w.rounds.count >= (w.rounds.size ?? 0));
    add('reload', 'Reload', guns.length > 1 ? count(guns.length, 'weapon', 'weapons') : first.rounds ? `${first.rounds.count}/${first.rounds.size} ${first.battery ? 'shots' : 'rounds'}` : 'Empty',
      guns.some(canTake) ? (full ? 'Fully loaded' : undefined) : guns.every((w) => w.battery) ? (full ? 'Fully charged' : 'No fuller spare pack') : 'No ammunition for it');
  }
  const vials = status?.vials ?? [];
  if (player && vials.length > 0 && weapons.some((w) => w.coatable || w.coated_with)) { // #600
    add('coat', 'Coat a blade', count(vials.reduce((n, v) => n + v.quantity, 0), 'vial', 'vials'), coatable(weapons).length > 0 ? undefined : 'Poison on it already');
  }
  const doses = status?.drug_doses ?? [];
  if (player && doses.length > 0) { // #611
    add('drug', 'Street drug', count(doses.reduce((n, d) => n + d.quantity, 0), 'dose', 'doses'), status!.airhypo ? status!.airhypo.problem : 'You own no Airhypo');
  }
  if (facts.fire.suppressive) add('suppressive', 'Suppressive Fire', facts.fire.suppressive.name, facts.fire.suppressive.problem);
  if (facts.fire.shell) add('shell', 'Shotgun shell', facts.fire.shell.name, facts.fire.shell.problem);
  const hp = status?.hp;
  const wounded = hp !== undefined && hp.current < hp.max;
  if (!defense) add('first_aid', 'First aid', 'Stabilize', wounded ? undefined : player ? 'You are not wounded' : 'The player is not wounded');
  if (!defense && facts.medtech) add('stasis', 'Stasis', 'Cryopump or Cryotank', player && (status?.stasis_gear?.length ?? 0) === 0 ? 'You own none' : undefined);
  const call = encounter.trauma_team;
  if (!defense && (call || facts.coverage)) { // #542
    add('trauma', 'Trauma Team', call ? (call.rounds_left === null ? 'Leave with them' : `Here in ${count(call.rounds_left, 'Round', 'Rounds')}`) : TIER_TEXT[facts.coverage!],
      call?.rounds_left === null ? undefined : callProblem(facts.coverage, !status || isHurt(status.hp, status.critical_injuries ?? []), encounter.round, call) ?? undefined);
  }
  const acts = grappleActs(actor).length;
  if (!defense) add('grapple', 'Grapple', count(acts, 'choice', 'choices'), acts > 0 ? undefined : actor.grapple ? 'Held: Grab to break free' : 'Nobody grabbed');
  if (facts.moves > 0) add('moves', 'Special Moves', count(facts.moves, 'move', 'moves'));
  const asleep = sleepers(encounter, actor);
  if (!defense && asleep.length > 0) add('wake', 'Wake', asleep.map((c) => c.name).join(', ')); // #600
  if (!defense) add('get_up', 'Get up', 'Prone', actor.prone ? undefined : 'Standing');
  const inside = vehicleOf(actor, encounter.combatants); // #590
  const entries = boardable(encounter, actor);
  if (!defense && inside && actor.outside) add('board', 'Get in or off', `On top of ${inside.name}`); // #591
  else if (!defense && inside) add('board', 'Get out', `In ${inside.name}`, actor.driving ? 'Stop driving first' : undefined);
  else if (!defense && entries.length > 0) add('board', 'Get in', count(entries.length, 'vehicle', 'vehicles'), entries.some((v) => !v.problem) ? undefined : entries[0].problem);
  const vehicles = drivable(encounter, status, actor); // #589
  if (!defense && actor.driving) add('vehicle', 'Stop vehicle', drivingText(actor.driving));
  if (!defense && actor.driving) { // #591
    const row = encounter.combatants.find((c) => c.vehicle && vehicleKey(c) === actor.driving!.item);
    add('ram', 'Ram', `With ${actor.driving.name}`, !row ? 'Not on the board' : rolled && encounter.active_combatant_id !== actor.id ? 'Not their Turn' : row.vehicle!.moving ? undefined : 'It stands still');
    const { kit } = row?.vehicle ?? {}; // #595
    if (kit?.nos) add('nos', 'NOS', `${count(kit.nos.left, 'tank', 'tanks')} full`, isBoosted(row!.vehicle, encounter.round, encounter.active_combatant_id) ? 'Boosted already' : kit.nos.left === 0 ? 'Used today' : rolled && encounter.active_combatant_id !== actor.id ? 'Not their Turn' : !row!.vehicle!.moving ? 'It stands still' : actor.can_move ? undefined : 'Cannot move');
    if (kit?.strips) add('spikes', 'Spike strip', `${kit.strips.left}/${kit.strips.total} in place, DV${kit.strips.dv}`, kit.strips.left === 0 ? 'Reload it first' : trailing(encounter, row!).length === 0 ? 'Nobody follows' : undefined);
  } else if (!defense && vehicles.length > 0) add('vehicle', 'Start vehicle', count(vehicles.length, 'vehicle', 'vehicles'), vehicles.some((v) => !v.problem) ? undefined : vehicles[0].problem);
  if (!defense) add('run', 'Run', 'One more Move Action', actor.driving ? DRIVING_ERRORS.RUN_DRIVER : actor.can_move ? undefined : 'Cannot move');
  const fallen = fallenItems(actor, facts);
  if (!defense) add('pick_up', 'Pick up', count(fallen.length, 'item', 'items'), fallen.length === 0 ? 'Nothing on the ground' : fallen.every((i) => i.takenBy) ? 'Taken: Grab it back' : undefined);
  const jammed = jammedWeapons(actor, weapons);
  if (!defense) add('jam', 'Clear jam', jammed.map((w) => w.name).join(', '), jammed.length > 0 ? undefined : 'Nothing jammed');
  const burning = player ? status?.on_fire === true || actor.burning !== null : actor.burning !== null;
  if (!defense) add('fire', 'Put out fire', actor.burning !== null ? `${actor.burning} HP each Turn` : 'Your cyberdeck', actor.hot_zone ? 'Not in a hot zone' : burning ? undefined : 'Not on fire');
  const speed = player ? status?.speedware : null;
  if (speed && speed.kind === 'activated') add('speedware', 'Speedware', `${speed.name}, +${speed.bonus}`, speedwareReady(speed) ? undefined : speed.active ? 'Active' : `Cooling down: ${speed.cooldown_hours} h`);
  if (player && facts.awareness) add('awareness', 'Combat Awareness', `${facts.awareness.spent} of ${facts.awareness.rank} points used`, facts.awareness.rank === 0 ? 'No rank set' : undefined);
  if (!defense) add('ambush', 'Ambush', 'Stealth against Perception', rolled ? 'Before Initiative only' : encounter.ambush ? 'Rolled already' : undefined);
  if (player) { // #626: no Action, and no weapon
    const facing = encounter.combatants.some((c) => c.kind === 'npc' && c.defense_spot === null && !c.defeated && !c.unconscious);
    add('facedown', 'Facedown', 'COOL + Reputation', facing ? undefined : 'Nobody to face down');
  }
  if (facts.defenses.count > 0) add('defense', 'Defenses', `${facts.defenses.count} in play${facts.defenses.due ? ': see to them' : ''}`);
  return cards;
}
