/**
 * Shared text chunking utility for document processing.
 *
 * Used by both PDFExtractor and MarkdownExtractor to split text into
 * overlapping chunks suitable for vector embedding.
 */

import { PAGE_MARKER_RE } from '../services/recovery/types.js';

export interface ChunkingConfig {
  chunkSize: number;      // Target characters per chunk (default: 1024)
  chunkOverlap: number;   // Overlap between chunks (default: 150)
}

export interface Section {
  index: number;   // Section number (1-based for pages, section headers)
  text: string;    // Section text content
  title?: string;  // H1/H2 header text; undefined for PDF pages
  path?: string;   // Full breadcrumb ("H1 > H2"); undefined for PDFs
}

export interface RawChunk {
  content: string;
  section_start: number;  // First section this chunk touches
  section_end: number;    // Last section this chunk touches
  token_count: number;    // Estimated tokens (length / 4)
  /** #273 contract (Phase 0): ids of the recovered `dm:block`s the chunk contains; filled by the P4 chunker. */
  region_ids?: string[];
  /** #273 (N15): absolute PDF pages from the `## Page N` markers; set only when `blockNonce !== null`. */
  pdf_page_start?: number;
  pdf_page_end?: number;
}

export interface ChunkOptions {
  /**
   * #273: the conversion nonce from the sidecar (appendix C.2). `null` (a `.md` upload, a legacy book, a campaign PDF)
   * recognises no recovered block and emits no `pdf_page_*`, so the chunks equal the pre-#273 window byte for byte.
   */
  blockNonce: string | null;
  /** #334 (test-only): called once per call, with no arguments, right after the full text is joined (heap probe). */
  heapProbe?: () => void;
  /**
   * #426: the text the sections were sliced from, expected to equal the section texts joined with `\n`. It is
   * verified (`matchesJoin`, linear, no allocation) before use and then reused as the full text instead of a join.
   */
  sourceText?: string;
}

/** #273 (D7): a recovered block of at most this many characters is one chunk; a larger one is split on rows. */
export const RECOVERED_BLOCK_MAX_CHARS = 1200;

/**
 * #457: a recovered block's repeated prefix (label, or label + header + separator) is at most this long, so a part keeps
 * room >= 949 and block output is at most (1199 + 250) / (1199 - 250) = 1.53x its input. Block parts are outside the native
 * N/B/H budgets, so this is tighter than TABLE_PREFIX_MAX_CHARS.
 */
const BLOCK_PREFIX_MAX_CHARS = 250;

/** A table separator row (`|---|:--:|`). Compaction applies inside recovered blocks (N14) and, since #334, to every
 * nonce-book section (`normalizeNonceSection`). */
const SEPARATOR_ROW_RE = /^\|(?:[ \t]*:?-+:?[ \t]*\|)+[ \t]*$/;

/**
 * #334 (security run-2 hardening): the separator regexes' repeated group overflows the V8 regexp stack on one line of
 * about 3 MB (`|-|-|...`). A line longer than this is never a separator row: it is not tested or compacted.
 */
export const SEPARATOR_LINE_MAX_CHARS = 65536;

function isSeparatorRow(line: string): boolean {
  return line.length <= SEPARATOR_LINE_MAX_CHARS && SEPARATOR_ROW_RE.test(line);
}

// #426: per-call regex literals hoisted to module constants (same source and flags). The `/g` ones are used only
// through `String.prototype.replace` (which resets `lastIndex`), never `.test`/`.exec`.
const DASH_RUN_G_RE = /-{3,}/g;
const WS_RUN_RE = /[ \t]{2,}/;
const WS_RUN_G_RE = /[ \t]{2,}/g;
const CR_END_RE = /\r(?=\n|$)/;
const CR_STRIP_G_RE = /(?<!\r)\r+(?=\n|$)/g;
const NON_ASCII_RE = /[^\x00-\x7f]/;
const TWO_BYTE_RE = /[^\x00-\xff]/;

function compactSeparatorRow(line: string): string {
  return isSeparatorRow(line) ? line.replace(DASH_RUN_G_RE, '---') : line;
}

/** #426: whole-text builds go through this writer: parts are joined every `WRITER_BATCH_PARTS` (batches of a few tens
 * of KB, reclaimed by scavenges) and the batches once at `finish()`; never one large join of many small parts. */
const WRITER_BATCH_PARTS = 8192;

export interface TextWriter {
  push(s: string): void;
  finish(): string;
}

/** #426: a fresh batched writer (no module-level reuse). */
export function textWriter(): TextWriter {
  let parts: string[] = [];
  const batches: string[] = [];
  return {
    push(s: string): void {
      parts.push(s);
      if (parts.length >= WRITER_BATCH_PARTS) {
        batches.push(parts.join(''));
        parts = [];
      }
    },
    finish(): string {
      if (parts.length > 0) {
        batches.push(parts.join(''));
        parts = [];
      }
      return batches.length === 0 ? '' : batches.length === 1 ? batches[0] : batches.join('');
    },
  };
}

const isBlankOrTab = (c: number): boolean => c === 0x20 || c === 0x09;

/**
 * #426: the only whitespace-collapse primitive of whole-text builds. One charCodeAt pass over `src[a, b)` pushes the
 * unchanged segments as slices and one `' '` per maximal `[ \t]` run of length >= 2 (exactly what
 * `replace(/[ \t]{2,}/g, ' ')` does; `[ \t]` excludes `\n`, so per-line results concatenate to the whole-text
 * replace). Never a regex, never a whole-line copy: a kept global-regex replace result is a ~16 B/char rope.
 */
export function pushCollapsedRuns(w: TextWriter, src: string, a: number, b: number): void {
  let seg = a;
  let i = a;
  while (i < b) {
    if (isBlankOrTab(src.charCodeAt(i))) {
      let j = i + 1;
      while (j < b && isBlankOrTab(src.charCodeAt(j))) j++;
      if (j - i >= 2) {
        if (i > seg) w.push(src.slice(seg, i));
        w.push(' ');
        seg = j;
      }
      i = j;
    } else {
      i++;
    }
  }
  if (b > seg) w.push(src.slice(seg, b));
}

/** #426: total length removed by collapsing the maximal `[ \t]` runs of `src[a, b)` (zero allocation). */
function collapsedReduction(src: string, a: number, b: number): number {
  let red = 0;
  let i = a;
  while (i < b) {
    if (isBlankOrTab(src.charCodeAt(i))) {
      let j = i + 1;
      while (j < b && isBlankOrTab(src.charCodeAt(j))) j++;
      if (j - i >= 2) red += j - i - 1;
      i = j;
    } else {
      i++;
    }
  }
  return red;
}

/** #426: `src[a, b)` holds a `[ \t]{2,}` run (bounded charCodeAt loop). */
function hasWsRun(src: string, a: number, b: number): boolean {
  let prev = false;
  for (let i = a; i < b; i++) {
    const ws = isBlankOrTab(src.charCodeAt(i));
    if (ws && prev) return true;
    prev = ws;
  }
  return false;
}

export interface BlockSpan {
  /** Offset of the open sentinel line in the full text. */
  start: number;
  /** Offset just past the close sentinel line (before its newline). */
  end: number;
  regionId: string;
  /** Lines between the sentinels. */
  inner: string[];
}

