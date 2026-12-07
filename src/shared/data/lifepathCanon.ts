// #419: lifepath role-table identity derived from the rows, not from the LLM's slug. No Node APIs (src/shared).
// Lives here, not in gamedata.ts: KEY_DENY is in catalogGuards.ts, which already imports gamedata.ts (no cycle).
import { LIFEPATH_SLUG_RE, isCompleteLifepathTable } from '../types/gamedata.js';
import { CYBERPUNK_ROLES } from '../types/character.js';
import { KEY_DENY } from './catalogGuards.js';

/** Result-set overlap (|A∩B| / min(|A|,|B|)) at which two same-role, same-die tables are one printed table. */
export const ROLE_TABLE_OVERLAP = 0.8;
/** Parts per slug and per role/die group above which canonicalisation passes the rows through unchanged. */
export const ROLE_CANON_MAX_PARTS = 64;

const RESULT_CUT = 500;
const LABEL_CUT = 120;
const MAX_SUFFIX = 999;
const INT_STRING_RE = /^\d{1,6}$/;
const ROLE_BY_LOWER: ReadonlyMap<string, string> = new Map(CYBERPUNK_ROLES.map(r => [r.toLowerCase(), r]));

/** Coerced, normalised view of one role row (computed once per row; the row itself is never changed). */
interface RoleRow {
  index: number;
  table: string;
  role: string;
  die: number;
  rollMin: number;
  rollMax: number;
  result: string;
  label: string;
}

