/**
 * #495: reads what an Item Repair takes per Price Category (Core Rulebook PDF p.141): one printed sentence with a clause per
 * category. No LLM and no book data here: unless all eight categories are there exactly once, nothing is read (#252).
 */
import { CATALOG_VALIDATORS } from '../../shared/data/catalogGuards.js';
import { PRICE_CATEGORIES, VEHICLE_DAMAGE, type ItemRepairRow, type PriceCategory, type VehicleDamage, type VehicleRepairRow } from '../../shared/types/gamedata.js';

/** A line longer than this is not the sentence. */
const MAX_LINE_CHARS = 2000;
/** `<category>[/<category>] : DVn , n Unit(s)[ per n,nnneb]`, on text with single spaces. Bounded runs. */
const CLAUSE_RE = /([A-Za-z][A-Za-z/ ]{0,40}): ?DV ?(\d{1,2}) ?, ?(\d{1,3}) (hour|day|week|month)s?(?: per ([\d,]{1,9}) ?eb)?/gi;
/** A month is 30 days (our convention; the book does not say). */
const UNIT_HOURS: ReadonlyMap<string, number> = new Map([['hour', 1], ['day', 24], ['week', 168], ['month', 720]]);

/** #588: `<damage level> : DVn, n Unit(s)` of a vehicle, on text with single spaces. Bounded. */
const VEHICLE_RE = /\b(minor damage|major damage|destroyed) ?: ?DV ?(\d{1,2}) ?, ?(\d{1,3}) (hour|day|week|month)s?\b/gi;
const DAMAGE_NAMES: Readonly<Record<VehicleDamage, string>> = { minor: 'Minor Damage', major: 'Major Damage', destroyed: 'Destroyed' };

const categoryOf = (text: string): PriceCategory | undefined => {
  const key = text.trim().toLowerCase().replace(/ /g, '_');
  return PRICE_CATEGORIES.find((c) => c === key);
};

function readLine(line: string): ItemRepairRow[] | null {
  const found = new Map<PriceCategory, ItemRepairRow>();
  for (const [, names, dv, count, unit, perEb] of line.replace(/\s+/g, ' ').matchAll(CLAUSE_RE)) {
    for (const name of names.split('/')) {
      const category = categoryOf(name);
      if (!category || found.has(category)) return null;
      const row: ItemRepairRow = {
        name: `Item Repair (${name.trim()})`, category, dv: Number(dv), hours: Number(count) * (UNIT_HOURS.get(unit.toLowerCase()) ?? 0),
        ...(perEb === undefined ? {} : { per_eb: Number(perEb.replace(/,/g, '')) }),
      };
      if (!CATALOG_VALIDATORS['item-repair'](row)) return null;
      found.set(category, row);
    }
  }
  const rows = PRICE_CATEGORIES.flatMap((c) => found.get(c) ?? []);
  return rows.length === PRICE_CATEGORIES.length ? rows : null;
}

/** The eight rows of the first line that holds all of them, else none. */
export function parseItemRepair(markdown: string): ItemRepairRow[] {
  for (const line of markdown.split('\n')) {
    if (line.length > MAX_LINE_CHARS || !/price\s{1,5}category/i.test(line)) continue;
    const rows = readLine(line);
    if (rows) return rows;
  }
  return [];
}

/** #588: the three rows of the first line that says what every level of vehicle damage takes (Core Rulebook PDF p.141), else none. */
export function parseVehicleRepair(markdown: string): VehicleRepairRow[] {
  for (const line of markdown.split('\n')) {
    if (line.length > MAX_LINE_CHARS || !/minor\s{1,5}damage/i.test(line)) continue;
    const found = new Map<string, VehicleRepairRow>();
    let twice = false;
    for (const [, level, dv, count, unit] of line.replace(/\s+/g, ' ').matchAll(VEHICLE_RE)) {
      const damage = VEHICLE_DAMAGE.find((d) => d === level.split(' ')[0].toLowerCase())!;
      const row: VehicleRepairRow = { name: `Vehicle Repair (${DAMAGE_NAMES[damage]})`, damage, dv: Number(dv), hours: Number(count) * (UNIT_HOURS.get(unit.toLowerCase()) ?? 0) };
      twice ||= found.has(damage);
      if (CATALOG_VALIDATORS['item-repair'](row)) found.set(damage, row);
    }
    const rows = VEHICLE_DAMAGE.flatMap((d) => found.get(d) ?? []);
    if (!twice && rows.length === VEHICLE_DAMAGE.length) return rows;
  }
  return [];
}