/** #426: a recovered block as offsets only (the inner text is `fullText.slice(innerStart, innerEnd)`). */
export interface BlockOffsets {
  start: number;
  end: number;
  /** Offset of the 64-char region id in the full text (sliced only when a chunk is materialised). */
  regionAt: number;
  /** Inner text range; empty when `innerStart >= innerEnd`. */
  innerStart: number;
  innerEnd: number;
}

/** The nonce shape both sentinel patterns capture (`[0-9a-f]{16}`). */
const HEX16_RE = /^[0-9a-f]{16}$/;
const SENTINEL_TAIL = ' -->';
const REGION_ID_CHARS = 64;

function isLowerHexRun(s: string, from: number, count: number): boolean {
  for (let i = from; i < from + count; i++) {
    const c = s.charCodeAt(i);
    if (!((c >= 0x30 && c <= 0x39) || (c >= 0x61 && c <= 0x66))) return false;
  }
  return true;
}

/**
 * Find the recovered blocks whose sentinels carry `nonce` (appendix C.1), as offsets (#426; exported for the identity
 * test and the heap worker only). Detection is by sentinel only: a visible `[Recovered ...]` label without sentinels,
 * or sentinels with another nonce, is plain text. An open sentinel with no matching close (or followed by another
 * open first) is plain text too.
 * #426: the line tests are exact, allocation-free forms of `BLOCK_OPEN_RE` / `BLOCK_CLOSE_RE` with capture 1 equal to
 * `nonce` (`types.ts`): only a line starting with `<` is looked at, by length and `startsWith`; the 64-char region id
 * is kept as an offset. A nonce that is not 16 lowercase hex chars can never equal capture 1, so it finds no block.
 */
export function findBlockSpans(fullText: string, nonce: string): BlockOffsets[] {
  const blocks: BlockOffsets[] = [];
  if (!HEX16_RE.test(nonce)) return blocks;
  const openPrefix = `<!-- dm:block ${nonce} `;
  const openLen = openPrefix.length + REGION_ID_CHARS + SENTINEL_TAIL.length;
  const closeLine = `<!-- /dm:block ${nonce}${SENTINEL_TAIL}`;
  let openStart = -1;
  let openRegion = 0;
  let innerFrom = 0;
  let pos = 0;
  while (pos <= fullText.length) {
    const nl = fullText.indexOf('\n', pos);
    const lineEnd = nl === -1 ? fullText.length : nl;
    if (fullText.charCodeAt(pos) === 0x3c) {
      const len = lineEnd - pos;
      const idAt = pos + openPrefix.length;
      if (len === openLen && fullText.startsWith(openPrefix, pos) && isLowerHexRun(fullText, idAt, REGION_ID_CHARS)
        && fullText.startsWith(SENTINEL_TAIL, idAt + REGION_ID_CHARS)) {
        openStart = pos;
        openRegion = idAt;
        innerFrom = lineEnd + 1;
      } else if (openStart >= 0 && len === closeLine.length && fullText.startsWith(closeLine, pos)) {
        blocks.push({ start: openStart, end: lineEnd, regionAt: openRegion, innerStart: innerFrom, innerEnd: Math.max(innerFrom, pos - 1) });
        openStart = -1;
      }
    }
    if (nl === -1) break;
    pos = nl + 1;
  }
  return blocks;
}

const blockInner = (fullText: string, b: BlockOffsets): string =>
  b.innerStart < b.innerEnd ? fullText.slice(b.innerStart, b.innerEnd) : '';
const blockRegionId = (fullText: string, b: BlockOffsets): string => fullText.slice(b.regionAt, b.regionAt + REGION_ID_CHARS);

/**
 * Find the recovered blocks whose sentinels carry `nonce`, with their inner lines (public API, used by
 * `llmAssist/replace.ts`; same output as before #426).
 */
export function findBlocks(fullText: string, nonce: string): BlockSpan[] {
  return findBlockSpans(fullText, nonce).map((b) => {
    const innerText = blockInner(fullText, b);
    return { start: b.start, end: b.end, regionId: blockRegionId(fullText, b), inner: innerText === '' ? [] : innerText.split('\n') };
  });
}

/** Offsets and values of the `## Page N` marker lines (N >= 1) in the full text, in order. */
function findPageMarkers(fullText: string): Array<{ pos: number; page: number }> {
  const markers: Array<{ pos: number; page: number }> = [];
  let pos = 0;
  while (pos < fullText.length) {
    const nl = fullText.indexOf('\n', pos);
    const lineEnd = nl === -1 ? fullText.length : nl;
    // #426: the marker pattern starts `^## `, so only a line starting with '#' is sliced.
    const m = fullText.charCodeAt(pos) === 0x23 ? PAGE_MARKER_RE.exec(fullText.slice(pos, lineEnd)) : null;
    if (m) {
      const page = Number(m[1]);
      if (Number.isInteger(page) && page >= 1) markers.push({ pos, page });
    }
    if (nl === -1) break;
    pos = nl + 1;
  }
  return markers;
}

/** #397: the label of an accepted LLM answer (`labelLineLlm`); fixed and anchored. */
const LLM_BLOCK_LABEL_RE = /^\[Recovered table, PDF p\.\d+, LLM-assisted, verified\]$/;

/** #460: `pos`, or one unit before it when it lies inside a surrogate pair. O(1), no allocation. */
function safeCut(text: string, pos: number): number {
  return pos > 0 && (text.charCodeAt(pos) & 0xfc00) === 0xdc00 && (text.charCodeAt(pos - 1) & 0xfc00) === 0xd800 ? pos - 1 : pos;
}

/** #460: the first `max` units of a text, one less when the cut would split a pair. */
export function cutText(text: string, max: number): string {
  return text.slice(0, safeCut(text, max));
}

/** #460: the end of a piece of at most `room` units that begins at `start`; never splits a pair, always advances. */
function cutEnd(text: string, start: number, room: number, limit: number): number {
  if (start + room >= limit) return limit;
  const end = safeCut(text, start + room);
  return end > start ? end : Math.min(start + 2, limit);
}

/**
 * Split a recovered block's inner lines into chunks of at most `RECOVERED_BLOCK_MAX_CHARS` where possible. The first
 * line is the label; when lines 2-3 are a table header and separator row they are the header (#397: after up to 2
 * caption lines when the label is the LLM-assisted one; the captions repeat with it). Every part repeats the
 * label and the header while they fit in `BLOCK_PREFIX_MAX_CHARS` (#457), else the label alone, else nothing; a single
 * row longer than the remaining room is cut (`cutEnd`). A part is never blank and never starts with a blank line.
 */
