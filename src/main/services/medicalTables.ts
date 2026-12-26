/**
 * #556: deterministic parser of the medical procedures the Core Rulebook prints as tables (PDF p.227-232): therapy, what
 * installing cyberware takes, bodysculpting and mental trauma. No LLM and no book data here: a table that cannot be read
 * completely gives no rows (#252).
 */
import { CATALOG_VALIDATORS } from '../../shared/data/catalogGuards.js';
import {
  INSTALL_VENUES, SCULPT_TYPES, THERAPY_KINDS, type InstallServiceRow, type InstallVenue, type MedicalServiceKind, type MedicalServiceRow,
  type SculptServiceRow, type TherapyServiceRow, type TraumaServiceRow,
} from '../../shared/types/gamedata.js';
import { MAX_EVIDENCE_LINE_CHARS, SEPARATOR_ROW_RE, splitCells } from './extractorRules.js';

const letters = (s: string): string => s.toLowerCase().replace(/[^a-z0-9]/g, '');
const titled = (s: string): string => s[0].toUpperCase() + s.slice(1);
const num = (s: string): number => Number(s.replaceAll(',', ''));

const PRICE = '(\\d{1,3}(?:,\\d{3}){1,2}|\\d{1,7}) ?eb\\b';
const PRICE_RE = new RegExp(`(?<![\\d,])${PRICE}`, 'gi');
const MATERIALS_RE = new RegExp(`\\bmaterials are ${PRICE}`, 'gi');
const DV_RE = /\bDV ?(\d{1,2})\b/gi;
const DICE_RE = /\b(\d{1,2})d6\b/gi;
const NONE_CELL_RE = /^N\/A$/i;

/** What `re` finds in the text, when it finds exactly one. */
function only(text: string, re: RegExp): string | undefined {
  const found = [...text.matchAll(re)];
  return found.length === 1 ? found[0][1] : undefined;
}

/** The one DV and the one price of a row, wherever in it they stand; with `materials` their price too, read first. */
function terms(cells: readonly string[], materials: boolean): { dv: number; cost: number; materials: number } | undefined {
  const text = cells.join(' | ');
  const bought = only(text, MATERIALS_RE);
  if (materials !== (bought !== undefined)) return undefined;
  const rest = text.replace(MATERIALS_RE, ' ');
  const dv = only(rest, DV_RE);
  const cost = only(rest, PRICE_RE);
  return dv === undefined || cost === undefined ? undefined : { dv: Number(dv), cost: num(cost), materials: bought === undefined ? 0 : num(bought) };
}

/** The one of these words that is a word of the row. */
function wordOf<T extends string>(text: string, words: readonly T[]): T | undefined {
  const found = words.filter((w) => new RegExp(`\\b${w}\\b`, 'i').test(text));
  return found.length === 1 ? found[0] : undefined;
}

function therapyRow(cells: readonly string[]): TherapyServiceRow | undefined {
  const name = letters(cells[0]);
  const therapy = THERAPY_KINDS.find((k) => name === (k === 'addiction' ? k : `${k}humanityloss`));
  const t = terms(cells, true);
  if (!therapy || !t) return undefined;
  const dice = only(cells.slice(1).join(' | '), DICE_RE);
  if ((dice === undefined) !== (therapy === 'addiction')) return undefined;
  return {
    name: `Therapy (${therapy === 'addiction' ? 'Addiction' : `${titled(therapy)} Humanity Loss`})`, kind: 'therapy', therapy, ...t,
    ...(dice === undefined ? {} : { dice: `${dice}d6` }),
  };
}

function installRow(cells: readonly string[]): InstallServiceRow | undefined {
  const venue = wordOf(cells.join(' | '), INSTALL_VENUES);
  const t = terms(cells, false);
  return venue && t ? { name: `Cyberware Installation (${titled(venue)})`, kind: 'install', venue, dv: t.dv, cost: t.cost } : undefined;
}

