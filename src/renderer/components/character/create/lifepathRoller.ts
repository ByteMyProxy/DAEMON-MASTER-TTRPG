/**
 * Wizard lifepath roller (#260): builds an editable text block from the lifepath tables extracted from the player's
 * Core Rulebook. Pure (rng injected). Rules as written (Cyberpunk RED Core Rulebook, PDF p.52-53):
 * - Friends (p.52): "Roll 1d10 and subtract 7 (minimum 0) to see just how many friends you've made ... For each
 *   friend, roll on the table below."
 * - Enemies (p.52): "roll 1d10 and subtract 7 (minimum 0) to determine how many enemies you've made. Then, for each
 *   one, ... roll once on each of the columns below. Once you have determined what your enemy is like, go to the
 *   Sweet Revenge table" - so Sweet Revenge (p.53, "Roll 1d10 or choose one") is rolled once per enemy.
 * - Tragic Love Affairs (p.53): "Roll 1d10 and subtract 7 (minimum 0) to see how many tragic love affairs you've had".
 * Every other table is rolled once. Tables are grouped with a Map (slugs are catalog strings, never object keys).
 */
import { LIFEPATH_GENERIC_TABLES, isCompleteLifepathTable, type LifepathEntry } from '@shared/types/gamedata';
import type { CyberpunkRole } from '@shared/types/character';

/** The wizard's lifepath textarea cap (StepBasics). */
export const LIFEPATH_MAX_CHARS = 5000;

type Row = Pick<LifepathEntry, 'table' | 'table_label' | 'die' | 'roll_min' | 'roll_max' | 'result' | 'detail'> & { role?: string };

/** Counted groups (RAW above): fixed label for "none", and the tables rolled once per entry, in order. */
const COUNTED_GROUPS: readonly { label: string; tables: readonly string[] }[] = [
  { label: 'Friends', tables: ['friends'] },
  { label: 'Enemies', tables: ['enemies_who', 'enemies_cause', 'enemies_power', 'sweet_revenge'] },
  { label: 'Tragic Love Affairs', tables: ['tragic_love_affairs'] },
];

const roll = (die: number, rng: () => number): number => Math.floor(rng() * die) + 1;

function rollTable(rows: readonly Row[], rng: () => number): string {
  const first = rows[0];
  const n = roll(first.die, rng);
  const hit = rows.find(r => r.roll_min <= n && n <= r.roll_max);
  if (!hit) return `${first.table_label}: (roll ${n} not in catalog)`;
  return `${first.table_label}: ${hit.result}${hit.detail ? ` (${hit.detail})` : ''}`;
}

/** Keep whole lines only, up to LIFEPATH_MAX_CHARS characters. */
function capLines(lines: readonly string[]): string {
  let out = '';
  for (const line of lines) {
    const next = out ? `${out}\n${line}` : line;
    if (next.length > LIFEPATH_MAX_CHARS) break;
    out = next;
  }
  return out;
}

/**
 * Roll the generic tables (LIFEPATH_GENERIC_TABLES order) and the chosen role's tables (first-appearance order).
 * A table that is not a complete cover of 1..die (gap, overlap, mixed dice) is skipped: no line, no re-roll, no
 * fallback row (T1-A3). A die roll is floor(rng() * die) + 1.
 */
export function rollLifepath(entries: readonly Row[], role: CyberpunkRole | undefined, rng: () => number): string {
  const generic = new Set<string>(LIFEPATH_GENERIC_TABLES);
  const tables = new Map<string, Row[]>();
  for (const e of entries) {
    // Generic tables are built only from role-less rows; a role row joins only its role's own (non-generic) tables, so
    // a role-tagged row carrying a generic slug never merges into the generic table.
    const wanted = e.role === undefined ? generic.has(e.table) : role !== undefined && e.role === role && !generic.has(e.table);
    if (!wanted) continue;
    const list = tables.get(e.table);
    if (list) list.push(e); else tables.set(e.table, [e]);
  }
  const usable = (t: string): Row[] | undefined => {
    const rows = tables.get(t);
    return rows && isCompleteLifepathTable(rows) ? rows : undefined;
  };

  const lines: string[] = [];
  const done = new Set<string>();
  for (const t of LIFEPATH_GENERIC_TABLES) {
    if (done.has(t)) continue;
    const group = COUNTED_GROUPS.find(g => g.tables.includes(t));
    if (!group) {
      const rows = usable(t);
      if (rows) lines.push(rollTable(rows, rng));
      continue;
    }
    for (const g of group.tables) done.add(g);
    const present = group.tables.map(usable).filter((r): r is Row[] => r !== undefined);
    if (present.length === 0) continue;
    const count = Math.max(0, roll(10, rng) - 7);
    if (count === 0) lines.push(`${group.label}: none`);
    for (let i = 0; i < count; i++) for (const rows of present) lines.push(rollTable(rows, rng));
  }
  for (const [t, rows] of tables) {
    if (!generic.has(t) && isCompleteLifepathTable(rows)) lines.push(rollTable(rows, rng));
  }
  return capLines(lines);
}
