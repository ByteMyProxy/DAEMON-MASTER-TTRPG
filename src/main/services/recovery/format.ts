// #273 Phase 3: region formatters, labels, neutralised cells and the conservation invariant (plan Phase 3 step 5,
// appendix §C.3, §C.4; research reconstruct.md §6, classifier.md §5). Pure.
//
// Routing (synthesis §1.4, owner decision D9): a stat block when the class is `stat_block` and no overlay conflict;
// a markdown table when the class is `table`, `composite` (per XY-cut block) or `unknown` and the grid gate is
// `high` or `medium`; every other class and every failed gate or conservation check renders `lines_low`, so the
// text is never dropped. The appendix §B.3 grep rule applies (no locale comparison, Intl, Date or random).
import { buildFragments, cmpStr, normText, type Fragment } from './features.js';
import { OpsExceeded, reconstructGrid, type GridResult, type OpsCounter } from './grid.js';
import { layoutStatBlock } from './statblock.js';
import { xyCut } from './xycut.js';
import { neutralisePdfText, replaceControlChars, type RegionClass, type RegionOutcome, type TextLine } from './types.js';

export type Confidence = 'high' | 'medium' | 'low';
export type LabelKind = 'table' | 'stat block' | 'text';

/** The visible label, first line inside every block (appendix §C.1). Readers only: no code detects blocks by it. */
export function labelLine(kind: LabelKind, page: number, confidence: Confidence): string {
  return `[Recovered ${kind}, PDF p.${page}, ${confidence} confidence]`;
}

/** The label of an accepted, guard-verified LLM answer (#332). */
export function labelLineLlm(page: number): string {
  return `[Recovered table, PDF p.${page}, LLM-assisted, verified]`;
}

/** The label of an accepted OCR text (#335): always low confidence, never a table. */
export function labelLineOcr(page: number): string {
  return `[Recovered text (OCR), PDF p.${page}, low confidence]`;
}

export const LABEL_LINE_RE = /^\[Recovered (?:(table|stat block|text), PDF p\.\d+, (high|medium|low) confidence|table, PDF p\.\d+, LLM-assisted, verified|text \(OCR\), PDF p\.\d+, low confidence)\]$/;
export const SEPARATOR_ROW_RE = /^\|( *:?-{3,}:? *\|)+$/;

/** PDF text for output: whitespace collapsed, then the §C.3 neutralisation (control characters first). */
export function safeText(text: string): string {
  return neutralisePdfText(normText(text));
}

/** A cell or a joined row part: neutralised, `|` escaped as `\|`. */
export function safeCell(text: string): string {
  return safeText(text).replace(/\|/g, '\\|');
}

// ---------------------------------------------------------------------------------------------------------------
// Conservation (appendix §C.4)
// ---------------------------------------------------------------------------------------------------------------

const FULLWIDTH_BACK: ReadonlyMap<string, string> = new Map([['＃', '#'], ['＜', '<'], ['＞', '>'], ['［', '[']]);

function inkMultiset(text: string): string {
  const chars = [...text.replace(/\s+/g, '')].map((c) => FULLWIDTH_BACK.get(c) ?? c);
  return chars.sort(cmpStr).join('');
}

/**
 * The multiset of non-space characters of `input` equals that of `body` after removing the label line, separator
 * rows, table pipes and the `\` of `\|`, with the fullwidth substitutions mapped back on both sides.
 */
export function conserves(input: TextLine[], body: string[]): boolean {
  const inText = input.map((l) => replaceControlChars(l.text)).join(' ');
  return inkMultiset(inText) === bodyInk(body);
}

/**
 * The ink multiset of a block body: label lines and separator rows removed, table pipes removed, `\|` -> `|`,
 * fullwidth substitutions mapped back, whitespace ignored.
 */
export function bodyInk(body: string[]): string {
  const out = body
    .filter((l) => !LABEL_LINE_RE.test(l) && !SEPARATOR_ROW_RE.test(l))
    // U+0000 never survives into either side (control characters are spaces), so it is a safe placeholder.
    .map((l) => l.replace(/\\\|/g, '\u0000').replace(/\|/g, '').replace(/\u0000/g, '|'))
    .join(' ');
  return inkMultiset(out);
}

/** Two block bodies carry the same ink (#332: an LLM table may replace a block only when this holds). */
export function sameInk(oldBody: string[], newBody: string[]): boolean {
  return bodyInk(oldBody) === bodyInk(newBody);
}

// ---------------------------------------------------------------------------------------------------------------
// Bodies (label first; no sentinels)
// ---------------------------------------------------------------------------------------------------------------

export function tableLines(header: string[] | null, body: string[][]): string[] {
  const width = Math.max(header?.length ?? 0, ...body.map((r) => r.length));
  const row = (cells: string[]): string => {
    const padded = Array.from({ length: width }, (_, i) => safeCell(cells[i] ?? ''));
    return `| ${padded.join(' | ')} |`;
  };
  return [
    row(header ?? []),
    `| ${Array.from({ length: width }, () => '---').join(' | ')} |`,
    ...body.map(row),
  ];
}

/**
 * An accepted OCR text's block body (#335): the OCR label, then one `safeCell` line per OCR line (pipes escaped,
 * line-start `#` and `[Recovered ` neutralised), so it is never a table and never a forged label or block.
 */
export function ocrBody(page: number, lines: readonly string[]): string[] {
  return [labelLineOcr(page), ...lines.map((l) => safeCell(l)).filter((l) => l !== '')];
}

