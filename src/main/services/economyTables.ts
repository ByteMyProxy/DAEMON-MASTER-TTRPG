/**
 * #616: deterministic parser of the Core Rulebook's economy tables: Lifestyles and housing (PDF p.378-379) and what a new
 * character starts with (p.106, in running text). No LLM and no book data here: a table with an unclear row gives no rows (#252).
 */
import { CATALOG_VALIDATORS } from '../../shared/data/catalogGuards.js';
import type { EconomyRow, HousingRow, LifestyleRow, StartingLivingRow } from '../../shared/types/gamedata.js';
import { MAX_EVIDENCE_LINE_CHARS, SEPARATOR_ROW_RE, splitCells } from './extractorRules.js';

const letters = (s: string): string => s.toLowerCase().replace(/[^a-z0-9]/g, '');
const words = (s: string): string => ` ${s.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim()} `;

const PRICE_RE = /^(\d{1,3}(?:,\d{3}){1,2}|\d{1,7}) ?eb$/i;
const NONE_RE = /^N\/A$/i;
const CORPORATE_RE = /\bCorp(?:oration)?\b/i;

const price = (cell: string): number | undefined => {
  const found = PRICE_RE.exec(cell)?.[1];
  return found === undefined ? undefined : Number(found.replaceAll(',', ''));
};

function lifestyleOf([name, description, cell]: readonly string[]): LifestyleRow | undefined {
  const cost = price(cell);
  return cost === undefined || description === '' ? undefined : { name, kind: 'lifestyle', description, cost };
}

/** A price the book prints wrongly is left out: the home cannot be bought until a correction adds it. */
function housingOf([name, rentCell, buyCell]: readonly string[]): HousingRow | undefined {
  const corporate = CORPORATE_RE.test(rentCell);
  const rent = corporate || NONE_RE.test(rentCell) ? null : price(rentCell);
  const buy = NONE_RE.test(buyCell) ? null : price(buyCell);
  if (rent === undefined || (buy === undefined && !/\d/.test(buyCell))) return undefined;
  return { name, kind: 'housing', rent, ...(buy === undefined ? {} : { price: buy }), ...(corporate ? { corporate: true as const } : {}) };
}

type TableRow = LifestyleRow | HousingRow;
/** Header of each table (letters only), how many rows the Core Rulebook has in it and how one is read. */
const TABLES: ReadonlyMap<string, { kind: TableRow['kind']; count: number; read: (cells: readonly string[]) => TableRow | undefined }> = new Map([
  ['lifestyle|whatitentails|monthlycost', { kind: 'lifestyle' as const, count: 4, read: lifestyleOf }],
  ['realestate|costtorentpermonth|costtobuy', { kind: 'housing' as const, count: 11, read: housingOf }],
]);

const START_LINES = [
  ['everyone', /\bif you aren['’]t an Exec\b/i],
  ['exec', /\bif you are an Exec\b/i],
] as const;

/** What a whole Core Rulebook gives: both tables and both starts. */
export const CORE_ECONOMY_ROW_COUNT = [...TABLES.values()].reduce<number>((n, t) => n + t.count, START_LINES.length);

const MAX_TABLE_LINES = 16;

function tableRows(table: readonly string[]): TableRow[] {
  if (table.length < 3 || table.length > MAX_TABLE_LINES || table.some((l) => l.length > MAX_EVIDENCE_LINE_CHARS) || !SEPARATOR_ROW_RE.test(table[1].trim())) return [];
  const [header, , ...body] = table.map((l) => splitCells(l).map((c) => c.replace(/\s+/g, ' ').trim()));
  const shape = TABLES.get(header.map(letters).join('|'));
  if (!shape || body.length !== shape.count || body.some((cells) => cells.length !== header.length)) return [];
  const rows = body.map(shape.read);
  return rows.every((r): r is TableRow => r !== undefined && CATALOG_VALIDATORS.economy(r))
    && new Set(rows.map((r) => letters(r.name))).size === rows.length ? rows : [];
}

/** The one of these names the text has; a name inside a longer one that is there does not count. */
function onlyName(text: string, names: readonly string[]): string | undefined {
  let rest = words(text);
  const found: string[] = [];
  for (const name of [...names].sort((a, b) => b.length - a.length)) {
    if (!rest.includes(words(name))) continue;
    found.push(name);
    rest = rest.replaceAll(words(name), ' | ');
  }
  return found.length === 1 ? found[0] : undefined;
}

function startRows(lines: readonly string[], rows: readonly TableRow[]): StartingLivingRow[] {
  const names = (kind: TableRow['kind']): string[] => rows.filter((r) => r.kind === kind).map((r) => r.name);
  const [homes, tiers] = [names('housing'), names('lifestyle')];
  return START_LINES.flatMap(([who, re]) => {
    for (const line of lines) {
      if (line.length > MAX_EVIDENCE_LINE_CHARS || !re.test(line)) continue;
      const [housing, lifestyle] = [onlyName(line, homes), onlyName(line, tiers)];
      if (housing && lifestyle) return [{ name: `Starting home and Lifestyle (${who === 'exec' ? 'Exec' : 'everyone else'})`, kind: 'start' as const, who, housing, lifestyle }];
    }
    return [];
  });
}

/** The rows of each table from the first copy that was read completely, then the starts that name rows of both. */
export function parseEconomyTables(markdown: string): EconomyRow[] {
  const lines = markdown.split('\n');
  const found = new Map<TableRow['kind'], TableRow[]>();
  for (let i = 0; i < lines.length; i++) {
    if (!lines[i].trimStart().startsWith('|')) continue;
    let end = i + 1;
    while (end < lines.length && lines[end].trimStart().startsWith('|')) end++;
    const rows = tableRows(lines.slice(i, end));
    i = end - 1;
    if (rows.length > 0 && !found.has(rows[0].kind)) found.set(rows[0].kind, rows);
  }
  const rows = [...TABLES.values()].flatMap((t) => found.get(t.kind) ?? []);
  return [...rows, ...startRows(lines, rows)];
}
