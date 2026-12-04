// #339 (plan .omc/02_plans/resolved/issue-339.md Phase 3, A11): the `<map_legend>` body for the GM context. Pure;
// returns unescaped entry lines (the caller escapes). The query is matched with `includes` / `indexOf` only, never a
// regex built from stored text.
import type { MapMarker } from '../../../shared/types/maps.js';
import { LEGEND_LABEL_RE, cleanMapText } from '../../../shared/utils/mapMarkers.js';

/** A11 caps: entries per legend and characters of the unescaped body (whole entries only). */
export const MAP_LEGEND_MAX_ENTRIES = 12;
export const MAP_LEGEND_MAX_CHARS = 700;
const MIN_NAME_MATCH = 3;
const ALNUM_RE = /[\p{L}\p{N}]/u;

function fold(s: string): string {
  return cleanMapText(s).toLowerCase();
}

/** `#<label>` occurs in the folded query and the next char is not a letter or digit (`#4` never matches `#40`). */
function queryHasNumber(query: string, label: string): boolean {
  const needle = `#${label.toLowerCase()}`;
  let from = 0;
  for (;;) {
    const at = query.indexOf(needle, from);
    if (at < 0) return false;
    const next = query.charAt(at + needle.length);
    if (next === '' || !ALNUM_RE.test(next)) return true;
    from = at + 1;
  }
}

function entryLine(m: MapMarker & { name: string }): string {
  const parts: string[] = [];
  if (m.ref_page !== undefined) parts.push(`book p.${m.ref_page}`);
  if (m.area !== undefined) parts.push(m.area);
  if (m.near !== undefined) parts.push(`near ${m.near}`);
  return parts.length > 0 ? `#${m.label} ${m.name} (${parts.join('; ')})` : `#${m.label} ${m.name}`;
}

/**
 * Entry lines (`#<n> <name> (book p.<ref>; <area>; near <near>)`, each part only when stored) joined by `\n`, or null
 * when no marker has a name. Entries the query names (by name or by `#<n>`) come first, then marker order; at most
 * 12 entries and 700 chars.
 */
export function formatMapLegend(markers: readonly MapMarker[], query: string): string | null {
  const q = fold(query);
  const matched: Array<MapMarker & { name: string }> = [];
  const rest: Array<MapMarker & { name: string }> = [];
  for (const m of markers) {
    if (typeof m.name !== 'string' || m.name === '' || !LEGEND_LABEL_RE.test(m.label)) continue;
    const name = fold(m.name);
    const hit = (Array.from(name).length >= MIN_NAME_MATCH && q.includes(name)) || queryHasNumber(q, m.label);
    (hit ? matched : rest).push(m as MapMarker & { name: string });
  }
  const lines: string[] = [];
  let length = 0;
  for (const m of [...matched, ...rest]) {
    if (lines.length >= MAP_LEGEND_MAX_ENTRIES) break;
    const line = entryLine(m);
    const added = (lines.length > 0 ? 1 : 0) + line.length;
    if (length + added > MAP_LEGEND_MAX_CHARS) continue;
    lines.push(line);
    length += added;
  }
  return lines.length > 0 ? lines.join('\n') : null;
}
