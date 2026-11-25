// #273 Phase 3: NPC stat-block layout (research reconstruct.md §3.8, §6). Pure. The rows are the region's visual
// rows; a row of stat labels followed by a row of as many values (or a row of label/value pairs) becomes a one-row
// markdown table, every other row is one line with its cells joined by ' | '. No text is added or dropped: the
// caller checks conservation (appendix §C.4). The appendix §B.3 grep rule applies.
import { visualRows, type Fragment } from './features.js';
import { tick, type OpsCounter } from './grid.js';

/** Generic stat labels of the ruleset (single words, matched case-sensitively as whole tokens). */
const STAT_LABELS: ReadonlySet<string> = new Set(['INT', 'REF', 'DEX', 'TECH', 'COOL', 'WILL', 'LUCK', 'MOVE', 'BODY', 'EMP']);
const STAT_VALUE_RE = /^\d{1,2}(\(\d{1,2}\))?$/;

export interface StatBlockLayout {
  /** Block body lines (no label, no sentinels); cell text is not yet escaped. */
  rows: Array<{ kind: 'table'; header: string[]; values: string[] } | { kind: 'line'; cells: string[] }>;
  confidence: 'high' | 'medium';
}

function tokens(row: Fragment[]): string[] {
  return row.map((f) => f.text).join(' ').split(/\s+/).filter((t) => t !== '');
}

/** Lays out a stat block; `high` when a stat table was found and the HP row carries a number. */
export function layoutStatBlock(frags: Fragment[], ops: OpsCounter): StatBlockLayout {
  tick(ops, frags.length);
  const rows = visualRows(frags.filter((f) => !f.rotated));
  const out: StatBlockLayout['rows'] = [];
  let statTable = false;
  for (let i = 0; i < rows.length; i++) {
    tick(ops, rows[i].length);
    const toks = tokens(rows[i]);
    if (toks.length >= 4 && toks.every((t) => STAT_LABELS.has(t))) {
      const next = i + 1 < rows.length ? tokens(rows[i + 1]) : [];
      if (next.length === toks.length && next.every((t) => STAT_VALUE_RE.test(t))) {
        out.push({ kind: 'table', header: toks, values: next });
        statTable = true;
        i++;
        continue;
      }
    }
    if (toks.length >= 8 && toks.length % 2 === 0) {
      const labels = toks.filter((_, j) => j % 2 === 0);
      const values = toks.filter((_, j) => j % 2 === 1);
      if (labels.every((t) => STAT_LABELS.has(t)) && values.every((t) => STAT_VALUE_RE.test(t))) {
        out.push({ kind: 'table', header: labels, values });
        statTable = true;
        continue;
      }
    }
    out.push({ kind: 'line', cells: rows[i].map((f) => f.text) });
  }
  for (const f of frags) if (f.rotated) out.push({ kind: 'line', cells: [f.text] });
  const hpRow = rows.some((r) => /\bHP\b[^\n]*\d|\d[^\n]*\bHP\b/.test(r.map((f) => f.text).join(' ')));
  return { rows: out, confidence: statTable && hpRow ? 'high' : 'medium' };
}
