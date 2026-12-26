/**
 * #519: reads the two tables that give the DV of a ranged attack by weapon type and range (Core Rulebook PDF p.173-174): single
 * shots and Autofire. No LLM and no book data here: a table with one cell that cannot be read gives no rows (#252).
 */
import { CATALOG_VALIDATORS } from '../../shared/data/catalogGuards.js';
import { RANGE_MODES, meaningNameKey, type RangeBand, type RangeMode, type RangeTableRow } from '../../shared/types/gamedata.js';
import { MAX_EVIDENCE_LINE_CHARS, SEPARATOR_ROW_RE, splitCells } from './extractorRules.js';

const HEADING_RE = /^#{1,6} (.{1,200})$/;
const PAGE_RE = /^Page \d{1,5}$/i;
const BAND_RE = /^(\d{1,4}) ?to ?(\d{1,4}) ?m ?\/ ?y(?:ar)?ds?$/i;
const DV_RE = /^(?:DV ?)?(\d{1,2})$/i;
const NONE_RE = /^N ?\/ ?A$/i;
const MAX_TABLE_LINES = 32;

/** What a whole Core Rulebook gives: eight weapon types for a single shot, two for Autofire. */
export const CORE_RANGE_ROW_COUNT = 10;

/** Which of the two tables stands under this heading. */
function modeOf(heading: string): RangeMode | null {
  if (!/\bDVs?\b/i.test(heading) || !/\brange\b/i.test(heading)) return null;
  return /\bautofi ?re\b/i.test(heading) ? 'autofire' : 'single';
}

function tableRows(table: readonly string[], mode: RangeMode): RangeTableRow[] {
  if (table.length < 3 || table.length > MAX_TABLE_LINES || table.some((l) => l.length > MAX_EVIDENCE_LINE_CHARS) || !SEPARATOR_ROW_RE.test(table[1].trim())) return [];
  const [header, , ...body] = table.map((l) => splitCells(l).map((c) => c.replace(/\s+/g, ' ').trim()));
  if (!/^weapon ?type$/i.test(header[0])) return [];
  const spans = header.slice(1).map((c) => BAND_RE.exec(c));
  const rows: RangeTableRow[] = [];
  for (const cells of body) {
    if (cells.length !== header.length) return [];
    const bands: RangeBand[] = [];
    for (const [i, span] of spans.entries()) {
      const dv = DV_RE.exec(cells[i + 1])?.[1];
      if (!span || (dv === undefined && !NONE_RE.test(cells[i + 1]))) return [];
      bands.push({ from: Number(span[1]), to: Number(span[2]), dv: dv === undefined ? null : Number(dv) });
    }
    const weapon = cells[0].replace(/ ?& ?/g, ' & ');
    const row: RangeTableRow = { name: `${mode === 'autofire' ? 'Autofire' : 'Single Shot'} Range (${weapon})`, mode, weapon, bands };
    if (!CATALOG_VALIDATORS['range-table'](row)) return [];
    rows.push(row);
  }
  return new Set(rows.map((r) => meaningNameKey(r.weapon))).size === rows.length ? rows : [];
}

/** The rows of each table, from the first one under its heading that was read completely. */
export function parseRangeTables(markdown: string): RangeTableRow[] {
  const lines = markdown.split('\n');
  const found = new Map<RangeMode, RangeTableRow[]>();
  let mode: RangeMode | null = null;
  for (let i = 0; i < lines.length; i++) {
    const heading = lines[i].length <= 220 ? HEADING_RE.exec(lines[i])?.[1].trim() : undefined;
    if (heading !== undefined && !PAGE_RE.test(heading)) mode = modeOf(heading);
    if (!lines[i].trimStart().startsWith('|')) continue;
    let end = i + 1;
    while (end < lines.length && lines[end].trimStart().startsWith('|')) end++;
    if (mode !== null && !found.has(mode)) {
      const rows = tableRows(lines.slice(i, end), mode);
      if (rows.length > 0) found.set(mode, rows);
    }
    i = end - 1;
  }
  return RANGE_MODES.flatMap((m) => found.get(m) ?? []);
}
