/**
 * The structured lifepath record (#490, Core Rulebook PDF p.45-70, p.452): one entry per table result, grouped as the
 * character sheet groups them. Pure and Ajv-free. No book text is kept here; results come from the player's catalog or
 * are the player's own words. Caps are invented.
 */
import { LIFEPATH_GENERIC_TABLES, LIFEPATH_SLUG_RE } from '../types/gamedata.js';
import { CYBERPUNK_ROLES, type CyberpunkRole } from '../types/character.js';
import { capCodePoints, stripInvisible } from '../utils/displayText.js';
import { asObject, ownValue } from '../utils/rawObject.js';
import { ORIGIN_TABLE } from './culturalOrigin.js';
import { branchLines, branchOf, readBranches, type LifepathBranches } from './lifepathBranches.js';

export type LifepathGroup = 'friends' | 'enemies' | 'loves';
export interface LifepathDice {
  /** The dice as the result prints them, e.g. `1d6/2`. */
  dice: string;
  total: number;
}
export interface LifepathResult {
  table: string;
  label: string;
  /** Set on a role's own tables. */
  role?: CyberpunkRole;
  /** Which friend, enemy or love (1-3). */
  n?: number;
  /** The die roll, when it was rolled. */
  roll?: number;
  result: string;
  detail?: string;
  how: 'rolled' | 'chosen' | 'written';
  dice?: LifepathDice[];
  /** Enemies: who was wronged, picked by the player (PDF p.52). */
  wronged?: 'you' | 'them';
}
export interface LifepathRecord {
  /** How many friends, enemies and loves (1d10 - 7, minimum 0), with the d10 when it was rolled. */
  counts?: Partial<Record<LifepathGroup, { count: number; roll?: number }>>;
  /** The answers to the role lifepath's questions (#491). */
  branches?: LifepathBranches;
  entries: LifepathResult[];
}

export const LIFEPATH_LIMITS = Object.freeze({ entries: 80, label: 120, text: 500, dice: 4, diceText: 20, diceTotal: 1000, group: 3 });

/** The column whose entry records who was wronged. */
export const WRONGED_TABLE = 'enemies_cause';

export interface LifepathSection {
  id: string;
  label: string;
  tables: readonly string[];
  /** A counted section: its tables are rolled once for each of them. */
  group?: LifepathGroup;
  /** Heading of one of them. */
  one?: string;
}
/** The sheet's order. The last section takes every table no other lists (the role's own). */
export const LIFEPATH_SECTIONS: readonly LifepathSection[] = [
  { id: 'style', label: 'Personality and style', tables: ['personality', 'clothing_style', 'hairstyle', 'affectation'] },
  { id: 'values', label: 'Values', tables: ['values_most', 'feel_about_people', 'valued_person', 'valued_possession'] },
  { id: 'family', label: 'Family', tables: ['family_background', 'childhood_environment', 'family_crisis'] },
  { id: 'friends', label: 'Friends', tables: ['friends'], group: 'friends', one: 'Friend' },
  { id: 'enemies', label: 'Enemies', tables: ['enemies_who', WRONGED_TABLE, 'enemies_power', 'sweet_revenge'], group: 'enemies', one: 'Enemy' },
  { id: 'loves', label: 'Tragic love affairs', tables: ['tragic_love_affairs'], group: 'loves', one: 'Love affair' },
  { id: 'goals', label: 'Life goals', tables: ['life_goals'] },
  { id: 'role', label: 'Role lifepath', tables: [] },
];

const GENERIC: ReadonlySet<string> = new Set(LIFEPATH_GENERIC_TABLES);
const SECTION_OF = new Map(LIFEPATH_SECTIONS.flatMap((s) => s.tables.map((t) => [t, s] as const)));
const ROLE_SECTION = LIFEPATH_SECTIONS[LIFEPATH_SECTIONS.length - 1];
export const lifepathSection = (table: string): LifepathSection => SECTION_OF.get(table) ?? ROLE_SECTION;
export const lifepathKey = (e: { table: string; n?: number }): string => `${e.table}:${e.n ?? 0}`;
export const isRoleTable = (table: string): boolean => !GENERIC.has(table);

