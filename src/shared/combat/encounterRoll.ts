/**
 * #638: a roll on the street encounter tables (Core Rulebook PDF p.418-426) and what the campaign keeps of it. Pure, server and UI. The dice are
 * the server's; the entry stays the row of the catalog, and who is in a fight is worked out from that row when the fight begins. #639: an entry
 * can bring somebody else of the same table along (the story-subject), and one can have a bounty, which is paid on the GM's word.
 */
import { ENCOUNTER_LIMITS } from '../data/catalogGuards.js';
import { rollD10, rollPercentile, type RngFn } from '../dice/index.js';
import { JOB_PAY_MAX, jobPay } from '../rules/jobs.js';
import { PLACE_LIMITS, THREAT_RATINGS, type ThreatRating } from '../rules/places.js';
import { ENCOUNTER_TABLES, type EconomyRow, type EncounterRow, type EncounterTable } from '../types/gamedata.js';
import { capCodePoints, stripInvisible } from '../utils/displayText.js';
import { readFence, withoutFences } from '../utils/chatFence.js';
import { asObject, ownValue } from '../utils/rawObject.js';
import { COMBATANT_LIMITS } from './combatants.js';
import { DYING_ERRORS } from './dying.js';
import type { GroupSpec } from './encounterGroup.js';
import { completeTables, groupText, rangeText, readyGroups, sizeText, type EncounterCatalog } from './encounters.js';
import { fitsPrompt, promptBytes } from '../utils/promptBytes.js';

