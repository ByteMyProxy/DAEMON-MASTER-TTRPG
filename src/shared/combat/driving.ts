/**
 * #589: starting, stopping and driving a vehicle (Core Rulebook PDF p.128-129, p.192-193). Pure, server and UI. Starting one is an Action:
 * the driver goes on top of the Initiative Queue, moves with the vehicle's MOVE, whatever lowers their own, and cannot Run. That they
 * sit in it and have its key is the table's word.
 */
import { asObject, ownValue } from '../utils/rawObject.js';
import { capCodePoints, stripInvisible } from '../utils/displayText.js';
import { VEHICLE_LIMITS } from '../data/catalogGuards.js';

/** Who drives what, in the conditions of their row. `plugs`: with Interface Plugs, so without a hand. */
export interface Driving { item: string; name: string; move: number; plugs?: true }

export const DRIVING_ERRORS = {
  VEHICLE: 'inventory_id must name a vehicle of the character',
  PLUGS: 'plugs must be true or false',
  NO_MOVE: 'The combat MOVE of this vehicle is not in the catalog: import its book or extract it again',
  ALREADY: 'They are driving already',
  TAKEN: 'Somebody else is driving it',
  NOT_DRIVING: 'They are not driving',
  DEFENSE: 'Neither a Defense nor a vehicle drives',
  DOWN: 'They are defeated',
  ON_FOOT: 'They are driving: only what they went on foot counts here',
  NO_HAND: 'Driving takes a free hand, or Interface Plugs',
  NO_PLUGS: 'No set of Interface Plugs is free for it',
  SALE: 'Somebody is driving it: stop it first',
  RUN_DRIVER: 'Nobody Runs while they drive',
  RUN_STUCK: 'They cannot use a Move Action now, so they cannot Run',
} as const;

/**
 * A place on top of the Initiative Queue, from that Round on for the rest of the fight (the Initiative they rolled stays as it is): of several
 * the highest `seq` is first. It begins with the next Round, since they have acted in this one and moving them now would give everybody before
 * them a second Turn. `was`: the place on top they have until then.
 */
export interface OnTop { seq: number; from: number; was?: number }

const NAME_MAX = 100;
const isMove = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v) && v >= VEHICLE_LIMITS.combat_move.min && v <= VEHICLE_LIMITS.combat_move.max;

/** Its combat MOVE: the live catalog row's, else the stored one's; null when nobody knows it (#252). */
export const vehicleMove = (itemData: unknown, catalogItem: object | null): number | null =>
  [ownValue(catalogItem, 'combat_move'), ownValue(asObject(itemData), 'combat_move')].find(isMove) ?? null;

export const vehicleLabel = (name: string): string => capCodePoints(stripInvisible(name).trim(), NAME_MAX);

export function readDriving(value: unknown): Driving | undefined {
  const o = asObject(value);
  const [item, name, move] = [ownValue(o, 'item'), ownValue(o, 'name'), ownValue(o, 'move')];
  if (typeof item !== 'string' || item === '' || item.length > NAME_MAX || typeof name !== 'string' || !isMove(move)) return undefined;
  return { item, name: vehicleLabel(name.slice(0, 1000)), move, ...(ownValue(o, 'plugs') === true ? { plugs: true as const } : {}) };
}

export function readOnTop(value: unknown): OnTop | undefined {
  const o = asObject(value);
  const [seq, from, was] = ['seq', 'from', 'was'].map((k) => ownValue(o, k)).map((v) => (typeof v === 'number' && Number.isInteger(v) && v >= 1 && v <= 1_000_000 ? v : undefined));
  return seq === undefined || from === undefined ? undefined : { seq, from, ...(was === undefined ? {} : { was }) };
}

/** Their place on top in this Round; undefined: none. */
export const topIn = (top: OnTop | undefined, round: number): number | undefined => (top === undefined ? undefined : round >= top.from ? top.seq : top.was);

/** The queue of a Round: whoever was placed on top, the last one first, then the others in the order they have. */
export function withTop(order: readonly string[], tops: ReadonlyMap<string, OnTop | undefined>, round: number): string[] {
  const seq = (id: string) => topIn(tops.get(id), round);
  return [...order.filter((id) => seq(id) !== undefined).sort((a, b) => seq(b)! - seq(a)!), ...order.filter((id) => seq(id) === undefined)];
}

/** The hand on the wheel, which does nothing else. */
export const wheelHands = (driving: Driving | null | undefined): 0 | 1 => (driving && !driving.plugs ? 1 : 0);
/** The set of Interface Plugs that is in the vehicle. */
export const wheelPlugs = (driving: Driving | null | undefined): 0 | 1 => (driving?.plugs ? 1 : 0);

/** #595: NOS, in a log and for the GM. */
export const nosText = ({ name, driving }: { name: string; driving?: Pick<Driving, 'name'> }): string => `${name} uses NOS in ${driving?.name ?? 'the vehicle'}: one more Move Action in this Turn`;

export const drivingText = ({ name, move }: Pick<Driving, 'name' | 'move'>): string => `Drives ${name}, MOVE ${move}`;
