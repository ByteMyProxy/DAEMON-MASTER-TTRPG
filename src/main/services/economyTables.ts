/**
 * #616: deterministic parser of the Core Rulebook's economy tables: Lifestyles and housing (PDF p.378-379) and what a new
 * character starts with (p.106, in running text), and what else #617 to #620, #622 and #623 read. No LLM and no book data here: a table with an unclear row gives no rows (#252).
 */
import { CATALOG_VALIDATORS, ECONOMY_LIMITS } from '../../shared/data/catalogGuards.js';
import { DANGER_TIERS, PRICE_CATEGORIES } from '../../shared/types/gamedata.js';
import { CYBERPUNK_ROLES } from '../../shared/types/character.js';
import type {
  CorporateHomeRow, EconomyRow, HousingRow, HustleRow, JobPayRow, LifestyleRow, MarketStockEntry, MarketStockRow, MarketTypeRow, OperatorRow, ServiceRow, StartingLivingRow, WeaponQualityRow,
} from '../../shared/types/gamedata.js';
import { MOTORPOOL_COUNT, VEHICLE_UPGRADE_COUNT, motorpoolRows, vehicleUpgradeTableRows } from './vehicleUpgradeTables.js';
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

/** #620: the Night Market has six kinds of goods, each with its d6 row and its d100 table. */
const GOODS_COUNT = 6;
/** The services list and the hospital bed (#623). */
const SERVICE_COUNT = 34;
/** The standard prices weapons of another quality are priced from (#607). */
const QUALITY_COUNT = 3;

/** What a whole Core Rulebook gives: both tables, both starts, the corporate homes, the Operator ranks, the Night Market, what jobs pay, a hustle table per Role, the services, the prices of weapon quality, and the Nomad's motorpool and vehicle upgrades (#592). */
export const CORE_ECONOMY_ROW_COUNT = [...TABLES.values()].reduce<number>((n, t) => n + t.count, START_LINES.length + CORPORATE_HOME_COUNT + OPERATOR_COUNT + 2 * GOODS_COUNT + DANGER_TIERS.length + CYBERPUNK_ROLES.length + SERVICE_COUNT + QUALITY_COUNT + MOTORPOOL_COUNT + VEHICLE_UPGRADE_COUNT);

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

interface HomeForm { name: string; form: string }
/** How a home can be written, the longest form first. */
const homeForms = (names: readonly string[]): HomeForm[] => names.flatMap((name) => {
  const full = words(name).trim();
  return [...new Set([full, full.replace(/^corporate /, '')])].flatMap((f) => [` ${f} `, ` ${f}s `]).map((form) => ({ name, form }));
}).sort((a, b) => b.form.length - a.form.length);

/** The homes a sentence names, in its order: "Corporate" may be missing there, and a name may stand in the plural. */
function homesIn(text: string, forms: readonly HomeForm[]): string[] {
  let rest = words(text);
  const found: { name: string; at: number }[] = [];
  for (const { name, form } of forms) {
    const at = rest.indexOf(form);
    if (at < 0) continue;
    if (!found.some((f) => f.name === name)) found.push({ name, at });
    rest = rest.replaceAll(form, ` ${'|'.repeat(form.length - 2)} `);
  }
  return found.sort((a, b) => a.at - b.at).map((f) => f.name);
}

