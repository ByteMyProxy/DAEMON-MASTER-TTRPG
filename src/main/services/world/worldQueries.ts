// #25: the one reader of the world entries for the routes, the GM context and the chat. Only what the world reader
// wrote, of ready, enabled, global books; every row is cleaned and capped again on its way out.
import type Database from 'better-sqlite3';
import type { ChunkResult } from '../../../shared/types/rag.js';
import { isValidUUID } from '../../../shared/utils/uuid.js';
import { cleanAndCap } from '../../../shared/utils/mapMarkers.js';
import {
  excerptAround, findFolded, foldText, isWorldType, pageAt, readFacts, WORLD_LIMITS, worldNameKey,
  type WorldEntry, type WorldListResponse, type WorldName, type WorldPassage, type WorldSummary, type WorldType,
} from '../../../shared/world/entries.js';

type Db = { getDatabase(): Database.Database };

/** Everything an entry has to be to be shown or told. Code literals only. */
const FROM = `FROM entities e JOIN documents d ON d.id = e.document_id LEFT JOIN text_chunks c ON c.id = e.chunk_id
  WHERE d.scope = 'global' AND d.status = 'ready' AND d.enabled = 1 AND e.read_version IS NOT NULL
    AND e.entity_type IN ('npc', 'location', 'corporation')`;
const PAGE = 'COALESCE(c.pdf_page_start, c.page_start)';
const COLUMNS = `e.id, e.name, e.entity_type AS type, e.document_id, d.source_name AS book, ${PAGE} AS page, e.description,
  CASE WHEN instr(c.content, '## Page ') > 0 THEN c.content END AS broken`;

export const WORLD_PAGE_SIZE = 200;
const SEARCH_ENTRIES = 30;
const SEARCH_PASSAGES = 10;
const EXCERPTS = 5;
/** Text one request cleans and compares for them, and the chunks it reads at a time. */
const EXCERPT_CHARS = 1_000_000;
const EXCERPT_STEP = 250;
export const WORLD_NAMES_MAX = 3000;
const MAX_WORDS = 8;

export interface WorldFilter { type?: WorldType; documentId?: string }

/** `broken`: the passage of the entry when a page break runs through it. */
interface Row extends WorldSummary { broken?: string | null; properties?: string; source_text?: string }

function readWorldRow(row: Row): WorldSummary | null {
  if (!isWorldType(row.type)) return null;
  const name = cleanAndCap(row.name, WORLD_LIMITS.name);
  if (name === '') return null;
  return {
    id: row.id, name, type: row.type, document_id: row.document_id, book: row.book,
    page: row.broken ? pageAt(row.broken, row.page, name) : row.page ?? null,
    description: cleanAndCap(row.description, WORLD_LIMITS.description),
  };
}

function narrowed(filter: WorldFilter): { sql: string; params: string[] } {
  const params: string[] = [];
  let sql = '';
  if (filter.type) { sql += ' AND e.entity_type = ?'; params.push(filter.type); }
  if (filter.documentId) { sql += ' AND e.document_id = ?'; params.push(filter.documentId); }
  return { sql, params };
}

const present = <T>(rows: Array<T | null>): T[] => rows.filter((r): r is T => r !== null);

export function listWorldEntries(db: Db, filter: WorldFilter, offset: number): Omit<WorldListResponse, 'reading'> {
  const sql = db.getDatabase();
  const { sql: where, params } = narrowed(filter);
  const rows = sql.prepare(`SELECT ${COLUMNS} ${FROM}${where} ORDER BY e.name COLLATE NOCASE, e.id LIMIT ? OFFSET ?`)
    .all(...params, WORLD_PAGE_SIZE, offset) as Row[];
  return {
    entries: present(rows.map(readWorldRow)),
    total: sql.prepare(`SELECT COUNT(*) ${FROM}${where}`).pluck().get(...params) as number,
    books: sql.prepare(`SELECT e.document_id, d.source_name AS book, COUNT(*) AS count ${FROM} GROUP BY e.document_id ORDER BY d.source_name`)
      .all() as WorldListResponse['books'],
  };
}

