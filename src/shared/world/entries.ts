// #25: the people, places and corporations of the player's books. The one rule for what of a model's answer is kept,
// shared by the reader (`services/world/WorldReader.ts`), the queries and the window. Pure; the caps are invented.
import { cleanAndCap, cleanMapText } from '../utils/mapMarkers.js';

export const WORLD_TYPES = ['npc', 'location', 'corporation'] as const;
export type WorldType = typeof WORLD_TYPES[number];

export function isWorldType(v: unknown): v is WorldType {
  return typeof v === 'string' && (WORLD_TYPES as readonly string[]).includes(v);
}

/** The short facts an entry of each type may carry. */
export const WORLD_FACTS: Record<WorldType, readonly string[]> = {
  npc: ['role', 'affiliation'],
  location: ['kind', 'area'],
  corporation: ['industry', 'headquarters'],
};

export const WORLD_LIMITS = {
  nameMin: 3,
  name: 80,
  description: 600,
  fact: 120,
  excerpt: 400,
  perAnswer: 120,
  entriesPerBook: 3000,
  chunksPerBook: 5000,
} as const;

export type WorldFacts = Record<string, string>;

export interface WorldSummary {
  id: string;
  name: string;
  type: WorldType;
  document_id: string;
  book: string;
  /** PDF page of the first passage; null when it is not known. */
  page: number | null;
  description: string;
}

export interface WorldExcerpt { text: string; page: number | null }

export interface WorldEntry extends WorldSummary {
  facts: WorldFacts;
  excerpts: WorldExcerpt[];
}

export interface WorldPassage {
  id: string;
  document_id: string;
  book: string;
  page: number | null;
  section: string | null;
  text: string;
}

/** `waiting`: there is more to read, and something is in the way (the GM is busy, the day's calls are used, an outage). */
export interface WorldReading { state: 'idle' | 'reading' | 'waiting' | 'off'; parts_left: number }

export interface WorldListResponse {
  entries: WorldSummary[];
  total: number;
  books: Array<{ document_id: string; book: string; count: number }>;
  reading: WorldReading;
}

export interface WorldSearchResponse { entries: WorldSummary[]; passages: WorldPassage[] }

export interface WorldName { id: string; name: string; type: WorldType }

const WORD_CHAR = /[\p{L}\p{N}]/u;

