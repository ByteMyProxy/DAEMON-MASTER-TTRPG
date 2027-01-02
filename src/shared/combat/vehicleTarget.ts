/**
 * #590: vehicles in a fight, and who is in them (Core Rulebook PDF p.192). Pure, server and UI. A vehicle is a row of the tracker without a
 * Turn, like a Defense: its HP are its SDP. It cannot dodge, but for a bike whose driver steers it (#595). Somebody inside is attacked like on foot: ordinary glass is no cover. Who is
 * inside, and whether it moves, is the table's word, since the app has no map.
 */
import type { CombatantView } from '../types/combat.js';
import { VEHICLE_LIMITS } from '../data/catalogGuards.js';
import { readLost, windowLeft, type Lost } from '../data/vehicleWindows.js';
import { readKit, type VehicleKit } from '../data/vehicleKit.js';
import { asObject, ownValue } from '../utils/rawObject.js';
import { isValidUUID } from '../utils/uuid.js';
import { COMBATANT_LIMITS } from './combatants.js';
import { DRIVING_ERRORS } from './driving.js';

/** #591: what it hit in a Round (0: before Initiative), and whether that ended its movement. */
export interface Crash { round: number; ids: string[]; stopped?: true }
/** The mark of a vehicle's row. `item`: the character's own, whose SDP is on that inventory row (#588); `move`: of anybody else's. */
export interface VehicleMark { item?: string; move?: number; moving?: true; crash?: Crash; /** #593: HP of each bulletproof window and what some have lost; of an owned vehicle a copy of its upgrade's row. */ glass?: { max: number; lost?: Lost }; /** #593: hidden while it stands still. */ cloaked?: true; /** #595: a copy of what its upgrades have ready; spending asks the inventory. */ kit?: VehicleKit; /** #595: NOS in the Turn of `by` in that Round (0: before Initiative). */ boosted?: { round: number; by: string } }
/** #593 (Core PDF p.164): the bulletproof window between somebody inside and whoever attacks them. */
export interface GlassView { vehicle_id: string; vehicle: string; window: number; left: number; max: number }

/** What a Melee Attack at the weak point of a moving vehicle has to beat, and what gets past its SP counts so many times. */
export const WEAK_POINT = { dv: 13, times: 2 } as const;

export const VEHICLE_TARGET_ERRORS = {
  /** 400s */
  REQUEST: 'A vehicle needs inventory_id, catalog, or a name with its sdp',
  VEHICLE_ID: 'vehicle_id must name a vehicle of the fight',
  ONE_ID: 'Say either inventory_id or vehicle_id',
  CONDITION: 'aboard must be the id of a vehicle or null, outside goes with that id, and moving is true or false',
  GLASS: 'no_glass is for somebody in a vehicle only',
  WINDOW: 'window must be a seat number from 1 to 30 of a vehicle with bulletproof glass',
  /** 409s */
  NO_WINDOW: 'This vehicle has no bulletproof glass',
  BEHIND: 'Somebody behind bulletproof glass is in cover: Suppressive Fire does nothing to them',
  NOT_IN_ONE: 'They are in no vehicle',
  NO_EJECTOR: 'This vehicle has no ejector seats',
  NO_ROTOR: 'The catalog has no weapon that hits like a rotor blade: import the Core Rulebook or extract it again',
  AREA: 'A vehicle can only be aimed at a weak point',
  NO_WEAK_POINT: 'Only a vehicle has a weak point',
  NO_ACTION: 'A vehicle does nothing by itself: whoever is in it acts',
  NOT_IN_CATALOG: 'The catalog has no vehicle of that name with known SDP',
  HERE: 'That vehicle is in the fight already',
  NOT_A_VEHICLE: 'That is no vehicle',
  NO_RIDER: 'Only somebody on foot gets into a vehicle',
  ABOARD: 'They are in it already',
  GET_IN: 'They have to get into it first',
  DRIVES: 'They are driving: stop the vehicle first',
  HELD: 'Nobody gets into a vehicle while they are in a Grapple or cannot move',
  DESTROYED: 'This vehicle is Destroyed',
  STANDS: 'A Destroyed vehicle does not move',
  OWN_SDP: 'The SDP and SP of an owned vehicle are those of its inventory row',
  FIELDS: 'Of a vehicle only the name, the SDP, the SP and whether it is out of the fight can be changed',
  MOVES: 'Special Moves do not work on a vehicle',
  SALE: 'It is in the fight: take it off the board first',
} as const;