function splitBlock(innerText: string): string[] {
  // #426: only a line starting with '|' can change under compactSeparatorRow; when none does, the inner slice is the
  // whole text (no split, no join).
  let changes = false;
  for (let pos = 0; pos < innerText.length && !changes;) {
    const nl = innerText.indexOf('\n', pos);
    const end = nl === -1 ? innerText.length : nl;
    if (innerText.charCodeAt(pos) === 0x7c && end - pos <= SEPARATOR_LINE_MAX_CHARS) {
      const line = innerText.slice(pos, end);
      changes = compactSeparatorRow(line) !== line;
    }
    if (nl === -1) break;
    pos = nl + 1;
  }
  if (!changes && innerText.length <= RECOVERED_BLOCK_MAX_CHARS) return innerText.trim().length === 0 ? [] : [innerText];
  const lines = (innerText === '' ? [] : innerText.split('\n')).map(compactSeparatorRow);
  const whole = changes ? lines.join('\n') : innerText;
  if (whole.length <= RECOVERED_BLOCK_MAX_CHARS) return whole.trim().length === 0 ? [] : [whole];

  // #397 (A8e): an LLM-assisted block may carry up to 2 caption lines between the label and the table header; they are
  // part of the repeated prefix. Any other label: k = 0, today's path.
  let k = 0;
  if (LLM_BLOCK_LABEL_RE.test(lines[0])) {
    while (k < 2 && 1 + k < lines.length && !lines[1 + k].startsWith('|')) k++;
  }
  const hasHeader = lines.length >= 3 + k && lines[1 + k].startsWith('|') && isSeparatorRow(lines[2 + k]);
  // #457: an unbounded prefix left room 1 (output grew as body x prefix / room). Over the cap repeat the label only; a label
  // over the cap, or a blank one, is not repeated (a blank label line is dropped).
  let prefixCount = hasHeader ? 3 + k : 1;
  if (prefixCount > 1) {
    let prefixLen = prefixCount - 1;
    for (let i = 0; i < prefixCount; i++) prefixLen += lines[i].length;
    if (prefixLen > BLOCK_PREFIX_MAX_CHARS) prefixCount = 1;
  }
  if (prefixCount === 1 && lines[0].length > BLOCK_PREFIX_MAX_CHARS) prefixCount = 0;
  const blankLabel = lines[0].trim().length === 0;
  if (blankLabel) prefixCount = 0;
  const rows = lines.slice(blankLabel ? 1 : prefixCount);
  const prefix = lines.slice(0, prefixCount).join('\n');
  const room = prefixCount === 0 ? RECOVERED_BLOCK_MAX_CHARS : RECOVERED_BLOCK_MAX_CHARS - prefix.length - 1;

  const parts: string[] = [];
  let current: string[] = [];
  let currentLen = 0;
  const flush = (): void => {
    if (current.length > 0) {
      const body = current.join('\n');
      if (prefixCount > 0) parts.push(`${prefix}\n${body}`);
      else if (body.trim().length > 0) parts.push(body); // #457: never a blank part
    }
    current = [];
    currentLen = 0;
  };
  for (const row of rows) {
    const pieces: string[] = [];
    for (let i = 0; i < row.length;) {
      const end = cutEnd(row, i, room, row.length);
      pieces.push(row.slice(i, end));
      i = end;
    }
    if (pieces.length === 0) pieces.push('');
    for (const piece of pieces) {
      const added = (current.length > 0 ? 1 : 0) + piece.length;
      if (current.length > 0 && currentLen + added > room) flush();
      // #457: with no prefix a blank piece never opens a part, so no part starts with a blank line.
      if (prefixCount === 0 && current.length === 0 && piece.trim().length === 0) continue;
      currentLen += (current.length > 0 ? 1 : 0) + piece.length;
      current.push(piece);
    }
  }
  flush();
  if (parts.length > 0) return parts;
  return prefix === '' ? [] : [prefix]; // #457: a blank-label, whitespace-only block yields no chunk, never an empty one
}


/** Collapse runs of spaces/tabs produced by Docling wide-column table formatting.
 *  Whitespace padding dilutes vector embeddings — a chunk that is 90% spaces
 *  produces an embedding dominated by whitespace rather than semantic content.
 *  Applied only to content destined for ChromaDB; LLM extraction uses its own
 *  normalizeDoclingMarkdown() pipeline and is unaffected by this change.
 *  #334: guarded, so an unchanged text is returned as the same string (no copy); same output as before.
 */
function normalizeTableWhitespace(text: string): string {
  return WS_RUN_RE.test(text) ? text.replace(WS_RUN_G_RE, ' ') : text;
}

/**
 * #334 (TIER 1 item 1, CWE-1333): a separator row whose compaction changes it (a dash run of 4 or more). Pinned form:
 * the `-{4}` requirement is a lookahead, so the repetition stays unambiguous and the match is linear. Never use the
 * natural `-*-{4}-*` form or a lazy variant (quadratic). The guard and the replace share this one body.
 */
const SEP_BODY = '[ \\t]*\\|(?=.*-{4})(?:[ \\t]*:?-+:?[ \\t]*\\|)+[ \\t]*';
const SEP_CHANGE_RE = new RegExp('^' + SEP_BODY + '$', 'm');
const SEP_ROW_G_RE = new RegExp('^' + SEP_BODY + '$', 'gm');

/** True when some line of `t` is longer than `SEPARATOR_LINE_MAX_CHARS` (index scan, no allocation). */
function hasOverlongLine(t: string): boolean {
  if (t.length <= SEPARATOR_LINE_MAX_CHARS) return false;
  let start = 0;
  for (;;) {
    const nl = t.indexOf('\n', start);
    const end = nl === -1 ? t.length : nl;
    if (end - start > SEPARATOR_LINE_MAX_CHARS) return true;
    if (nl === -1) return false;
    start = nl + 1;
  }
}

const compactRow = (r: string): string => r.replace(DASH_RUN_G_RE, '---');

function compactSeparatorRows(t: string): string {
  if (!hasOverlongLine(t)) {
    return SEP_CHANGE_RE.test(t) ? t.replace(SEP_ROW_G_RE, compactRow) : t;
  }
  // Hostile input only: test each bounded line on its own; an over-long line is kept as it is. #426: no split; the
  // batched writer gets maximal unchanged runs as slices and each changed line's replacement.
  let w: TextWriter | null = null;
  let runStart = 0;
  for (let pos = 0; ;) {
    const nl = t.indexOf('\n', pos);
    const end = nl === -1 ? t.length : nl;
    if (end - pos <= SEPARATOR_LINE_MAX_CHARS) {
      const line = t.slice(pos, end);
      if (SEP_CHANGE_RE.test(line)) {
        w ??= textWriter();
        if (pos > runStart) w.push(t.slice(runStart, pos));
        w.push(line.replace(SEP_ROW_G_RE, compactRow));
        runStart = end;
      }
    }
    if (nl === -1) break;
    pos = nl + 1;
  }
  if (w === null) return t;
  if (t.length > runStart) w.push(t.slice(runStart));
  return w.finish();
}

/**
 * #334: nonce-book section normalisation: table whitespace, `\r` before a line end (CRLF -> LF) and separator-row
 * compaction (`|------|` -> `|---|`). Every replace is guarded by a non-global test, so text that needs no change is
 * returned as the identical string object (no copy). Idempotent, so `chunkRecoveredBlock` output is unchanged.
 */
export function normalizeNonceSection(text: string): string {
  let t = normalizeTableWhitespace(text);
  if (CR_END_RE.test(t)) t = t.replace(CR_STRIP_G_RE, '');
  t = compactSeparatorRows(t);
  return t;
}

