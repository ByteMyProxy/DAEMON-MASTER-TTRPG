// #437 item 5 (plan .omc/02_plans/resolved/issue-437.md Phase 5, tests (a)-(c)): one legend clean budget per map pass
// and each line cleaned at most once. `cleanMapText` is wrapped at the module boundary (the real function runs) to sum
// the raw units it is handed; it sees only direct callers (mapLegend), which is where the budget is charged.
// Synthetic [EXAMPLE] data only; expected values from the plan.
import type { EncodedLine } from '../recovery/types.js';

const spy = vi.hoisted(() => ({ units: 0, inputs: [] as string[] }));
vi.mock('../../../shared/utils/mapMarkers.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../shared/utils/mapMarkers.js')>();
  return {
    ...actual,
    cleanMapText: (s: string): string => {
      spy.units += s.length;
      spy.inputs.push(s);
      return actual.cleanMapText(s);
    },
  };
});

import { deriveMapMeta } from './mapMeta.js';
import { MAX_CLEAN_UNITS_PER_PASS, MAX_CLEAN_UNITS_PER_REGION, createLegendBudget } from './mapLegend.js';

type Box = [number, number, number, number];
const line = (text: string, box: Box): EncodedLine => [0, 0, 0, box[0], box[1], box[2], box[3], text, null];
const marker = (label: string, cx: number, cy: number): EncodedLine => line(label, [cx - 20, cy - 20, cx + 20, cy + 20]);

beforeEach(() => {
  spy.units = 0;
  spy.inputs = [];
});

describe('legend clean budget per map pass (#437 item 5)', () => {
  it('MAX_CLEAN_UNITS_PER_PASS is 16 x MAX_CLEAN_UNITS_PER_REGION (1 Mi units); createLegendBudget() starts there', () => {
    expect(MAX_CLEAN_UNITS_PER_PASS).toBe(16 * MAX_CLEAN_UNITS_PER_REGION);
    expect(MAX_CLEAN_UNITS_PER_PASS).toBe(1024 * 1024);
    expect(createLegendBudget()).toEqual({ pass: MAX_CLEAN_UNITS_PER_PASS });
  });

  it('(a) 40 regions, each holding MAX_CLEAN_UNITS_PER_REGION of near-limit gated lines, under one shared budget clean at most MAX_CLEAN_UNITS_PER_PASS units in total', () => {
    const bbox: Box = [0, 0, 6000, 6000];
    const hostile = '#1 (' + 'x'.repeat(470); // gated and with '(' (legend and page-ref paths), raw 474 <= 480
    const perRegion = Math.ceil(MAX_CLEAN_UNITS_PER_REGION / hostile.length) + 1;
    const json = JSON.stringify([
      marker('1', 1000, 1000),
      ...Array.from({ length: perRegion }, (_, k) => line(hostile, [5100, 20 + (k % 400) * 11, 5900, 30 + (k % 400) * 11])),
    ]);
    const budget = createLegendBudget();
    for (let r = 0; r < 40; r++) deriveMapMeta(json, 3, bbox, budget);
    expect(spy.units).toBeLessThanOrEqual(MAX_CLEAN_UNITS_PER_PASS);
    expect(spy.units).toBeGreaterThan(0);
  });

  it('(b) one region: no raw line reaches cleanMapText twice (a gated non-entry line with "(" that is also a near candidate)', () => {
    const bbox: Box = [0, 0, 6000, 6000];
    const json = JSON.stringify([
      marker('1', 1000, 1000),
      line('#1 [EXAMPLE] Gate', [5100, 0, 5900, 10]),
      line('#9(abc def', [1100, 1100, 1400, 1150]),
    ]);
    const meta = deriveMapMeta(json, 3, bbox);
    expect(meta.markers.find((m) => m.label === '1')?.name).toBe('[EXAMPLE] Gate');
    const counts = new Map<string, number>();
    for (const s of spy.inputs) counts.set(s, (counts.get(s) ?? 0) + 1);
    expect(counts.get('#9(abc def')).toBe(1);
    for (const n of counts.values()) expect(n).toBe(1);
  });

  it('(c) identity: a legend fixture gives deep-equal output with the default and with a fresh budget', () => {
    const bbox: Box = [0, 0, 3000, 2000];
    const json = JSON.stringify([
      marker('1', 100, 100), marker('2', 900, 1000), marker('3', 1700, 1900),
      line('#1 [EXAMPLE] Dock (page 3)', [2100, 200, 2900, 300]),
      line('#2 [EXAMPLE] Clinic', [2100, 320, 2900, 420]),
      line('(page 7)', [2100, 430, 2900, 530]),
      line('#3 [EXAMPLE] Bar', [2100, 560, 2900, 660]),
      line('[EXAMPLE] HARBOR', [1300, 950, 1600, 1050]),
      line('EXAMPLE CITY', [2100, 1700, 2900, 1900]),
    ]);
    const plain = deriveMapMeta(json, 3, bbox);
    expect(deriveMapMeta(json, 3, bbox, createLegendBudget())).toEqual(plain);
    expect(plain.markers.filter((m) => m.name !== undefined)).toHaveLength(3);
  });
});