/** An accepted LLM answer's block body (#332): the LLM label, then the table. Used by compose and replace. */
export function llmBlockBody(page: number, header: string[], rows: string[][]): string[] {
  return [labelLineLlm(page), ...tableLines(header, rows)];
}

function rowLine(cells: string[]): string {
  return cells.map(safeCell).filter((c) => c !== '').join(' | ');
}

/** A table body from a grid: label, table, then (after a blank line) its caption and side labels. */
function gridTableBody(grid: GridResult, page: number): string[] {
  const conf: Confidence = grid.gate === 'high' ? 'high' : 'medium';
  const out = [labelLine('table', page, conf), ...tableLines(grid.header, grid.body)];
  const trailing = [...grid.caption, ...grid.sideLabels].map(safeCell).filter((l) => l !== '');
  if (trailing.length > 0) out.push('', ...trailing);
  return out;
}

/** `lines_low`: one line per reconstructed row, cells joined with ' | ', side labels last. */
function gridLinesBody(grid: GridResult, page: number): string[] {
  const rows = [...grid.rowTexts.map(rowLine), ...grid.sideLabels.map(safeCell)].filter((l) => l !== '');
  return [labelLine('text', page, 'low'), ...rows];
}

/** The guaranteed fallback: label and one output line per input line. Conserves by construction. */
export function rawLinesBody(lines: TextLine[], page: number): string[] {
  return [labelLine('text', page, 'low'), ...lines.map((l) => safeCell(l.text)).filter((l) => l !== '')];
}

function statBlockBody(frags: Fragment[], page: number, ops: OpsCounter): string[] {
  const layout = layoutStatBlock(frags, ops);
  const out = [labelLine('stat block', page, layout.confidence)];
  for (const r of layout.rows) {
    if (r.kind === 'table') {
      if (out[out.length - 1] !== '' && out.length > 1) out.push('');
      out.push(...tableLines(r.header, [r.values]), '');
    } else {
      const line = rowLine(r.cells);
      if (line !== '') out.push(line);
    }
  }
  while (out[out.length - 1] === '') out.pop();
  return out;
}

/**
 * Composite (and low-gate tables of >= 20 lines): XY-cut blocks, kept only when some block is a table with a
 * header. Each block gets its own label; table blocks render as tables, the others as rows.
 */
function compositeBody(frags: Fragment[], page: number, ops: OpsCounter): { body: string[]; high: boolean } | null {
  const flat = frags.filter((f) => !f.rotated);
  const blocks = xyCut(flat, ops);
  if (blocks.length < 2) return null;
  const grids = blocks.map((b) => reconstructGrid(b, ops));
  if (!grids.some((g) => g.gate !== 'low' && g.header !== null)) return null;
  const out: string[] = [];
  let high = true;
  grids.forEach((g, i) => {
    if (i > 0) out.push('');
    if (g.gate !== 'low') {
      out.push(...gridTableBody(g, page));
      if (g.gate !== 'high') high = false;
    } else {
      out.push(...gridLinesBody(g, page));
    }
  });
  const side = frags.filter((f) => f.rotated).map((f) => safeCell(f.text)).filter((l) => l !== '');
  if (side.length > 0) out.push('', ...side);
  return { body: out, high };
}

export interface RenderInput {
  cls: RegionClass;
  /** Visible lines after ownership and shadow dedup, in canonical order. */
  lines: TextLine[];
  page: number;
  overlayConflict: boolean;
  /** `COMPOSE_REGION_OPS`. */
  maxOps: number;
}

export interface RenderResult {
  outcome: Extract<RegionOutcome, 'table_high' | 'table_medium' | 'stat_block' | 'lines_low' | 'skipped_class'>;
  /** Block body (label first); empty when nothing is emitted. */
  body: string[];
  /** The confidence on the label (`low` when nothing is emitted). */
  confidence: Confidence;
}

const TABLE_CLASSES: ReadonlySet<RegionClass> = new Set(['table', 'composite', 'unknown']);

/** Renders one region per the routing above; every non-skipped result passes the conservation check. */
export function renderRegion(input: RenderInput): RenderResult {
  const { cls, lines, page } = input;
  if (cls === 'furniture' || cls === 'art') return { outcome: 'skipped_class', body: [], confidence: 'low' };
  const ops: OpsCounter = { n: 0, max: input.maxOps };
  try {
    const frags = buildFragments(lines);
    if (cls === 'stat_block' && !input.overlayConflict) {
      const body = statBlockBody(frags, page, ops);
      if (conserves(lines, body)) return { outcome: 'stat_block', body, confidence: body[0].includes('high confidence') ? 'high' : 'medium' };
    }
    const grid = reconstructGrid(frags, ops);
    if (TABLE_CLASSES.has(cls)) {
      if (cls === 'composite' || (grid.gate === 'low' && lines.length >= 20)) {
        const comp = compositeBody(frags, page, ops);
        if (comp && conserves(lines, comp.body)) return { outcome: comp.high ? 'table_high' : 'table_medium', body: comp.body, confidence: comp.high ? 'high' : 'medium' };
      }
      if (grid.gate !== 'low') {
        const body = gridTableBody(grid, page);
        if (conserves(lines, body)) return { outcome: grid.gate === 'high' ? 'table_high' : 'table_medium', body, confidence: grid.gate === 'high' ? 'high' : 'medium' };
      }
    }
    const body = gridLinesBody(grid, page);
    if (conserves(lines, body)) return { outcome: 'lines_low', body, confidence: 'low' };
  } catch (err) {
    if (!(err instanceof OpsExceeded)) throw err;
  }
  return { outcome: 'lines_low', body: rawLinesBody(lines, page), confidence: 'low' };
}