/** Text as names are compared in it: cleaned, one kind of apostrophe and dash, lower case. */
export function foldText(s: string): string {
  return cleanMapText(s).replace(/[‘’`´]/g, "'").replace(/[‐‑‒–—]/g, '-').toLowerCase();
}

/** Where a folded name stands in folded text as whole words, or -1. */
export function findFolded(text: string, name: string): number {
  if (name === '') return -1;
  const first = WORD_CHAR.test(name[0]);
  const last = WORD_CHAR.test(name[name.length - 1]);
  for (let at = text.indexOf(name); at !== -1;) {
    const before = at > 0 && first && WORD_CHAR.test(text[at - 1]);
    const end = at + name.length;
    const after = end < text.length && last && WORD_CHAR.test(text[end]);
    if (!before && !after) return at;
    // The next place can only be behind the end of this word: "aaaa…" is not tried at every letter.
    let next = at + 1;
    if (first) while (next < text.length && WORD_CHAR.test(text[next])) next += 1;
    at = text.indexOf(name, next);
  }
  return -1;
}

/** Two spellings of one name: case, punctuation and a leading "the" do not count. */
export function worldNameKey(name: string): string {
  return foldText(name).replace(/[^\p{L}\p{N}]+/gu, ' ').trim().replace(/^the /, '');
}

/** Text without the page marks and heading signs of the conversion, which are not the book's words. */
function withoutMarks(text: string): string {
  return text.split('\n').map((l) => l.replace(/^#{1,6} (?:Page \d{1,5}(?= |$))?/, '')).join('\n');
}

/**
 * The page `name` stands on in a passage that begins on page `start`: a passage can run over a page break, which is a
 * "## Page N" line in it. Without the name it is the page of the first words.
 */
export function pageAt(text: string, start: number | null, name: string): number | null {
  const wanted = foldText(name);
  let page = start;
  let first: number | null | undefined;
  for (const line of text.split('\n')) {
    const mark = /^## Page (\d{1,5})\r?$/.exec(line);
    if (mark) { page = Number(mark[1]); continue; }
    if (line.trim() === '') continue;
    if (first === undefined) first = page;
    if (findFolded(foldText(line), wanted) !== -1) return page;
  }
  return first ?? start;
}

/** The part of `text` around `name`, at most `max` characters, with dots where it was cut. */
export function excerptAround(raw: string, name: string, max: number = WORLD_LIMITS.excerpt): string {
  const text = withoutMarks(raw);
  const clean = cleanMapText(text);
  if (clean.length <= max) return clean;
  const at = Math.max(0, findFolded(foldText(text), foldText(name)));
  let from = Math.max(0, Math.min(at - Math.floor(max / 3), clean.length - max));
  let to = from + max;
  if (from > 0) from = clean.indexOf(' ', from) + 1 || from;
  if (to < clean.length) to = Math.max(from + 1, clean.lastIndexOf(' ', to));
  return `${from > 0 ? '… ' : ''}${clean.slice(from, to).trim()}${to < clean.length ? ' …' : ''}`;
}

/** The facts of a type that `raw` really has, cleaned and capped. */
export function readFacts(type: WorldType, raw: unknown): WorldFacts {
  const facts: WorldFacts = {};
  if (typeof raw !== 'object' || raw === null) return facts;
  for (const key of WORLD_FACTS[type]) {
    if (!Object.hasOwn(raw, key)) continue;
    const value = (raw as Record<string, unknown>)[key];
    if (typeof value !== 'string') continue;
    const text = cleanAndCap(value, WORLD_LIMITS.fact);
    if (text !== '') facts[key] = text;
  }
  return facts;
}

export interface ReadEntry {
  name: string;
  type: WorldType;
  description: string;
  facts: WorldFacts;
  /** Index of the passage the name stands in. */
  passage: number;
}

/**
 * What of a model's answer is kept: only names that stand in one of the passages, of the three types. A bad entry is
 * left out; null when the answer is not `{entries: [...]}` at all.
 */
export function readWorldAnswer(value: unknown, passages: readonly string[]): ReadEntry[] | null {
  if (typeof value !== 'object' || value === null || !Object.hasOwn(value, 'entries')) return null;
  const raw = (value as { entries: unknown }).entries;
  if (!Array.isArray(raw)) return null;
  const folded = passages.map(foldText);
  const out: ReadEntry[] = [];
  for (const item of raw.slice(0, WORLD_LIMITS.perAnswer) as unknown[]) {
    if (typeof item !== 'object' || item === null || Array.isArray(item)) continue;
    const { name: rawName, type, description: rawText, passage } = item as Record<string, unknown>;
    if (typeof rawName !== 'string' || typeof rawText !== 'string' || !isWorldType(type)) continue;
    const name = cleanMapText(rawName);
    if (name.length < WORLD_LIMITS.nameMin || name.length > WORLD_LIMITS.name) continue;
    if (!/^[\p{Lu}\p{N}]/u.test(name) || worldNameKey(name) === '') continue;
    const wanted = foldText(name);
    const claimed = typeof passage === 'number' && Number.isInteger(passage) ? passage - 1 : -1;
    const at = folded[claimed] !== undefined && findFolded(folded[claimed], wanted) !== -1
      ? claimed
      : folded.findIndex((t) => findFolded(t, wanted) !== -1);
    if (at === -1) continue;
    const description = cleanAndCap(rawText, WORLD_LIMITS.description);
    if (description === '') continue;
    out.push({ name, type, description, facts: readFacts(type, item), passage: at });
  }
  return out;
}