/** One entry without its passages; null for anything the window would not show. */
export function findWorldEntry(db: Db, id: unknown): (WorldSummary & { facts: WorldEntry['facts']; source: string }) | null {
  if (!isValidUUID(id)) return null;
  const row = db.getDatabase().prepare(`SELECT ${COLUMNS}, e.properties, e.source_text ${FROM} AND e.id = ?`).get(id) as Row | undefined;
  const entry = row ? readWorldRow(row) : null;
  if (!row || !entry) return null;
  let facts: unknown = null;
  try { facts = JSON.parse(row.properties ?? '{}'); } catch { /* no facts */ }
  return { ...entry, facts: readFacts(entry.type, facts), source: cleanAndCap(row.source_text ?? '', WORLD_LIMITS.excerpt) };
}

/**
 * The entry with the book's own words around its name, in book order. The book is looked through in steps, with other
 * requests in between, and only a bounded amount of it is cleaned and compared, whatever name and text it holds.
 */
export async function readWorldEntry(db: Db, id: string): Promise<WorldEntry | null> {
  const found = findWorldEntry(db, id);
  if (!found) return null;
  const { source, ...entry } = found;
  type Chunk = { id: string; at: number; content: string | null; page: number | null };
  const columns = 'id, chunk_index AS at, COALESCE(pdf_page_start, page_start) AS page';
  const sql = db.getDatabase();
  const own = sql.prepare(`SELECT ${columns}, content FROM text_chunks WHERE id = (SELECT chunk_id FROM entities WHERE id = ?)`).get(id) as Chunk | undefined;
  // LIKE only narrows down: line breaks and kinds of apostrophes in the book are folded afterwards.
  const step = sql.prepare(
    `SELECT ${columns}, CASE WHEN content LIKE ? AND content_type IS NOT 'index' THEN content END AS content
       FROM text_chunks WHERE document_id = ? AND chunk_index > ? ORDER BY chunk_index LIMIT ${EXCERPT_STEP}`,
  );
  const like = likePart(entry.name);
  const name = foldText(entry.name);
  const hits: Array<{ at: number; text: string; page: number | null }> = [];
  let chars = 0;
  const enough = (): boolean => hits.length === EXCERPTS || chars > EXCERPT_CHARS;
  const look = (c: Chunk): void => {
    if (c.content === null) return;
    chars += c.content.length;
    if (findFolded(foldText(c.content), name) === -1) return;
    hits.push({ at: c.at, text: excerptAround(c.content, entry.name), page: pageAt(c.content, c.page, entry.name) });
  };
  if (own) look(own);
  for (let last = -1; !enough();) {
    const rows = step.all(like, entry.document_id, last) as Chunk[];
    for (const c of rows) if (c.id !== own?.id && !enough()) look(c);
    if (rows.length < EXCERPT_STEP) break;
    last = rows[rows.length - 1].at;
    await new Promise((r) => { setImmediate(r); });
  }
  const excerpts = hits.sort((a, b) => a.at - b.at).map(({ text, page }) => ({ text, page }));
  return { ...entry, excerpts: excerpts.length > 0 || source === '' ? excerpts : [{ text: source, page: entry.page }] };
}

/** Every word of the search has to stand in the name or the description; the closest names first. */
export function searchWorldEntries(db: Db, text: string, filter: WorldFilter): WorldSummary[] {
  const wanted = foldText(text);
  const words = wanted.split(' ').filter(Boolean).slice(0, MAX_WORDS);
  if (words.length === 0) return [];
  const { sql: where, params } = narrowed(filter);
  const each = words.map(() => ' AND (e.name LIKE ? OR e.description LIKE ?)').join('');
  const likes = words.flatMap((w) => [likePart(w), likePart(w)]);
  const rows = db.getDatabase().prepare(`SELECT ${COLUMNS} ${FROM}${where}${each}`).all(...params, ...likes) as Row[];
  const rank = (e: Row): number => {
    const name = foldText(e.name);
    if (name === wanted) return 0;
    if (name.startsWith(wanted)) return 1;
    if (findFolded(name, wanted) !== -1) return 2;
    if (words.every((w) => name.includes(w))) return 3;
    return 4;
  };
  const has = (e: Row): boolean => { const t = `${foldText(e.name)} ${foldText(e.description)}`; return words.every((w) => t.includes(w)); };
  return present(rows.filter(has).map((e) => ({ e, r: rank(e) }))
    .sort((a, b) => a.r - b.r || a.e.name.localeCompare(b.e.name)).slice(0, SEARCH_ENTRIES).map((x) => readWorldRow(x.e)));
}

