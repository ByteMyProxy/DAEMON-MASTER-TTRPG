/** #595: invented upgrades; of the book's wording only what the reader looks for. */
import type { VehicleUpgradeRow } from '../../types/gamedata.js';

export const DRIVING_TEXTS = {
  nos: '[EXAMPLE] A whoosh. An additional Move Action when driving a vehicle. Each tank of NOS can be used once per day.',
  plow: "[EXAMPLE] A big shovel. When you slam the front of the vehicle into things, it doesn't take any damage and nobody in your vehicle suffers the Wobble Critical Injury. After a whoosh the damage of its ramming increases by 2d4.",
  plugs: '[EXAMPLE] When you use your Interface Plugs to drive your bike and can dodge bullets (REF 8 or higher), you avoid that attack with your Evasion Skill.',
  strip: '[EXAMPLE] Tacks on a rope. Can be deployed by the driver as an Action. Who follows must make a DV15 Cart Steering Check, or their vehicle takes 2d6 damage to its weak point. Replacement spike strips are 7eb.',
} as const;
const row = (name: string, description: string, more: Partial<VehicleUpgradeRow> = {}): VehicleUpgradeRow =>
  ({ name, kind: 'vehicle-upgrade', rank: 1, fits: ['all'], cost: 1000, availability: 'very_expensive', description, source: 'cyberpunk-red', ...more });
export const DRIVING_ROWS: readonly VehicleUpgradeRow[] = [
  row('Whoosh Tank', DRIVING_TEXTS.nos, { repeat: {} }), row('Big Shovel', DRIVING_TEXTS.plow), row('Brain Cable', DRIVING_TEXTS.plugs), row('Tack Rope', DRIVING_TEXTS.strip, { repeat: {} }),
];
