/** What stands at the top of a book's pages, for the readers of item texts that go on over a page break (#598, #608). */
import { PAGE_MARKER_RE } from './recovery/types.js';

const MAX_HEADER_CHARS = 200;
/** A heading that stands directly after a page marker this often is printed at the top of the pages: no name of an item. */
const RUNNING_HEADER_TIMES = 3;

function runningHeaders(lines: readonly string[]): ReadonlySet<string> {
  const times = new Map<string, number>();
  let atTop = false;
  for (const line of lines) {
    if (PAGE_MARKER_RE.test(line)) atTop = true;
    else if (atTop && line.trim() !== '') {
      if (line.startsWith('#') && line.length <= MAX_HEADER_CHARS) times.set(line, (times.get(line) ?? 0) + 1);
      atTop = false;
    }
  }
  return new Set([...times].filter(([, n]) => n >= RUNNING_HEADER_TIMES).map(([line]) => line));
}

/** Asked once for each line, in order: a page marker, the running header behind one, or something else. `pages()` counts the markers since `reset()`. */
export function pageTop(lines: readonly string[]): { (line: string): 'page' | 'header' | null; pages(): number; reset(): void } {
  const running = runningHeaders(lines);
  let [atTop, pages] = [false, 0];
  const ask = (line: string): 'page' | 'header' | null => {
    if (PAGE_MARKER_RE.test(line)) { atTop = true; pages++; return 'page'; }
    const header = atTop && running.has(line);
    if (line.trim() !== '') atTop = false;
    return header ? 'header' : null;
  };
  return Object.assign(ask, { pages: () => pages, reset: () => { pages = 0; } });
}