const isMove = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v) && v >= VEHICLE_LIMITS.combat_move.min && v <= VEHICLE_LIMITS.combat_move.max;

/** HP of a window, as the table enters it for somebody else's vehicle (invented bounds). */
export const GLASS_HP = [1, 100] as const;
const isGlass = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v) && v >= GLASS_HP[0] && v <= GLASS_HP[1];

function readCrash(value: unknown): Crash | undefined {
  const o = asObject(value);
  const [round, ids] = [ownValue(o, 'round'), ownValue(o, 'ids')];
  if (typeof round !== 'number' || !Number.isSafeInteger(round) || round < 0) return undefined;
  const known = (Array.isArray(ids) ? ids.slice(-COMBATANT_LIMITS.combatants) : []).filter((id): id is string => typeof id === 'string' && isValidUUID(id));
  return { round, ids: known, ...(ownValue(o, 'stopped') === true ? { stopped: true as const } : {}) };
}

function readBoost(value: unknown): VehicleMark['boosted'] {
  const o = asObject(value);
  const [round, by] = [ownValue(o, 'round'), ownValue(o, 'by')];
  return typeof round === 'number' && Number.isSafeInteger(round) && round >= 0 && typeof by === 'string' && isValidUUID(by) ? { round, by } : undefined;
}
/** #595: whether NOS counts now: in the Turn it was used in. Before Initiative nobody counts Turns. */
export const isBoosted = (mark: VehicleMark | undefined, round: number | null, active: string | null): boolean =>
  mark?.boosted !== undefined && mark.boosted.round === (round ?? 0) && (round === null || mark.boosted.by === active);

/** #591: a crash that stopped it holds for its Round: until then it does not move. */
export function markIn(mark: VehicleMark | undefined, round: number | null): VehicleMark | undefined {
  if (!mark?.moving || !mark.crash?.stopped || mark.crash.round !== (round ?? 0)) return mark;
  const { moving: _stands, ...rest } = mark;
  return rest;
}

/** The stored mark (untrusted); undefined: no vehicle. */
export function readVehicleMark(value: unknown): VehicleMark | undefined {
  const o = asObject(value);
  if (o === null) return undefined;
  const [item, move, crash, pane] = [ownValue(o, 'item'), ownValue(o, 'move'), readCrash(ownValue(o, 'crash')), asObject(ownValue(o, 'glass'))];
  const max = ownValue(pane, 'max');
  const [kit, boosted] = [readKit(ownValue(o, 'kit')), readBoost(ownValue(o, 'boosted'))];
  const glass = isGlass(max) ? { max, lost: readLost(ownValue(pane, 'lost'), max) } : undefined;
  return { ...(typeof item === 'string' && isValidUUID(item) ? { item } : {}), ...(isMove(move) ? { move } : {}), ...(ownValue(o, 'moving') === true ? { moving: true as const } : {}), ...(crash ? { crash } : {}), ...(glass ? { glass } : {}), ...(ownValue(o, 'cloaked') === true ? { cloaked: true as const } : {}), ...(kit ? { kit } : {}), ...(boosted ? { boosted } : {}) };
}

/** What `Driving.item` names: the inventory row of an owned vehicle, else the row of the fight. */
export const vehicleKey = ({ id, vehicle }: Pick<CombatantView, 'id' | 'vehicle'>): string => vehicle?.item ?? id;

