/**
 * #638: a roll on the street encounter tables (Core Rulebook PDF p.418-426) and what the campaign keeps of it. Pure, server and UI. The dice are
 * the server's; the entry stays the row of the catalog, and who is in a fight is worked out from that row when the fight begins.
 */
import { ENCOUNTER_LIMITS } from '../data/catalogGuards.js';
import { rollD10, rollPercentile, type RngFn } from '../dice/index.js';
import { PLACE_LIMITS, THREAT_RATINGS, type ThreatRating } from '../rules/places.js';
import { ENCOUNTER_TABLES, type EncounterRow, type EncounterTable } from '../types/gamedata.js';
import { capCodePoints, stripInvisible } from '../utils/displayText.js';
import { readFence, withoutFences } from '../utils/chatFence.js';
import { asObject, ownValue } from '../utils/rawObject.js';
import { COMBATANT_LIMITS } from './combatants.js';
import type { GroupSpec } from './encounterGroup.js';
import { completeTables, groupText, rangeText, readyGroups, sizeText, type EncounterCatalog } from './encounters.js';
import { fitsPrompt } from './statBlocks.js';

export const ENCOUNTER_ROLL_ERRORS = Object.freeze({
  NO_TABLE: 'This encounter table is not in the catalog: import the Core Rulebook first',
  NOTHING_HERE: 'The Executive Zone has no street encounters. Nothing was rolled.',
  IN_FIGHT: 'End the fight in the Combat window first',
  GONE: 'This encounter is over',
  CHANGED: 'The entry has changed in the catalog since the roll. Roll again.',
  ON_BOARD: 'These people are on the board already',
  NOBODY: 'Nobody in this entry can be placed by the app: add them in the Combat window',
  INVALID: 'Invalid encounter request',
  FAILED: 'The encounter was not changed',
});
/** Every refusal text a client may show as it is. */
export const ENCOUNTER_ROLL_REFUSALS: ReadonlySet<string> = new Set(Object.values(ENCOUNTER_ROLL_ERRORS));

/** Invented cap: rolls outside the part of an area, or of a second side that is the first one again. The last one stands. */
export const ROLL_TRIES = 10;
/** The most a stored encounter holds; the schema and the reader go by the same numbers as the row. */
export const STREET_LIMITS = Object.freeze({ rolls: ROLL_TRIES, second: ROLL_TRIES + 1, title: ENCOUNTER_LIMITS.title, text: ENCOUNTER_LIMITS.text, outcomeText: ENCOUNTER_LIMITS.outcomeText, die: ENCOUNTER_LIMITS.die, place: PLACE_LIMITS.name, at: 40 });
export const ENCOUNTER_ID = '^[0-9a-f]{8}$';
/** What the GM's prompt has room for. */
export const ENCOUNTER_GM_BYTES = 6144;

export interface EncounterRoll { tens: number; ones: number; total: number; /** Not in the part of this area: rolled again. */ skipped?: true }
/** `from`: the first number of the printed outcome, which is what `readyGroups` goes by; null (and no text): nothing is printed for the number. */
export interface SecondRoll { d10: number; from: number | null; text: string | null; /** The same people as the first side: rolled again. */ skipped?: true }
/** `street_encounter` of the world state: at most one, until it is over. */
export interface StreetEncounter {
  id: string;
  at: string;
  table: EncounterTable;
  place?: string;
  rating?: ThreatRating;
  rolls: EncounterRoll[];
  from: number;
  to: number;
  title: string;
  text: string;
  second?: SecondRoll[];
  /** Notices that the row is not the one that was rolled any more. It protects nothing. */
  row_key: string;
  /** Its people were put into the tracker. */
  on_board?: true;
}

/** Our hours: the book names the times of day and gives no clock for them. `time`: `YYYY-MM-DDTHH`. */
export function tableAt(time: string): EncounterTable {
  const hour = Number(time.slice(11, 13));
  return hour < 6 ? 'midnight' : hour < 18 ? 'daytime' : 'evening';
}

/** p.418: which results an area has; the book names no part for the others, nor for a place nobody rated. */
export function partOf(rating: ThreatRating | undefined): 'none' | { from: number; to: number } {
  if (rating === 'Executive') return 'none';
  if (rating === 'Corporate') return { from: 1, to: 50 };
  return { from: rating === 'Combat' ? 50 : 1, to: 100 };
}

