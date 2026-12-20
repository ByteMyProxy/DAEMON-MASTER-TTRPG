// #397 (plan .omc/02_plans/resolved/issue-397.md Phase 1, A1, A7): gap segments of one text-layer line, a prompt view
// only. A horizontal line splits where the gap between two consecutive non-blank glyphs is wide; each segment is the
// `normText` of an exact substring of the line text, located by a deterministic alignment of the stored glyph boxes.
// Nothing stored changes (`content_hash`/`kept_hash` read lines, never segments). Pure, linear, no regex on the text.
import { LLM_ASSIST_SEGMENT_GAP_DEN, LLM_ASSIST_SEGMENT_GAP_NUM, LLM_ASSIST_SEGMENTS_MAX } from '../caps.js';
import { normText } from '../features.js';
import { replaceControlChars, type EncodedLine } from '../types.js';
import { foldNorm } from './fold.js';

export interface LineSegment {
  text: string;
  /** Min / max over the segment's non-blank glyphs, tenths of a point. */
  x0: number;
  x1: number;
}

const isInt = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v);

/**
 * The line's segments, or null (fail closed: the caller uses the whole line) when the line is rotated, has no usable
 * glyph boxes (`chars` null, malformed, more glyphs than text characters, a glyph with `x1 < x0` or outside the line
 * box), the glyphs do not align with the text (a cut line included), there is no split point, there would be more
 * than `LLM_ASSIST_SEGMENTS_MAX` segments, a segment is empty or folds to '' (A1), or the segments joined by one space
 * are not the line's `normText`.
 */
export function lineSegments(line: EncodedLine): LineSegment[] | null {
  if (line[1] !== 0) return null;
  const text = line[7];
  const chars = line[8];
  if (typeof text !== 'string' || !Array.isArray(chars) || chars.length === 0 || chars.length > text.length) return null;
  const lx0 = line[3];
  const lx1 = line[5];

  // Alignment: one pass; a glyph may be preceded by one space of the text (the space `lineText` inserted at a gap).
  const starts: number[] = new Array<number>(chars.length);
  const blank: boolean[] = new Array<boolean>(chars.length);
  let pos = 0;
  for (let k = 0; k < chars.length; k++) {
    const g = chars[k];
    if (!Array.isArray(g) || typeof g[0] !== 'string' || g[0].length === 0) return null;
    if (!isInt(g[1]) || !isInt(g[2]) || !isInt(g[4]) || g[4] <= 0) return null;
    if (g[2] < g[1] || g[1] < lx0 || g[2] > lx1) return null;
    const s = replaceControlChars(g[0]);
    if (!text.startsWith(s, pos)) {
      if (k === 0 || text[pos] !== ' ') return null;
      pos++;
      if (!text.startsWith(s, pos)) return null;
    }
    starts[k] = pos;
    blank[k] = s.trim() === '';
    pos += s.length;
  }
  if (pos !== text.length) return null;

  // Split before a non-blank glyph whose gap to the previous non-blank glyph is wide.
  const cuts: number[] = [0];
  const ranges: Array<{ x0: number; x1: number }> = [{ x0: Number.POSITIVE_INFINITY, x1: Number.NEGATIVE_INFINITY }];
  let prev = -1;
  for (let k = 0; k < chars.length; k++) {
    if (blank[k]) continue;
    const g = chars[k];
    if (prev >= 0) {
      const p = chars[prev];
      const gap = g[1] - p[2];
      if (LLM_ASSIST_SEGMENT_GAP_DEN * gap > LLM_ASSIST_SEGMENT_GAP_NUM * Math.max(p[4], g[4])) {
        if (cuts.length >= LLM_ASSIST_SEGMENTS_MAX) return null;
        cuts.push(starts[k]);
        ranges.push({ x0: Number.POSITIVE_INFINITY, x1: Number.NEGATIVE_INFINITY });
      }
    }
    const r = ranges[ranges.length - 1];
    if (g[1] < r.x0) r.x0 = g[1];
    if (g[2] > r.x1) r.x1 = g[2];
    prev = k;
  }
  if (cuts.length < 2) return null;

  const out: LineSegment[] = [];
  for (let i = 0; i < cuts.length; i++) {
    const seg = normText(text.slice(cuts[i], i + 1 < cuts.length ? cuts[i + 1] : text.length));
    if (seg === '' || foldNorm(seg) === '') return null;
    out.push({ text: seg, x0: ranges[i].x0, x1: ranges[i].x1 });
  }
  if (out.map((s) => s.text).join(' ') !== normText(text)) return null;
  return out;
}
