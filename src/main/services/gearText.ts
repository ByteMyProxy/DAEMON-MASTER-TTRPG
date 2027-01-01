/**
 * #608: each piece of gear's own text from the book's gear list (Core Rulebook PDF p.353-356). The extracted description comes from
 * the short list, which leaves out most of what an item does. No LLM and no book text here; gear without a text of its own keeps its
 * description (#252).
 */
import { meaningNameKey } from '../../shared/types/gamedata.js';
import { asObject, ownValue } from '../../shared/utils/rawObject.js';
import { pageTop } from './pageTop.js';

/** Longest description a gear row can hold (schema). */
export const GEAR_TEXT_MAX_CHARS = 2000;
const MAX_LINE_CHARS = 6000;
const MAX_NAME_CHARS = 80;

const LIST_RE = /^\s*[-•]\s/;
/** Two lengths of one entry: with its list lines, and without them for an entry that is too long. */
interface Text { text: string; over: boolean }
const add = (t: Text, line: string): void => {
  if (t.over) return;
  const next = t.text === '' ? line : `${t.text} ${line}`;
  if (next.length > GEAR_TEXT_MAX_CHARS) [t.text, t.over] = ['', true];
  else t.text = next;
};

/**
 * `meaningNameKey(name)` -> its text, for the given names only. An entry is a line "<name> : <text>" with the list lines and the
 * paragraphs behind it; it goes on over one page break and the running header behind it, and ends at the next line of that shape.
 */
export function parseGearTexts(markdown: string, names: Iterable<string>): Map<string, string> {
  const wanted = new Set([...names].map(meaningNameKey).filter((k) => k !== ''));
  const texts = new Map<string, string>();
  if (wanted.size === 0) return texts;
  const lines = markdown.split('\n');
  const top = pageTop(lines);
  let [key, recovered, lead] = ['', false, ''];
  let [all, plain]: [Text, Text] = [{ text: '', over: false }, { text: '', over: false }];
  const close = (): void => {
    if (key !== '') {
      const text = all.over ? plain.text : all.text;
      if (text.length > (texts.get(key)?.length ?? 0)) texts.set(key, text);
    }
    [key, lead, all, plain] = ['', '', { text: '', over: false }, { text: '', over: false }];
  };
  for (const line of lines) {
    const at = top(line);
    if (line.startsWith('<!-- dm:block ')) { recovered = true; close(); }
    else if (line.startsWith('<!-- /dm:block ')) recovered = false;
    if (at === 'header' || line.trim() === '') continue;
    if (at === 'page') { if (top.pages() > 1) close(); continue; }
    if (recovered || line.startsWith('#') || line.startsWith('|') || line.startsWith('<!--') || line.length > MAX_LINE_CHARS) { close(); continue; }
    const said = line.replace(/&amp;/g, '&').replace(/\s+/g, ' ').trim();
    const list = LIST_RE.test(line);
    const colon = list ? -1 : said.indexOf(':');
    if (colon > 1 && colon <= MAX_NAME_CHARS && colon < said.length - 1) {
      close();
      const name = meaningNameKey(said.slice(0, colon));
      if (!wanted.has(name)) continue;
      key = name;
      top.reset();
      add(all, said.slice(colon + 1).trim());
      add(plain, said.slice(colon + 1).trim());
      continue;
    }
    if (key === '') continue;
    add(all, said);
    // "It can do this:" says nothing without the list behind it
    if (list) lead = '';
    else if (said.endsWith(':')) lead = said;
    else { if (lead !== '') add(plain, lead); lead = ''; add(plain, said); }
  }
  close();
  return texts;
}

/** The rows with their own text where the book has a longer one than theirs. */
export function withGearTexts(rows: readonly unknown[], markdown: string): unknown[] {
  const nameOf = (row: unknown): string => { const name = ownValue(asObject(row), 'name'); return typeof name === 'string' ? name : ''; };
  const texts = parseGearTexts(markdown, rows.map(nameOf));
  return rows.map((row) => {
    const text = texts.get(meaningNameKey(nameOf(row)));
    const known = ownValue(asObject(row), 'description');
    return text !== undefined && text.length > (typeof known === 'string' ? known.length : 0) ? { ...(row as object), description: text } : row;
  });
}