/** FNV-1a over what the player and the GM were shown. */
function rowKey(row: EncounterRow): string {
  let h = 0x811c9dc5;
  for (const c of JSON.stringify([row.title, row.text, row.sides ?? 1, row.groups ?? [], row.follow_up ?? null])) h = Math.imul(h ^ c.codePointAt(0)!, 0x01000193);
  return (h >>> 0).toString(16).padStart(8, '0');
}

function secondRolls(follow: NonNullable<EncounterRow['follow_up']>, rng?: RngFn): SecondRoll[] {
  const one = (): SecondRoll => {
    const d10 = rollD10(rng);
    const outcome = follow.outcomes.find((o) => d10 >= o.from && d10 <= o.to);
    return { d10, from: outcome?.from ?? null, text: outcome?.text ?? null };
  };
  const rolls = [one()];
  // The entry speaks of two different sides
  for (let i = 1; follow.each_side && i <= ROLL_TRIES; i++) {
    const next = one();
    const again = next.from !== null && next.from === rolls[0].from && i < ROLL_TRIES;
    rolls.push(again ? { ...next, skipped: true } : next);
    if (!again) break;
  }
  return rolls;
}

export interface EncounterOrder { rows: readonly EncounterRow[]; table: EncounterTable; rating?: ThreatRating; place?: string; /** The book's "unless": no result is avoided. */ wholeTable: boolean }

/** The encounter, or the fixed text of why nothing was rolled. */
export function rollEncounter({ rows, table, rating, place, wholeTable }: EncounterOrder, rng?: RngFn): Omit<StreetEncounter, 'id' | 'at'> | string {
  const part = partOf(rating);
  if (part === 'none') return ENCOUNTER_ROLL_ERRORS.NOTHING_HERE;
  if (!completeTables(rows).includes(table)) return ENCOUNTER_ROLL_ERRORS.NO_TABLE;
  const rolls: EncounterRoll[] = [];
  let total: number;
  for (;;) {
    const roll = rollPercentile(rng);
    total = roll.total;
    const again = !wholeTable && (total < part.from || total > part.to) && rolls.length + 1 < ROLL_TRIES;
    rolls.push(again ? { ...roll, skipped: true } : roll);
    if (!again) break;
  }
  const row = rows.find((r) => r.table === table && total >= r.from && total <= r.to)!;
  return {
    table, ...(place ? { place } : {}), ...(rating ? { rating } : {}), rolls, from: row.from, to: row.to, title: row.title, text: row.text,
    ...(row.follow_up ? { second: secondRolls(row.follow_up, rng) } : {}), row_key: rowKey(row),
  };
}

const int = (v: unknown, min: number, max: number): v is number => typeof v === 'number' && Number.isInteger(v) && v >= min && v <= max;
const str = (v: unknown, max: number): v is string => typeof v === 'string' && v.length > 0 && v.length <= max;

/** Stored data rebuilt from the keys it may have; null for anything that is no encounter. */
export function readStreetEncounter(raw: unknown): StreetEncounter | null {
  const o = asObject(raw);
  const L = STREET_LIMITS;
  const get = (key: string) => ownValue(o, key);
  const [id, at, table, place, rating, from, to, title, text, key] = ['id', 'at', 'table', 'place', 'rating', 'from', 'to', 'title', 'text', 'row_key'].map(get);
  const hex = new RegExp(ENCOUNTER_ID);
  const found = { table: ENCOUNTER_TABLES.find((t) => t === table), rating: THREAT_RATINGS.find((r) => r === rating) };
  if (!str(id, 8) || !hex.test(id) || !str(at, L.at) || !found.table || (rating !== undefined && !found.rating) || (place !== undefined && !str(place, 2 * L.place))
    || !int(from, 1, 100) || !int(to, from, 100) || !str(title, L.title) || !str(text, L.text) || !str(key, 8) || !hex.test(key)) return null;
  const list = <T>(name: string, max: number, read: (item: object | null) => T | null): T[] | null => {
    const items = get(name);
    if (!Array.isArray(items) || items.length < 1 || items.length > max) return null;
    const out = items.map((i) => read(asObject(i)));
    return out.every((i): i is Awaited<T> & NonNullable<T> => i !== null) ? out : null;
  };
  const skipped = (i: object | null) => (ownValue(i, 'skipped') === true ? { skipped: true as const } : {});
  const rolls = list<EncounterRoll>('rolls', L.rolls, (i) => {
    const [tens, ones, total] = [ownValue(i, 'tens'), ownValue(i, 'ones'), ownValue(i, 'total')];
    return int(tens, 0, 9) && int(ones, 0, 9) && total === (tens * 10 + ones || 100) ? { tens, ones, total, ...skipped(i) } : null;
  });
  const second = get('second') === undefined ? undefined : list<SecondRoll>('second', L.second, (i) => {
    const [d10, first, says] = [ownValue(i, 'd10'), ownValue(i, 'from'), ownValue(i, 'text')];
    if (!int(d10, 1, L.die)) return null;
    if (first === null && says === null) return { d10, from: null, text: null, ...skipped(i) };
    return int(first, 1, L.die) && str(says, L.outcomeText) ? { d10, from: first, text: says, ...skipped(i) } : null;
  });
  if (!rolls || second === null) return null;
  return {
    id, at, table: found.table, ...(place !== undefined ? { place } : {}), ...(found.rating ? { rating: found.rating } : {}), rolls, from, to, title, text,
    ...(second ? { second } : {}), row_key: key, ...(get('on_board') === true ? { on_board: true as const } : {}),
  };
}

