/**
 * #495: repairing an item (Core Rulebook PDF p.141-143, FAQ). Pure, shared by server and renderer. A repair is a TECH check with
 * the skill for that kind of item; its DV and time come from the item's Price Category in the imported table, never from code
 * (#252). A success restores the item to perfect condition, a failure is noticed halfway and the work starts over.
 *
 * The app rolls the check when the work starts and keeps the hours left on the item's own row (`item_data.repair_job`, written
 * by the server only). Hours pass only when the player says so or rests.
 */
import type { ItemRepairRow } from '../types/gamedata.js';
import { capCodePoints, stripInvisible } from '../utils/displayText.js';
import { asObject, ownValue } from '../utils/rawObject.js';
import { validCost } from './catalogGuards.js';
import { MEDICAL_GRADE_COST, isMedicalGradeRow } from './cyberwareCondition.js';
import { priceCategoryForCost } from './priceCategory.js';
import { isWindow } from './vehicleWindows.js';

export type RepairKind = 'armor' | 'shield' | 'cyberware' | 'vehicle' | 'glass';

/** #588: a vehicle is repaired with the skill for where it moves. */
export const VEHICLE_SKILLS = ['Land Vehicle Tech', 'Sea Vehicle Tech', 'Air Vehicle Tech'] as const;
export type VehicleSkill = (typeof VEHICLE_SKILLS)[number];
export const REPAIR_SKILLS = ['Basic Tech', 'Cybertech', ...VEHICLE_SKILLS] as const;
export type RepairSkill = (typeof REPAIR_SKILLS)[number];

/** Which TECH skill repairs what (FAQ: Basic Tech for armor); a vehicle's, and its glass's (#593), is `vehicleTech`. */
export const REPAIR_SKILL: Readonly<Record<Exclude<RepairKind, 'vehicle' | 'glass'>, RepairSkill>> = Object.freeze({
  armor: 'Basic Tech', shield: 'Basic Tech', cyberware: 'Cybertech',
});

export interface RepairRule {
  /** Absent for a vehicle, whose damage sets the DV (#588). */
  category?: ItemRepairRow['category'];
  dv: number;
  hours: number;
  /** The book the table came from (a sourcebook slug). */
  source?: string;
}

export interface RepairHelper { id: string; name: string }

export interface RepairJob {
  /** Hours left. */
  hours: number;
  /** Whose time it takes: the character works on one item at a time. */
  by: 'self' | 'other';
  /** #536: the NPC who does it; absent for the character, and on jobs from before. */
  helper?: RepairHelper;
  /** #593: the window of a vehicle it is for. */
  window?: number;
  /** The check failed: when the hours are over the item is still damaged. */
  failed?: true;
}

/** `GET /api/game/combat-status` `repairs`: one damaged item, or one that is being worked on. */
export interface RepairView {
  inventory_id: string;
  name: string;
  kind: RepairKind;
  /** null: nobody knows which (a vehicle, #588); then `problem` says so. */
  skill: RepairSkill | null;
  /** `SP 3/11`, `HP 0/10`, `SDP 20/35, Minor Damage`, `destroyed`, or `intact`. */
  state: string;
  rule: RepairRule | null;
  /** #593: the damaged windows, of glass. */
  windows?: number[];
  /** Why no repair can start (a `REPAIR_ERRORS` text). */
  problem?: string;
  job: RepairJob | null;
}

export const REPAIR_ERRORS = Object.freeze({
  NO_TABLE: 'The Item Repair table is not in the catalog: import the Core Rulebook or extract it again',
  NO_PRICE: 'This item has no price, so its repair has no DV',
  TOO_LONG: 'This repair takes longer than the app can keep track of',
  NOT_DAMAGED: 'This item is not damaged',
  UNDER_WAY: 'This item is already being repaired',
  BUSY: 'The character is already repairing something',
  HELPER_BUSY: 'They are already repairing something',
  REPAIRS_ITSELF: 'Cyberware armor repairs itself with every day of rest, while it is installed and working',
  WRONG_SKILL: 'This item is repaired with another skill',
  HELPER: 'Choose who repairs it: an NPC of the campaign (treater_id), whose TECH (1-20) and level (0-10) count',
  HELPER_LUCK: 'Luck goes only into the character\'s own repair',
  WINDOW: 'Say which damaged window is repaired',
  NO_JOB: 'This item is not being repaired',
  FAILED: 'The check failed: its hours have to pass before a new try',
  TOO_LARGE: 'This item holds too much data to be repaired',
  HOURS: 'hours must be an integer from 1 to 8760',
} as const);

