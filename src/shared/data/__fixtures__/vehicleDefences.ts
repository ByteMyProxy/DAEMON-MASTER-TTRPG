/** #593: invented upgrades; of the book's wording only what the reader looks for. */
import type { VehicleUpgradeRow } from '../../types/gamedata.js';

export const DEFENCE_TEXTS = {
  plates: '[EXAMPLE] Tin plates. Armors the vehicle at SP 5.',
  frame: '[EXAMPLE] Logs. Adds 7 SDP to the vehicle. It can tow up to 3 tons.',
  glass: '[EXAMPLE] Windows are considered to be cover: Thin Bulletproof Glass (9 HP). When had a second time, it becomes Thick Bulletproof Glass (21 HP).',
  seats: '[EXAMPLE] Adds three seats to the vehicle. They can be ejector seats. Who is struck by a helicopter blade counts as struck by a Very Heavy Melee Weapon.',
  lock: '[EXAMPLE] Nobody gets in without either its biometric key or a DV14 Electronics/Security Tech Check, else they are hit in the body by a Practice Zapper if they are within two m/yds of the vehicle. It can hide itself from all but a DV16 Perception Check.',
} as const;

const row = (name: string, description: string, more: Partial<VehicleUpgradeRow> = {}): VehicleUpgradeRow =>
  ({ name, kind: 'vehicle-upgrade', rank: 1, fits: ['all'], cost: 1000, availability: 'very_expensive', description, ...more });
export const DEFENCE_ROWS: readonly VehicleUpgradeRow[] = [
  row('Tin Plates', DEFENCE_TEXTS.plates), row('Log Frame', DEFENCE_TEXTS.frame), row('Hard Glass', DEFENCE_TEXTS.glass, { repeat: {} }),
  row('Spare Seats', DEFENCE_TEXTS.seats, { repeat: { except: ['bike'] } }), row('Loud Lock', DEFENCE_TEXTS.lock),
];