/** One line of text, without invisible characters and capped. */
export function cleanLifepathText(v: unknown, max: number = LIFEPATH_LIMITS.text): string {
  return typeof v === 'string' ? capCodePoints(stripInvisible(v.slice(0, 4 * max).replace(/\s/g, ' ')).trim(), max).trim() : '';
}
const whole = (v: unknown, min: number, max: number): number | undefined =>
  typeof v === 'number' && Number.isInteger(v) && v >= min && v <= max ? v : undefined;
/** 1d10 - 7, minimum 0 (PDF p.52-53). */
export const lifepathCount = (roll: number): number => Math.max(0, roll - 7);

function readDice(v: unknown): LifepathDice[] | undefined {
  if (!Array.isArray(v)) return undefined;
  const dice = v.slice(0, LIFEPATH_LIMITS.dice).flatMap((d): LifepathDice[] => {
    const o = asObject(d);
    const text = cleanLifepathText(ownValue(o, 'dice'), LIFEPATH_LIMITS.diceText);
    const total = whole(ownValue(o, 'total'), 0, LIFEPATH_LIMITS.diceTotal);
    return text && total !== undefined ? [{ dice: text, total }] : [];
  });
  return dice.length > 0 ? dice : undefined;
}

function readEntry(v: unknown): LifepathResult | null {
  const o = asObject(v);
  const table = ownValue(o, 'table');
  const result = cleanLifepathText(ownValue(o, 'result'));
  if (typeof table !== 'string' || !LIFEPATH_SLUG_RE.test(table) || table === ORIGIN_TABLE || !result) return null;
  const role = CYBERPUNK_ROLES.find((r) => r === ownValue(o, 'role'));
  const n = whole(ownValue(o, 'n'), 1, LIFEPATH_LIMITS.group);
  // A role table names its role; a friend, enemy or love its number.
  if (isRoleTable(table) !== (role !== undefined) || (lifepathSection(table).group !== undefined) !== (n !== undefined)) return null;
  const how = ownValue(o, 'how');
  const roll = how === 'rolled' ? whole(ownValue(o, 'roll'), 1, 10) : undefined;
  const detail = cleanLifepathText(ownValue(o, 'detail'));
  const dice = readDice(ownValue(o, 'dice'));
  const wronged = ownValue(o, 'wronged');
  return {
    table,
    label: cleanLifepathText(ownValue(o, 'label'), LIFEPATH_LIMITS.label) || table,
    ...(role && { role }),
    ...(n !== undefined && { n }),
    ...(roll !== undefined && { roll }),
    result,
    ...(detail && { detail }),
    how: how === 'chosen' || roll !== undefined ? (how as 'chosen' | 'rolled') : 'written',
    ...(dice && { dice }),
    ...(table === WRONGED_TABLE && (wronged === 'you' || wronged === 'them') && { wronged }),
  };
}

/** A role's own answers and results go when the character takes another role. */
export function withoutRoleTables(record: LifepathRecord | undefined, was: unknown, role: unknown): LifepathRecord | undefined {
  if (!record || was === role) return record;
  const { branches: _old, ...rest } = record;
  return { ...rest, entries: record.entries.filter((e) => e.role === undefined || e.role === role) };
}

/**
 * A stored or sent record, rebuilt field by field: one entry per table and person, none beyond a given count (without
 * one, the count is the highest number used) and none on a branch the answers rule out. Undefined when nothing is left.
 */
