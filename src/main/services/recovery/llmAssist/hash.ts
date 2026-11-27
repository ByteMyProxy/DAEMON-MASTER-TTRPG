// #332 (plan .omc/02_plans/resolved/issue-332.md Phase 1): the region content hash, the key of the LLM answer
// cache. Pure: ordinal comparison (`cmpStr`) only, no locale, no DB or fs.
import { createHash } from 'crypto';
import { cmpStr } from '../features.js';
import type { EncodedLine, TextLine } from '../types.js';

/** A visible line in integer tenths of a point. */
export interface HashLine {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
  text: string;
}

const HASH_DOMAIN = 'dm332-region-v1\n';

function cmpHashLine(a: HashLine, b: HashLine): number {
  return a.y0 - b.y0 || a.x0 - b.x0 || a.x1 - b.x1 || a.y1 - b.y1 || cmpStr(a.text, b.text);
}

/** sha256 hex over the visible lines sorted `(y0, x0, x1, y1, text)`: independent of input order. */
export function regionContentHash(lines: HashLine[]): string {
  const sorted = [...lines].sort(cmpHashLine).map((l) => [l.y0, l.x0, l.x1, l.y1, l.text]);
  return createHash('sha256').update(HASH_DOMAIN + JSON.stringify(sorted), 'utf8').digest('hex');
}

/** Hash of an encoded region's visible lines (`hiddenCode === 0`). */
export function hashFromEncoded(lines: EncodedLine[]): string {
  return regionContentHash(
    lines.filter((l) => l[2] === 0).map((l) => ({ x0: l[3], y0: l[4], x1: l[5], y1: l[6], text: l[7] })),
  );
}

/** Hash of decoded lines' visible lines (`hidden === 0`); equals `hashFromEncoded` of the same lines. */
export function hashFromTextLines(lines: TextLine[]): string {
  return regionContentHash(
    lines.filter((l) => l.hidden === 0).map((l) => ({ x0: l.bbox[0], y0: l.bbox[1], x1: l.bbox[2], y1: l.bbox[3], text: l.text })),
  );
}
