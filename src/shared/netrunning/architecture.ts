/**
 * Building a NET Architecture by the book (Core Rulebook PDF p.211-212): its shape and what lies on every floor, rolled on
 * the tables of the player's imported rulebook (catalog category `net-architecture`). Pure; no table text lives here.
 */
import { rollDice, type RngFn } from '../dice/index.js';
import { NET_ARCHITECTURE_LIMITS } from '../data/catalogGuards.js';
import { NET_BODY_ROLL, NET_LOBBY_ROLLS, type NetArchitectureRow } from '../types/gamedata.js';
import { ICE_TYPES, type FloorType, type ICEType, type NetRating } from '../types/netrun.js';

/** What an Architecture can be called: its name is its file's name. */
export const ARCHITECTURE_NAME = /^[a-zA-Z0-9_-]{1,100}$/;

type FixedFloor = Extract<FloorType, 'file' | 'password' | 'control_node'>;
/** What one table entry puts on a floor. `text` is the entry as printed. */
export type FloorEntry = { text: string } & (
  | { floor_type: FixedFloor; dv: number; ice?: undefined }
  | { floor_type: Extract<FloorType, 'black_ice'>; ice: ICEType[]; dv?: undefined }
);
export interface NetTables { lobby: FloorEntry[]; body: FloorEntry[] }
export type RolledFloor = FloorEntry & { level: string };

/** A floor holds at most this many Black ICE (`assertIceUsable`). */
const MAX_ICE = 10;
const MAX_ENTRY_CHARS = 100;
const MAX_REROLLS = 100;

/** Reads a table cell: `File DVn`, `Password DVn`, `Control Node DVn`, or Black ICE like `X`, `X xN`, `X, Y`. Null: anything else (#252). */
export function readFloorEntry(text: string): FloorEntry | null {
  if (text.length > MAX_ENTRY_CHARS) return null;
  const [, kind, dv] = /^(file|password|control node) DV ?(\d{1,2})$/i.exec(text.trim()) ?? [];
  if (kind !== undefined) {
    return Number(dv) >= NET_ARCHITECTURE_LIMITS.dvMin && Number(dv) <= NET_ARCHITECTURE_LIMITS.dvMax ? { text, floor_type: kind.toLowerCase().replace(' ', '_') as FixedFloor, dv: Number(dv) } : null;
  }
  const ice: ICEType[] = [];
  for (const part of text.split(',')) {
    const [, name, count] = /^([a-z]+)(?: x(\d{1,2}))?$/i.exec(part.trim()) ?? [];
    const type = ICE_TYPES.find((t) => t === name?.toLowerCase());
    const n = Number(count ?? 1);
    if (!type || n < 1 || ice.length + n > MAX_ICE) return null;
    ice.push(...Array<ICEType>(n).fill(type));
  }
  return { text, floor_type: 'black_ice', ice };
}

/** The Lobby table and the Body table of a rating, in roll order; null when a roll is missing or cannot be read. */
export function readNetTables(rows: readonly NetArchitectureRow[], rating: NetRating): NetTables | null {
  const table = (first: number, last: number, has: (r: NetArchitectureRow, roll: number) => boolean): FloorEntry[] | null => {
    const out: FloorEntry[] = [];
    for (let roll = first; roll <= last; roll++) {
      const row = rows.find((r) => has(r, roll));
      const entry = row && 'text' in row ? readFloorEntry(row.text) : null;
      if (!entry) return null;
      out.push(entry);
    }
    return out;
  };
  const lobby = table(1, NET_LOBBY_ROLLS, (r, roll) => r.kind === 'lobby' && r.roll === roll);
  const body = table(NET_BODY_ROLL.min, NET_BODY_ROLL.max, (r, roll) => r.kind === 'body' && r.rating === rating && r.roll === roll);
  return lobby && body ? { lobby, body } : null;
}

/** The main line needs this many floors before a branch fits: it leaves the second floor and ends above the bottom. */
const MAIN_WITH_BRANCH = 4;
const letter = (i: number): string => String.fromCharCode(97 + i);

/**
 * The floor labels from the top down (Core PDF p.211): 3d6 floors (or `floors`, the GM's choice), a branch for every d10 of
 * 7 or more until one fails. The main line is `1`, `2`, `3`...; a branch is `3a`, `4a`... below the main floor it leaves.
 * How the floors are split is up to the GM in the book, here it is left to the dice: the main line stays the longest, so
 * there is one bottom. A branch there are no floors for is dropped.
 */
export function rollShape(rng?: RngFn, floors?: number): string[] {
  const total = floors ?? rollDice(3, 6, rng).total;
  const pick = (from: number, to: number) => from - 1 + rollDice(1, to - from + 1, rng).total;
  const branches: number[] = []; // the length of each
  while (branches.length < total - MAIN_WITH_BRANCH && pick(1, 10) >= 7) branches.push(1);

  let main = branches.length === 0 ? total : MAIN_WITH_BRANCH;
  for (let left = total - main - branches.length; branches.length > 0 && left > 0; left--) {
    const growing = branches.flatMap((length, i) => (length < main - 3 ? [i] : []));
    const at = pick(0, growing.length);
    if (at === 0) main++;
    else branches[growing[at - 1]]++;
  }

  const labels = Array.from({ length: main }, (_, i) => ({ depth: i + 1, branch: '' }));
  branches.forEach((length, i) => {
    const leaves = pick(2, main - 1 - length);
    for (let k = 1; k <= length; k++) labels.push({ depth: leaves + k, branch: letter(i) });
  });
  return labels.sort((a, b) => a.depth - b.depth || (a.branch < b.branch ? -1 : 1)).map((l) => `${l.depth}${l.branch}`);
}

/**
 * Fills the floors from the top down (Core PDF p.211): the first two from the Lobby table (1d6), the rest from the Body
 * table (3d6). An entry with a Program or a Password that is already there is rolled again; Files and Control Nodes repeat.
 */
export function rollFloors({ lobby, body }: NetTables, labels: readonly string[], rng?: RngFn): RolledFloor[] {
  const used = new Set<string>();
  // What an entry is, not how it is printed
  const key = (e: FloorEntry) => (e.ice ? [...e.ice].sort().join() : `${e.floor_type} ${e.dv}`);
  return labels.map((level, i) => {
    const table = i < 2 ? lobby : body;
    const roll = () => (i < 2 ? lobby[rollDice(1, NET_LOBBY_ROLLS, rng).total - 1] : body[rollDice(3, 6, rng).total - NET_BODY_ROLL.min]);
    let entry = roll();
    for (let n = 0; used.has(key(entry)) && n < MAX_REROLLS; n++) entry = roll();
    if (used.has(key(entry))) entry = table.find((e) => !used.has(key(e))) ?? entry;
    if (entry.floor_type === 'black_ice' || entry.floor_type === 'password') used.add(key(entry));
    return { ...entry, level };
  });
}
