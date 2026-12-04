// #339 Phase 1: expected values come from .omc/02_plans/resolved/issue-339.md (A3-A9, Testing Strategy) and the
// milestone notes, computed by hand. Synthetic [EXAMPLE] data only, no RTG text.
import { performance } from 'perf_hooks';
import { deriveMapMeta, fitJson } from './mapMeta.js';
import { joinWrappedRefs, mapArea, parseLegendLine, parsePageRef, type LegendLine } from './mapLegend.js';
import type { EncodedLine } from '../recovery/types.js';
import type { MapMarker } from '../../../shared/types/maps.js';
import { parseMapMarkers } from '../../../shared/utils/mapMarkers.js';

type Box = [number, number, number, number];

function line(text: string, box: Box): EncodedLine {
  return [0, 0, 0, box[0], box[1], box[2], box[3], text, null];
}
/** A marker line centred on (cx, cy), 40 x 40 tenths. */
function marker(label: string, cx: number, cy: number): EncodedLine {
  return line(label, [cx - 20, cy - 20, cx + 20, cy + 20]);
}
function lg(text: string, box: Box): LegendLine {
  return { text, x0: box[0], y0: box[1], x1: box[2], y1: box[3] };
}

/** Fixture L: region 3000 x 2000, legend in the right third (x 2100..2900). */
const BBOX_L: Box = [0, 0, 3000, 2000];
const MARKERS_L = [marker('1', 100, 100), marker('2', 900, 1000), marker('3', 1700, 1900)];
const TITLE_L = line('EXAMPLE CITY', [2100, 1700, 2900, 1900]);

function named(markers: MapMarker[]): MapMarker[] {
  return markers.filter((m) => m.name !== undefined);
}

