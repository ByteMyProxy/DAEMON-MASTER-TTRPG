/**
 * #616: deterministic parser of the Core Rulebook's economy tables: Lifestyles and housing (PDF p.378-379) and what a new
 * character starts with (p.106, in running text). No LLM and no book data here: a table with an unclear row gives no rows (#252).
 */
import { CATALOG_VALIDATORS } from '../../shared/data/catalogGuards.js';
import { PRICE_CATEGORIES } from '../../shared/types/gamedata.js';
import type { CorporateHomeRow, EconomyRow, HousingRow, LifestyleRow, OperatorRow, StartingLivingRow } from '../../shared/types/gamedata.js';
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

/** #617: "At Teamwork Rank N, ..." (PDF p.154); only the sentences that name a home count. */
const TEAMWORK_RE = /^[^a-z0-9]{0,8}At Teamwork Rank[ \t*]{1,8}(\d{1,2})\b/i;
const CORPORATE_HOME_COUNT = 3;

/** #619: the six headings of the Operator ranks (PDF p.161-162). */
const OPERATOR_RE = /^operatorranks?(\d{1,2})(?:and(\d{1,2}))?$/;
const OPERATOR_COUNT = 6;
const MAX_OPERATOR_LINES = 40;
const PAGE_LINE_RE = /^## Page \d{1,5}$/;

/** What a whole Core Rulebook gives: both tables, both starts, the corporate homes and the Operator ranks. */
export const CORE_ECONOMY_ROW_COUNT = [...TABLES.values()].reduce<number>((n, t) => n + t.count, START_LINES.length + CORPORATE_HOME_COUNT + OPERATOR_COUNT);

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

/** The homes a sentence names, in its order: "Corporate" may be missing there, and a name may stand in the plural. */
function homesIn(text: string, names: readonly string[]): string[] {
  let rest = words(text);
  const found: { name: string; at: number }[] = [];
  const forms = names.flatMap((name) => {
    const full = words(name).trim();
    return [...new Set([full, full.replace(/^corporate /, '')])].flatMap((f) => [` ${f} `, ` ${f}s `]).map((form) => ({ name, form }));
  });
  for (const { name, form } of forms.sort((a, b) => b.form.length - a.form.length)) {
    const at = rest.indexOf(form);
    if (at < 0) continue;
    if (!found.some((f) => f.name === name)) found.push({ name, at });
    rest = rest.replaceAll(form, ` ${'|'.repeat(form.length - 2)} `);
  }
  return found.sort((a, b) => a.at - b.at).map((f) => f.name);
}

function corporateRows(lines: readonly string[], rows: readonly TableRow[]): CorporateHomeRow[] {
  const names = rows.filter((r) => r.kind === 'housing').map((r) => r.name);
  const found = new Map<number, CorporateHomeRow>();
  for (const line of lines) {
    if (line.length > MAX_EVIDENCE_LINE_CHARS) continue;
    const rank = Number(TEAMWORK_RE.exec(line)?.[1]);
    if (!Number.isInteger(rank) || found.has(rank)) continue;
    const row: CorporateHomeRow = { name: `Corporate home from Teamwork Rank ${rank}`, kind: 'corporate-home', rank, homes: homesIn(line, names) };
    if (CATALOG_VALIDATORS.economy(row)) found.set(rank, row);
  }
  return [...found.values()].sort((a, b) => a.rank - b.rank);
}

/** The text after "<label> :" up to the next of these labels. */
function labelled(text: string, label: string, ends: readonly string[]): string {
  const places = (t: string, l: string): number[] => [`${l} :`, `${l}:`].map((s) => t.indexOf(s)).filter((i) => i >= 0);
  const starts = places(text, label);
  if (starts.length === 0) return '';
  const rest = text.slice(text.indexOf(':', Math.min(...starts)) + 1);
  const cuts = ends.flatMap((e) => places(rest, e));
  return rest.slice(0, cuts.length > 0 ? Math.min(...cuts) : undefined);
}

/** The highest price category a sentence names. */
function highestCategory(text: string): OperatorRow['reach'] {
  let rest = words(text);
  const found = [...PRICE_CATEGORIES].sort((a, b) => b.length - a.length).filter((c) => {
    const name = words(c);
    if (!rest.includes(name)) return false;
    rest = rest.replaceAll(name, ' | ');
    return true;
  });
  return [...PRICE_CATEGORIES].reverse().find((c) => found.includes(c));
}

function operatorRow(from: number, to: number, text: string): OperatorRow | undefined {
  const sentences = labelled(text, 'Reach', ['Haggle', 'Grease']).split('. ');
  const pieces = sentences.filter((s) => letters(s).includes('piecebypiece'));
  const reach = pieces.length === 1 ? highestCategory(pieces[0]) : undefined;
  // Without a reach of its own a rank speaks of its Night Market only; anything else was not read
  if (reach === undefined && (pieces.length > 0 || !sentences.every((s) => s.trim() === '' || words(s).includes(' night market ')))) return undefined;
  const market = sentences.some((s) => words(s).includes(' set up a night market '));
  const percent = /\b(\d{1,2})% more or less than market price\b/.exec(labelled(text, 'Haggle', ['Grease']))?.[1];
  const row: OperatorRow = {
    name: `Operator Rank ${from === to ? from : `${from}-${to}`}`, kind: 'operator', from, to,
    ...(reach ? { reach } : {}), ...(market ? { night_market: true as const } : {}), ...(percent ? { haggle_percent: Number(percent) } : {}),
  };
  return CATALOG_VALIDATORS.economy(row) ? row : undefined;
}

/** All ten ranks, each once and in order, or none: a rank that is missing would quietly count as the one below. */
function operatorRows(lines: readonly string[]): OperatorRow[] {
  const rows: OperatorRow[] = [];
  for (let i = 0; i < lines.length; i++) {
    if (!lines[i].startsWith('#') || lines[i].length > 200) continue;
    const ranks = OPERATOR_RE.exec(letters(lines[i]));
    if (!ranks) continue;
    const body: string[] = [];
    while (i + 1 < lines.length && body.length < MAX_OPERATOR_LINES && (!lines[i + 1].startsWith('#') || PAGE_LINE_RE.test(lines[i + 1]))) {
      const line = lines[++i];
      if (!line.startsWith('#')) body.push(line.slice(0, MAX_EVIDENCE_LINE_CHARS));
    }
    const from = Number(ranks[1]);
    const row = operatorRow(from, Number(ranks[2] ?? from), body.join(' ').replace(/\s+/g, ' '));
    if (!row || row.from !== (rows.at(-1)?.to ?? 0) + 1) return [];
    rows.push(row);
  }
  return rows.at(-1)?.to === 10 ? rows : [];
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
  return [...rows, ...startRows(lines, rows), ...corporateRows(lines, rows), ...operatorRows(lines)];
}
