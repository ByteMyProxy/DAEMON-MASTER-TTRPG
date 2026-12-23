/**
 * Rolling and choosing on the lifepath tables extracted from the player's Core Rulebook (#260, #490). Pure: the dice
 * come in as `randomInt(max)`, an integer from 0 to max - 1. Rules as written (PDF p.45, p.52-54):
 * - every table may be rolled or chosen;
 * - friends, enemies and tragic loves are 1d10 - 7 each (minimum 0), and each is rolled once on its tables, an enemy on
 *   every column and then on Sweet Revenge.
 * - a role's own tables follow its questions, answered or rolled with even chances (#491, p.54-70).
 * The cultural region is not here: `OriginPicker` owns it, with the native language (#489).
 */
import { LIFEPATH_GENERIC_TABLES, isCompleteLifepathTable, type LifepathEntry } from '@shared/types/gamedata';
import { ORIGIN_TABLE } from '@shared/data/culturalOrigin';
import {
  cleanLifepathText, isRoleTable, LIFEPATH_LIMITS, LIFEPATH_SECTIONS, lifepathCount, lifepathKey, lifepathSection, WRONGED_TABLE,
  type LifepathDice, type LifepathGroup, type LifepathRecord, type LifepathResult,
} from '@shared/data/lifepath';
import { branchOf, lifepathQuestions, type LifepathBranch, type LifepathBranchId } from '@shared/data/lifepathBranches';
import type { CyberpunkRole } from '@shared/types/character';

/** The backstory text's cap (StepBasics). */
export const LIFEPATH_MAX_CHARS = 5000;

export type LifepathRow = Pick<LifepathEntry, 'table' | 'table_label' | 'die' | 'roll_min' | 'roll_max' | 'result' | 'detail'> & { role?: CyberpunkRole };
export interface LifepathTable { table: string; label: string; role?: CyberpunkRole; die: number; rows: LifepathRow[] }
type RandomInt = (max: number) => number;

export const EMPTY_LIFEPATH: LifepathRecord = { entries: [] };

const words = (s: string): number => s.split(/[\s_]+/).filter(Boolean).length;
/**
 * The printed heading. Some role tables only carry their column header ("Who?", several times per role): the slug then
 * says more, without its role.
 */
function tableLabel({ table, table_label, role }: LifepathRow): string {
  const slug = role ? table.replace(`${role.toLowerCase()}_`, '') : '';
  if (words(slug) <= words(table_label)) return table_label;
  const text = slug.replace(/_+/g, ' ').trim();
  return text.charAt(0).toUpperCase() + text.slice(1);
}

/**
 * The tables the character can use: the generic ones in the book's order, then the role's own. A table that does not
 * cover its die (gap, overlap, mixed dice) is left out. Generic tables take role-less rows only, so a role row with a
 * generic slug never merges into one.
 */
export function lifepathTables(rows: readonly LifepathRow[], role: CyberpunkRole | undefined): LifepathTable[] {
  const byTable = new Map<string, LifepathRow[]>(LIFEPATH_GENERIC_TABLES.map((t) => [t, []]));
  for (const r of rows) {
    if (r.table === ORIGIN_TABLE || (isRoleTable(r.table) ? r.role === undefined || r.role !== role : r.role !== undefined)) continue;
    const list = byTable.get(r.table);
    if (list) list.push(r);
    else byTable.set(r.table, [r]);
  }
  return [...byTable.entries()].filter(([, list]) => isCompleteLifepathTable(list)).map(([table, list]) => ({
    table, label: tableLabel(list[0]), ...(list[0].role && { role: list[0].role }), die: list[0].die, rows: list,
  }));
}

/** `NdM`, optionally `/N` or `+ N`, inside a result. */
const DICE_RE = /\b([1-9])d(6|10)(?: ?([/+]) ?([1-9]\d?))?/g;

/** Rolls the dice a result carries. A division rounds up, as the book does wherever it states a rounding for one. */
export function rollResultDice(text: string, randomInt: RandomInt): LifepathDice[] | undefined {
  const out = [...text.matchAll(DICE_RE)].slice(0, LIFEPATH_LIMITS.dice).map(([, count, die, op, n]): LifepathDice => {
    const sum = Array.from({ length: Number(count) }, () => randomInt(Number(die)) + 1).reduce((a, b) => a + b, 0);
    return {
      dice: `${count}d${die}${op === '/' ? `/${n}` : op ? ` + ${n}` : ''}`,
      total: op === '/' ? Math.ceil(sum / Number(n)) : op ? sum + Number(n) : sum,
    };
  });
  return out.length > 0 ? out : undefined;
}

