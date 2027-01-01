/**
 * #604: reads the Clip Chart (Core Rulebook PDF p.345): the rounds that an Extended and a Drum Magazine hold, by weapon type. No LLM and no
 * book data here: a chart with one cell that cannot be read is no chart (#252). Linear: every line is capped before it is split.
 */
import { CLIP_SIZE_LIMITS } from '../../shared/data/catalogGuards.js';
import { clipColumn, type ClipSize } from '../../shared/data/attachments.js';
import { wordsOf } from '../../shared/combat/rangeTable.js';
import { asObject } from '../../shared/utils/rawObject.js';
import { MAX_EVIDENCE_LINE_CHARS, SEPARATOR_ROW_RE, splitCells } from './extractorRules.js';

export type ClipChart = ReadonlyMap<'Extended' | 'Drum', ClipSize[]>;
const COLUMNS = ['standard', 'extended', 'drum'];
const SIZE_RE = /^\d{1,3}$/;

/** The columns in their order, when the header is that of the chart and nothing else. */
function columnsOf(line: string): string[] | null {
  const [first, ...rest] = splitCells(line).map((c) => c.trim().toLowerCase());
  const known = first === 'type' && rest.length > 0 && rest.length <= COLUMNS.length && rest.every((c) => COLUMNS.includes(c)) && new Set(rest).size === rest.length;
  return known && (rest.includes('extended') || rest.includes('drum')) ? rest : null;
}

function readChart(columns: readonly string[], body: readonly string[]): ClipChart | null {
  if (body.length === 0 || body.length > CLIP_SIZE_LIMITS.entries) return null;
  const chart = new Map<'Extended' | 'Drum', ClipSize[]>([...(columns.includes('extended') ? [['Extended', []] as ['Extended', ClipSize[]]] : []), ...(columns.includes('drum') ? [['Drum', []] as ['Drum', ClipSize[]]] : [])]);
  const seen = new Set<string>();
  for (const line of body) {
    const [type, ...sizes] = splitCells(line).map((c) => c.trim());
    // The PDF conversion can lose the space of a name ("HeavySMG")
    const weapon = type.replace(/([a-z])([A-Z])/g, '$1 $2').replace(/\s+/g, ' ');
    const key = wordsOf(weapon).join(' ');
    if (key === '' || seen.has(key) || weapon.length > CLIP_SIZE_LIMITS.name || sizes.length !== columns.length) return null;
    seen.add(key);
    for (const [i, cell] of sizes.entries()) {
      const size = SIZE_RE.test(cell) ? Number(cell) : 0;
      if (size < 1 || size > CLIP_SIZE_LIMITS.size) return null;
      if (columns[i] === 'extended') chart.get('Extended')!.push({ weapon, size });
      if (columns[i] === 'drum') chart.get('Drum')!.push({ weapon, size });
    }
  }
  return chart;
}

/** The first chart that was read completely; empty without one. */
export function parseClipChart(markdown: string): ClipChart {
  const lines = markdown.split('\n');
  for (let i = 0; i + 2 < lines.length; i++) {
    if (!lines[i].startsWith('|') || lines[i].length > MAX_EVIDENCE_LINE_CHARS || !/^\| *type *\|/i.test(lines[i])) continue;
    const columns = columnsOf(lines[i]);
    if (!columns || lines[i + 1].length > MAX_EVIDENCE_LINE_CHARS || !SEPARATOR_ROW_RE.test(lines[i + 1].trim())) continue;
    let end = i + 2;
    while (end < lines.length && lines[end].startsWith('|') && end - i <= CLIP_SIZE_LIMITS.entries + 3) end++;
    const body = lines.slice(i + 2, end);
    const chart = body.some((l) => l.length > MAX_EVIDENCE_LINE_CHARS) ? null : readChart(columns, body);
    if (chart) return chart;
  }
  return new Map();
}

/** The sizes go onto the attachments whose text names their column; nobody else supplies them (the LLM's are dropped). */
export function withClipSizes(rows: readonly unknown[], chart: ClipChart): unknown[] {
  return rows.map((row) => {
    if (typeof row !== 'object' || asObject(row) === null) return row;
    const { clip_sizes: _llm, ...own } = row as Record<string, unknown>;
    const column = clipColumn(own);
    const sizes = column && chart.get(column);
    return sizes ? { ...own, clip_sizes: sizes } : own;
  });
}
