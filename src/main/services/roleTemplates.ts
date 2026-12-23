/**
 * #484: deterministic parser of the role templates the guided creation methods use (Core Rulebook PDF p.74-78). No LLM
 * and no book data here: a table that cannot be read completely is left out, never repaired (#252).
 */
import { CHARACTER_STATS, ROLE_TEMPLATE_STAT } from '../../shared/data/catalogGuards.js';
import { ROLE_STAT_ROLLS, type RoleTemplate } from '../../shared/types/gamedata.js';
import { CYBERPUNK_ROLES, type CharacterStats, type CyberpunkRole } from '../../shared/types/character.js';
import { MAX_EVIDENCE_LINE_CHARS, SEPARATOR_ROW_RE, splitCells } from './extractorRules.js';

/** Characters of the label line above a table that are read for a role name. */
const LABEL_MAX_CHARS = 200;
const CELL_INT_RE = /^\d{1,2}$/;
const ROLE_BY_LETTERS: ReadonlyMap<string, CyberpunkRole> = new Map(CYBERPUNK_ROLES.map((r) => [r.toLowerCase(), r]));

/** The role a label line names, when it holds nothing else (glyphs, heading marks and case are ignored). */
function labelRole(line: string): CyberpunkRole | undefined {
  return line.length > LABEL_MAX_CHARS ? undefined : ROLE_BY_LETTERS.get(line.toLowerCase().replace(/[^a-z]/g, ''));
}

/** Column index of each STAT when the header is `Roll` plus exactly the ten STATs, else undefined. */
function statColumns(header: readonly string[]): Map<string, number> | undefined {
  if (header.length !== CHARACTER_STATS.length + 1 || header[0].toLowerCase() !== 'roll') return undefined;
  const columns = new Map(header.map((h, i) => [h.toUpperCase(), i]));
  return CHARACTER_STATS.every((s) => columns.has(s)) ? columns : undefined;
}

function intCell(cell: string | undefined): number | undefined {
  return cell !== undefined && CELL_INT_RE.test(cell) ? Number(cell) : undefined;
}

/**
 * One row per role whose STAT table was read completely: the nearest non-blank line above the table names the role, the
 * header is `Roll` plus the ten STATs, and rolls 1-10 each appear once with ten whole numbers in range. The first
 * complete table of a role wins. A table without a role line (the book's worked examples) is not a template.
 */
export function parseRoleStatTables(markdown: string): RoleTemplate[] {
  const lines = markdown.split('\n');
  const found = new Map<CyberpunkRole, RoleTemplate>();
  let label = '';
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (line.length > MAX_EVIDENCE_LINE_CHARS) { label = ''; continue; }
    if (!line.trimStart().startsWith('|')) {
      if (line.trim() !== '') label = line;
      continue;
    }
    // A pipe table: read it to its end whatever it is.
    const start = i;
    while (i + 1 < lines.length && lines[i + 1].trimStart().startsWith('|')) i++;
    const role = labelRole(label);
    label = '';
    if (!role || found.has(role)) continue;
    const table = lines.slice(start, i + 1);
    if (table.length !== ROLE_STAT_ROLLS + 2 || table.some((l) => l.length > MAX_EVIDENCE_LINE_CHARS)
      || !SEPARATOR_ROW_RE.test(table[1].trim())) continue;
    const columns = statColumns(splitCells(table[0]));
    if (!columns) continue;
    const rows = table.slice(2).map((l, n): CharacterStats | undefined => {
      const cells = splitCells(l);
      if (cells.length !== CHARACTER_STATS.length + 1 || intCell(cells[0]) !== n + 1) return undefined;
      const values = CHARACTER_STATS.map((s) => intCell(cells[columns.get(s)!]));
      if (values.some((v) => v === undefined || v < ROLE_TEMPLATE_STAT.min || v > ROLE_TEMPLATE_STAT.max)) return undefined;
      return Object.fromEntries(CHARACTER_STATS.map((s, k) => [s, values[k]])) as unknown as CharacterStats;
    });
    if (rows.some((r) => r === undefined)) continue;
    found.set(role, { name: `${role} STAT template`, role, kind: 'stats', rows: rows as CharacterStats[] });
  }
  return [...found.values()];
}