/**
 * #426: whether `normalizeNonceSection` changes the line `s[start, end)` (no `\n` inside). One bounded charCodeAt
 * loop records a `[ \t]{2,}` run, a final `\r`, a `|` and a 4-dash run; a run or a final `\r` changes the line.
 * Otherwise only a line holding `|` and `----` within `SEPARATOR_LINE_MAX_CHARS` is sliced and tested with
 * `SEP_CHANGE_RE` (a sticky test at the line start is not equivalent: under `m`, `^` also matches after an inner `\r`
 * or U+2028, e.g. `'abc\r|----|'`).
 */
export function lineNeedsChange(s: string, start: number, end: number): boolean {
  if (end > start && s.charCodeAt(end - 1) === 0x0d) return true;
  let prevWs = false;
  let pipe = false;
  let dashes = 0;
  let dash4 = false;
  for (let i = start; i < end; i++) {
    const c = s.charCodeAt(i);
    const ws = c === 0x20 || c === 0x09;
    if (ws && prevWs) return true;
    prevWs = ws;
    if (c === 0x7c) pipe = true;
    if (c === 0x2d) {
      if (++dashes >= 4) dash4 = true;
    } else {
      dashes = 0;
    }
  }
  return pipe && dash4 && end - start <= SEPARATOR_LINE_MAX_CHARS && SEP_CHANGE_RE.test(s.slice(start, end));
}

/** #426: some line of `t` satisfies `lineNeedsChange` (i.e. `normalizeNonceSection(t) !== t`). */
export function nonceSectionNeedsChange(t: string): boolean {
  for (let pos = 0; ;) {
    const nl = t.indexOf('\n', pos);
    const end = nl === -1 ? t.length : nl;
    if (lineNeedsChange(t, pos, end)) return true;
    if (nl === -1) return false;
    pos = nl + 1;
  }
}

/**
 * #426: pushes `normalizeNonceSection(s.slice(a, b))` for one line `s[a, b)` (no `\n` inside) into `w` and returns
 * the pushed length. The single code site of the over-cap rule: a line of at most `SEPARATOR_LINE_MAX_CHARS` goes
 * through `normalizeNonceSection`; a longer one runs its three steps by hand in the same order: (a) run collapse,
 * (b) strip of the maximal trailing `\r` run, (c) separator compaction only when the length after (a) AND (b) is
 * within the cap (what `hasOverlongLine` sees). The length is pre-counted without allocation; an over-cap result
 * streams into `w` (compaction cannot apply), else a bounded local string (<= 64 KiB) is compacted and pushed.
 */
export function normalizeNonceLine(w: TextWriter, s: string, a: number, b: number): number {
  if (b - a <= SEPARATOR_LINE_MAX_CHARS) {
    const t = normalizeNonceSection(s.slice(a, b));
    w.push(t);
    return t.length;
  }
  let r = b;
  while (r > a && s.charCodeAt(r - 1) === 0x0d) r--;
  const len = r - a - collapsedReduction(s, a, r);
  if (len > SEPARATOR_LINE_MAX_CHARS) {
    pushCollapsedRuns(w, s, a, r);
    return len;
  }
  const local = textWriter();
  pushCollapsedRuns(local, s, a, r);
  let t = local.finish();
  if (SEP_CHANGE_RE.test(t)) t = t.replace(SEP_ROW_G_RE, compactRow);
  w.push(t);
  return t.length;
}

/** #426: `src` equals `texts.join('\n')` (length check, then `startsWith` per text; linear, no allocation). */
export function matchesJoin(src: string, texts: readonly string[]): boolean {
  let total = texts.length === 0 ? 0 : texts.length - 1;
  for (const t of texts) total += t.length;
  if (total !== src.length) return false;
  let off = 0;
  for (let i = 0; i < texts.length; i++) {
    if (i > 0) {
      if (src.charCodeAt(off) !== 10) return false;
      off++;
    }
    if (!src.startsWith(texts[i], off)) return false;
    off += texts[i].length;
  }
  return true;
}

interface SectionOffset { start: number; end: number; section: number }

/**
 * Joins the normalised sections; `normalizedTexts` dies with this frame (only the two results are returned).
 * #426: with a verified `sourceText` no whole-text join is made: a nonce book reuses it (its sections are already
 * normalised slices of it); a null-nonce book whose sections are raw slices of it is collapsed line by line into the
 * batched writer (unchanged lines as one slice per run, changed lines through `pushCollapsedRuns`).
 */
function buildFullText(sections: Section[], nonce: string | null, src?: string): { fullText: string; sectionOffsets: SectionOffset[] } {
  if (nonce === null && src !== undefined && sections.length > 0 && matchesJoin(src, sections.map((s) => s.text))) {
    return collapseSourceText(sections, src);
  }
  const normalizedTexts = sections.map(s => (nonce !== null ? normalizeNonceSection(s.text) : normalizeTableWhitespace(s.text)));
  const fullText = nonce !== null && src !== undefined && matchesJoin(src, normalizedTexts) ? src : normalizedTexts.join('\n');
  // Use normalizedTexts[i].length (not s.text.length) so offsets stay in sync with fullText, which is built from
  // normalized text. Mismatching lengths cause chunks from table-heavy sections to be assigned wrong section_start
  // values (issue #213).
  const sectionOffsets: SectionOffset[] = [];
  let offset = 0;
  for (let i = 0; i < sections.length; i++) {
    const len = normalizedTexts[i].length;
    sectionOffsets.push({ start: offset, end: offset + len, section: sections[i].index });
    offset += len + 1; // +1 for newline
  }
  return { fullText, sectionOffsets };
}

/** #426: the null-nonce full text of sections that are raw slices of `src` (verified by the caller). */
function collapseSourceText(sections: Section[], src: string): { fullText: string; sectionOffsets: SectionOffset[] } {
  const sectionOffsets: SectionOffset[] = [];
  let w: TextWriter | null = null;
  let runStart = 0;
  let srcOff = 0;
  let outOff = 0;
  for (let i = 0; i < sections.length; i++) {
    const a = srcOff;
    const b = a + sections[i].text.length;
    let len = b - a;
    for (let pos = a; ;) {
      const nl = src.indexOf('\n', pos);
      const end = nl === -1 || nl > b ? b : nl;
      if (hasWsRun(src, pos, end)) {
        w ??= textWriter();
        if (pos > runStart) w.push(src.slice(runStart, pos));
        len -= collapsedReduction(src, pos, end);
        pushCollapsedRuns(w, src, pos, end);
        runStart = end;
      }
      if (end >= b) break;
      pos = end + 1;
    }
    sectionOffsets.push({ start: outOff, end: outOff + len, section: sections[i].index });
    outOff += len + 1;
    srcOff = b + 1;
  }
  if (w === null) return { fullText: src, sectionOffsets };
  if (src.length > runStart) w.push(src.slice(runStart));
  return { fullText: w.finish(), sectionOffsets };
}

