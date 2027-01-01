/**
 * Battery packs of exotic weapons (#603, Core Rulebook PDF p.349-350): how many shots a pack has, what a spare one costs and how long
 * recharging takes come from the weapon's live catalog row; nothing is invented (#252). A weapon comes with a pack in it, and a pack says
 * how much of it was shot (`battery_used`, server-only, absent = charged). Pure, server and UI.
 */
import { exoticRulesOf } from '../combat/exoticRules.js';
import { CATALOG_VALIDATORS } from './catalogGuards.js';
import { readShorted } from './cyberwareCondition.js';
import { priceCategoryForCost } from './priceCategory.js';
import { canonicalCyberwareName as canon } from '../utils/cyberware.js';
import { asObject, ownValue } from '../utils/rawObject.js';

export const BATTERY_KEY = 'battery_used';
export const BATTERY_ERRORS = {
  EMPTY: 'The battery pack is empty: change it or let it recharge',
  NOT_A_PACK: 'That is no battery pack for this weapon',
  NO_BETTER: 'That pack holds no more than the one in the weapon',
  STAYS: 'A battery pack is only taken out for another one',
} as const;

export interface Battery { shots: number; hours?: number; cost?: number }
export const batteryOf = (weapon: unknown): Battery | undefined => exoticRulesOf(weapon)?.battery;

export const packName = (weapon: string): string => `Battery Pack (${weapon})`;
export const packKey = (weapon: string): string => `gear:${canon(packName(weapon))}`;
/** The stored key is read in the same canonical form, since the Market and creation keep a trademark sign or a ligature as printed. */
const isPack = (row: { item_category: string; item_key: string }, key: string): boolean => row.item_category === 'gear' && canon(row.item_key) === key;
export const isPackFor = (row: { item_category: string; item_key: string }, weapon: string): boolean => isPack(row, packKey(weapon));
/** The battery of a spare pack, from the weapon it is made for. */
export const packBattery = (row: { item_category: string; item_key: string }, weapons: readonly { name: string }[]): Battery | undefined =>
  (row.item_category === 'gear' && /^gear:battery pack \(/i.test(row.item_key) ? batteryOf(weapons.find((w) => batteryOf(w) && isPackFor(row, w.name))) : undefined);

/** What was shot out of a pack; a fraction while it recharges. Anything unreadable is a full pack. */
const usedOf = (itemData: unknown, { shots }: Battery): number => {
  const used = ownValue(asObject(itemData), BATTERY_KEY);
  return typeof used === 'number' && Number.isFinite(used) && used > 0 ? Math.min(used, shots) : 0;
};
export const shotsLeft = (itemData: unknown, battery: Battery): number => Math.floor(battery.shots - usedOf(itemData, battery) + 1e-9);

/** What the app shows of a battery weapon: its shots, and the one spare pack worth changing to, the fullest. */
export function batteryStatus<T extends { id: string; item_name: string; item_key: string; item_category: string; item_data: string }>(
  itemData: unknown, weapon: string, battery: Battery, rows: readonly T[],
): { battery: true; rounds: { count: number; size: number }; loads: { item_id: string; name: string; rounds: number }[] } {
  const count = shotsLeft(itemData, battery);
  const [best] = sparePacks(rows, weapon, battery).filter((p) => p.left > count);
  return { battery: true, rounds: { count, size: battery.shots }, loads: best ? [{ item_id: best.row.id, name: best.row.item_name, rounds: best.left }] : [] };
}
/** The packs of a weapon that work, the fullest first. */
export const sparePacks = <T extends { item_key: string; item_category: string; item_data: string }>(rows: readonly T[], weapon: string, battery: Battery): { row: T; left: number }[] => {
  const key = packKey(weapon);
  return rows.filter((r) => isPack(r, key) && !readShorted(r.item_data)).map((row) => ({ row, left: shotsLeft(row.item_data, battery) })).sort((a, b) => b.left - a.left);
};

/** The value to store; undefined: the key goes. */
const stored = (used: number): number | undefined => (used > 1e-9 ? used : undefined);
export const usedAfterShots = (itemData: unknown, battery: Battery, count: number): number => Math.min(battery.shots, usedOf(itemData, battery) + count);
/** After so many hours at a socket; a pack whose text names no time never recharges by itself. */
export const usedAfterHours = (itemData: unknown, battery: Battery, hours: number): number | undefined => {
  const used = usedOf(itemData, battery);
  return stored(battery.hours === undefined ? used : used - (battery.shots * hours) / battery.hours);
};

type Row = Record<string, unknown>;
/**
 * The spare packs that can be bought: one gear row for each weapon whose text prints a price, from its final row. None for a name that gear
 * has already, and none the catalog guard would drop.
 */
export function batteryPackRows(weapons: readonly unknown[], gear: readonly unknown[]): Row[] {
  const nameOf = (row: unknown): string => { const name = ownValue(asObject(row), 'name'); return typeof name === 'string' ? canon(name) : ''; };
  const [seen, taken] = [new Set<string>(), new Set(gear.map(nameOf))];
  return weapons.flatMap((weapon): Row[] => {
    const known = nameOf(weapon);
    if (known === '' || seen.has(known)) return [];
    seen.add(known);
    const { name, source } = weapon as { name: string; source?: unknown };
    const battery = batteryOf(weapon);
    if (!battery?.cost || source === 'template' || taken.has(canon(packName(name)))) return [];
    const { shots, hours, cost } = battery;
    const row: Row = {
      name: packName(name), category: 'Electronics', cost, availability: priceCategoryForCost(cost),
      description: `A spare battery pack for the ${name}: ${shots} shots${hours ? `, recharged in ${hours} ${hours === 1 ? 'hour' : 'hours'}` : ''}.`,
      ...(typeof source === 'string' ? { source } : {}),
    };
    return CATALOG_VALIDATORS.gear(row) ? [row] : [];
  });
}
