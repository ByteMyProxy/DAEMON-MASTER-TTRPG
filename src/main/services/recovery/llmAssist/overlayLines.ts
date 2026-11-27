// #332 (plan .omc/02_plans/resolved/issue-332.md Phase 1, S4): the per-line check of an overlay entry, used by the
// compose child (`sanitiseOverlay`) and by the parent before patching. One home. Pure: no DB or fs imports.
import { SEPARATOR_ROW_RE, safeCell } from '../format.js';
import { BLOCK_CLOSE_RE, BLOCK_OPEN_RE, PAGE_MARKER_RE } from '../types.js';

const TABLE_ROW_RE = /^\| .* \|$/;

/**
 * True when every line is a table separator row, or a `| ... |` row whose cells are each already `safeCell`-fixed,
 * and no line is a block sentinel or a page marker. An empty list is false. Cells split on ` | `: `safeCell` escapes
 * every literal pipe as `\|`, so a raw ` | ` is always a cell separator.
 */
export function overlayLinesOk(lines: string[]): boolean {
  if (lines.length === 0) return false;
  for (const line of lines) {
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
