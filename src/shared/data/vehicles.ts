/**
 * #476 R-S2 (Core PDF p.191-192): a vehicle row with `per_room: true` is priced per room (seats and cost per room,
 * with a printed minimum room count), so it can never be bought at its flat catalog price. The two purchase paths
 * (Market checkout and the creation seed) call `assertPurchasable` right after the catalog row is resolved; the
 * owned-row readers (`GameDataService.getItemByKey` for sell, equip, display) are untouched. Fixed text only.
 */
import { ValidationError } from '../errors.js';

export const VEHICLE_ERRORS = {
  PER_ROOM: 'This vehicle is priced per room and cannot be bought yet',
} as const;

/** Text length read for the fail-closed per-room phrase check (invented bound). */
const PER_ROOM_TEXT_MAX_CHARS = 4000;

/** True when a vehicle row's own description or notes (capped) say it is priced per room. */
function mentionsPerRoom(item: Record<string, unknown>): boolean {
  for (const key of ['description', 'notes'] as const) {
    const v = Object.hasOwn(item, key) ? item[key] : undefined;
    if (typeof v === 'string' && v.slice(0, PER_ROOM_TEXT_MAX_CHARS).toLowerCase().replace(/\s+/g, ' ').includes('per room')) return true;
  }
  return false;
}

/** Whether a resolved row is a vehicle priced per room: its own `per_room` flag, or its own text (fail-closed, below). */
export function isPerRoomVehicle(hit: { item: Record<string, unknown>; catalogCategory: string }): boolean {
  return hit.catalogCategory === 'vehicles'
    && ((Object.hasOwn(hit.item, 'per_room') && hit.item.per_room === true) || mentionsPerRoom(hit.item));
}

/**
 * Throws the fixed `VEHICLE_ERRORS.PER_ROOM` ValidationError for a per-room vehicle row; other rows pass. Fail-closed
 * (#476 security review): a vehicle row whose table cells were not parsed (no `per_room` flag) is still refused when its
 * own description or notes say "per room"; this only ever blocks a purchase and never changes the stored row.
 */
export function assertPurchasable(hit: { item: Record<string, unknown>; catalogCategory: string }): void {
  if (isPerRoomVehicle(hit)) throw new ValidationError(VEHICLE_ERRORS.PER_ROOM);
}