/** The row that was rolled; null when the catalog has another one in its place now. */
export function rowOf(rows: readonly EncounterRow[], e: Pick<StreetEncounter, 'table' | 'from' | 'to' | 'row_key'>): EncounterRow | null {
  const row = rows.find((r) => r.table === e.table && r.from === e.from && r.to === e.to);
  return row && rowKey(row) === e.row_key ? row : null;
}

/** `specs`: whom the app can put on the board; `left`: everybody else in a line each, the GM's. */
export interface FightGroups { specs: GroupSpec[]; left: string[] }

export function fightGroups(row: EncounterRow, e: Pick<StreetEncounter, 'second'>, c: EncounterCatalog): FightGroups {
  const stand = (e.second ?? []).filter((s) => !s.skipped).map((s) => s.from);
  const out: FightGroups = { specs: [], left: [] };
  const add = (groups: EncounterRow['groups'], outcome: number | null, side?: number): void => {
    for (const { group, target, spec } of readyGroups({ groups }, outcome, c)) {
      const suffix = side === undefined ? '' : ` (side ${side})`;
      // A number is added when several have the name, at most " 30"
      const name = (n: string) => `${capCodePoints(n, COMBATANT_LIMITS.name - suffix.length - 4).trim()}${suffix}`;
      if (spec) out.specs.push(suffix ? { ...spec, name: name(spec.name ?? spec.block) } : spec);
      else out.left.push(`${groupText(group, () => target !== null)}${suffix}`);
    }
  };
  if (row.follow_up?.each_side) {
    // Each roll says who that side is; people no roll speaks of are there once
    stand.forEach((outcome, i) => add(row.groups?.filter((g) => g.on !== undefined), outcome, i + 1));
    add(row.groups?.filter((g) => g.on === undefined), null);
  } else for (const side of row.sides === 2 ? [1, 2] : [undefined]) add(row.groups, stand[0] ?? null, side);
  return out;
}

const plain = (s: string): string => stripInvisible(s.replace(/\s+/g, ' ')).replace(/[<>]/g, ' ').trim();
const two = (n: number): string => (n === 100 ? '00' : String(n).padStart(2, '0'));

/** Each second roll in a line. */
export const secondLines = (e: Pick<StreetEncounter, 'second'>): string[] => {
  let side = 0;
  const sides = (e.second ?? []).length > 1;
  return (e.second ?? []).map((s) => {
    if (!s.skipped) side++;
    const who = sides ? `Side ${s.skipped ? side + 1 : side}, ` : '';
    return `${who}1d10: ${s.d10}, ${s.skipped ? 'the same people again, rolled once more' : s.text === null ? 'nothing is printed for it, the GM decides' : plain(s.text)}`;
  });
};

/** The percentile dice in a line. */
export const rollLine = (e: Pick<StreetEncounter, 'rolls'>): string =>
  e.rolls.map((r) => `${two(r.total)}${r.skipped ? ' (not in this area, rolled again)' : ''}`).join(', ');

/** What the chat shows of a roll: book text, but no markup of ours in it. */
export function encounterText(e: Pick<StreetEncounter, 'table' | 'place' | 'rating' | 'rolls' | 'from' | 'to' | 'title' | 'second'>): string {
  const where = [e.place && plain(e.place), e.rating && `${e.rating} Zone`].filter(Boolean).join(', ');
  return [`Street encounter, ${e.table}${where ? ` (${where})` : ''}`, `1d100: ${rollLine(e)}`, `${rangeText(e)}: ${plain(e.title)}`, ...secondLines(e)].join('\n');
}

