/**
 * #594: who can use a weapon of a vehicle of the character, and work on it (Core Rulebook PDF p.164-165). Pure, server and UI. An onboard
 * weapon is fired by the driver and not reloaded while the vehicle moves; one on a mount by a passenger, who reloads it on the move too.
 */
import type { CombatantView } from '../types/combat.js';
import type { GunSeat } from '../data/vehicleWeapons.js';
import { isWreck, vehicleKey } from './vehicleTarget.js';

export const GUNNER_ERRORS = {
  NOT_HERE: 'That vehicle is not in this fight',
  WRECK: 'That vehicle is Destroyed, and nothing on it works',
  DRIVER: 'Only whoever drives the vehicle fires its onboard weapons',
  PASSENGER: 'Only a passenger fires the weapon on the mount',
  MOVING: 'An onboard weapon is not reloaded while the vehicle moves',
  INSIDE: 'They are not in that vehicle',
  DRIVES: 'Whoever drives cannot do that while the vehicle moves',
} as const;

/** `item`: the inventory row of the vehicle. */
export interface GunPlace { item: string; seat: GunSeat }
type Who = Pick<CombatantView, 'id' | 'aboard' | 'outside' | 'driving'>;
type Ride = Pick<CombatantView, 'id' | 'vehicle' | 'hp' | 'defeated' | 'driving'>;

const rideOf = <T extends Ride>({ item }: GunPlace, all: readonly T[]): T | undefined => all.find((c) => c.vehicle && vehicleKey(c) === item);

/** Why they cannot fire it now, or null. */
export function seatProblem(gun: GunPlace, who: Who, all: readonly Ride[]): string | null {
  const ride = rideOf(gun, all);
  if (!ride) return GUNNER_ERRORS.NOT_HERE;
  if (ride.defeated || isWreck(ride)) return GUNNER_ERRORS.WRECK;
  const drives = who.driving?.item === gun.item;
  if (gun.seat === 'driver') return drives ? null : GUNNER_ERRORS.DRIVER;
  return !drives && who.aboard === ride.id && !who.outside ? null : GUNNER_ERRORS.PASSENGER;
}

/** Why they cannot reload it, or put a weapon on the mount or take one off, or null. A vehicle without a row in the fight (the board was full) moves while somebody drives it; `inside`: they have to be in it all the same. */
export function workProblem(gun: GunPlace, who: Who, all: readonly Ride[], inside = false): string | null {
  const ride = rideOf(gun, all);
  const moving = ride ? ride.vehicle?.moving === true : all.some((c) => c.driving?.item === gun.item);
  if (gun.seat === 'driver' && moving) return GUNNER_ERRORS.MOVING;
  if (moving && who.driving?.item === gun.item) return GUNNER_ERRORS.DRIVES;
  if ((inside || moving) && (ride === undefined || who.aboard !== ride.id || who.outside)) return GUNNER_ERRORS.INSIDE;
  return null;
}