function corporateRows(lines: readonly string[], rows: readonly TableRow[]): CorporateHomeRow[] {
  const forms = homeForms(rows.filter((r) => r.kind === 'housing').map((r) => r.name));
  const found = new Map<number, CorporateHomeRow>();
  for (const line of lines) {
    if (line.length > MAX_EVIDENCE_LINE_CHARS) continue;
    const rank = Number(TEAMWORK_RE.exec(line)?.[1]);
    if (!Number.isInteger(rank) || found.has(rank)) continue;
    const row: CorporateHomeRow = { name: `Corporate home from Teamwork Rank ${rank}`, kind: 'corporate-home', rank, homes: homesIn(line, forms) };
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

/** #620: the Night Market generator (PDF p.339-340): the six kinds of goods and what each shelf can have, d100 whole or not at all. */
const TYPE_HEADER = 'roll|typeofgoodssold|description';
const MAX_STOCK_LINES = 24;
const STOCK_RANGE_RE = /^(\d{1,3})-(\d{1,3})(?: |$)/;
const STOCK_BAND_RE = / of (?:exactly )?[\d,]{1,9} ?eb\b/i;
const STOCK_PRICE_RE = /\b\d{1,3}(?:,?\d{3})? ?eb\b/i;
const CATEGORY_TEXT = `\\((?:${PRICE_CATEGORIES.map((c) => c.replace('_', ' ')).join('|')})\\)`;
const STOCK_CATEGORY_RE = new RegExp(CATEGORY_TEXT, 'i');
const AFTER_CATEGORY_RE = new RegExp(`(?<=${CATEGORY_TEXT}) `, 'i');

/** The six entries of a row. The conversion can cut an entry in two or push two into one cell; what cannot be put back is no row. */
function shelfTexts(cells: readonly string[]): string[] | undefined {
  const part = (s: string, re: RegExp): string => re.exec(s)?.[0] ?? '';
  const out: string[] = [];
  let open = ''; // a price whose category comes later
  for (const piece of cells.flatMap((c) => c.split(AFTER_CATEGORY_RE)).filter((c) => c !== '')) {
    const [eb, category] = STOCK_BAND_RE.test(piece) ? ['', ''] : [part(piece, STOCK_PRICE_RE), part(piece, STOCK_CATEGORY_RE)];
    if (open !== '') {
      if (eb !== '' || category === '') return undefined;
      const price = part(open, STOCK_PRICE_RE);
      out.push(`${open.replace(price, '')} ${piece.replace(category, '')} ${price} ${category}`.replace(/\s+/g, ' ').trim());
      open = '';
    } else if (eb !== '' && category === '') open = piece;
    else if (eb === '' && category !== '') return undefined;
    else out.push(piece);
  }
  return open === '' && out.length === GOODS_COUNT ? out : undefined;
}

function marketRows(tables: readonly (readonly string[])[]): (MarketTypeRow | MarketStockRow)[] {
  let types: MarketTypeRow[] = [];
  const entries: MarketStockEntry[][] = Array.from({ length: GOODS_COUNT }, () => []);
  for (const table of tables) {
    if (entries[0].at(-1)?.to === 100) break; // whole: a later copy adds nothing
    if (table.length < 3 || table.length > MAX_STOCK_LINES || table.some((l) => l.length > MAX_EVIDENCE_LINE_CHARS) || !SEPARATOR_ROW_RE.test(table[1].trim())) continue;
    const [header, , ...body] = table.map((l) => splitCells(l).map((c) => c.replace(/\s+/g, ' ').trim()));
    if (header.map(letters).join('|') === TYPE_HEADER && types.length === 0) {
      const rows = body.map(([roll, name, description]) => ({ name, kind: 'market-type' as const, roll: Number(roll), description }));
      if (rows.length === GOODS_COUNT && rows.every((r, i) => r.roll === i + 1 && CATALOG_VALIDATORS.economy(r))) types = rows;
    } else if (types.length > 0 && /^roll(?:d100)?$/.test(letters(header[0])) && header.length === GOODS_COUNT + 1 && header.slice(1).every((h, i) => letters(h) === letters(types[i].name))) {
      for (const [first, ...rest] of body) {
        const range = STOCK_RANGE_RE.exec(first);
        const texts = range ? shelfTexts([first.slice(range[0].length), ...rest]) : undefined;
        if (!range || !texts || entries[0].length >= ECONOMY_LIMITS.entriesMax) return types;
        // The table's first line begins at 0, but two d10s give 1 to 100
        texts.forEach((text, i) => entries[i].push({ from: Math.max(1, Number(range[1])), to: Number(range[2]), text }));
      }
    }
  }
  const stock = types.map((t, i) => ({ name: `Night Market stock: ${t.name}`, kind: 'market-stock' as const, goods: t.name, entries: entries[i] }));
  return stock.every((r) => CATALOG_VALIDATORS.economy(r)) ? [...types, ...stock] : types;
}

const cellsOf = (table: readonly string[]): string[][] => table.map((l) => splitCells(l).map((c) => c.replace(/\s+/g, ' ').trim()));
const isWhole = (table: readonly string[], rows: number): boolean => table.length === rows + 2 && table.every((l) => l.length <= MAX_EVIDENCE_LINE_CHARS) && SEPARATOR_ROW_RE.test(table[1].trim());

/** #622: what a job pays by its danger (PDF p.382), all three or none. */
const JOB_HEADER = 'jobtype|explanationexample|payforjobperperson';
function jobRows(tables: readonly (readonly string[])[]): JobPayRow[] {
  for (const table of tables) {
    if (!isWhole(table, DANGER_TIERS.length)) continue;
    const [header, , ...body] = cellsOf(table);
    if (header.map(letters).join('|') !== JOB_HEADER) continue;
    const rows = body.map(([name, description, pay]) => ({ name, kind: 'job-pay', danger: DANGER_TIERS.find((t) => words(name).startsWith(` ${t} `)), description, pay: price(pay ?? '') }));
    if (rows.every((r): r is JobPayRow => CATALOG_VALIDATORS.economy(r)) && new Set(rows.map((r) => r.danger)).size === DANGER_TIERS.length) return rows;
  }
  return [];
}

/** #622: the hustle tables of the Roles (PDF p.383-386), each under the heading that names its Role; one with an unclear cell is left out. */
const HUSTLE_HEADER_RE = /^roll\|whatyoudidtomakebankthatweek\|/;
const BAND_RE = /^roleabilityrank(\d{1,2})to(\d{1,2})$/;
function hustleRow(role: HustleRow['role'], table: readonly string[]): HustleRow | undefined {
  if (!isWhole(table, 6)) return undefined;
  const [header, , ...body] = cellsOf(table);
  if (!HUSTLE_HEADER_RE.test(header.map(letters).join('|')) || body.some((cells, i) => cells.length !== header.length || cells[0] !== String(i + 1))) return undefined;
  const bands = header.slice(2).map((h) => BAND_RE.exec(letters(h))).map((m) => ({ from: Number(m?.[1]), to: Number(m?.[2]) }));
  const row = { name: `Hustle (${role})`, kind: 'hustle', role, bands, results: body.map(([, text, ...pay]) => ({ text, pay: pay.map(price) })) };
  return CATALOG_VALIDATORS.economy(row) ? row as HustleRow : undefined;
}
function hustleRows(tables: readonly (readonly string[])[], headings: readonly string[]): HustleRow[] {
  const found = new Map<HustleRow['role'], HustleRow>();
  tables.forEach((table, i) => {
    const title = headings[i].length <= 200 && headings[i].startsWith('#') ? letters(headings[i]) : '';
    const role = title.endsWith('hustle') ? CYBERPUNK_ROLES.find((r) => title === `${r.toLowerCase()}hustle`) : undefined;
    const row = role && !found.has(role) ? hustleRow(role, table) : undefined;
    if (row) found.set(row.role, row);
  });
  return CYBERPUNK_ROLES.flatMap((r) => found.get(r) ?? []);
}

/** #623: the services list (PDF p.377), whole or not at all, and the price of a hospital bed, which only the text gives (p.226). */
const SERVICE_HEADER = 'serviceentertainment|cost';
const MAX_SERVICE_LINES = 60;
const PRICED_RE = /^([\d,]{1,9} ?eb) \(([A-Za-z. ]{1,20})\)$/i;
const PER_RE = /, per (hour|night|month|job)$/i;
const TREATMENT_RE = /^hospital treatment \(DV ?(\d{1,2})\+?\)$/i;
const BED_RE = /\bbeds are ([\d,]{1,9} ?eb) \([A-Za-z. ]{1,20}\) a night\b/i;
const CATEGORY_NAMES: ReadonlySet<string> = new Set(PRICE_CATEGORIES.map(letters));

function serviceOf([name, cell = '']: readonly string[]): unknown {
  const [, eb = '', category = ''] = PRICED_RE.exec(cell) ?? [];
  const [per, dv] = [PER_RE.exec(name)?.[1].toLowerCase(), TREATMENT_RE.exec(name)?.[1]];
  return { name, kind: 'service', cost: CATEGORY_NAMES.has(letters(category)) ? price(eb) : undefined, ...(per ? { per } : {}), ...(dv ? { treatment_dv: Number(dv) } : {}) };
}
function serviceRows(lines: readonly string[], tables: readonly (readonly string[])[]): ServiceRow[] {
  for (const table of tables) {
    if (table.length > MAX_SERVICE_LINES || !isWhole(table, table.length - 2)) continue;
    const [header, , ...body] = cellsOf(table);
    if (header.map(letters).join('|') !== SERVICE_HEADER) continue;
    const rows = body.map(serviceOf);
    if (rows.length === 0 || !rows.every((r): r is ServiceRow => CATALOG_VALIDATORS.economy(r)) || new Set(rows.map((r) => letters(r.name))).size !== rows.length) continue;
    const bed = lines.flatMap((l) => (l.length <= MAX_EVIDENCE_LINE_CHARS ? price(BED_RE.exec(l)?.[1] ?? '') ?? [] : []))[0];
    return [...rows, ...(bed === undefined ? [] : [{ name: 'Hospital Bed, Per Night', kind: 'service' as const, cost: bed, per: 'night' as const, bed: true as const }])];
  }
  return [];
}

/** #607: what weapons cost in Poor and Excellent quality (PDF p.343), the first whole copy or nothing. */
const QUALITY_HEADER = 'standardqualityweaponcost|poorqualityweaponcost|excellentqualityweaponcost';
function qualityRows(tables: readonly (readonly string[])[]): WeaponQualityRow[] {
  const priced = (cell: string): number | undefined => {
    const [, eb = '', category = ''] = PRICED_RE.exec(cell) ?? [];
    return CATEGORY_NAMES.has(letters(category)) ? price(eb) : undefined;
  };
  for (const table of tables) {
    if (!isWhole(table, QUALITY_COUNT)) continue;
    const [header, , ...body] = cellsOf(table);
    if (header.map(letters).join('|') !== QUALITY_HEADER || body.some((cells) => cells.length !== header.length)) continue;
    const rows = body.map((cells) => cells.map(priced)).map(([cost, poor, excellent]) => ({ name: `Weapon quality at ${cost}eb`, kind: 'weapon-quality', cost, poor, excellent }));
    if (rows.every((r): r is WeaponQualityRow => CATALOG_VALIDATORS.economy(r)) && new Set(rows.map((r) => r.cost)).size === rows.length) return rows;
  }
  return [];
}

/** The rows of each table from the first copy that was read completely, then the starts that name rows of both. */
export function parseEconomyTables(markdown: string): EconomyRow[] {
  const lines = markdown.split('\n');
  const found = new Map<TableRow['kind'], TableRow[]>();
  const tables: string[][] = [];
  const headings: string[] = []; // the line before each table
  let before = '';
  for (let i = 0; i < lines.length; i++) {
    if (!lines[i].trimStart().startsWith('|')) {
      if (lines[i].trim() !== '' && !PAGE_LINE_RE.test(lines[i])) before = lines[i];
      continue;
    }
    let end = i + 1;
    while (end < lines.length && lines[end].trimStart().startsWith('|')) end++;
    const table = lines.slice(i, end);
    tables.push(table);
    headings.push(before);
    before = '';
    const rows = tableRows(table);
    i = end - 1;
    if (rows.length > 0 && !found.has(rows[0].kind)) found.set(rows[0].kind, rows);
  }
  const rows = [...TABLES.values()].flatMap((t) => found.get(t.kind) ?? []);
  return [...rows, ...startRows(lines, rows), ...corporateRows(lines, rows), ...operatorRows(lines), ...marketRows(tables), ...jobRows(tables), ...hustleRows(tables, headings), ...serviceRows(lines, tables), ...qualityRows(tables), ...motorpoolRows(tables), ...vehicleUpgradeTableRows(lines, tables, headings)];
}
