/**
 * #573: deterministic parser of the tables that build a NET Architecture (Core Rulebook PDF p.211-212): the DVs per
 * Difficulty Rating, the Lobby table and the Body table. No LLM and no book data here: a table that cannot be read
 * completely gives no rows, it is never repaired (#252).
 */
import { CATALOG_VALIDATORS } from '../../shared/data/catalogGuards.js';
import { NET_LOBBY_ROLLS, NET_BODY_ROLL, type NetArchitectureRow } from '../../shared/types/gamedata.js';
import { NET_RATINGS, type NetRating } from '../../shared/types/netrun.js';
import { MAX_EVIDENCE_LINE_CHARS, SEPARATOR_ROW_RE, splitCells } from './extractorRules.js';

const letters = (s: string): string => s.toLowerCase().replace(/[^a-z0-9]/g, '');
const DV_CELL_RE = /^DV ?(\d{1,2})$/i;
const RANK_CELL_RE = /^(\d{1,2})( or less)?$/i;
const NONE_CELL_RE = /^N\/A$/i;
const ROLL_CELL_RE = /^\d{1,2}$/;

/** The rating each value column stands for: `<Rating> <word>` with all four ratings once, else undefined. */
function ratingColumns(cells: readonly string[], word: string): NetRating[] | undefined {
  const ratings = cells.map((c) => NET_RATINGS.find((r) => letters(c) === `${r}${word}`));
  return ratings.length === NET_RATINGS.length && NET_RATINGS.every((r) => ratings.includes(r)) ? (ratings as NetRating[]) : undefined;
}

const titled = (rating: string): string => rating[0].toUpperCase() + rating.slice(1);

function difficultyRows(header: readonly string[], body: readonly string[][]): NetArchitectureRow[] {
  const columns = ratingColumns(header.slice(1), 'difficulty');
  if (!columns || body.length !== 3) return [];
  const row = (label: string) => body.find((cells) => letters(cells[0]).includes(label))?.slice(1);
  const dvs = row('controlnodedv')?.map((c) => DV_CELL_RE.exec(c)?.[1]);
  const ranks = row('fightingchance')?.map((c) => (ROLL_CELL_RE.test(c) ? c : undefined));
  const risky = row('diebefore')?.map((c) => (NONE_CELL_RE.test(c) ? null : RANK_CELL_RE.exec(c)?.[1]));
  if (!dvs || !ranks || !risky || [...dvs, ...ranks, ...risky].includes(undefined)) return [];
  return columns.map((rating, i) => ({
    name: `${titled(rating)} NET Architecture`, kind: 'difficulty', rating, dv: Number(dvs[i]), rank: Number(ranks[i]),
    ...(risky[i] === null ? {} : { risky_rank: Number(risky[i]) }),
  }));
}

/** The body rows hold rolls `first`, `first + 1`... in order and nothing else. */
const rollsInOrder = (body: readonly string[][], first: number, last: number): boolean =>
  body.length === last - first + 1 && body.every((cells, i) => ROLL_CELL_RE.test(cells[0]) && Number(cells[0]) === first + i);

function lobbyRows(header: readonly string[], body: readonly string[][]): NetArchitectureRow[] {
  if (header.length !== 2 || letters(header[1]) !== 'lobbyfloor' || !rollsInOrder(body, 1, NET_LOBBY_ROLLS)) return [];
  return body.map((cells, i) => ({ name: `Lobby floor, roll ${i + 1}`, kind: 'lobby', roll: i + 1, text: cells[1] }));
}

function bodyRows(header: readonly string[], body: readonly string[][]): NetArchitectureRow[] {
  const columns = ratingColumns(header.slice(1), 'floor');
  if (!columns || !rollsInOrder(body, NET_BODY_ROLL.min, NET_BODY_ROLL.max)) return [];
  return columns.flatMap((rating, c) => body.map((cells, i): NetArchitectureRow => {
    const roll = NET_BODY_ROLL.min + i;
    return { name: `${titled(rating)} floor, roll ${roll}`, kind: 'body', rating, roll, text: cells[c + 1] };
  }));
}

/**
 * Rows of the three tables, each kind from the first table of its shape that was read completely. The header decides
 * which one a table is; a missing row, column or cell, or a cell of another form leaves the whole table out.
 */
export function parseNetArchitectureTables(markdown: string): NetArchitectureRow[] {
  const lines = markdown.split('\n');
  const found = new Map<string, NetArchitectureRow[]>();
  for (let i = 0; i < lines.length; i++) {
    if (!lines[i].trimStart().startsWith('|')) continue;
    let end = i + 1;
    while (end < lines.length && lines[end].trimStart().startsWith('|')) end++;
    const table = lines.slice(i, end);
    i = end - 1;
    if (table.length > 2 + NET_BODY_ROLL.max || table.length < 3 || table.some((l) => l.length > MAX_EVIDENCE_LINE_CHARS)
      || !SEPARATOR_ROW_RE.test(table[1].trim())) continue;
    const [header, , ...body] = table.map((l) => splitCells(l).map((c) => c.replace(/\s+/g, ' ')));
    if (body.some((cells) => cells.length !== header.length)) continue;
    const first = letters(header[0]);
    const rows = first === '' ? difficultyRows(header, body)
      : first === 'roll' ? lobbyRows(header, body)
      : first === 'roll3d6' ? bodyRows(header, body) : [];
    if (rows.length > 0 && !found.has(rows[0].kind) && rows.every(CATALOG_VALIDATORS['net-architecture'])) found.set(rows[0].kind, rows);
  }
  return (['difficulty', 'lobby', 'body'] as const).flatMap((kind) => found.get(kind) ?? []);
}