/** Index of the last element whose `key` is <= `value` (`strict`: < `value`) in an ascending array; -1 when none. */
function lastAtOrBefore<T>(items: readonly T[], key: (item: T) => number, value: number, strict = false): number {
  let lo = 0;
  let hi = items.length - 1;
  let found = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >>> 1;
    const k = key(items[mid]);
    if (strict ? k < value : k <= value) {
      found = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  return found;
}

/** #334: a native (Docling) table of at most this many characters, caption included, is one chunk. */
export const TABLE_CAPTION_MAX_CHARS = 300;
export const TABLE_LABEL_MAX_CHARS = 120;
const TABLE_PREFIX_MAX_CHARS = RECOVERED_BLOCK_MAX_CHARS / 2; // 600
const TABLE_COUNT_SLACK = 16;
const TABLE_BYTE_SLACK = TABLE_COUNT_SLACK * RECOVERED_BLOCK_MAX_CHARS; // 19200
/** Heap weight of one extra chunk (>= the measured marginal, 725/845 B; Phase 0). */
export const TABLE_CHUNK_HEAP_BYTES = 1024;
export const TABLE_HEAP_COEFF = 0.25;
export const TABLE_HEAP_SLACK_BYTES = 1024 * 1024;
/** The one fixed warning of a call that fell back to the window (no content in logs). */
export const TABLE_FALLBACK_WARNING = '[chunking] table chunks over budget; using the window';

type TableMode = 'captions' | 'noCaptions' | 'off';

/** #334: numbers only, from the final pass of the last nonce `chunkSections` call. */
export interface TableReport {
  mode: TableMode;
  W: number; P: number; M: number; B0: number;
  N: number; B: number; H: number;
  maxN: number; maxB: number; maxH: number;
  whole: number; split: number; carried: number; leftToWindow: number;
}

interface PipeRun {
  start: number;
  end: number;
  lineCount: number;
  /** End of line 2 when line 2 is a separator row (T1), else -1. */
  headerEnd: number;
  /** Index into sectionOffsets of the run's section. */
  section: number;
  /** The run is the first non-blank content after the `## Page N` line that starts its section. */
  afterPage: boolean;
  /** `|` count of line 1 (header cells + 1). */
  headerPipes: number;
  minPipes: number;
  maxPipes: number;
}


// #334: sticky (`y`) forms tested at a line start, so the scan slices no line strings.
const PIPE_LINE_RE = /[ \t]*\|/y;
const BLANK_LINE_RE = /[^\S\n]*(?=\n|$)/y;
const SEPARATOR_LINE_RE = /[ \t]*\|(?:[ \t]*:?-+:?[ \t]*\|)+[ \t]*(?=\n|$)/y;
const NON_BLANK_RE = /\S/g;

/** UTF-8 byte length of `text[s, e)` (same as `Buffer.byteLength` of the slice), without allocating. */
function utf8Length(text: string, s: number, e: number): number {
  let n = 0;
  for (let i = s; i < e; i++) {
    const c = text.charCodeAt(i);
    if (c < 0x80) n += 1;
    else if (c < 0x800) n += 2;
    else if (c >= 0xd800 && c <= 0xdbff && i + 1 < e) {
      const d = text.charCodeAt(i + 1);
      if (d >= 0xdc00 && d <= 0xdfff) {
        n += 4;
        i++;
      } else n += 3;
    } else n += 3;
  }
  return n;
}

function countPipes(text: string, from: number, to: number): number {
  let n = 0;
  let i = text.indexOf('|', from);
  while (i !== -1 && i < to) {
    n++;
    i = text.indexOf('|', i + 1);
  }
  return n;
}

/**
 * #334: walks the rows of `[rowsStart, rowsEnd)` by offset and emits parts of at most `room` row characters as
 * offsets: `emit(partStart, partEnd, first)`. The caller decides the part's content (part 1 as a `fullText` slice
 * from the label or header, a plain slice for an empty prefix, else `prefix + '\n' + rows`). A row longer than
 * `room` is cut (`cutEnd`). `emit` returns false to stop (budget abort). Builds no strings.
 */
function splitRows(
  fullText: string,
  rowsStart: number,
  rowsEnd: number,
  room: number,
  emit: (partStart: number, partEnd: number, first: boolean) => boolean
): boolean {
  let partStart = -1;
  let partEnd = -1;
  let first = true;
  const flush = (): boolean => {
    if (partStart < 0) return true;
    const ok = emit(partStart, partEnd, first);
    first = false;
    partStart = -1;
    return ok;
  };
  let pos = rowsStart;
  while (pos < rowsEnd) {
    const nl = fullText.indexOf('\n', pos);
    const rowEnd = nl === -1 || nl > rowsEnd ? rowsEnd : nl;
    for (let p0 = pos, p1 = pos; p0 < rowEnd; p0 = p1) {
      p1 = cutEnd(fullText, p0, room, rowEnd);
      if (partStart >= 0 && p1 - partStart > room && !flush()) return false;
      if (partStart < 0) partStart = p0;
      partEnd = p1;
    }
    pos = rowEnd + 1;
  }
  return flush();
}

/** #334: chunk descriptor kinds recorded by a table pass (numbers only; chunks are materialised once, at the end). */
const OP_WINDOW = 0;
const OP_SLICE = 1;
const OP_BUILT = 2;
const OP_BLOCK = 3;
const OP_STRIDE = 6; // kind, contentStart, contentEnd, metaStart, metaEnd, prefixIndex (OP_BUILT) / seg index (OP_BLOCK)

export class DocumentChunker {
  private config: ChunkingConfig;
  /** #334: the table report of the last call; null at the start of every call and after a non-nonce call. */
  public lastTableReport: TableReport | null = null;

  constructor(config: Partial<ChunkingConfig> = {}) {
    this.config = {
      chunkSize: config.chunkSize ?? 1024,
      chunkOverlap: config.chunkOverlap ?? 150
    };
  }

  /**
   * Chunk sectioned text into overlapping chunks.
   *
   * Algorithm matches PDFExtractor.chunkText() (lines 114-165):
   * 1. Concatenate all section texts with newlines
   * 2. Build section offset map (character position -> section number)
   * 3. Sliding window: extract chunkSize chars, advance by (chunkSize - chunkOverlap)
   * 4. Track section boundaries for each chunk using offset map
   * 5. Estimate tokens as content.length / 4
   *
   * #273 (segment-based): with `opts.blockNonce` set, the text is split into plain segments and recovered blocks
   * (sentinels with that nonce). Plain segments go through the unchanged window; each block becomes one chunk, or
   * several split on rows, with the sentinels stripped, separator rows compacted and `region_ids = [regionId]`.
   * `pdf_page_start/end` come from the `## Page N` markers, only when `blockNonce !== null` (N15). With no
   * `opts` or `blockNonce: null` the output equals the pre-#273 window byte for byte.
   *
   * #334: with a nonce, sections are normalised (`normalizeNonceSection`) and Docling's native pipe tables in the
   * plain segments become table chunks (rules T1 -> T3 -> T2; at most 1200 chars, caption up to 300 chars, split on
   * rows with label and header repeated, header carried over a page break). Three budgets (count N, bytes B, heap H)
   * fall back to `noCaptions`, then to `off` (= the #273 output) with one fixed warning.
   *
   * @param sections - Array of sections (e.g., PDF pages or markdown H1/H2 blocks)
   * @returns Array of raw chunks with section tracking (no IDs — caller assigns)
   */
  public chunkSections(sections: Section[], opts?: ChunkOptions): RawChunk[] {
    this.lastTableReport = null;
    const nonce = opts?.blockNonce ?? null;
    const { fullText, sectionOffsets } = buildFullText(sections, nonce, opts?.sourceText);
    const probe = opts?.heapProbe;
    if (probe) probe();
    if (fullText.trim().length === 0) return [];

    const defaultSection = sections[0]?.index ?? 1;
    const sectionRange = (chunkStart: number, chunkEnd: number): { sectionStart: number; sectionEnd: number } => {
      let sectionStart = defaultSection;
      let sectionEnd = defaultSection;
      const i = lastAtOrBefore(sectionOffsets, (so) => so.start, chunkStart);
      if (i >= 0 && chunkStart < sectionOffsets[i].end) sectionStart = sectionOffsets[i].section;
      const j = lastAtOrBefore(sectionOffsets, (so) => so.start, chunkEnd, true);
      if (j >= 0) sectionEnd = sectionOffsets[j].section;
      return { sectionStart, sectionEnd };
    };

    const markers = nonce !== null ? findPageMarkers(fullText) : [];
    // Page of the last `## Page N` marker at or before `pos`; undefined before the first marker.
    const pageAt = (pos: number): number | undefined => {
      const i = lastAtOrBefore(markers, (m) => m.pos, pos);
      return i >= 0 ? markers[i].page : undefined;
    };
    const withPages = (chunk: RawChunk, start: number, end: number): RawChunk => {
      if (nonce === null) return chunk;
      const last = Math.max(start, end - 1);
      let first = pageAt(start);
      if (first === undefined) {
        const next = markers[lastAtOrBefore(markers, (m) => m.pos, start, true) + 1];
        if (next !== undefined && next.pos <= last) first = next.page;
      }
      const lastPage = pageAt(last);
      if (first === undefined || lastPage === undefined) return chunk;
      chunk.pdf_page_start = first;
      chunk.pdf_page_end = Math.max(first, lastPage);
      return chunk;
    };

    const advance = this.config.chunkSize - this.config.chunkOverlap;
    // The pre-#273 window, run over [segStart, segEnd) of the full text. `emit` false stops it. #460: both ends move back
    // by one unit when they would split a pair (so a window can be one unit longer); the nominal starts stay as they were.
    const windowChunks = (segStart: number, segEnd: number, emit: (chunk: RawChunk) => boolean): boolean => {
      let nominal = segStart;
      while (nominal < segEnd) {
        const chunkStart = safeCut(fullText, nominal);
        const chunkEnd = Math.min(safeCut(fullText, nominal + this.config.chunkSize), segEnd);
        const content = fullText.slice(chunkStart, chunkEnd);
        const { sectionStart, sectionEnd } = sectionRange(chunkStart, chunkEnd);

        if (!emit(withPages({
          content,
          section_start: sectionStart,
          section_end: sectionEnd,
          token_count: Math.ceil(content.length / 4),
        }, chunkStart, chunkEnd))) return false;

        // Advance with overlap
        nominal += advance;

        // Avoid infinite loop on very small texts
        if (advance <= 0) break;
      }
      return true;
    };

    if (nonce === null) {
      const chunks: RawChunk[] = [];
      windowChunks(0, fullText.length, (c) => { chunks.push(c); return true; });
      return chunks;
    }

    // Plain segments (windowed by #273 when non-blank) and recovered blocks, in order, as (start, end, block index or
    // -1) triples in a typed array (no per-segment objects).
    const blocks = findBlockSpans(fullText, nonce);
    const segs = new Int32Array((2 * blocks.length + 1) * 3);
    let segCount = 0;
    const addSeg = (start: number, end: number, blockIndex: number): void => {
      segs[segCount * 3] = start;
      segs[segCount * 3 + 1] = end;
      segs[segCount * 3 + 2] = blockIndex;
      segCount++;
    };
    {
      let cursor = 0;
      for (let bi = 0; bi < blocks.length; bi++) {
        const block = blocks[bi];
        if (fullText.slice(cursor, block.start).trim().length > 0) addSeg(cursor, block.start, -1);
        addSeg(block.start, block.end, bi);
        cursor = block.end + 1;
      }
      if (blocks.length === 0) addSeg(0, fullText.length, -1);
      else if (cursor < fullText.length && fullText.slice(cursor).trim().length > 0) addSeg(cursor, fullText.length, -1);
    }

    // Block chunks are the same in every mode: split once, when the output is materialised.
    const pushBlock = (chunks: RawChunk[], block: BlockOffsets): void => {
      const { sectionStart, sectionEnd } = sectionRange(block.start, block.end);
      const regionId = blockRegionId(fullText, block);
      for (const content of splitBlock(blockInner(fullText, block))) {
        chunks.push(withPages({
          content,
          section_start: sectionStart,
          section_end: sectionEnd,
          token_count: Math.ceil(content.length / 4),
          region_ids: [regionId],
        }, block.start, block.end));
      }
    };
    const metaChunk = (content: string, start: number, end: number): RawChunk => {
      const { sectionStart, sectionEnd } = sectionRange(start, end);
      return withPages({ content, section_start: sectionStart, section_end: sectionEnd,
        token_count: Math.ceil(content.length / 4) }, start, end);
    };

    // Budget pre-pass over the ranges the tables-off pass windows: byte lengths only, no RawChunk objects.
    const ascii = !NON_ASCII_RE.test(fullText);
    const bytesOf = (s: number, e: number): number => (ascii ? e - s : utf8Length(fullText, s, e));
    let W = 0;
    let P = 0;
    let B0 = 0;
    const blockCount = blocks.length;
    for (let si = 0; si < segCount; si++) {
      if (segs[si * 3 + 2] >= 0) continue;
      const segStart = segs[si * 3];
      const segEnd = segs[si * 3 + 1];
      P += bytesOf(segStart, segEnd);
      for (let s = segStart; s < segEnd; s += advance) {
        W++;
        B0 += bytesOf(safeCut(fullText, s), Math.min(safeCut(fullText, s + this.config.chunkSize), segEnd));
        if (advance <= 0) break;
      }
    }
    const M = Buffer.byteLength(fullText);
    const f = TWO_BYTE_RE.test(fullText) ? 2 : 1;
    const maxN = 2 * W + TABLE_COUNT_SLACK;
    const maxB = B0 + TABLE_BYTE_SLACK + Math.ceil(P / 8);
    const maxH = Math.ceil(TABLE_HEAP_COEFF * M) + TABLE_HEAP_SLACK_BYTES;
    const report = (mode: TableMode, N: number, B: number, H: number,
      counts: { whole: number; split: number; carried: number; leftToWindow: number }): TableReport =>
      ({ mode, W, P, M, B0, N, B, H, maxN, maxB, maxH, ...counts });

    type PassResult = { opCount: number; prefixes: string[]; report: TableReport } | { abort: 'N' | 'BH'; captionUsed: boolean };
    // One descriptor buffer for every pass: a pass holds at most maxN + 1 chunks plus the blocks.
    const ops = new Int32Array((maxN + 1 + blockCount) * OP_STRIDE);

    // One table pass. It records chunk descriptors (offsets only: no chunk objects, no built strings, no block
    // splits), all local: an aborted pass leaves only a number array behind, and the `off` fallback costs no more
    // than the #273 output.
    const tablePass = (mode: 'captions' | 'noCaptions'): PassResult => {
      const useCaptions = mode === 'captions';
      let opCount = 0;
      const prefixes: string[] = [];
      const prefixBytes: number[] = [];
      let N = 0;
      let B = 0;
      let built = 0;
      let captionUsed = false;
      let abort: 'N' | 'BH' | null = null;
      const counts = { whole: 0, split: 0, carried: 0, leftToWindow: 0 };
      const heap = (): number => f * built + TABLE_CHUNK_HEAP_BYTES * Math.max(0, N - W);
      const push = (kind: number, cs: number, ce: number, ms: number, me: number, pfx: number): boolean => {
        const o = opCount * OP_STRIDE;
        ops[o] = kind;
        ops[o + 1] = cs;
        ops[o + 2] = ce;
        ops[o + 3] = ms;
        ops[o + 4] = me;
        ops[o + 5] = pfx;
        opCount++;
        N++;
        const sliceBytes = bytesOf(cs, ce);
        if (kind === OP_BUILT) {
          B += prefixBytes[pfx] + 1 + sliceBytes;
          built += prefixes[pfx].length + 1 + (ce - cs);
        } else {
          B += sliceBytes;
        }
        if (N > maxN) abort = 'N';
        else if (B > maxB || heap() > maxH) abort = 'BH';
        return abort === null;
      };
      const addPrefix = (prefix: string): number => {
        prefixes.push(prefix);
        prefixBytes.push(Buffer.byteLength(prefix));
        return prefixes.length - 1;
      };
      const prose = (s: number, e: number): boolean => {
        if (e <= s) return true;
        NON_BLANK_RE.lastIndex = s;
        if (!NON_BLANK_RE.test(fullText) || NON_BLANK_RE.lastIndex - 1 >= e) return true; // test(): no match array
        for (let c = s; c < e; c += advance) {
          if (!push(OP_WINDOW, safeCut(fullText, c), Math.min(safeCut(fullText, c + this.config.chunkSize), e), 0, 0, -1)) return false;
          if (advance <= 0) break;
        }
        return true;
      };

      // Section starts: one monotonic pointer over sectionOffsets for the whole pass.
      let secPtr = 0;
      const sectionOf = (pos: number): number => {
        while (secPtr + 1 < sectionOffsets.length && sectionOffsets[secPtr + 1].start <= pos) secPtr++;
        return secPtr;
      };

      // Carried header (T1/T3 emitted last): section index, header + separator offsets, `|` count; -1 = none. The
      // header text is sliced only when a T3 run uses it.
      let ltSection = -1;
      let ltStart = 0;
      let ltEnd = 0;
      let ltPipes = 0;
      let pageSection = -1;

      const isPipeLine = (pos: number): boolean => {
        PIPE_LINE_RE.lastIndex = pos;
        return PIPE_LINE_RE.test(fullText);
      };
      const isBlankLine = (pos: number): boolean => {
        BLANK_LINE_RE.lastIndex = pos;
        return BLANK_LINE_RE.test(fullText);
      };
      // Only a line starting with '#' is sliced, to test it against the page-marker pattern.
      const isPageMarkerLine = (pos: number, end: number): boolean =>
        fullText.charCodeAt(pos) === 0x23 && PAGE_MARKER_RE.test(fullText.slice(pos, end));

      // Caption: whole trailing lines in [cursor, tableStart - 1), from the first non-blank one, at most 300 chars.
      // Results in capStart / capLabelStart / capLabelEnd (no object per table); returns false when there is none.
      let capStart = -1;
      let capLabelStart = -1;
      let capLabelEnd = -1;
      const scanCaption = (tableStart: number, cursor: number): boolean => {
        capStart = -1;
        let e = tableStart - 1;
        if (e < cursor) return false;
        let captionStart = -1;
        let labelStart = -1;
        let labelEnd = -1;
        for (;;) {
          const ls = e === 0 ? 0 : fullText.lastIndexOf('\n', e - 1) + 1;
          if (ls < cursor) break;
          if (!isBlankLine(ls)) {
            if (isPipeLine(ls) || isPageMarkerLine(ls, e)) break;
            if (labelEnd < 0) {
              labelStart = ls;
              labelEnd = e;
            }
            if (labelEnd - ls > TABLE_CAPTION_MAX_CHARS) break;
            captionStart = ls;
          }
          if (ls <= cursor) break;
          e = ls - 1;
        }
        capStart = captionStart;
        capLabelStart = labelStart;
        capLabelEnd = labelEnd;
        return captionStart >= 0;
      };

      const carryT1 = (r: PipeRun): void => {
        ltSection = r.section;
        ltStart = r.start;
        ltEnd = r.headerEnd;
        ltPipes = r.headerPipes;
      };

      // Returns the new cursor (unchanged when the run stays in the prose window), or -1 on abort.
      const emitRun = (run: PipeRun, cursor: number): number => {
        const carrySection = ltSection;
        const carryStart = ltStart;
        const carryEnd = ltEnd;
        const carryPipes = ltPipes;
        let kind: 'T1' | 'T2' | 'T3' | null = null;
        if (run.headerEnd >= 0) kind = 'T1';
        else if (carrySection >= 0 && run.afterPage && carrySection === run.section - 1
          && run.minPipes === carryPipes && run.maxPipes === carryPipes) kind = 'T3';
        else if (run.lineCount >= 2 && run.minPipes >= 3) kind = 'T2';
        ltSection = -1;
        if (kind === null) return cursor;

        const tableLen = run.end - run.start;
        const hasCaption = useCaptions && kind !== 'T3' && scanCaption(run.start, cursor);

        let prefix: string;
        let rowsStart: number;
        let part1Start: number | null = null;
        let span = 0;
        if (kind === 'T3') {
          prefix = fullText.slice(carryStart, carryEnd);
          rowsStart = run.start;
          if (prefix.length + 1 + tableLen <= RECOVERED_BLOCK_MAX_CHARS) {
            if (!prose(cursor, Math.max(cursor, run.start - 1))) return -1;
            if (!push(OP_BUILT, run.start, run.end, run.start, run.end, addPrefix(prefix))) return -1;
            counts.carried++;
            ltSection = run.section; // T3 keeps the carried header offsets
            return run.end + 1;
          }
        } else {
          if (hasCaption && run.end - capStart <= RECOVERED_BLOCK_MAX_CHARS) {
            if (!prose(cursor, Math.max(cursor, run.start - 1))) return -1;
            captionUsed = true;
            if (!push(OP_SLICE, capStart, run.end, capStart, run.end, -1)) return -1;
            counts.whole++;
            if (kind === 'T1') carryT1(run);
            return run.end + 1;
          }
          if (tableLen <= RECOVERED_BLOCK_MAX_CHARS) {
            if (!prose(cursor, Math.max(cursor, run.start - 1))) return -1;
            if (!push(OP_SLICE, run.start, run.end, run.start, run.end, -1)) return -1;
            counts.whole++;
            if (kind === 'T1') carryT1(run);
            return run.end + 1;
          }
          const labelLen = hasCaption ? capLabelEnd - capLabelStart : 0;
          const labelCut = labelLen > TABLE_LABEL_MAX_CHARS;
          const label = hasCaption
            ? fullText.slice(capLabelStart, cutEnd(fullText, capLabelStart, TABLE_LABEL_MAX_CHARS, capLabelEnd)) : '';
          const header = kind === 'T1' ? fullText.slice(run.start, run.headerEnd) : '';
          prefix = label !== '' && header !== '' ? `${label}\n${header}` : label + header;
          rowsStart = kind === 'T1' ? run.headerEnd + 1 : run.start;
          if (prefix !== '' && !labelCut) {
            part1Start = label !== '' ? capLabelStart : run.start;
            span = rowsStart - 1 - part1Start;
            // Blank lines between the label and the table are unbounded: build part 1 instead of slicing so much.
            if (span > TABLE_PREFIX_MAX_CHARS) {
              part1Start = null;
              span = 0;
            }
          }
        }
        if (prefix.length > TABLE_PREFIX_MAX_CHARS) {
          counts.leftToWindow++;
          return cursor;
        }
        if (!prose(cursor, Math.max(cursor, run.start - 1))) return -1;
        if (kind !== 'T3' && prefix.length > 0 && hasCaption) captionUsed = true;
        const room = prefix === '' ? RECOVERED_BLOCK_MAX_CHARS : RECOVERED_BLOCK_MAX_CHARS - Math.max(prefix.length, span) - 1;
        const pfx = prefix === '' ? -1 : addPrefix(prefix);
        const emitPart = (ps: number, pe: number, first: boolean): boolean => {
          if (first && part1Start !== null) return push(OP_SLICE, part1Start, pe, run.start, run.end, -1);
          if (pfx < 0) return push(OP_SLICE, ps, pe, run.start, run.end, -1);
          return push(OP_BUILT, ps, pe, run.start, run.end, pfx);
        };
        if (!splitRows(fullText, rowsStart, run.end, room, emitPart)) return -1;
        if (kind === 'T3') {
          counts.carried++;
          ltSection = run.section; // T3 keeps the carried header offsets
        } else {
          counts.split++;
          if (kind === 'T1') carryT1(run);
        }
        return run.end + 1;
      };

      // One PipeRun object for the whole pass (`inRun` says whether it holds a run): no object per run.
      const run: PipeRun = { start: 0, end: 0, lineCount: 0, headerEnd: -1, section: 0, afterPage: false,
        headerPipes: 0, minPipes: 0, maxPipes: 0 };
      let inRun = false;
      const scanRange = (rs: number, re: number): boolean => {
        let cursor = rs;
        const endRun = (): boolean => {
          if (!inRun) return true;
          inRun = false;
          pageSection = -1;
          const next = emitRun(run, cursor);
          if (next < 0) return false;
          cursor = next;
          return true;
        };
        let pos = rs;
        while (pos < re) {
          const nl = fullText.indexOf('\n', pos);
          const lineEnd = nl === -1 || nl > re ? re : nl;
          const section = sectionOf(pos);
          const sectionStart = sectionOffsets[section].start === pos;
          const pipe = isPipeLine(pos);
          if (pipe && inRun && !sectionStart) {
            const r = run;
            r.lineCount++;
            if (r.lineCount === 2) {
              SEPARATOR_LINE_RE.lastIndex = pos;
              if (lineEnd - pos <= SEPARATOR_LINE_MAX_CHARS && SEPARATOR_LINE_RE.test(fullText) && SEPARATOR_LINE_RE.lastIndex === lineEnd) r.headerEnd = lineEnd;
            }
            const pipes = countPipes(fullText, pos, lineEnd);
            if (pipes < r.minPipes) r.minPipes = pipes;
            if (pipes > r.maxPipes) r.maxPipes = pipes;
            r.end = lineEnd;
          } else {
            if (!endRun()) return false;
            if (sectionStart) pageSection = -1;
            if (pipe) {
              const pipes = countPipes(fullText, pos, lineEnd);
              run.start = pos;
              run.end = lineEnd;
              run.lineCount = 1;
              run.headerEnd = -1;
              run.section = section;
              run.afterPage = pageSection === section;
              run.headerPipes = pipes;
              run.minPipes = pipes;
              run.maxPipes = pipes;
              inRun = true;
            } else {
              if (!isBlankLine(pos)) {
                if (sectionStart && isPageMarkerLine(pos, lineEnd)) pageSection = section;
                else {
                  pageSection = -1;
                  ltSection = -1;
                }
              }
            }
          }
          if (lineEnd >= re) break;
          pos = lineEnd + 1;
        }
        if (!endRun()) return false;
        return cursor < re ? prose(cursor, re) : true;
      };

      for (let si = 0; si < segCount; si++) {
        const bi = segs[si * 3 + 2];
        if (bi >= 0) {
          ltSection = -1;
          pageSection = -1;
          const o = opCount * OP_STRIDE;
          ops[o] = OP_BLOCK;
          ops[o + 5] = bi;
          opCount++;
        } else if (!scanRange(segs[si * 3], segs[si * 3 + 1])) {
          return { abort: abort ?? 'BH', captionUsed };
        }
      }
      return { opCount, prefixes, report: report(mode, N, B, heap(), counts) };
    };

    let result = tablePass('captions');
    if ('abort' in result && result.abort === 'BH' && result.captionUsed) result = tablePass('noCaptions');
    if ('abort' in result) {
      // Tables off: the #273 output over the normalised text.
      const chunks: RawChunk[] = [];
      for (let si = 0; si < segCount; si++) {
        const bi = segs[si * 3 + 2];
        if (bi >= 0) pushBlock(chunks, blocks[bi]);
        else windowChunks(segs[si * 3], segs[si * 3 + 1], (c) => { chunks.push(c); return true; });
      }
      console.warn(TABLE_FALLBACK_WARNING);
      this.lastTableReport = report('off', W, B0, 0, { whole: 0, split: 0, carried: 0, leftToWindow: 0 });
      return chunks;
    }
    this.lastTableReport = result.report;
    const { opCount, prefixes } = result;
    const chunks: RawChunk[] = [];
    for (let i = 0; i < opCount * OP_STRIDE; i += OP_STRIDE) {
      const kind = ops[i];
      const cs = ops[i + 1];
      const ce = ops[i + 2];
      if (kind === OP_BLOCK) pushBlock(chunks, blocks[ops[i + 5]]);
      else if (kind === OP_WINDOW) chunks.push(metaChunk(fullText.slice(cs, ce), cs, ce));
      else if (kind === OP_SLICE) chunks.push(metaChunk(fullText.slice(cs, ce), ops[i + 3], ops[i + 4]));
      else chunks.push(metaChunk(`${prefixes[ops[i + 5]]}\n${fullText.slice(cs, ce)}`, ops[i + 3], ops[i + 4]));
    }
    return chunks;
  }
}