function resultOf(t: LifepathTable, row: LifepathRow, n: number | undefined, roll: number | undefined, randomInt: RandomInt): LifepathResult {
  const dice = rollResultDice(row.result, randomInt);
  return {
    table: t.table, label: t.label, ...(t.role && { role: t.role }), ...(n !== undefined && { n }),
    ...(roll !== undefined && { roll }),
    result: cleanLifepathText(row.result), ...(row.detail && { detail: cleanLifepathText(row.detail) }),
    how: roll === undefined ? 'chosen' : 'rolled', ...(dice && { dice }),
  };
}

export function rollOn(t: LifepathTable, n: number | undefined, randomInt: RandomInt): LifepathResult {
  const roll = randomInt(t.die) + 1;
  // The table covers its die, so a row always matches.
  return resultOf(t, t.rows.find((r) => r.roll_min <= roll && roll <= r.roll_max)!, n, roll, randomInt);
}
export const chooseOn = (t: LifepathTable, row: LifepathRow, n: number | undefined, randomInt: RandomInt): LifepathResult =>
  resultOf(t, row, n, undefined, randomInt);

/**
 * The catalog row an entry came from; undefined when the player wrote it or the catalog has changed. Two rows can read
 * the same: the rolled one wins.
 */
export function rowOf(t: LifepathTable | undefined, e: LifepathResult | undefined): LifepathRow | undefined {
  if (!t || !e || e.how === 'written') return undefined;
  const same = t.rows.filter((r) => cleanLifepathText(r.result) === e.result);
  return same.find((r) => e.roll !== undefined && r.roll_min <= e.roll && e.roll <= r.roll_max) ?? same[0];
}

/** Sets the one entry of its table and person; who was wronged stays when only the cause changes. */
export function withEntry(record: LifepathRecord, entry: LifepathResult): LifepathRecord {
  const key = lifepathKey(entry);
  const old = record.entries.find((e) => lifepathKey(e) === key);
  const next = entry.table === WRONGED_TABLE && old?.wronged && !entry.wronged ? { ...entry, wronged: old.wronged } : entry;
  return { ...record, entries: old ? record.entries.map((e) => (e === old ? next : e)) : [...record.entries, next] };
}
export const withoutEntry = (record: LifepathRecord, key: string): LifepathRecord =>
  ({ ...record, entries: record.entries.filter((e) => lifepathKey(e) !== key) });

/** Sets how many friends, enemies or loves there are. Entries beyond it are hidden, and dropped on saving (`readLifepath`). */
export function withCount(record: LifepathRecord, group: LifepathGroup, count: number, roll?: number): LifepathRecord {
  return { ...record, counts: { ...record.counts, [group]: { count, ...(roll !== undefined && { roll }) } } };
}
export function rollCount(record: LifepathRecord, group: LifepathGroup, randomInt: RandomInt): LifepathRecord {
  const roll = randomInt(10) + 1;
  return withCount(record, group, lifepathCount(roll), roll);
}

/** Answers a question of the role lifepath. Results the answer rules out are hidden, and dropped on saving (`readLifepath`). */
export const withBranch = (record: LifepathRecord, id: LifepathBranchId, answer: string): LifepathRecord =>
  ({ ...record, branches: { ...record.branches, [id]: answer } });
/** The book gives no die for these questions: every answer is as likely. */
export const rollBranch = (record: LifepathRecord, b: LifepathBranch, randomInt: RandomInt): LifepathRecord =>
  withBranch(record, b.id, b.options[randomInt(b.options.length)].id);

/** Rolls the role's open questions in order, unless a result already there waits for one: a roll could rule it out. */
function rollBranches(record: LifepathRecord, role: CyberpunkRole, randomInt: RandomInt): LifepathRecord {
  let next = record;
  while (!next.entries.some((e) => branchOf(e.role, e.table, next.branches) === 'open')) {
    const open = lifepathQuestions(role, next.branches).find((b) => next.branches?.[b.id] === undefined);
    if (!open) break;
    next = rollBranch(next, open, randomInt);
  }
  return next;
}

/** Rolls every open question and every table without a result that applies, counts first; what is already there stays. */
export function rollMissing(record: LifepathRecord, tables: readonly LifepathTable[], randomInt: RandomInt): LifepathRecord {
  let next = record;
  for (const s of LIFEPATH_SECTIONS) {
    const own = tables.filter((t) => lifepathSection(t.table) === s);
    if (own.length === 0) continue;
    const role = own.find((t) => t.role)?.role;
    if (role) next = rollBranches(next, role, randomInt);
    if (s.group && !next.counts?.[s.group]) next = rollCount(next, s.group, randomInt);
    const people = s.group ? Array.from({ length: next.counts?.[s.group]?.count ?? 0 }, (_, i) => i + 1) : [undefined];
    for (const n of people) {
      for (const t of own) {
        if (branchOf(t.role, t.table, next.branches) === 'on' && !next.entries.some((e) => e.table === t.table && e.n === n)) next = withEntry(next, rollOn(t, n, randomInt));
      }
    }
  }
  return next;
}
