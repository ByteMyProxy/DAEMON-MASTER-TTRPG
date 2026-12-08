// #436 item 1 (plan .omc/02_plans/resolved/issue-436.md Phase 1, A1, A2): classification items bounded in serialized
// bytes and batches packed by the bytes `sanitizePrompt` measures (`JSON.stringify(items)` as UTF-8, before the
// '@' -> U+FF20 expansion; JSON escapes NUL, so the NUL strip is a no-op). Pure functions; the planner keeps ranges
// and byte sums only, never content copies.
import { CLASSIFY_BATCH_SIZE, CLASSIFY_ITEM_MAX_BYTES } from '../recovery/llmAssist/budget.js';

/** Code units of chunk content one classification item carries at most. */
const CLASSIFY_CONTENT_MAX_UNITS = 2000;

export interface ClassifyPlan {
  /** `[start, end)` chunk index ranges, in order, each one CLI call. */
  ranges: Array<[number, number]>;
  /** UTF-8 bytes of each planned batch's `JSON.stringify(items)`. */
  bytes: number[];
  /** Bound of one serialized item: `min(CLASSIFY_ITEM_MAX_BYTES, maxPromptBytes - 2)`. */
  itemMaxBytes: number;
  /** The client's prompt cap the plan was made for. */
  maxPromptBytes: number;
}

const isHigh = (u: number): boolean => u >= 0xd800 && u <= 0xdbff;
const isLow = (u: number): boolean => u >= 0xdc00 && u <= 0xdfff;

/** UTF-8 bytes of the code point starting at `i` inside `s.slice(0, end)` as JSON.stringify writes it, and its units. */
function codePointJson(s: string, i: number, end: number): { bytes: number; units: number } {
  const u = s.charCodeAt(i);
  if (u === 0x22 || u === 0x5c || u === 0x08 || u === 0x0c || u === 0x0a || u === 0x0d || u === 0x09) return { bytes: 2, units: 1 };
  if (u < 0x20) return { bytes: 6, units: 1 }; // \u00XX
  if (u < 0x80) return { bytes: 1, units: 1 };
  if (u < 0x800) return { bytes: 2, units: 1 };
  if (isHigh(u) && i + 1 < end && isLow(s.charCodeAt(i + 1))) return { bytes: 4, units: 2 };
  if (isHigh(u) || isLow(u)) return { bytes: 6, units: 1 }; // a lone surrogate is escaped \udXXX
  return { bytes: 3, units: 1 }; // includes U+2028/U+2029, which JSON.stringify leaves raw
}

/** UTF-8 bytes of `JSON.stringify(s.slice(0, end))` without its two quotes; one linear pass. */
export function jsonStringBytes(s: string, end: number = s.length): number {
  let bytes = 0;
  for (let i = 0; i < end;) {
    const cp = codePointJson(s, i, end);
    bytes += cp.bytes;
    i += cp.units;
  }
  return bytes;
}

/** Cut point and serialized item bytes of `content` as item `localId` under `itemMaxBytes`. */
function cutItem(content: string, localId: number, itemMaxBytes: number): { end: number; bytes: number } {
  let limit = Math.min(content.length, CLASSIFY_CONTENT_MAX_UNITS);
  // Never split a surrogate pair at the unit cut.
  if (limit < content.length && isHigh(content.charCodeAt(limit - 1))) limit--;
  const overhead = Buffer.byteLength(JSON.stringify({ id: localId, content: '' }), 'utf8');
  const budget = itemMaxBytes - overhead;
  let bytes = 0;
  let i = 0;
  while (i < limit) {
    const cp = codePointJson(content, i, limit);
    if (bytes + cp.bytes > budget) break; // whole code points only
    bytes += cp.bytes;
    i += cp.units;
  }
  return { end: i, bytes: overhead + bytes };
}

/**
 * One classification item: `content` cut to 2000 code units (1999 when unit 1999 is a high surrogate), then to whole
 * code points while the serialized item stays within `itemMaxBytes`.
 */
export function classifyItem(content: string, localId: number, itemMaxBytes: number): { id: number; content: string } {
  return { id: localId, content: content.slice(0, cutItem(content, localId, itemMaxBytes).end) };
}

/**
 * Greedy, in-order batches of at most `CLASSIFY_BATCH_SIZE` items whose `JSON.stringify(items)` stays within
 * `maxPromptBytes`; each item is sized with the local id it gets in its batch. `classifyChunks` rebuilds every batch
 * with `classifyItem(…, localId, plan.itemMaxBytes)`, so the bytes planned are the bytes sent.
 */
export function planClassifyBatches(chunks: ReadonlyArray<{ content: string }>, maxPromptBytes: number): ClassifyPlan {
  const itemMaxBytes = Math.min(CLASSIFY_ITEM_MAX_BYTES, maxPromptBytes - 2);
  const ranges: Array<[number, number]> = [];
  const bytes: number[] = [];
  let start = 0;
  while (start < chunks.length) {
    let total = 2; // the brackets
    let end = start;
    while (end < chunks.length && end - start < CLASSIFY_BATCH_SIZE) {
      const add = cutItem(chunks[end].content, end - start, itemMaxBytes).bytes + (end > start ? 1 : 0);
      if (end > start && total + add > maxPromptBytes) break;
      total += add;
      end++;
    }
    ranges.push([start, end]);
    bytes.push(total);
    start = end;
  }
  return { ranges, bytes, itemMaxBytes, maxPromptBytes };
}
