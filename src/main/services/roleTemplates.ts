/**
 * #484, #485: deterministic parsers of the role templates the guided creation methods use (Core Rulebook PDF p.74-78,
 * p.87-90). No LLM and no book data here: a table that cannot be read completely is left out, never repaired (#252).
 */
import { CATALOG_VALIDATORS, CHARACTER_STATS, ROLE_TEMPLATE_STAT } from '../../shared/data/catalogGuards.js';
import { BASIC_SKILLS } from '../../shared/data/creationRules.js';
import { normSkillName } from '../../shared/rules/improvement.js';
import { ROLE_SKILL_COUNT, ROLE_STAT_ROLLS, type RoleTemplate, type TemplateSkill } from '../../shared/types/gamedata.js';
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

/** Lines of the pipe table that starts at `start`, whatever it is. */
function tableAt(lines: readonly string[], start: number): string[] {
  let end = start + 1;
  while (end < lines.length && lines[end].trimStart().startsWith('|')) end++;
  return lines.slice(start, end);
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
    const table = tableAt(lines, i);
    i += table.length - 1;
    const role = labelRole(label);
    label = '';
    if (!role || found.has(role)) continue;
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

/** The roles a header row names, each role's repeated or empty cells counted once; undefined with any other cell. */
function headerRoles(header: readonly string[]): CyberpunkRole[] | undefined {
  const roles: CyberpunkRole[] = [];
  for (const cell of header) {
    if (cell === '') continue;
    const role = labelRole(cell);
    if (!role) return undefined;
    if (roles.at(-1) === role) continue;
    if (roles.includes(role)) return undefined;
    roles.push(role);
  }
  return roles.length > 0 ? roles : undefined;
}

/** `Resist Torture/ Drugs` -> `Resist Torture/Drugs`; the `(x2)` and `(choose 1)` notes are dropped. */
function skillCellName(text: string): string {
  return text.replace(/\(x2\)$/i, '').replace(/\(choose 1\)$/i, '').replace(/\/ +/g, '/').trim();
}

/**
 * The name and level pairs of a row. Docling can shift or split cells, so a row is read in order: text is joined until a
 * whole number ends the pair. A missing level joins two names and the row then has too few pairs.
 */
function skillPairs(cells: readonly string[]): TemplateSkill[] | undefined {
  const pairs: TemplateSkill[] = [];
  let name = '';
  for (const raw of cells) {
    const cell = raw.replaceAll('*', '').trim();
    if (cell === '') continue;
    const level = intCell(cell);
    if (level === undefined) { name = name ? `${name} ${cell}` : cell; continue; }
    if (name === '') return undefined;
    pairs.push({ name: skillCellName(name), level });
    name = '';
  }
  return name === '' ? pairs : undefined;
}

/**
 * #485: one row per role whose Streetrat skill list was read completely (Core Rulebook PDF p.87-88; the Edgerunner uses
 * the same list, p.89-90). A table holds several roles side by side: the first row names them, the second is `Skill`,
 * `Lvl` per role, then come `ROLE_SKILL_COUNT` rows with one pair per role. A list must hold every Basic Skill. The
 * first complete list of a role wins. A bare specialisation base (`Science`) means the player picks one.
 */
export function parseRoleSkillTables(markdown: string): RoleTemplate[] {
  const lines = markdown.split('\n');
  const found = new Map<CyberpunkRole, RoleTemplate>();
  for (let i = 0; i < lines.length; i++) {
    if (!lines[i].trimStart().startsWith('|')) continue;
    const table = tableAt(lines, i);
    i += table.length - 1;
    if (table.length !== ROLE_SKILL_COUNT + 3 || table.some((l) => l.length > MAX_EVIDENCE_LINE_CHARS)
      || !SEPARATOR_ROW_RE.test(table[1].trim())) continue;
    const roles = headerRoles(splitCells(table[0]));
    const labels = splitCells(table[2]).filter((c) => c !== '').map((c) => c.toLowerCase());
    if (!roles || labels.length !== roles.length * 2
      || !labels.every((c, n) => (n % 2 === 0 ? c === 'skill' : c === 'lvl' || c === 'level'))) continue;
    const rows = table.slice(3).map((l) => skillPairs(splitCells(l)));
    if (rows.some((r) => r?.length !== roles.length)) continue;
    roles.forEach((role, column) => {
      const template: RoleTemplate = {
        name: `${role} skill template`, role, kind: 'skills', skills: rows.map((r) => r![column]),
      };
      const names = new Set(template.skills.map((s) => normSkillName(s.name)));
      if (found.has(role) || !BASIC_SKILLS.every((b) => names.has(normSkillName(b.name)))
        || !CATALOG_VALIDATORS['role-templates'](template)) return;
      found.set(role, template);
    });
  }
  return [...found.values()];
}

/** Every role template of a document: STAT tables, then skill lists. */
export function parseRoleTemplates(markdown: string): RoleTemplate[] {
  return [...parseRoleStatTables(markdown), ...parseRoleSkillTables(markdown)];
}
