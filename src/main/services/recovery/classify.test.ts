// #273 P3 region classifier (plan Phase 3; research classifier.md §3 rules, synthesis §1.4 routing, owner D9).
// Expected values come from the plan, not from the code. Fixtures are synthetic: no RTG text.
// Coordinates: in-memory integer tenths of a point; the helper takes points.
import { classifyRegion } from './classify.js';
import { computeFeatures } from './features.js';
import { renderRegion } from './format.js';
import type { Bbox, TextLine } from './types.js';

let seq = 0;
const T = (v: number): number => Math.round(v * 10);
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
const PAGE: [number, number] = [T(612), T(792)];
const REGION: Bbox = [T(40), T(80), T(560), T(700)];
const classOf = (lines: TextLine[]) => classifyRegion(computeFeatures(lines, REGION, PAGE), { template: false }).cls;

function d6Table(): TextLine[] {
  const lines = [line('Roll', 50, 100, { bold: true }), line('Result', 100, 100, { bold: true })];
  ['Rain', 'Fog', 'Sun', 'Wind', 'Snow', 'Hail'].forEach((r, i) => lines.push(line(String(i + 1), 50, 115 + 15 * i), line(r, 100, 115 + 15 * i)));
  return lines;
}
function conflictTable(): TextLine[] {
  return [
    line('Alpha', 50, 100), line('Beta', 150, 100),
    line('Gamma', 50, 120), line('Delta', 78, 120),
    line('Epsilon', 50, 140), line('Zeta', 150, 140),
  ];
}

describe('region classifier (#273 P3)', () => {
  it('classifies a stat-block signature (HP + INIT + MOVE + 2 more labels) as stat_block', () => {
    const lines = [line('Vex Arlo', 50, 100), line('HP 40', 50, 115), line('INIT 12', 120, 115), line('MOVE 5', 190, 115),
      line('REP 4', 50, 130), line('INT 5 REF 6 DEX 7', 50, 145)];
    expect(classOf(lines)).toBe('stat_block');
  });

  it('classifies scattered bare marker numbers (>= 60% of lines are 1-2 digit numbers, no grid) as map', () => {
    const marks = [[60, 100], [200, 180], [340, 260], [120, 340], [280, 420], [400, 500]];
    const lines = marks.map(([x, y], i) => line(String(12 + 11 * i), x, y));
    lines.push(line('Harbor', 90, 140), line('Old Mill', 310, 220), line('Market', 170, 300), line('Tower', 450, 380));
    expect(classOf(lines)).toBe('map');
  });

  it('classifies a region with only folio/marker numbers as furniture', () => {
    expect(classOf([line('12', 50, 760), line('13', 540, 760)])).toBe('furniture');
  });

  it('renders a non-table class (map) as lines_low even when the grid gate would pass', () => {
    const r = renderRegion({ cls: 'map', lines: d6Table(), page: 9, overlayConflict: false, maxOps: 2_000_000 });
    expect(r.outcome).toBe('lines_low');
    expect(r.body[0]).toBe('[Recovered text, PDF p.9, low confidence]');
    expect(r.body.some((l) => l.startsWith('|'))).toBe(false);
  });

  it('allows class unknown to render a table only at gate medium or high', () => {
    expect(renderRegion({ cls: 'unknown', lines: d6Table(), page: 9, overlayConflict: false, maxOps: 2_000_000 }).outcome).toBe('table_high');
    const low = renderRegion({ cls: 'unknown', lines: conflictTable(), page: 9, overlayConflict: false, maxOps: 2_000_000 });
    expect(low.outcome).toBe('lines_low');
    expect(low.body.some((l) => l.startsWith('|'))).toBe(false);
  });
});