export function readLifepath(v: unknown): LifepathRecord | undefined {
  const o = asObject(v);
  const list = ownValue(o, 'entries');
  const entries = new Map<string, LifepathResult>();
  for (const raw of Array.isArray(list) ? list.slice(0, LIFEPATH_LIMITS.entries) : []) {
    const e = readEntry(raw);
    if (e && !entries.has(lifepathKey(e))) entries.set(lifepathKey(e), e);
  }
  const counts: NonNullable<LifepathRecord['counts']> = {};
  const sent = asObject(ownValue(o, 'counts'));
  for (const { group } of LIFEPATH_SECTIONS) {
    if (!group) continue;
    const c = asObject(ownValue(sent, group));
    const most = Math.max(0, ...[...entries.values()].filter((e) => lifepathSection(e.table).group === group).map((e) => e.n ?? 0));
    const count = whole(ownValue(c, 'count'), 0, LIFEPATH_LIMITS.group);
    if (count === undefined && most === 0) continue;
    const roll = whole(ownValue(c, 'roll'), 1, 10);
    const total = count ?? most;
    counts[group] = { count: total, ...(roll !== undefined && lifepathCount(roll) === total && { roll }) };
  }
  const answers = asObject(ownValue(o, 'branches'));
  const branches = readBranches((id) => ownValue(answers, id));
  for (const [key, e] of entries) {
    const { group } = lifepathSection(e.table);
    if ((group && (e.n ?? 0) > (counts[group]?.count ?? 0)) || branchOf(e.role, e.table, branches) === 'off') entries.delete(key);
  }
  if (entries.size === 0 && Object.keys(counts).length === 0 && !branches) return undefined;
  return { ...(Object.keys(counts).length > 0 && { counts }), ...(branches && { branches }), entries: [...entries.values()] };
}

/** What an entry says: result, detail, its own dice and who was wronged. */
export function lifepathText(e: LifepathResult): string {
  const notes = [
    e.detail,
    ...(e.dice ?? []).map((d) => `${d.dice} = ${d.total}`),
    e.wronged && (e.wronged === 'you' ? 'you were wronged' : 'they were wronged'),
  ].filter(Boolean);
  return notes.length > 0 ? `${e.result} (${notes.join('; ')})` : e.result;
}

export interface LifepathBlock { title: string; lines: { key: string; label: string; text: string }[] }

/** The record in the sheet's order: one block per section, or per friend, enemy and love. */
export function lifepathBlocks(record: LifepathRecord): LifepathBlock[] {
  const lines = (s: LifepathSection, n?: number) => {
    const own = record.entries.filter((e) => lifepathSection(e.table) === s && e.n === n);
    if (s !== ROLE_SECTION) own.sort((a, b) => s.tables.indexOf(a.table) - s.tables.indexOf(b.table));
    return own.map((e) => ({ key: lifepathKey(e), label: e.label, text: lifepathText(e) }));
  };
  return LIFEPATH_SECTIONS.flatMap((s): LifepathBlock[] => {
    if (!s.group) {
      const own = [
        ...(s === ROLE_SECTION ? branchLines(record.branches).map((b) => ({ key: b.id, label: b.question, text: b.answer })) : []),
        ...lines(s),
      ];
      return own.length > 0 ? [{ title: s.label, lines: own }] : [];
    }
    const count = record.counts?.[s.group]?.count;
    if (count === undefined) return [];
    if (count === 0) return [{ title: s.label, lines: [{ key: s.group, label: '', text: 'None' }] }];
    return Array.from({ length: count }, (_, i) => ({ title: `${s.one} ${i + 1}`, lines: lines(s, i + 1) }));
  });
}

/** Longest text the GM gets; a line that no longer fits is left out. */
const GM_MAX_CHARS = 6000;

/** The record for the GM as `heading: line; line`, rebuilt from the stored value; undefined without one. */
export function lifepathForGM(value: unknown): string[] | undefined {
  const record = readLifepath(value);
  if (!record) return undefined;
  const out: string[] = [];
  let used = 0;
  for (const b of lifepathBlocks(record)) {
    const line = `${b.title}: ${b.lines.map((l) => (l.label ? `${l.label} ${l.text}` : l.text)).join(' | ') || 'not decided'}`;
    if (used + line.length > GM_MAX_CHARS) continue;
    used += line.length;
    out.push(line);
  }
  return out;
}
