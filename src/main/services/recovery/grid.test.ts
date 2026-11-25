// #273 P3 grid reconstruction (plan Phase 3; research reconstruct.md §3, §4, §8 fixtures 2, 3, 4). Expected values
// come from the plan and the fixture design, not from the code. Fixtures are synthetic: no RTG text.
// Coordinates: in-memory integer tenths of a point; the helper takes points.
import { buildFragments } from './features.js';
import { reconstructGrid } from './grid.js';
import { renderRegion } from './format.js';
import type { TextLine } from './types.js';

let seq = 0;
const T = (v: number): number => Math.round(v * 10);
/** One text-layer line at (x, baseline) in points; chars synthesised at 0.5 x size per char. */
function line(text: string, x: number, baseline: number, o: { size?: number; bold?: boolean } = {}): TextLine {
  const size = o.size ?? 10;
  const w = 0.5 * size;
  return {
    seq: seq++,
    dir: 0,
    hidden: 0,
    bbox: [T(x), T(baseline - 0.8 * size), T(x + text.length * w), T(baseline + 0.2 * size)],
    text,
    chars: [...text].map((c, i) => ({
      c, x0: T(x + i * w), x1: T(x + (i + 1) * w), baseline: T(baseline), size: T(size), flags: o.bold ? 1 : 0,
    })),
  };
}
const ops = () => ({ n: 0, max: 2_000_000 });

function d6Table(results: string[], rolls = ['1', '2', '3', '4', '5', '6']): TextLine[] {
  const lines = [line('Roll', 50, 100, { bold: true }), line('Result', 100, 100, { bold: true })];
  rolls.forEach((r, i) => {
    lines.push(line(r, 50, 115 + 15 * i), line(results[i], 100, 115 + 15 * i));
  });
  return lines;
}
const RESULTS = ['Rain', 'Fog', 'Sun', 'Wind', 'Snow', 'Hail'];

describe('grid reconstruction (#273 P3)', () => {
  it("rebuilds a transposed 2-row table: 'Tier | 1 | 2 | 3' / 'Cost | 5 | 10 | 15' -> header Tier,Cost and 3 rows (1,5),(2,10),(3,15)", () => {
    const lines = [
      line('Tier', 50, 100), line('1', 150, 100), line('2', 200, 100), line('3', 250, 100),
      line('Cost', 50, 115), line('5', 150, 115), line('10', 200, 115), line('15', 250, 115),
    ];
    const g = reconstructGrid(buildFragments(lines), ops());
    expect(g.transposed).toBe(true);
    expect(g.header).toEqual(['Tier', 'Cost']);
    expect(g.body).toEqual([['1', '5'], ['2', '10'], ['3', '15']]);
    expect(g.gate).not.toBe('low');
  });

  it('merges a wrapped multi-line cell into one cell (row count 3, not 4)', () => {
    const lines = [
      line('Item', 50, 100, { bold: true }), line('Notes', 150, 100, { bold: true }),
      line('Alpha', 50, 120), line('short', 150, 120),
      line('Beta', 50, 140), line('first part of', 150, 140), line('the note', 150, 151),
      line('Gamma', 50, 170), line('plain', 150, 170),
    ];
    const g = reconstructGrid(buildFragments(lines), ops());
    expect(g.header).toEqual(['Item', 'Notes']);
    expect(g.body).toHaveLength(3);
    expect(g.body[1]).toEqual(['Beta', 'first part of the note']);
  });

  it('detects a d6 roll table: first column 1..6 in sequence, gate high', () => {
    const g = reconstructGrid(buildFragments(d6Table(RESULTS)), ops());
    expect(g.header).toEqual(['Roll', 'Result']);
    expect(g.body.map((r) => r[0])).toEqual(['1', '2', '3', '4', '5', '6']);
    expect(g.gate).toBe('high');
  });

  it('returns low and a line block when column counts conflict (no markdown table emitted)', () => {
    // 'Gamma' and 'Delta' are 3 pt apart: one projected column, two cells of one row in it -> a conflict in 1 of 3 rows.
    const lines = [
      line('Alpha', 50, 100), line('Beta', 150, 100),
      line('Gamma', 50, 120), line('Delta', 78, 120),
      line('Epsilon', 50, 140), line('Zeta', 150, 140),
    ];
    expect(reconstructGrid(buildFragments(lines), ops()).gate).toBe('low');
    const r = renderRegion({ cls: 'table', lines, page: 3, overlayConflict: false, maxOps: 2_000_000 });
    expect(r.outcome).toBe('lines_low');
    expect(r.body[0]).toBe('[Recovered text, PDF p.3, low confidence]');
    expect(r.body.some((l) => l.startsWith('|'))).toBe(false);
    expect(r.body.join('\n')).toContain('Delta');
  });

  it('escapes | inside a cell as \\|', () => {
    const results = [...RESULTS];
    results[1] = 'Fog|Mist';
    const r = renderRegion({ cls: 'table', lines: d6Table(results), page: 5, overlayConflict: false, maxOps: 2_000_000 });
    expect(r.outcome).toBe('table_high');
    expect(r.body).toContain('| 2 | Fog\\|Mist |');
  });
});