describe('legend derivation (#339)', () => {
  it('rejects an over-long raw line before cleaning (security run-1 hardening): parseLegendLine("#1 " + U+FDFA x 600) and parsePageRef("(" + U+FDFA x 600 + " (page 3)") are null, 2000 such lines parse in under 200 ms, and a normal "#1 [EXAMPLE] Dock (page 3)" still parses to { number: "1", name: "[EXAMPLE] Dock", ref_page: 3 }', () => {
    const wide = '\uFDFA'.repeat(600);
    expect(parseLegendLine('#1 ' + wide)).toBeNull();
    expect(parsePageRef('(' + wide + ' (page 3)')).toBeNull();
    const t0 = performance.now();
    for (let i = 0; i < 2000; i++) { parseLegendLine('#1 ' + wide); parsePageRef('(' + wide + ' (page 3)'); }
    expect(performance.now() - t0).toBeLessThan(200);
    expect(parseLegendLine('#1 [EXAMPLE] Dock (page 3)')).toEqual({ number: '1', name: '[EXAMPLE] Dock', ref_page: 3 });
  });

  it("parses '#12 [EXAMPLE] Noodle Bar (page 42)' into number 12, name '[EXAMPLE] Noodle Bar', ref_page 42", () => {
    expect(parseLegendLine('#12 [EXAMPLE] Noodle Bar (page 42)')).toEqual({ number: '12', name: '[EXAMPLE] Noodle Bar', ref_page: 42 });
    expect(parseLegendLine('#7 [EXAMPLE] Dock')).toEqual({ number: '7', name: '[EXAMPLE] Dock' });
    // The number group is folded to lowercase; (page 0) and (page 10000) are not page refs (they stay in the name).
    expect(parseLegendLine('#4B [EXAMPLE] Shop')).toEqual({ number: '4b', name: '[EXAMPLE] Shop' });
    expect(parseLegendLine('#3 [EXAMPLE] Bar (page 0)')).toEqual({ number: '3', name: '[EXAMPLE] Bar (page 0)' });
    // Not legend lines: no number after '#', no name, other forms (A1).
    expect(parseLegendLine('#A [EXAMPLE] Dock')).toBeNull();
    expect(parseLegendLine('#12 (page 42)')).toBeNull();
    expect(parseLegendLine('12. [EXAMPLE] Dock')).toBeNull();
    expect(parseLegendLine('#1234 [EXAMPLE] Dock')).toBeNull();
  });

  it("parses '#1\\tDock' as entry 1 'Dock' (tabs become a space before the invisible strip)", () => {
    expect(parseLegendLine('#1\t[EXAMPLE] Dock')).toEqual({ number: '1', name: '[EXAMPLE] Dock' });
    expect(parseLegendLine('#1\t\t[EXAMPLE]\nDock')).toEqual({ number: '1', name: '[EXAMPLE] Dock' });
  });

  it('rejects a legend line longer than 120 code points after cleaning (it stays a label)', () => {
    // '#1 ' (3) + 117 letters = 120 code points: an entry; 118 letters = 121: not an entry.
    expect(parseLegendLine(`#1 ${'a'.repeat(117)}`)?.number).toBe('1');
    expect(parseLegendLine(`#1 ${'a'.repeat(118)}`)).toBeNull();
    // Astral chars count once: '#1 ' + 117 astral letters (234 UTF-16 units) is still an entry.
    expect(parseLegendLine(`#1 ${'\u{20000}'.repeat(117)}`)?.number).toBe('1');
    // Names are cut to 60 code points.
    expect(parseLegendLine(`#1 ${'a'.repeat(117)}`)?.name).toBe('a'.repeat(60));
    // The line stays a label in deriveMapMeta (labels are clipped at 120 chars, as before #339).
    const long = `#1 ${'a'.repeat(118)}`;
    const meta = deriveMapMeta(JSON.stringify([...MARKERS_L, line(long, [2100, 200, 2900, 300])]), 3, BBOX_L);
    expect(meta.labels).toContain(long.slice(0, 120));
    expect(named(meta.markers)).toEqual([]);
  });

  it("joins a wrapped '(page 7)' line to the legend entry directly above it with overlapping x", () => {
    const lines = [
      ...MARKERS_L,
      line('#1 [EXAMPLE] Dock (page 12)', [2100, 200, 2900, 300]),
      line('#2 [EXAMPLE] Clinic', [2100, 320, 2900, 420]),
      line('(page 7)', [2100, 430, 2400, 530]),
    ];
    const meta = deriveMapMeta(JSON.stringify(lines), 3, BBOX_L);
    expect(meta.markers.map((m) => [m.label, m.name, m.ref_page])).toEqual([
      ['1', '[EXAMPLE] Dock', 12],
      ['2', '[EXAMPLE] Clinic', 7],
      ['3', undefined, undefined],
    ]);
    // Leading text before the ref is appended to the name. One ref line, two eligible entries above it (gaps 130 and
    // 10, both <= 1.5 x 100): the smaller gap wins and the line is used once.
    expect(parsePageRef('of Doom (page 7)')).toEqual({ lead: 'of Doom', ref_page: 7 });
    expect(parsePageRef('#3 x (page 7)')).toBeNull();
    const e3 = { number: '3', name: '[EXAMPLE] Clinic', line: lg('#3 [EXAMPLE] Clinic', [2100, 300, 2900, 400]) };
    const e4 = { number: '4', name: '[EXAMPLE] Gate', line: lg('#4 [EXAMPLE] Gate', [2100, 420, 2900, 520]) };
    const ref = lg('of Doom (page 7)', [2100, 530, 2500, 630]);
    const used = joinWrappedRefs([e3, e4], [{ line: ref, lead: 'of Doom', ref_page: 7 }]);
    expect(e4).toMatchObject({ name: '[EXAMPLE] Gate of Doom', ref_page: 7 });
    expect(e3).toEqual({ number: '3', name: '[EXAMPLE] Clinic', line: e3.line });
    expect([...used]).toEqual([ref]);
  });

  it('does not join a page-ref line whose vertical gap exceeds 1.5x the entry line height', () => {
    // Entry height 100; the ref line starts 200 below it (gap 2 x height) -> no ref.
    const far = [...MARKERS_L, line('#2 [EXAMPLE] Clinic', [2100, 320, 2900, 420]), line('(page 7)', [2100, 620, 2400, 720])];
    expect(deriveMapMeta(JSON.stringify(far), 3, BBOX_L).markers[1]).not.toHaveProperty('ref_page');
    // No horizontal overlap -> no ref either.
    const aside = [...MARKERS_L, line('#2 [EXAMPLE] Clinic', [2100, 320, 2500, 420]), line('(page 7)', [2600, 430, 2900, 530])];
    expect(deriveMapMeta(JSON.stringify(aside), 3, BBOX_L).markers[1]).not.toHaveProperty('ref_page');
    // A ref line above the entry is never joined.
    const above = [...MARKERS_L, line('(page 7)', [2100, 200, 2400, 300]), line('#2 [EXAMPLE] Clinic', [2100, 320, 2900, 420])];
    expect(deriveMapMeta(JSON.stringify(above), 3, BBOX_L).markers[1]).not.toHaveProperty('ref_page');
  });

  it("links legend '#4B' to the only marker labelled '4b'", () => {
    // '4b' is a marker (BARE_NUM_RE); '4B' is a label. One marker -> no area.
    const lines = [marker('4b', 500, 500), line('4B', [900, 900, 960, 960]), line('#4B [EXAMPLE] Shop', [2100, 200, 2900, 300])];
    const meta = deriveMapMeta(JSON.stringify(lines), 3, BBOX_L);
    expect(meta.markers).toHaveLength(1);
    expect(meta.markers[0]).toMatchObject({ label: '4b', name: '[EXAMPLE] Shop' });
    expect(meta.markers[0]).not.toHaveProperty('area');
    expect(meta.labels).toContain('4B');
  });

  it('leaves a legend entry unlinked when two markers share its number', () => {
    const lines = [marker('5', 100, 100), marker('5', 900, 1000), marker('6', 1700, 1900),
      line('#5 [EXAMPLE] Gate', [2100, 200, 2900, 300]), line('#9 [EXAMPLE] Nowhere', [2100, 320, 2900, 420])];
    expect(named(deriveMapMeta(JSON.stringify(lines), 3, BBOX_L).markers)).toEqual([]);
    // First entry wins for a repeated number.
    const twice = [...MARKERS_L, line('#1 [EXAMPLE] First', [2100, 200, 2900, 300]), line('#1 [EXAMPLE] Second', [2100, 320, 2900, 420])];
    expect(deriveMapMeta(JSON.stringify(twice), 3, BBOX_L).markers[0].name).toBe('[EXAMPLE] First');
  });

  it('fixture L (legend in right third): area from the marker-centre extent', () => {
    const lines = [
      ...MARKERS_L,
      line('#1 [EXAMPLE] Dock (page 12)', [2100, 200, 2900, 300]),
      line('#2 [EXAMPLE] Clinic (page 34)', [2100, 320, 2900, 420]),
      line('#3 [EXAMPLE] Bar', [2100, 440, 2900, 540]),
      line('(page 7)', [2100, 545, 2400, 645]),
      line('[EXAMPLE] HARBOR', [1300, 950, 1600, 1050]),
      TITLE_L,
    ];
    // x = 100/3000 -> 0.0333, 900/3000 -> 0.3, 1700/3000 -> 0.5667; y = 0.05, 0.5, 0.95.
    expect(deriveMapMeta(JSON.stringify(lines), 3, BBOX_L).markers).toEqual([
      { label: '1', x: 0.0333, y: 0.05, name: '[EXAMPLE] Dock', ref_page: 12, area: 'top left' },
      { label: '2', x: 0.3, y: 0.5, name: '[EXAMPLE] Clinic', ref_page: 34, near: '[EXAMPLE] HARBOR', area: 'centre' },
      { label: '3', x: 0.5667, y: 0.95, name: '[EXAMPLE] Bar', ref_page: 7, area: 'bottom right' },
    ]);
  });

  it('no area with one marker; x-only area when markers are collinear; no area when all markers coincide', () => {
    const legend = [line('#1 [EXAMPLE] A', [2100, 200, 2900, 300]), line('#2 [EXAMPLE] B', [2100, 320, 2900, 420]),
      line('#3 [EXAMPLE] C', [2100, 440, 2900, 540])];
    const one = deriveMapMeta(JSON.stringify([marker('1', 900, 1000), ...legend]), 3, BBOX_L).markers;
    expect(one[0]).toMatchObject({ name: '[EXAMPLE] A' });
    expect(one[0]).not.toHaveProperty('area');
    const row = [marker('1', 100, 1000), marker('2', 1000, 1000), marker('3', 1900, 1000), ...legend];
    expect(deriveMapMeta(JSON.stringify(row), 3, BBOX_L).markers.map((m) => m.area)).toEqual(['left', 'centre', 'right']);
    const column = [marker('1', 1000, 100), marker('2', 1000, 1000), marker('3', 1000, 1900), ...legend];
    expect(deriveMapMeta(JSON.stringify(column), 3, BBOX_L).markers.map((m) => m.area)).toEqual(['top', 'centre', 'bottom']);
    const same = [marker('1', 900, 1000), marker('2', 900, 1000), marker('3', 900, 1000), ...legend];
    for (const m of deriveMapMeta(JSON.stringify(same), 3, BBOX_L).markers) expect(m).not.toHaveProperty('area');
    // The nine areas from thirds (A8).
    expect([mapArea(0, 0), mapArea(0.5, 0), mapArea(1, 0), mapArea(0, 0.5), mapArea(0.5, 0.5), mapArea(1, 0.5),
      mapArea(0, 1), mapArea(0.5, 1), mapArea(1, 1), mapArea(null, null)]).toEqual([
      'top left', 'top', 'top right', 'left', 'centre', 'right', 'bottom left', 'bottom', 'bottom right', undefined]);
  });

  it('near threshold uses T = 0.2 x max(diag(E), 0.25 x diag(region))', () => {
    // Fixture L: diag(E) = sqrt(1600^2 + 1800^2) = 2408.3; T = 481.7. Marker 2 at (900, 1000).
    const legend = [line('#1 [EXAMPLE] Dock', [2100, 200, 2900, 300]), line('#2 [EXAMPLE] Clinic', [2100, 320, 2900, 420]),
      line('#3 [EXAMPLE] Bar', [2100, 440, 2900, 540])];
    const at400 = [...MARKERS_L, ...legend, line('[EXAMPLE] HARBOR', [1300, 950, 1600, 1050])];
    expect(deriveMapMeta(JSON.stringify(at400), 3, BBOX_L).markers[1].near).toBe('[EXAMPLE] HARBOR');
    const at600 = [...MARKERS_L, ...legend, line('[EXAMPLE] HARBOR', [1500, 950, 1800, 1050])];
    for (const m of deriveMapMeta(JSON.stringify(at600), 3, BBOX_L).markers) expect(m).not.toHaveProperty('near');
    // One marker: diag(E) = 0, so T = 0.05 x diag(region) = 0.05 x 3605.6 = 180.3: 150 away -> near, 200 away -> not.
    const single = (x0: number) => [marker('1', 900, 1000), legend[0], line('[EXAMPLE] PIER', [x0, 950, x0 + 300, 1050])];
    expect(deriveMapMeta(JSON.stringify(single(1050)), 3, BBOX_L).markers[0].near).toBe('[EXAMPLE] PIER');
    expect(deriveMapMeta(JSON.stringify(single(1100)), 3, BBOX_L).markers[0]).not.toHaveProperty('near');
  });

  it('never uses a legend line, page-ref line, title, marker or a line inside the legend union bbox as near', () => {
    // Marker 4 sits 100 left of the legend column; every line around it is excluded. A 6-word line and a 2-letter
    // line are not candidates either.
    const lines = [
      ...MARKERS_L,
      marker('4', 2000, 400),
      line('#1 [EXAMPLE] Dock', [2100, 200, 2900, 300]),
      line('#4 [EXAMPLE] Clinic', [2100, 320, 2900, 420]),
      line('(page 7)', [2100, 430, 2400, 530]),
      line('[EXAMPLE] LEGEND KEY', [2200, 250, 2800, 350]),
      line('EXAMPLE TITLE TEXT', [1500, 500, 1980, 900]),
      line('one two three four five six', [1600, 300, 1950, 340]),
      line('No', [1900, 450, 1960, 470]),
    ];
    const meta = deriveMapMeta(JSON.stringify(lines), 3, BBOX_L);
    expect(meta.title).toBe('EXAMPLE TITLE TEXT');
    expect(meta.markers[3]).toMatchObject({ label: '4', name: '[EXAMPLE] Clinic', ref_page: 7 });
    for (const m of meta.markers) expect(m).not.toHaveProperty('near');
  });

  it('trims after the cap: a name whose 60th code point is a space round-trips derive -> JSON -> parseMapMarkers', () => {
    const lines = [marker('1', 900, 1000), line(`#1 ${'a'.repeat(59)} ${'b'.repeat(10)}`, [2100, 200, 2900, 300])];
    const json = JSON.stringify(deriveMapMeta(JSON.stringify(lines), 3, BBOX_L).markers);
    expect(parseMapMarkers(json)[0].name).toBe('a'.repeat(59));
  });

  it('strips bidi, zero-width, line separator and lone surrogate chars from the name', () => {
    expect(parseLegendLine('#5 [EXAMPLE]\u202E Gate \uD800')).toEqual({ number: '5', name: '[EXAMPLE] Gate' });
    expect(parseLegendLine('#5 [EXAMPLE] Ga\u200Bte\u2028\uD800')).toEqual({ number: '5', name: '[EXAMPLE] Gate' });
    const lines = [marker('5', 900, 1000), line('#5 [EXAMPLE]\u202E Gate \uD800', [2100, 200, 2900, 300])];
    expect(deriveMapMeta(JSON.stringify(lines), 3, BBOX_L).markers[0].name).toBe('[EXAMPLE] Gate');
  });

  it('deriveMapMeta output without a # legend line equals the pre-#339 output', () => {
    // mapMeta.test.ts geometry: region [1000,2000,3000,4000], "12" at its centre.
    const bbox: Box = [1000, 2000, 3000, 4000];
    const lines = [
      line('12', [1900, 2900, 2100, 3100]),
      line('B', [1000, 2000, 1000, 2000]),
      line('[EXAMPLE] Harbor Ward', [1100, 2100, 2500, 2220]),
      line('see the dock (page 4)', [1100, 2300, 2500, 2400]),
      line('NIGHT CITY', [1100, 3500, 2900, 3800]),
    ];
    const meta = deriveMapMeta(JSON.stringify(lines), 29, bbox);
    expect(meta).toEqual({
      title: 'NIGHT CITY',
      labels: ['[EXAMPLE] Harbor Ward', 'see the dock (page 4)', 'NIGHT CITY'],
      markers: [{ label: '12', x: 0.5, y: 0.5 }, { label: 'B', x: 0, y: 0 }],
    });
    for (const m of meta.markers) expect(Object.keys(m)).toEqual(['label', 'x', 'y']);
  });

  it('keeps all 500 markers and markers_json under 65536 at the A9 worst case (built directly)', () => {
    // A9: 3-digit+letter labels, 24-char x/y, names of 60 '"' or 60 astral code points, nears of 40, the longest
    // area, ref_page 9999; plus 400 plain markers. mapMeta rounds x/y to 4 decimals, so this array is built by hand.
    const num = -1.2345678901234567e-300;
    expect(String(num)).toHaveLength(24);
    for (const ch of ['"', '\u{20000}']) {
      const enriched: MapMarker[] = Array.from({ length: 100 }, () => ({
        label: '999z', x: num, y: num, name: ch.repeat(60), ref_page: 9999, near: ch.repeat(40), area: 'bottom right',
      }));
      const plain: MapMarker[] = Array.from({ length: 400 }, () => ({ label: '999z', x: num, y: num }));
      const arr = [...enriched, ...plain];
      expect(JSON.stringify(arr).length).toBeLessThan(65536);
      expect(fitJson(arr)).toHaveLength(500);
    }
  });

  it('deriveMapMeta with 500 markers and 100 capped legend entries keeps all 500', () => {
    const bbox: Box = [0, 0, 6000, 6000];
    const lines: EncodedLine[] = [];
    for (let i = 0; i < 500; i++) lines.push(marker(String(i + 1), 100 + (i % 25) * 200, 100 + Math.floor(i / 25) * 250));
    for (let i = 0; i < 100; i++) {
      const cx = 100 + (i % 25) * 200;
      const cy = 100 + Math.floor(i / 25) * 250;
      lines.push(line('\u{20000}'.repeat(40), [cx + 30, cy - 20, cx + 150, cy + 20]));
    }
    for (let k = 0; k < 100; k++) {
      const name = (k % 2 === 0 ? '"' : '\u{20000}').repeat(70);
      lines.push(line(`#${k + 1} ${name} (page 9999)`, [5100, 100 + k * 55, 5900, 150 + k * 55]));
    }
    const meta = deriveMapMeta(JSON.stringify(lines), 3, bbox);
    expect(meta.markers).toHaveLength(500);
    expect(named(meta.markers)).toHaveLength(100);
    expect(meta.markers[0]).toMatchObject({ name: '"'.repeat(60), ref_page: 9999, near: '\u{20000}'.repeat(40) });
    expect(meta.markers[1].name).toBe('\u{20000}'.repeat(60));
    expect(JSON.stringify(meta.markers).length).toBeLessThan(65536);
  });

  it('per-region clean budget (security run-2 hardening): 2000 near-limit lines "#1 (" + U+FDFA x 155 between "#1 [EXAMPLE] Gate" (first) and "#2 [EXAMPLE] Pier" (last): marker 1 is named "[EXAMPLE] Gate", marker 2 gets no name (collection stopped once 64 Ki raw units were cleaned), and deriveMapMeta stays under a 1000 ms ceiling', () => {
    const bbox: Box = [0, 0, 6000, 6000];
    const hostile = '#1 (' + '\uFDFA'.repeat(155);
    const rows = [
      marker('1', 1000, 1000),
      marker('2', 4000, 4000),
      line('#1 [EXAMPLE] Gate', [5100, 0, 5900, 10]),
      ...Array.from({ length: 2000 }, (_, k) => line(hostile, [5100, 20 + (k % 400) * 11, 5900, 30 + (k % 400) * 11])),
      line('#2 [EXAMPLE] Pier', [5100, 5000, 5900, 5010]),
    ];
    const json = JSON.stringify(rows);
    deriveMapMeta(json, 3, bbox); // warm-up
    const t0 = performance.now();
    const meta = deriveMapMeta(json, 3, bbox);
    const ms = performance.now() - t0;
    const byLabel = new Map(meta.markers.map((m) => [m.label, m]));
    expect(byLabel.get('1')?.name).toBe('[EXAMPLE] Gate');
    expect(byLabel.get('2')?.name).toBeUndefined(); // deterministic proof that collection stopped
    expect(ms).toBeLessThan(1000); // generous ceiling against slow CI
  });

  it('per-region clean budget also stops the near pass (security run-3 note): 450 lines of 160 x "x" (charged 160 each, rejected as near, 409 x 160 = 65440 fits, the 410th does not) before "[EXAMPLE] HARBOR" leave marker 2 without near; with HARBOR first, marker 2 is near HARBOR', () => {
    // Fixture L and the "at400" HARBOR box of the near-threshold test (near marker 2 when it is a candidate). The filler
    // lines have no "#" and no "(", so pass 1 charges them nothing; pass 2 spends the 64 Ki budget on them.
    const legend = [line('#1 [EXAMPLE] Dock', [2100, 200, 2900, 300]), line('#2 [EXAMPLE] Clinic', [2100, 320, 2900, 420]),
      line('#3 [EXAMPLE] Bar', [2100, 440, 2900, 540])];
    const harbor = line('[EXAMPLE] HARBOR', [1300, 950, 1600, 1050]);
    const filler = Array.from({ length: 450 }, () => line('x'.repeat(160), [100, 1500, 700, 1560]));
    const last = deriveMapMeta(JSON.stringify([...MARKERS_L, ...legend, TITLE_L, ...filler, harbor]), 3, BBOX_L);
    expect(last.markers[1].name).toBe('[EXAMPLE] Clinic');
    expect(last.markers[1]).not.toHaveProperty('near');
    const first = deriveMapMeta(JSON.stringify([...MARKERS_L, ...legend, TITLE_L, harbor, ...filler]), 3, BBOX_L);
    expect(first.markers[1].near).toBe('[EXAMPLE] HARBOR');
  });

  it('bounds work on hostile input (CWE-1333)', () => {
    const bbox: Box = [0, 0, 6000, 6000];
    const markerLines: EncodedLine[] = [];
    for (let i = 0; i < 300; i++) markerLines.push(marker(String(i + 1), 100 + (i % 20) * 250, 100 + Math.floor(i / 20) * 300));
    const mixed: string[] = [];
    for (let k = 0; k < 5000; k++) {
      const n = (Math.floor(k / 2) % 500) + 1;
      mixed.push(k % 2 === 0 ? `#${n} [EXAMPLE] Place ${n}` : `[EXAMPLE] cont (page ${n})`);
    }
    const hostileLines = Array.from({ length: 2000 }, () => `#1${' \t'.repeat(995)}x`);
    const build = (t: string[]): string => JSON.stringify([
      ...markerLines,
      ...t.map((s, k) => line(s, [5100, (k % 500) * 11, 5900, (k % 500) * 11 + 10])),
    ]);
    // Hostile lines first (their 200 entries all read '#1 x'), and the legend first (entries #1..#200).
    const hostileFirst = build([...hostileLines, ...mixed]);
    const mixedFirst = build([...mixed, ...hostileLines]);
    // Linear baseline of equal total size: the same lines as plain labels.
    const baseline = build([...hostileLines, ...mixed].map((s) => 'p'.repeat(s.length)));
    const time = (json: string): number => {
      const runs: number[] = [];
      for (let r = 0; r < 3; r++) {
        const t0 = performance.now();
        deriveMapMeta(json, 3, bbox);
        runs.push(performance.now() - t0);
      }
      return runs.sort((a, b) => a - b)[1];
    };
    for (const json of [hostileFirst, mixedFirst, baseline]) deriveMapMeta(json, 3, bbox); // warm-up
    const baselineMs = time(baseline);
    for (const json of [hostileFirst, mixedFirst]) {
      const ms = time(json);
      expect(ms).toBeLessThan(1000);
      // A quadratic regression fails the ratio; the 5 ms floor keeps a very fast baseline from flaking it.
      expect(ms).toBeLessThan(10 * Math.max(baselineMs, 5));
    }
    // Hostile first: each hostile raw line (1993 chars > RAW_LINE_FACTOR x 120) is rejected before it is cleaned, so it
    // never takes an entry slot; the legend then links exactly as when it comes first (security run-1 hardening).
    expect(named(deriveMapMeta(hostileFirst, 3, bbox).markers).map((m) => m.label))
      .toEqual(named(deriveMapMeta(mixedFirst, 3, bbox).markers).map((m) => m.label));
    // Legend first: entries #1..#200 (2 x MAP_MAX_LEGEND) all link, and only the first 100 markers are enriched.
    const meta = deriveMapMeta(mixedFirst, 3, bbox);
    expect(meta.markers).toHaveLength(300);
    expect(named(meta.markers).map((m) => m.label)).toEqual(Array.from({ length: 100 }, (_, i) => String(i + 1)));
  });
});