export interface GMEncounter {
  id: string; time: EncounterTable; roll: number; title: string; second_roll?: string[]; on_the_board?: true;
  /** Whom `fight` puts into the tracker, and whom the GM has to add. */
  app_can_place?: string[]; yours?: string[];
  text?: string;
  /** Not everything had room. */
  more?: true;
}

/** Those the app can put on the board, a group in each line. */
export const placedLines = (specs: readonly GroupSpec[]): string[] => specs.map((s) => `${s.name && s.name !== s.block ? `${s.name} (${s.block})` : s.block}: ${sizeText(s.size)}`);

/** What the window gets. `now`: the table of the in-game hour; `people` null: no encounter, or its row is not in the catalog any more. */
export interface StreetEncounterView { encounter: StreetEncounter | null; now: EncounterTable; people: { app_can_place: string[]; yours: string[] } | null }

/** `[WORLD STATE].street_encounter`, within `ENCOUNTER_GM_BYTES`. `people` null: the row is not in the catalog any more. */
export function encounterForGM(e: StreetEncounter, people: FightGroups | null): GMEncounter {
  const clean = (s: string) => stripInvisible(s).trim();
  const lines = { second_roll: secondLines(e), app_can_place: placedLines(people?.specs ?? []), yours: people?.left ?? [] };
  // `more` keeps its room until everything is in
  let out: GMEncounter = { id: e.id, time: e.table, roll: e.rolls.at(-1)!.total, title: clean(e.title), ...(e.on_board ? { on_the_board: true } : {}), more: true };
  let whole = true;
  for (const key of ['second_roll', 'app_can_place', 'yours'] as const) {
    const kept: string[] = [];
    for (const line of lines[key]) {
      if (!fitsPrompt({ ...out, [key]: [...kept, line] }, ENCOUNTER_GM_BYTES)) { whole = false; break; }
      kept.push(line);
    }
    if (kept.length > 0) out = { ...out, [key]: kept };
  }
  const text = Array.from(clean(e.text));
  let [fits, over] = [0, text.length + 1]; // the longest start of the text that has room
  while (over - fits > 1) {
    const n = (fits + over) >> 1;
    if (fitsPrompt({ ...out, text: text.slice(0, n).join('') }, ENCOUNTER_GM_BYTES)) fits = n; else over = n;
  }
  if (fits > 0) out = { ...out, text: text.slice(0, fits).join('') };
  if (fits < text.length) whole = false;
  if (!whole) return out;
  const { more: _more, ...rest } = out;
  return rest;
}

/** `id`: of the encounter the GM or the player saw, so that nothing late acts on another one. */
export type EncounterAct = { act: 'roll'; time?: EncounterTable; whole_table?: boolean } | { act: 'fight' | 'over'; id: string };
const FENCE = 'ENCOUNTER';
const keysIn = (o: object, keys: readonly string[]): boolean => Object.keys(o).every((k) => keys.includes(k));

export const isEncounterId = (v: unknown): v is string => typeof v === 'string' && new RegExp(ENCOUNTER_ID).test(v);

/** What a roll is asked with, from a request or a fence; null for anything else. */
export function readRollRequest(o: object): { time?: EncounterTable; whole_table?: boolean } | null {
  const [time, whole] = [ownValue(o, 'time'), ownValue(o, 'whole_table')];
  const table = ENCOUNTER_TABLES.find((t) => t === time);
  if ((time !== undefined && !table) || (whole !== undefined && typeof whole !== 'boolean')) return null;
  return { ...(table ? { time: table } : {}), ...(whole === undefined ? {} : { whole_table: whole as boolean }) };
}

/** The first `<!--ENCOUNTER {...} ENCOUNTER-->` of a message anybody can read. */
export const readEncounterFence = (text: string): EncounterAct | null => readFence<EncounterAct>(text, FENCE, (o) => {
  const [act, id] = [ownValue(o, 'act'), ownValue(o, 'id')];
  if (act === 'roll') {
    const order = keysIn(o, ['act', 'time', 'whole_table']) ? readRollRequest(o) : null;
    return order && { act, ...order };
  }
  return (act === 'fight' || act === 'over') && isEncounterId(id) && keysIn(o, ['act', 'id']) ? { act, id } : null;
});

export const withoutEncounterFences = (text: string): string => withoutFences(text, FENCE);
