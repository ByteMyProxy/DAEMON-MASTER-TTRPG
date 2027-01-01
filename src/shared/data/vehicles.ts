/**
 * Vehicles as the catalog sells them (Core Rulebook PDF p.190-192). Pure, server and UI. Some craft are built from rooms: their row has
 * the price and the seats of one room and the smallest number of rooms (#476, #587), so their price exists only for a number of rooms.
 * That number comes from whoever buys, never from the row: it travels beside the row (`SoldHit.rooms`) and is stored in `item_data`.
 */
import { ValidationError } from '../errors.js';
import { higherCategory, marketCategory } from '../rules/market.js';
import { asObject, ownValue } from '../utils/rawObject.js';
import { VEHICLE_LIMITS, validCost } from './catalogGuards.js';
import { priceCategoryForCost } from './priceCategory.js';

export const VEHICLE_ERRORS = {
  PER_ROOM: 'This vehicle is priced per room: say how many rooms',
  ROOMS: `The number of rooms is below the minimum of this vehicle, or above ${VEHICLE_LIMITS.rooms.max}`,
  NO_MINIMUM: 'The smallest number of rooms of this vehicle is not in the catalog: re-extract its book in Sourcebooks',
  NOT_BY_ROOM: 'This vehicle is not built from rooms',
  EQUIP: 'A vehicle is not worn',
  CREATION: 'A vehicle priced per room cannot be bought at character creation',
} as const;

type Row = Record<string, unknown>;
interface Hit { item: Row; catalogCategory: string }
/** A catalog row as it is sold; `rooms` only through `withRooms`. */
export interface SoldHit extends Hit { rooms?: number }

/** Text length read for the fail-closed per-room phrase check (invented bound). */
const PER_ROOM_TEXT_MAX_CHARS = 4000;

/** True when a vehicle row's own description or notes (capped) say it is priced per room. */
function mentionsPerRoom(item: Row): boolean {
  for (const key of ['description', 'notes'] as const) {
    const v = ownValue(item, key);
    if (typeof v === 'string' && v.slice(0, PER_ROOM_TEXT_MAX_CHARS).toLowerCase().replace(/\s+/g, ' ').includes('per room')) return true;
  }
  return false;
}

/** Whether a resolved row is a vehicle priced per room: its own `per_room` flag, or its own text (fail-closed, #476). */
export function isPerRoomVehicle(hit: Hit): boolean {
  return hit.catalogCategory === 'vehicles' && (ownValue(hit.item, 'per_room') === true || mentionsPerRoom(hit.item));
}

/** Refuses a per-room vehicle that nobody has said the rooms of; a `rooms` in the row itself counts for nothing. */
export function assertPurchasable(hit: SoldHit): void {
  if (isPerRoomVehicle(hit) && hit.rooms === undefined) throw new ValidationError(VEHICLE_ERRORS.PER_ROOM);
}

const isRooms = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v) && v >= VEHICLE_LIMITS.rooms.min && v <= VEHICLE_LIMITS.rooms.max;

/** The smallest number of rooms of a per-room row, or null when nobody knows it (#252). */
export function minRooms(item: object): number | null {
  const min = ownValue(item, 'min_rooms');
  return ownValue(item, 'per_room') === true && isRooms(min) ? min : null;
}

/** A vehicle row with this many rooms, at its whole price, or the fixed text why it is not sold so. `seats` stays per room. */
export function withRooms(hit: Hit, rooms: number | undefined): (Hit & { rooms: number }) | string {
  if (!isPerRoomVehicle(hit)) return VEHICLE_ERRORS.NOT_BY_ROOM;
  const min = minRooms(hit.item);
  if (min === null) return VEHICLE_ERRORS.NO_MINIMUM;
  if (rooms === undefined) return VEHICLE_ERRORS.PER_ROOM;
  if (!isRooms(rooms) || rooms < min) return VEHICLE_ERRORS.ROOMS;
  const cost = Number(hit.item.cost) * rooms;
  const [named, priced] = [marketCategory(hit.item), priceCategoryForCost(cost)];
  if (named === null || priced === null) return VEHICLE_ERRORS.NO_MINIMUM;
  return { catalogCategory: hit.catalogCategory, rooms, item: { ...hit.item, cost, availability: higherCategory(named, priced) } };
}

/** The rooms an owned craft has, by its item data; null for any other vehicle and when they are unknown. */
export function roomsOf(itemData: unknown): number | null {
  const data = asObject(itemData);
  const rooms = ownValue(data, 'rooms');
  return ownValue(data, 'per_room') === true && isRooms(rooms) ? rooms : null;
}

/** What an owned craft is worth: today's price of a room times its rooms, else the whole price it is stored with; null when its rooms are unknown. Undefined for a vehicle with one price. */
export function craftPrice(itemData: object | null, catalogItem: Row | null): number | null | undefined {
  const perRoom = [itemData, catalogItem].some((item) => item !== null && isPerRoomVehicle({ item: item as Row, catalogCategory: 'vehicles' }));
  if (!perRoom) return undefined;
  const rooms = roomsOf(itemData);
  if (rooms === null) return null;
  const today = ownValue(catalogItem, 'per_room') === true ? Number(ownValue(catalogItem, 'cost')) * rooms : undefined;
  const stored = ownValue(itemData, 'cost');
  return validCost(today) ? today : validCost(stored) ? stored : null;
}

export const roomsText = (rooms: number): string => (rooms === 1 ? '1 room' : `${rooms} rooms`);
export const roomsName = (name: string, rooms: number | null | undefined): string => (rooms == null ? name : `${name} (${roomsText(rooms)})`);
