// #332 (plan .omc/02_plans/resolved/issue-332.md Phase 1, F3): the per-doc running `lines_json` cap walk of the
// region rows writer, in one home, so the writer and the import-mode overlay select the same regions. Pure.
import { DOC_REGION_BYTES_MAX, ROW_LINES_JSON_MAX } from './caps.js';
import type { EncodedRegion } from './types.js';

/**
 * Ids of the regions whose `JSON.stringify(lines)` is stored: in `encoded` order, a region is kept when its JSON is
 * <= `ROW_LINES_JSON_MAX` bytes and the running total of kept bytes stays <= `DOC_REGION_BYTES_MAX`. Every encoded
 * region is walked (the writer skips a region with neither report nor record, which is never written).
 */
export function linesJsonKept(
  encoded: EncodedRegion[],
  limits: { rowMax: number; docMax: number } = { rowMax: ROW_LINES_JSON_MAX, docMax: DOC_REGION_BYTES_MAX },
): Set<string> {
  const kept = new Set<string>();
  let total = 0;
  for (const e of encoded) {
    const bytes = Buffer.byteLength(JSON.stringify(e.lines));
    if (bytes > limits.rowMax || total + bytes > limits.docMax) continue;
    total += bytes;
    kept.add(e.id);
  }
  return kept;
}