/** Longest repair the app keeps (invented: ten years). */
export const REPAIR_HOURS_MAX = 87_600;
/** Most hours that pass in one go (invented: a year). */
export const PASS_HOURS_MAX = 8760;

export const REPAIR_JOB_KEY = 'repair_job';

/** The row's open job, or null. `item_data` is untrusted (a snapshot restore writes it as it is). */
export function readRepairJob(itemData: unknown): RepairJob | null {
  const job = asObject(ownValue(asObject(itemData), REPAIR_JOB_KEY));
  const hours = ownValue(job, 'hours');
  const by = ownValue(job, 'by');
  if (typeof hours !== 'number' || !Number.isInteger(hours) || hours < 1 || hours > REPAIR_HOURS_MAX) return null;
  if (by !== 'self' && by !== 'other') return null;
  const who = asObject(ownValue(job, 'helper'));
  const [id, name] = [ownValue(who, 'id'), ownValue(who, 'name')];
  const known = by === 'other' && typeof id === 'string' && id.length <= 100 && typeof name === 'string';
  return { hours, by, ...(known ? { helper: { id, name: capCodePoints(stripInvisible(name), 60) } } : {}), ...(isWindow(ownValue(job, 'window')) ? { window: ownValue(job, 'window') as number } : {}), ...(ownValue(job, 'failed') === true ? { failed: true as const } : {}) };
}

/** The price that sets the repair: medical-grade cyberware 50eb, else the catalog's, the stored one, what was paid. */
export function repairCost(row: { item_name: unknown; item_data: unknown; purchase_price: unknown }, catalogItem?: object | null): number | null {
  if (isMedicalGradeRow(row.item_name, row.item_data)) return MEDICAL_GRADE_COST;
  const costs = [ownValue(catalogItem ?? null, 'cost'), ownValue(asObject(row.item_data), 'cost'), row.purchase_price];
  return costs.find((c): c is number => validCost(c)) ?? null;
}

/** DV and time of a repair, or why there are none. */
export function repairRule(cost: number | null, table: readonly ItemRepairRow[]): { rule: RepairRule } | { problem: string } {
  if (table.length === 0) return { problem: REPAIR_ERRORS.NO_TABLE };
  const category = priceCategoryForCost(cost);
  if (category === null || cost === null) return { problem: REPAIR_ERRORS.NO_PRICE };
  const row = table.find((r) => r.category === category);
  if (!row) return { problem: REPAIR_ERRORS.NO_TABLE };
  const hours = row.per_eb === undefined ? row.hours : row.hours * Math.max(1, Math.ceil(cost / row.per_eb));
  if (hours > REPAIR_HOURS_MAX) return { problem: REPAIR_ERRORS.TOO_LONG };
  return { rule: { category, dv: row.dv, hours, ...(row.source === undefined ? {} : { source: row.source }) } };
}

/** The job a check starts: the whole time, or half of it when the check failed. */
export function repairJob(rule: RepairRule, helper: RepairHelper | null, success: boolean, window?: number): RepairJob {
  const who = { ...(helper ? { by: 'other' as const, helper } : { by: 'self' as const }), ...(window === undefined ? {} : { window }) };
  return success ? { hours: rule.hours, ...who } : { hours: Math.ceil(rule.hours / 2), ...who, failed: true };
}

/** Hours in words: `5 hours`, `1 day`, `2 weeks`, `9 days 4 hours`. */
export function hoursText(hours: number): string {
  const of = (n: number, unit: string) => `${n} ${unit}${n === 1 ? '' : 's'}`;
  if (hours % 168 === 0 && hours > 0) return of(hours / 168, 'week');
  const days = Math.floor(hours / 24);
  return [days > 0 ? of(days, 'day') : '', hours % 24 > 0 || days === 0 ? of(hours % 24, 'hour') : ''].filter(Boolean).join(' ');
}