function sculptRow(cells: readonly string[]): SculptServiceRow | undefined {
  const sculpt = SCULPT_TYPES.find((s) => letters(cells[0]) === s);
  const rest = cells.slice(1);
  const venue = wordOf(rest.join(' | '), INSTALL_VENUES);
  const t = terms(rest, true);
  const dice = only(rest.join(' | '), DICE_RE);
  const none = rest.filter((c) => NONE_CELL_RE.test(c)).length === 1;
  if (!sculpt || !venue || !t || (dice === undefined) !== none) return undefined;
  return { name: `Bodysculpting (${titled(sculpt)})`, kind: 'bodysculpt', sculpt, venue, ...t, ...(dice === undefined ? {} : { humanity_loss: `${dice}d6` }) };
}

function traumaRow([name, description, loss]: readonly string[]): TraumaServiceRow | undefined {
  const dice = /^(\d{1,2})d6$/i.exec(loss)?.[1];
  return dice === undefined ? undefined : { name, kind: 'trauma', description, humanity_loss: `${dice}d6` };
}

const TRAUMA_ROWS = 4;

/** Header of each table (letters only), how many rows it has and how one is read. */
const TABLES: ReadonlyMap<string, { kind: MedicalServiceKind; count: number; read: (cells: readonly string[]) => MedicalServiceRow | undefined }> = new Map([
  ['therapy|description|cost|effect|medicaltechdv', { kind: 'therapy' as const, count: THERAPY_KINDS.length, read: therapyRow }],
  ['typicalinstallation|surgerydvmedtechonly|costtoinstallatahospital', { kind: 'install' as const, count: INSTALL_VENUES.length, read: installRow }],
  ['bodysculpting|installation|cost|humanityloss|surgerydvmedtechonly', { kind: 'bodysculpt' as const, count: SCULPT_TYPES.length, read: sculptRow }],
  ['typeoftrauma|exampleoftrauma|humanityloss', { kind: 'trauma' as const, count: TRAUMA_ROWS, read: traumaRow }],
]);

/** What a whole Core Rulebook gives: every kind complete. */
export const CORE_MEDICAL_ROW_COUNT = [...TABLES.values()].reduce((n, t) => n + t.count, 0);

const MAX_TABLE_LINES = 12;

function tableRows(table: readonly string[]): MedicalServiceRow[] {
  if (table.length < 3 || table.length > MAX_TABLE_LINES || table.some((l) => l.length > MAX_EVIDENCE_LINE_CHARS) || !SEPARATOR_ROW_RE.test(table[1].trim())) return [];
  const [header, , ...body] = table.map((l) => splitCells(l).map((c) => c.replace(/\s+/g, ' ')));
  const shape = TABLES.get(header.map(letters).join('|'));
  if (!shape || body.length !== shape.count || body.some((cells) => cells.length !== header.length)) return [];
  const rows = body.map(shape.read);
  return rows.every((r): r is MedicalServiceRow => r !== undefined && CATALOG_VALIDATORS['medical-services'](r))
    && new Set(rows.map((r) => letters(r.name))).size === rows.length ? rows : [];
}

/** The rows of each kind from the first table of its shape that was read completely. */
export function parseMedicalTables(markdown: string): MedicalServiceRow[] {
  const lines = markdown.split('\n');
  const found = new Map<MedicalServiceKind, MedicalServiceRow[]>();
  for (let i = 0; i < lines.length; i++) {
    if (!lines[i].trimStart().startsWith('|')) continue;
    let end = i + 1;
    while (end < lines.length && lines[end].trimStart().startsWith('|')) end++;
    const rows = tableRows(lines.slice(i, end));
    i = end - 1;
    if (rows.length > 0 && !found.has(rows[0].kind)) found.set(rows[0].kind, rows);
  }
  return [...TABLES.values()].flatMap((t) => found.get(t.kind) ?? []);
}