/** Retrieval results as passages of enabled books, their text read from the database, in the order they came. */
export function readPassages(db: Db, hits: readonly ChunkResult[], text: string, documentId?: string): WorldPassage[] {
  const get = db.getDatabase().prepare(
    `SELECT c.id, c.document_id, d.source_name AS book, ${PAGE} AS page, c.section_title AS section, c.content AS text
       FROM text_chunks c JOIN documents d ON d.id = c.document_id
      WHERE c.id = ? AND d.scope = 'global' AND d.status = 'ready' AND d.enabled = 1`,
  );
  const out: WorldPassage[] = [];
  for (const hit of hits) {
    const row = get.get(hit.chunk_id) as WorldPassage | undefined;
    if (!row || (documentId && row.document_id !== documentId)) continue;
    // "Page N" is a mark of the conversion, not a heading of the book.
    const section = row.section && !/^Page \d+$/.test(row.section) ? cleanAndCap(row.section, 120) : null;
    out.push({ ...row, section, page: pageAt(row.text, row.page, text), text: excerptAround(row.text, text) });
    if (out.length === SEARCH_PASSAGES) break;
  }
  return out;
}

/** Every name once (the first book that has it), for the links in the chat. */
export function listWorldNames(db: Db, max = WORLD_NAMES_MAX): WorldName[] {
  const rows = db.getDatabase().prepare(`SELECT e.id, e.name, e.entity_type AS type ${FROM} ORDER BY d.uploaded_at, e.name, e.id`)
    .all() as Array<{ id: string; name: string; type: string }>;
  const seen = new Set<string>();
  const out: WorldName[] = [];
  for (const { id, name, type } of rows) {
    const key = worldNameKey(name);
    if (!isWorldType(type) || name.length > WORLD_LIMITS.name || seen.has(key)) continue;
    seen.add(key);
    out.push({ id, name, type });
  }
  return out.sort((a, b) => (a.name < b.name ? -1 : 1)).slice(0, max);
}

/** The entries whose name stands in `text` as whole words, the longest names first, one per name. */
export function entriesNamedIn(db: Db, text: string, max: number): Array<WorldSummary & { facts: WorldEntry['facts'] }> {
  const folded = foldText(text);
  return listWorldNames(db, Infinity)
    .filter((n) => findFolded(folded, foldText(n.name)) !== -1)
    .sort((a, b) => b.name.length - a.name.length || a.name.localeCompare(b.name))
    .slice(0, max)
    .flatMap((n) => findWorldEntry(db, n.id) ?? []);
}

/** What the player reads in the World window, for `[OPEN WINDOWS]`: the entry from its stored row, never the client's words. */
export function readWorldContext(db: Db, raw: Record<string, unknown>): Record<string, unknown> | null {
  const browsed = Object.hasOwn(raw, 'browsedEntity') ? raw.browsedEntity : null;
  const id = typeof browsed === 'object' && browsed !== null && Object.hasOwn(browsed, 'id') ? (browsed as { id: unknown }).id : null;
  const entry = findWorldEntry(db, id);
  const search = Object.hasOwn(raw, 'lastSearch') && typeof raw.lastSearch === 'string' ? cleanAndCap(raw.lastSearch, 200) : '';
  if (!entry && search === '') return null;
  return {
    ...(entry && { browsedEntity: { name: entry.name, type: entry.type, description: entry.description } }),
    ...(search !== '' && { lastSearch: search }),
  };
}

/**
 * A LIKE pattern that finds every row with `text`, however it is spelled: the beginning of its
 * longest run of plain letters and digits (SQLite compares letter by letter, so a long one is slow).
 */
function likePart(text: string): string {
  return `%${text.split(/[^A-Za-z0-9]+/).reduce((a, b) => (b.length > a.length ? b : a), '').slice(0, 16)}%`;
}