/** At 0 SDP: no cover, and it does not move. */
export const isWreck = ({ vehicle, hp }: Pick<CombatantView, 'vehicle' | 'hp'>): boolean => vehicle !== undefined && hp?.current === 0;

export type NewVehicle = { inventory_id: string } | { catalog: string; sp?: number; glass?: number } | { name: string; sdp: number; sp?: number; move?: number; glass?: number };

const SHAPES: readonly (readonly string[])[] = [['inventory_id'], ['catalog', 'sp', 'glass'], ['name', 'sdp', 'sp', 'move', 'glass']];

/** The body of `POST .../vehicles`, or null: exactly one of the three shapes and no other key. */
export function readNewVehicle(body: unknown): NewVehicle | null {
  const o = asObject(body);
  if (o === null) return null;
  const keys = Object.keys(o);
  const shape = SHAPES.find(([first]) => keys.includes(first));
  if (!shape || keys.some((k) => !shape.includes(k))) return null;
  const text = ownValue(o, shape[0]);
  if (typeof text !== 'string' || text.trim() === '' || text.length > 200) return null;
  if (shape[0] === 'inventory_id') return isValidUUID(text) ? { inventory_id: text } : null;
  const whole = (key: string, lo: number, hi: number): number | undefined | null => {
    const v = ownValue(o, key);
    return v === undefined ? undefined : typeof v === 'number' && Number.isInteger(v) && v >= lo && v <= hi ? v : null;
  };
  const glass = whole('glass', ...GLASS_HP);
  const [sp, sdp, move] = [whole('sp', ...COMBATANT_LIMITS.sp), whole('sdp', VEHICLE_LIMITS.sdp.min, VEHICLE_LIMITS.sdp.max), whole('move', VEHICLE_LIMITS.combat_move.min, VEHICLE_LIMITS.combat_move.max)];
  if (sp === null || sdp === null || move === null || glass === null) return null;
  const pane = glass === undefined ? {} : { glass };
  if (shape[0] === 'catalog') return { catalog: text, ...(sp === undefined ? {} : { sp }), ...pane };
  return sdp === undefined ? null : { name: text, sdp, ...pane, ...(sp === undefined ? {} : { sp }), ...(move === undefined ? {} : { move }) };
}

/** Everybody in this vehicle, and on top of it (#591: `outside`). */
export const ridersOf = <T extends Pick<CombatantView, 'aboard'>>(vehicleId: string, all: readonly T[]): T[] => all.filter((c) => c.aboard === vehicleId);

/** The vehicle somebody is in. */
export const vehicleOf = <T extends Pick<CombatantView, 'id' | 'vehicle'>>(rider: Pick<CombatantView, 'aboard'>, all: readonly T[]): T | undefined =>
  (rider.aboard === undefined ? undefined : all.find((c) => c.id === rider.aboard && c.vehicle !== undefined));

/** The vehicle a combatant is, or is in or on. */
const rideOf = (c: Pick<CombatantView, 'id' | 'vehicle' | 'aboard'> | undefined): string | undefined => (c?.vehicle ? c.id : c?.aboard);

/**
 * #595 (Core PDF p.166): whoever drives the bike the target is, or is on, by Interface Plugs, when its upgrade lets them dodge for all of it.
 * Nobody swerves out of an attack from the same bike. Whether that driver can dodge at all is asked by the caller.
 */
export function steererOf(target: Pick<CombatantView, 'id' | 'vehicle' | 'aboard'>, all: readonly CombatantView[], attacker?: Pick<CombatantView, 'id' | 'vehicle' | 'aboard'>): { driver: CombatantView; bike: string } | null {
  const ride = rideOf(target);
  const bike = ride === undefined ? undefined : all.find((c) => c.id === ride);
  if (!bike?.vehicle?.kit?.steering || bike.defeated || isWreck(bike) || rideOf(attacker) === bike.id) return null;
  const driver = all.find((c) => c.driving?.plugs && c.driving.item === vehicleKey(bike));
  const held = driver?.grapple?.role === 'defender' && driver.grapple.human_shield; // `isHumanShield`, which cannot be imported here: grapple.ts reads the marks of this file
  return driver && !driver.defeated && !driver.unconscious && !held ? { driver, bike: bike.id } : null;
}
/** #595: the same from a view the server has answered (`steered_by`). */
export const steers = (target: Pick<CombatantView, 'id' | 'vehicle' | 'aboard' | 'steered_by'>, attacker?: Pick<CombatantView, 'id' | 'vehicle' | 'aboard'>): boolean =>
  target.steered_by !== undefined && rideOf(attacker) !== rideOf(target);