/** One printed table candidate: one role, one die, first row per roll_min. */
interface Part {
  slug: string;
  role: string;
  die: number;
  label: string;
  firstIndex: number;
  rows: RoleRow[];
  byRoll: Map<number, RoleRow>;
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const own = (o: Record<string, unknown>, k: string): unknown => (Object.hasOwn(o, k) ? o[k] : undefined);
const norm = (v: unknown, cut: number): string =>
  (typeof v === 'string' ? v.slice(0, cut).toLowerCase().replace(/[^a-z0-9]+/g, '') : '');

/** Same coercion as deriveFields (integer or /^\d{1,6}$/ string), read-only. */
function intOf(v: unknown): number | undefined {
  if (typeof v === 'number') return Number.isSafeInteger(v) ? v : undefined;
  return typeof v === 'string' && INT_STRING_RE.test(v) ? Number(v) : undefined;
}

function roleRow(row: unknown, index: number): RoleRow | undefined {
  if (!isRecord(row)) return undefined;
  const table = own(row, 'table');
  const rawRole = own(row, 'role');
  if (typeof table !== 'string' || typeof rawRole !== 'string') return undefined;
  const role = ROLE_BY_LOWER.get(rawRole.slice(0, 50).toLowerCase());
  const die = intOf(own(row, 'die'));
  const rollMin = intOf(own(row, 'roll_min'));
  const rollMax = intOf(own(row, 'roll_max'));
  if (role === undefined || (die !== 6 && die !== 10) || rollMin === undefined || rollMax === undefined) return undefined;
  return {
    index, table, role, die, rollMin, rollMax,
    result: norm(own(row, 'result'), RESULT_CUT),
    label: norm(own(row, 'table_label'), LABEL_CUT),
  };
}

function newPart(r: RoleRow): Part {
  return { slug: r.table, role: r.role, die: r.die, label: r.label, firstIndex: r.index, rows: [r], byRoll: new Map([[r.rollMin, r]]) };
}

/** Coerced views only: string rolls would read as incomplete on the raw rows. */
const isComplete = (p: Part): boolean =>
  isCompleteLifepathTable(p.rows.map(r => ({ die: r.die, roll_min: r.rollMin, roll_max: r.rollMax })));

/** True when `r` has a non-empty result equal to `other`'s result at the same roll_min. */
function agreesAt(r: RoleRow, other: Part): boolean {
  const o = other.byRoll.get(r.rollMin);
  return o !== undefined && r.result !== '' && o.result === r.result;
}

/**
 * Rejoin rule (same slug): same die and role, and either every shared roll_min agrees (vacuously true when none is
 * shared: one slug was always one table before #419), or both parts carry the same non-empty label and a strict
 * majority of at least one shared position agrees.
 */
function canRejoin(earlier: Part, later: Part): boolean {
  if (earlier.die !== later.die || earlier.role !== later.role) return false;
  let shared = 0;
  let agree = 0;
  for (const r of later.rows) {
    if (!earlier.byRoll.has(r.rollMin)) continue;
    shared++;
    if (agreesAt(r, earlier)) agree++;
  }
  if (agree === shared) return true;
  return earlier.label !== '' && earlier.label === later.label && shared >= 1 && agree * 2 > shared;
}

/**
 * Collapse eligibility with `small` the part with fewer distinct results. An incomplete `small` must agree with `large`
 * on a strict majority of its roll_min positions; a position `large` lacks counts as not agreeing. Then `small` needs
 * >= 3 distinct non-empty results, or `large` is complete and every row of `small` matches it by position.
 */
function fragmentQualifies(small: Part, smallComplete: boolean, smallSize: number, large: Part, largeComplete: boolean): boolean {
  if (!smallComplete) {
    let agree = 0;
    for (const r of small.rows) if (agreesAt(r, large)) agree++;
    if (agree * 2 <= small.rows.length) return false;
  }
  if (smallSize >= 3) return true;
  return largeComplete && small.rows.every(r => agreesAt(r, large));
}

function overlap(a: ReadonlySet<string>, b: ReadonlySet<string>): number {
  const [small, large] = a.size <= b.size ? [a, b] : [b, a];
  if (small.size === 0) return 0;
  let shared = 0;
  for (const v of small) if (large.has(v)) shared++;
  return shared / small.size;
}

/**
 * #419: one table per printed lifepath role table, whatever slug the LLM wrote. Role rows (own string `table`, own `role`
 * matching CYBERPUNK_ROLES case-insensitively, die 6|10 and integer rolls, integer strings accepted) are, per slug that
 * passes LIFEPATH_SLUG_RE and is not in KEY_DENY:
 * 1. split into parts at a restart at roll 1, a die change or a role change (a restart at 2+ is chunk overlap; first
 *    row per roll_min wins in a part);
 * 2. rejoined into the first earlier part of the same slug that qualifies (canRejoin);
 * 3. collapsed across slugs per role + die: of each pair (first-appearance order) whose normalised result sets overlap
 *    by >= ROLE_TABLE_OVERLAP and that passes fragmentQualifies, the incomplete part, else the one with fewer rows,
 *    else the later one is dropped. Two incomplete halves of one table therefore lose one half (stays `suspicious`).
 * 4. named: the first surviving part of a slug keeps it, later survivors get `<slug>__<n>` (n from 2, skipping every
 *    table name the input holds); no valid name within 64 chars and n <= 999 -> the slug is kept (the loader drops it).
 * More than ROLE_CANON_MAX_PARTS parts in a slug (or in a role/die group) -> pass-through (no collapse for the group).
 * Non-role and malformed rows stay untouched and in place. The input is never mutated; output rows keep their original
 * field values, only `table` may change (spread copy). Output keeps first-appearance order and is idempotent.
 */
export function canonicaliseRoleTables<T>(rows: readonly T[]): T[] {
  const used = new Set<string>();
  const bySlug = new Map<string, RoleRow[]>();
  rows.forEach((row, index) => {
    const t = isRecord(row) ? own(row, 'table') : undefined;
    if (typeof t === 'string') used.add(t);
    const r = roleRow(row, index);
    if (!r || !LIFEPATH_SLUG_RE.test(r.table) || KEY_DENY.has(r.table)) return;
    const list = bySlug.get(r.table);
    if (list) list.push(r); else bySlug.set(r.table, [r]);
  });
  if (bySlug.size === 0) return [...rows];

  const dropped = new Set<number>();
  const slugParts = new Map<string, Part[]>();
  for (const [slug, list] of bySlug) {
    // Split
    const parts: Part[] = [];
    const within: number[] = [];
    let cur: Part | undefined;
    for (const r of list) {
      if (!cur || r.rollMin === 1 || r.die !== cur.die || r.role !== cur.role) {
        cur = newPart(r);
        parts.push(cur);
      } else if (cur.byRoll.has(r.rollMin)) {
        within.push(r.index);
      } else {
        cur.byRoll.set(r.rollMin, r);
        cur.rows.push(r);
      }
      if (parts.length > ROLE_CANON_MAX_PARTS) break;
    }
    if (parts.length > ROLE_CANON_MAX_PARTS) continue;
    for (const i of within) dropped.add(i);
    // Rejoin
    const survivors: Part[] = [];
    for (const p of parts) {
      const target = survivors.find(e => canRejoin(e, p));
      if (!target) { survivors.push(p); continue; }
      for (const r of p.rows) {
        if (target.byRoll.has(r.rollMin)) { dropped.add(r.index); continue; }
        target.byRoll.set(r.rollMin, r);
        target.rows.push(r);
      }
    }
    slugParts.set(slug, survivors);
  }

  // Collapse
  const groups = new Map<string, Part[]>();
  for (const parts of slugParts.values()) {
    for (const p of parts) {
      const k = `${p.role}|${p.die}`;
      const g = groups.get(k);
      if (g) g.push(p); else groups.set(k, [p]);
    }
  }
  const collapsed = new Set<Part>();
  for (const g of groups.values()) {
    if (g.length < 2 || g.length > ROLE_CANON_MAX_PARTS) continue;
    g.sort((a, b) => a.firstIndex - b.firstIndex);
    const sets = g.map(p => new Set(p.rows.map(r => r.result).filter(v => v !== '')));
    const complete = g.map(isComplete);
    for (let i = 0; i < g.length; i++) {
      for (let j = i + 1; j < g.length; j++) {
        if (collapsed.has(g[i])) break;
        if (collapsed.has(g[j])) continue;
        if (overlap(sets[i], sets[j]) < ROLE_TABLE_OVERLAP) continue;
        const asSmall = (s: number, l: number) => fragmentQualifies(g[s], complete[s], sets[s].size, g[l], complete[l]);
        const eligible = sets[i].size < sets[j].size ? asSmall(i, j)
          : sets[j].size < sets[i].size ? asSmall(j, i)
            : asSmall(i, j) || asSmall(j, i);
        if (!eligible) continue;
        const loser = complete[i] !== complete[j] ? (complete[i] ? j : i)
          : g[i].rows.length !== g[j].rows.length ? (g[i].rows.length < g[j].rows.length ? i : j)
            : j;
        collapsed.add(g[loser]);
        for (const r of g[loser].rows) dropped.add(r.index);
      }
    }
  }

  // Name
  const rename = new Map<number, string>();
  for (const [slug, parts] of slugParts) {
    let n = 2;
    let first = true;
    for (const p of parts) {
      if (collapsed.has(p)) continue;
      if (first) { first = false; continue; }
      let name: string | undefined;
      for (; n <= MAX_SUFFIX; n++) {
        const suffix = `__${n}`;
        const candidate = slug.slice(0, 64 - suffix.length) + suffix;
        if (!used.has(candidate) && LIFEPATH_SLUG_RE.test(candidate)) { name = candidate; break; }
      }
      if (name === undefined) continue;
      used.add(name);
      n++;
      for (const r of p.rows) rename.set(r.index, name);
    }
  }

  const out: T[] = [];
  rows.forEach((row, index) => {
    if (dropped.has(index)) return;
    const name = rename.get(index);
    out.push(name === undefined ? row : ({ ...(row as Record<string, unknown>), table: name } as T));
  });
  return out;
}