export const ENCOUNTER_ROLL_ERRORS = Object.freeze({
  NO_TABLE: 'This encounter table is not in the catalog: import the Core Rulebook first',
  NOTHING_HERE: 'The Executive Zone has no street encounters. Nothing was rolled.',
  IN_FIGHT: 'End the fight in the Combat window first',
  GONE: 'This encounter is over',
  CHANGED: 'The entry has changed in the catalog since the roll. Roll again.',
  ON_BOARD: 'These people are on the board already',
  NOBODY: 'Nobody in this entry can be placed by the app: add them in the Combat window',
  NO_BOUNTY: 'Nobody pays a bounty in this encounter',
  BOUNTY_PAID: 'The bounty of this encounter is paid',
  NO_PAY: 'What a dangerous job pays is not in the catalog: import the Core Rulebook first',
  BOUNTY_MAX: 'A share of a bounty is at most what a dangerous job pays',
  DEAD: DYING_ERRORS.DEAD,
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

export interface EncounterRoll { tens: number; ones: number; total: number; /** Not in the part of this area: rolled again. */ skipped?: true; /** With `skipped`: rolled again for the other reason, an entry with a story-subject of its own. */ again?: true }
/** `from`: the first number of the printed outcome, which is what `readyGroups` goes by; null (and no text): nothing is printed for the number. */
export interface SecondRoll { d10: number; from: number | null; text: string | null; /** The same people as the first side: rolled again. */ skipped?: true }
/** An entry as it was rolled. */
export interface RolledEntry {
  rolls: EncounterRoll[];
  from: number;
  to: number;
  title: string;
  text: string;
  second?: SecondRoll[];
  /** Notices that the row is not the one that was rolled any more. It protects nothing. */
  row_key: string;
}
/** `street_encounter` of the world state: at most one, until it is over. */
export interface StreetEncounter extends RolledEntry {
  id: string;
  at: string;
  table: EncounterTable;
  place?: string;
  rating?: ThreatRating;
  /** #639: the story-subject, somebody else on the same table; never one of theirs. */
  subject?: RolledEntry;
  /** Its people were put into the tracker. */
  on_board?: true;
  /** That fight has ended, and the encounter is kept for its bounty. */
  fight_over?: true;
  /** What was paid of the bounty. */
  bounty?: number;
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

/** Somebody in it is somebody else on the table, whatever the second roll says. */
const isSubjectEntry = (row: EncounterRow): boolean => (row.groups ?? []).some((g) => g.reroll === true);
/** With this second roll they are there. */
const needsSubject = (row: EncounterRow, second: readonly SecondRoll[] | undefined): boolean => {
  const outcome = second?.find((s) => !s.skipped)?.from ?? null;
  return !row.follow_up?.each_side && (row.groups ?? []).some((g) => g.reroll === true && (g.on === undefined || g.on === outcome));
};

/** One entry of a whole table. `subject`: the roll for a story-subject, which is no entry that has one itself. */
function rollEntry(rows: readonly EncounterRow[], table: EncounterTable, part: { from: number; to: number }, subject: boolean, rng?: RngFn): { row: EncounterRow; rolled: RolledEntry } {
  const rolls: EncounterRoll[] = [];
  for (;;) {
    const roll = rollPercentile(rng);
    const row = rows.find((r) => r.table === table && roll.total >= r.from && roll.total <= r.to)!;
    const why = roll.total < part.from || roll.total > part.to ? {} : subject && isSubjectEntry(row) ? { again: true as const } : null;
    if (why && rolls.length + 1 < ROLL_TRIES) { rolls.push({ ...roll, skipped: true, ...why }); continue; }
    rolls.push(roll);
    return { row, rolled: { rolls, from: row.from, to: row.to, title: row.title, text: row.text, ...(row.follow_up ? { second: secondRolls(row.follow_up, rng) } : {}), row_key: rowKey(row) } };
  }
}

export interface EncounterOrder { rows: readonly EncounterRow[]; table: EncounterTable; rating?: ThreatRating; place?: string; /** The book's "unless": no result is avoided. */ wholeTable: boolean }

/** The encounter, or the fixed text of why nothing was rolled. */
export function rollEncounter({ rows, table, rating, place, wholeTable }: EncounterOrder, rng?: RngFn): Omit<StreetEncounter, 'id' | 'at'> | string {
  const part = partOf(rating);
  if (part === 'none') return ENCOUNTER_ROLL_ERRORS.NOTHING_HERE;
  if (!completeTables(rows).includes(table)) return ENCOUNTER_ROLL_ERRORS.NO_TABLE;
  const counts = wholeTable ? { from: 1, to: 100 } : part;
  const { row, rolled } = rollEntry(rows, table, counts, false, rng);
  return {
    table, ...(place ? { place } : {}), ...(rating ? { rating } : {}), ...rolled,
    ...(needsSubject(row, rolled.second) ? { subject: rollEntry(rows, table, counts, true, rng).rolled } : {}),
  };
}

const int = (v: unknown, min: number, max: number): v is number => typeof v === 'number' && Number.isInteger(v) && v >= min && v <= max;
const str = (v: unknown, max: number): v is string => typeof v === 'string' && v.length > 0 && v.length <= max;

function readEntry(o: object | null): RolledEntry | null {
  const L = STREET_LIMITS;
  const get = (key: string) => ownValue(o, key);
  const [from, to, title, text, key] = ['from', 'to', 'title', 'text', 'row_key'].map(get);
  if (!int(from, 1, 100) || !int(to, from, 100) || !str(title, L.title) || !str(text, L.text) || !isEncounterId(key)) return null;
  const list = <T>(name: string, max: number, read: (item: object | null) => T | null): T[] | null => {
    const items = get(name);
    if (!Array.isArray(items) || items.length < 1 || items.length > max) return null;
    const out = items.map((i) => read(asObject(i)));
    return out.every((i): i is Awaited<T> & NonNullable<T> => i !== null) ? out : null;
  };
  const skipped = (i: object | null) => (ownValue(i, 'skipped') === true ? { skipped: true as const } : {});
  const rolls = list<EncounterRoll>('rolls', L.rolls, (i) => {
    const [tens, ones, total, again] = [ownValue(i, 'tens'), ownValue(i, 'ones'), ownValue(i, 'total'), ownValue(i, 'again') === true];
    const why = skipped(i);
    return int(tens, 0, 9) && int(ones, 0, 9) && total === (tens * 10 + ones || 100) && (!again || why.skipped) ? { tens, ones, total, ...why, ...(again ? { again } : {}) } : null;
  });
  const second = get('second') === undefined ? undefined : list<SecondRoll>('second', L.second, (i) => {
    const [d10, first, says] = [ownValue(i, 'd10'), ownValue(i, 'from'), ownValue(i, 'text')];
    if (!int(d10, 1, L.die)) return null;
    if (first === null && says === null) return { d10, from: null, text: null, ...skipped(i) };
    return int(first, 1, L.die) && str(says, L.outcomeText) ? { d10, from: first, text: says, ...skipped(i) } : null;
  });
  return rolls && second !== null ? { rolls, from, to, title, text, ...(second ? { second } : {}), row_key: key } : null;
}

/** Stored data rebuilt from the keys it may have; null for anything that is no encounter. */
export function readStreetEncounter(raw: unknown): StreetEncounter | null {
  const o = asObject(raw);
  const get = (key: string) => ownValue(o, key);
  const [id, at, table, place, rating, bounty] = ['id', 'at', 'table', 'place', 'rating', 'bounty'].map(get);
  const found = { table: ENCOUNTER_TABLES.find((t) => t === table), rating: THREAT_RATINGS.find((r) => r === rating) };
  if (!isEncounterId(id) || !str(at, STREET_LIMITS.at) || !found.table || (rating !== undefined && !found.rating) || (place !== undefined && !str(place, 2 * STREET_LIMITS.place))
    || (bounty !== undefined && !int(bounty, 1, JOB_PAY_MAX))) return null;
  const entry = readEntry(o);
  const inner = asObject(get('subject'));
  const subject = get('subject') === undefined ? undefined : ownValue(inner, 'subject') === undefined ? readEntry(inner) : null;
  if (!entry || subject === null) return null;
  const onBoard = get('on_board') === true;
  return {
    id, at, table: found.table, ...(place !== undefined ? { place } : {}), ...(found.rating ? { rating: found.rating } : {}), ...entry, ...(subject ? { subject } : {}),
    ...(onBoard ? { on_board: true as const } : {}), ...(onBoard && get('fight_over') === true ? { fight_over: true as const } : {}), ...(bounty === undefined ? {} : { bounty }),
  };
}

/** The row that was rolled; null when the catalog has another one in its place now. */
export function rowOf(rows: readonly EncounterRow[], e: Pick<StreetEncounter, 'table' | 'from' | 'to' | 'row_key'>): EncounterRow | null {
  const row = rows.find((r) => r.table === e.table && r.from === e.from && r.to === e.to);
  return row && rowKey(row) === e.row_key ? row : null;
}

/** `specs`: whom the app can put on the board; `left`: everybody else in a line each, the GM's. */
export interface FightGroups { specs: GroupSpec[]; left: string[] }

/** The people of one entry. With a story-subject that was rolled, whoever is "somebody else on the table" is known. */
export function fightGroups(entry: EncounterRow, e: Pick<StreetEncounter, 'second' | 'subject'>, c: EncounterCatalog): FightGroups {
  const row = e.subject ? { ...entry, groups: entry.groups?.filter((g) => !g.reroll) } : entry;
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

/** Everybody in it, the story-subject's people too (a story-subject has none of their own); null: the catalog has another row in the place of one of the entries. */
export function peopleOf(rows: readonly EncounterRow[], e: StreetEncounter, c: EncounterCatalog): FightGroups | null {
  const row = rowOf(rows, e);
  const subject = e.subject && rowOf(rows, { table: e.table, ...e.subject });
  if (!row || subject === null) return null;
  const all = [fightGroups(row, e, c), ...(subject ? [fightGroups({ ...subject, groups: subject.groups?.filter((g) => !g.reroll) }, e.subject!, c)] : [])];
  return { specs: all.flatMap((p) => p.specs), left: all.flatMap((p) => p.left) };
}

/** Book texts are read at use time: the word is all an entry says of it, and never an amount. */
const BOUNTY_RE = /\bbount(?:y|ies)\b/i;
export const hasBounty = (e: Pick<StreetEncounter, 'text' | 'subject'>): boolean => BOUNTY_RE.test(e.text) || (e.subject !== undefined && BOUNTY_RE.test(e.subject.text));

/** The most a share can be, what a dangerous job pays (PDF p.382), since the book prints no bounty; undefined without that row (#252). */
export function bountyLimit(rows: readonly EconomyRow[]): number | undefined {
  const pay = jobPay(rows, 'dangerous');
  return pay === undefined || pay < 1 ? undefined : Math.min(Math.floor(pay), JOB_PAY_MAX);
}

/** `unknown`: without the row nothing can be paid. The dead are paid nothing. */
export type BountyView = { at_most: number } | { paid: number } | { unknown: true };
export function bountyOf(e: StreetEncounter, limit: number | undefined, dead = false): BountyView | null {
  if (e.bounty !== undefined) return { paid: e.bounty };
  if (dead || !hasBounty(e)) return null;
  return limit === undefined ? { unknown: true } : { at_most: limit };
}

/** Invented: after its fight an open bounty waits through less than this, so that wounds can be seen to first. */
const BOUNTY_WAITS_HOURS = 24;
/** Whoever was in the street has gone when an hour has passed. */
export const endsWithTime = (e: StreetEncounter | null, hours: number): boolean => !(e?.fight_over && hasBounty(e) && e.bounty === undefined && hours < BOUNTY_WAITS_HOURS);

export const plain = (s: string): string => stripInvisible(s.replace(/\s+/g, ' ')).replace(/[<>]/g, ' ').trim();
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
  e.rolls.map((r) => `${two(r.total)}${r.again ? ' (they have a story-subject too, rolled again)' : r.skipped ? ' (not in this area, rolled again)' : ''}`).join(', ');

/** Who the story-subject is, with every die. */
export const subjectLines = ({ subject: s }: Pick<StreetEncounter, 'subject'>): string[] => (s ? [`Story-subject, 1d100: ${rollLine(s)}`, `${rangeText(s)}: ${plain(s.title)}`, ...secondLines(s)] : []);

/** What the chat shows of a roll: book text, but no markup of ours in it. */
export function encounterText(e: Pick<StreetEncounter, 'table' | 'place' | 'rating' | 'rolls' | 'from' | 'to' | 'title' | 'second' | 'subject'>): string {
  const where = [e.place && plain(e.place), e.rating && `${e.rating} Zone`].filter(Boolean).join(', ');
  return [`Street encounter, ${e.table}${where ? ` (${where})` : ''}`, `1d100: ${rollLine(e)}`, `${rangeText(e)}: ${plain(e.title)}`, ...secondLines(e), ...subjectLines(e)].join('\n');
}

export interface GMEncounter {
  id: string; time: EncounterTable; roll: number; title: string; second_roll?: string[]; on_the_board?: true;
  /** Its fight has ended; it waits for the bounty or was paid. */
  fight_over?: true;
  bounty?: BountyView;
  story_subject?: { title: string; second_roll?: string[]; text?: string };
  /** Whom `fight` puts into the tracker, and whom the GM has to add. */
  app_can_place?: string[]; yours?: string[];
  text?: string;
  /** Not everything had room. */
  more?: true;
}

/** Those the app can put on the board, a group in each line. */
export const placedLines = (specs: readonly GroupSpec[]): string[] => specs.map((s) => `${s.name && s.name !== s.block ? `${s.name} (${s.block})` : s.block}: ${sizeText(s.size)}`);

/** What the window gets. `now`: the table of the in-game hour; `people` null: no encounter, or its row is not in the catalog any more. */
export interface StreetEncounterView { encounter: StreetEncounter | null; now: EncounterTable; people: { app_can_place: string[]; yours: string[] } | null; /** Absent: nobody pays one. */ bounty?: BountyView }

/** `[WORLD STATE].street_encounter`, within `ENCOUNTER_GM_BYTES`. `people` null: the row is not in the catalog any more. */
export function encounterForGM(e: StreetEncounter, people: FightGroups | null, limit: number | undefined, dead = false): GMEncounter {
  const clean = (s: string) => stripInvisible(s).trim();
  const bounty = bountyOf(e, limit, dead);
  // `more` keeps its room until everything is in
  let out: GMEncounter = {
    id: e.id, time: e.table, roll: e.rolls.at(-1)!.total, title: clean(e.title), ...(e.fight_over ? { fight_over: true } : e.on_board ? { on_the_board: true } : {}),
    ...(bounty ? { bounty } : {}), ...(e.subject ? { story_subject: { title: clean(e.subject.title) } } : {}), more: true,
  };
  let whole = true;
  type Put<T> = (now: GMEncounter, value: T) => GMEncounter;
  const inSubject = (now: GMEncounter, more: object): GMEncounter => ({ ...now, story_subject: { ...now.story_subject!, ...more } });
  const addLines = (lines: readonly string[], put: Put<string[]>): void => {
    const kept: string[] = [];
    for (const line of lines) {
      if (!fitsPrompt(put(out, [...kept, line]), ENCOUNTER_GM_BYTES)) { whole = false; break; }
      kept.push(line);
    }
    if (kept.length > 0) out = put(out, kept);
  };
  addLines(secondLines(e), (now, second_roll) => ({ ...now, second_roll }));
  if (e.subject) addLines(secondLines(e.subject), (now, second_roll) => inSubject(now, { second_roll }));
  // After the fight nobody is put on the board again
  const { specs, left } = (!e.fight_over && people) || { specs: [], left: [] };
  addLines(placedLines(specs), (now, app_can_place) => ({ ...now, app_can_place }));
  addLines(left, (now, yours) => ({ ...now, yours }));

  /** The longest start of a text that has room. */
  const addText = (raw: string, bytes: number, put: Put<string>): void => {
    const text = Array.from(clean(raw));
    let [fits, over] = [0, text.length + 1];
    while (over - fits > 1) {
      const n = (fits + over) >> 1;
      if (fitsPrompt(put(out, text.slice(0, n).join('')), bytes)) fits = n; else over = n;
    }
    if (fits > 0) out = put(out, text.slice(0, fits).join(''));
    if (fits < text.length) whole = false;
  };
  if (e.subject) addText(e.subject.text, Math.floor((promptBytes(out) + ENCOUNTER_GM_BYTES) / 2), (now, text) => inSubject(now, { text }));
  addText(e.text, ENCOUNTER_GM_BYTES, (now, text) => ({ ...now, text }));
  if (!whole) return out;
  const { more: _more, ...rest } = out;
  return rest;
}

/** `id`: of the encounter the GM or the player saw, so that nothing late acts on another one. */
export type EncounterAct = { act: 'roll'; time?: EncounterTable; whole_table?: boolean } | { act: 'fight' | 'over'; id: string } | { act: 'bounty'; id: string; eb: number };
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

/** The share of a bounty, from a request; null for anything else. */
export function readBounty(o: object): { id: string; eb: number } | null {
  const [id, eb] = [ownValue(o, 'id'), ownValue(o, 'eb')];
  return keysIn(o, ['id', 'eb']) && isEncounterId(id) && int(eb, 1, JOB_PAY_MAX) ? { id, eb } : null;
}

/** The first `<!--ENCOUNTER {...} ENCOUNTER-->` of a message anybody can read. */
export const readEncounterFence = (text: string): EncounterAct | null => readFence<EncounterAct>(text, FENCE, (o) => {
  const [act, id] = [ownValue(o, 'act'), ownValue(o, 'id')];
  if (act === 'roll') {
    const order = keysIn(o, ['act', 'time', 'whole_table']) ? readRollRequest(o) : null;
    return order && { act, ...order };
  }
  if (act === 'bounty') {
    const { act: _act, ...rest } = o as { act: unknown };
    const share = readBounty(rest);
    return share && { act, ...share };
  }
  return (act === 'fight' || act === 'over') && isEncounterId(id) && keysIn(o, ['act', 'id']) ? { act, id } : null;
});

export const withoutEncounterFences = (text: string): string => withoutFences(text, FENCE);
