/**
 * #549: each piece of cyberware's own text from the book's item tables (Core Rulebook PDF p.359-368). The book also prints
 * short lists of the same items, without the conditions and names some rules need, so the longest text of a name counts.
 * No LLM and no book text here; a row that cannot be read keeps its extracted description (#252).
 */
import { meaningNameKey } from '../../shared/types/gamedata.js';

/** Longest description a cyberware row can hold (schema and guard). */
export const CYBERWARE_TEXT_MAX_CHARS = 2000;
const MAX_LINE_CHARS = 6000;
const MAX_CELLS = 20;
const MAX_NAME_CHARS = 200;
const MAX_TEXTS = 1000;

const SEPARATOR_CELL_RE = /^:?-+:?$/;

/** `meaningNameKey(name)` -> its text. Recovered blocks are left out: their cells can stand in the wrong row. */
export function parseCyberwareTexts(markdown: string): Map<string, string> {
  const texts = new Map<string, string>();
  let recovered = false;
  let table: { cells: number; name: number; text: number } | undefined;
  for (const line of markdown.split('\n')) {
    if (line.startsWith('<!-- dm:block ')) recovered = true;
    else if (line.startsWith('<!-- /dm:block ')) recovered = false;
    if (recovered || !line.startsWith('|')) { table = undefined; continue; }
    if (line.length > MAX_LINE_CHARS) continue;
    const cells = line.split('|', MAX_CELLS + 1).map((c) => c.trim());
    if (cells.length > MAX_CELLS) continue;
    const head = cells.map((c) => c.toLowerCase());
    if (head.includes('name') && head.includes('install')) {
      const text = head.findIndex((c) => c.startsWith('description'));
      table = text < 0 ? undefined : { cells: cells.length, name: head.indexOf('name'), text };
      continue;
    }
    if (!table || cells.length !== table.cells || cells.slice(1, -1).every((c) => SEPARATOR_CELL_RE.test(c))) continue;
    const name = cells[table.name];
    const text = cells[table.text].replace(/&amp;/g, '&').replace(/\s+/g, ' ');
    if (name === '' || name.length > MAX_NAME_CHARS || text.length > CYBERWARE_TEXT_MAX_CHARS) continue;
    const key = meaningNameKey(name);
    const known = texts.get(key);
    if (key === '' || text.length <= (known?.length ?? 0) || (known === undefined && texts.size >= MAX_TEXTS)) continue;
    texts.set(key, text);
  }
  return texts;
}
