/**
 * #495: reads what an Item Repair takes per Price Category (Core Rulebook PDF p.141): one printed sentence with a clause per
 * category. No LLM and no book data here: unless all eight categories are there exactly once, nothing is read (#252).
 */
import { CATALOG_VALIDATORS } from '../../shared/data/catalogGuards.js';
import { PRICE_CATEGORIES, type ItemRepairRow, type PriceCategory } from '../../shared/types/gamedata.js';

/** A line longer than this is not the sentence. */
const MAX_LINE_CHARS = 2000;
/** `<category>[/<category>] : DVn , n Unit(s)[ per n,nnneb]`, on text with single spaces. Bounded runs. */
const CLAUSE_RE = /([A-Za-z][A-Za-z/ ]{0,40}): ?DV ?(\d{1,2}) ?, ?(\d{1,3}) (hour|day|week|month)s?(?: per ([\d,]{1,9}) ?eb)?/gi;
/** A month is 30 days (our convention; the book does not say). */
const UNIT_HOURS: ReadonlyMap<string, number> = new Map([['hour', 1], ['day', 24], ['week', 168], ['month', 720]]);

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
