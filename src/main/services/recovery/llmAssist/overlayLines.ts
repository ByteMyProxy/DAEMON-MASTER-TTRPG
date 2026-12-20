// #332 (plan .omc/02_plans/resolved/issue-332.md Phase 1, S4): the per-line check of an overlay entry, used by the
// compose child (`sanitiseOverlay`) and by the parent before patching. One home. Pure: no DB or fs imports.
import { LLM_ASSIST_CAPTION_LINES_MAX } from '../caps.js';
import { LABEL_LINE_RE, SEPARATOR_ROW_RE, safeCell } from '../format.js';
import { BLOCK_CLOSE_RE, BLOCK_OPEN_RE, PAGE_MARKER_RE } from '../types.js';

const TABLE_ROW_RE = /^\| .* \|$/;

/**
 * #397 (A5): a caption line of an accepted answer: non-blank, not a table row, separator row, block sentinel, page
 * marker or recovery label, and already `safeCell`-fixed (pipes escaped, line-start `#` and `[Recovered ` neutralised).
 */
function isCaptionLine(line: unknown): boolean {
  if (typeof line !== 'string' || line.trim() === '') return false;
  if (TABLE_ROW_RE.test(line) || SEPARATOR_ROW_RE.test(line)) return false;
  if (BLOCK_OPEN_RE.test(line) || BLOCK_CLOSE_RE.test(line) || PAGE_MARKER_RE.test(line) || LABEL_LINE_RE.test(line)) return false;
  return line === safeCell(line.replace(/\\\|/g, '|'));
}

/**
 * True when the lines are 0-`LLM_ASSIST_CAPTION_LINES_MAX` leading caption lines (#397; then a header row must follow),
 * then lines that are each a table separator row, or a `| ... |` row whose cells are each already `safeCell`-fixed,
 * and no line is a block sentinel or a page marker. An empty list is false. Cells split on ` | `: `safeCell` escapes
 * every literal pipe as `\|`, so a raw ` | ` is always a cell separator.
 */
export function overlayLinesOk(lines: string[]): boolean {
  if (lines.length === 0) return false;
  let start = 0;
  while (start < lines.length && start < LLM_ASSIST_CAPTION_LINES_MAX && isCaptionLine(lines[start])) start++;
  if (start > 0) {
    // #397 hardening: the line after the captions is the table's header row, never a separator row.
    const next = lines[start];
    if (typeof next !== 'string' || !TABLE_ROW_RE.test(next) || SEPARATOR_ROW_RE.test(next)) return false;
  }
  for (const line of lines.slice(start)) {
    if (typeof line !== 'string') return false;
    if (BLOCK_OPEN_RE.test(line) || BLOCK_CLOSE_RE.test(line) || PAGE_MARKER_RE.test(line)) return false;
    if (SEPARATOR_ROW_RE.test(line)) continue;
    if (!TABLE_ROW_RE.test(line)) return false;
    for (const cell of line.slice(2, -2).split(' | ')) {
      if (cell !== safeCell(cell.replace(/\\\|/g, '|'))) return false;
    }
  }
  return true;
}