/** `aboard` only counts while that row is a vehicle of the same fight. */
export function withRiders(views: CombatantView[]): CombatantView[] {
  const vehicles = new Map(views.filter((v) => v.vehicle && !v.defeated).map((v) => [v.id, v]));
  return views.map((v) => {
    if (v.aboard === undefined) return v;
    const ride = vehicles.get(v.aboard);
    if (ride && v.defense_spot === null) {
      const glass = glassOf(v, ride);
      return glass ? { ...v, glass } : v;
    }
    const { aboard: _gone, outside: _off, seat: _seat, ...rest } = v;
    return rest;
  });
}

/** #593: the whole window at the seat of somebody inside. A Destroyed vehicle is no cover (p.192), and neither is a broken window. */
function glassOf({ outside, seat = 1 }: Pick<CombatantView, 'outside' | 'seat'>, ride: CombatantView): GlassView | null {
  const glass = ride.vehicle?.glass;
  if (!glass || outside || isWreck(ride)) return null;
  const left = windowLeft(glass, seat);
  return left > 0 ? { vehicle_id: ride.id, vehicle: ride.name, window: seat, left, max: glass.max } : null;
}
/** #593: what an attack meets first; nothing from inside the same vehicle. Who shoots out of one has their own window down. */
export const glassBetween = (target: Pick<CombatantView, 'glass' | 'aboard'>, attacker: Pick<CombatantView, 'aboard' | 'outside'> | undefined): GlassView | null =>
  (target.glass && !(attacker?.aboard === target.aboard && !attacker?.outside) ? target.glass : null);
/** #593: the lowest seat nobody in it has. */
export function freeSeat(taken: readonly (number | undefined)[]): number {
  let seat = 1;
  while (taken.includes(seat)) seat++;
  return seat;
}

/** Why somebody cannot get in now, besides their Action; null: they can. */
export function boardProblem(who: Pick<CombatantView, 'defense_spot' | 'driving' | 'aboard' | 'outside' | 'grapple' | 'can_move'>, vehicle: Pick<CombatantView, 'id' | 'vehicle' | 'hp' | 'defeated'>): string | null {
  if (!vehicle.vehicle) return VEHICLE_TARGET_ERRORS.NOT_A_VEHICLE;
  if (who.defense_spot !== null) return VEHICLE_TARGET_ERRORS.NO_RIDER;
  if (who.aboard === vehicle.id && !who.outside) return VEHICLE_TARGET_ERRORS.ABOARD;
  if (who.driving) return VEHICLE_TARGET_ERRORS.DRIVES;
  if (who.grapple !== null || !who.can_move) return VEHICLE_TARGET_ERRORS.HELD;
  return isWreck(vehicle) || vehicle.defeated ? VEHICLE_TARGET_ERRORS.DESTROYED : null;
}

/** Why a vehicle of the fight that is not the character's cannot be started; null: it can. */
export const rowStartProblem = (v: Pick<CombatantView, 'vehicle' | 'hp' | 'defeated'>): string | null =>
  (!v.vehicle ? VEHICLE_TARGET_ERRORS.NOT_A_VEHICLE : isWreck(v) || v.defeated ? VEHICLE_TARGET_ERRORS.DESTROYED : v.vehicle.move === undefined ? DRIVING_ERRORS.NO_MOVE : null);

