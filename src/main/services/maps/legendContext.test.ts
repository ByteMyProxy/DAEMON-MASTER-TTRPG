// #339 Phase 3: expected values from .omc/02_plans/resolved/issue-339.md (A11, Phase 3 Success Criteria), computed by
// hand. Synthetic [EXAMPLE] data only, no RTG text.
import { formatMapLegend } from './legendContext.js';
import type { MapMarker } from '../../../shared/types/maps.js';

const m = (label: string, extra: Partial<MapMarker> = {}): MapMarker => ({ label, x: 0.5, y: 0.5, ...extra });

describe('formatMapLegend (#339)', () => {
  it("formats an entry as '#<n> <name> (book p.<ref>; <area>; near <label>)'", () => {
    const marker = m('12', { name: '[EXAMPLE] Noodle Bar', ref_page: 42, area: 'top left', near: '[EXAMPLE] HARBOR' });
    expect(formatMapLegend([marker], 'zzz')).toBe('#12 [EXAMPLE] Noodle Bar (book p.42; top left; near [EXAMPLE] HARBOR)');
  });

  it('omits parts that are not stored', () => {
    expect(formatMapLegend([m('3', { name: '[EXAMPLE] Bar' })], 'zzz')).toBe('#3 [EXAMPLE] Bar');
    expect(formatMapLegend([m('3', { name: '[EXAMPLE] Bar', near: '[EXAMPLE] PIER' })], 'zzz')).toBe('#3 [EXAMPLE] Bar (near [EXAMPLE] PIER)');
    expect(formatMapLegend([m('3', { name: '[EXAMPLE] Bar', ref_page: 7, area: 'centre' })], 'zzz')).toBe('#3 [EXAMPLE] Bar (book p.7; centre)');
  });

  it('puts entries named in the query first, then marker order', () => {
    const markers = Array.from({ length: 70 }, (_, i) => m(String(i + 1), { name: `[EXAMPLE] Site ${i + 1} East` }));
    const lines = formatMapLegend(markers, 'Where is the [example]  SITE 40 east?')!.split('\n');
    expect(lines[0]).toBe('#40 [EXAMPLE] Site 40 East');
    expect(lines[1]).toBe('#1 [EXAMPLE] Site 1 East');
    // A name shorter than 3 code points never matches by name.
    const short = formatMapLegend([m('1', { name: 'Zz' }), m('2', { name: 'ab' })], 'ab')!.split('\n');
    expect(short).toEqual(['#1 Zz', '#2 ab']);
  });

  it("matches '#4' in the query without matching '#40'", () => {
    const markers = [m('40', { name: '[EXAMPLE] Forty' }), m('4', { name: '[EXAMPLE] Four' })];
    expect(formatMapLegend(markers, 'where is #4?')!.split('\n')).toEqual(['#4 [EXAMPLE] Four', '#40 [EXAMPLE] Forty']);
    expect(formatMapLegend(markers, 'where is #40')!.split('\n')).toEqual(['#40 [EXAMPLE] Forty', '#4 [EXAMPLE] Four']);
    // '#4b' does not match '#4' either; '#4B' in the query matches marker '4b' (folded).
    expect(formatMapLegend(markers, 'see #4b')!.split('\n')[0]).toBe('#40 [EXAMPLE] Forty');
    expect(formatMapLegend([m('1', { name: '[EXAMPLE] One' }), m('4b', { name: '[EXAMPLE] Shop' })], 'see #4B.')!.split('\n')[0])
      .toBe('#4b [EXAMPLE] Shop');
  });

  it('caps a 70-entry legend at 12 entries and 700 chars', () => {
    const short = Array.from({ length: 70 }, (_, i) => m(String(i + 1), { name: `[EXAMPLE] Site ${i + 1}` }));
    const s = formatMapLegend(short, 'zzz')!;
    expect(s.split('\n')).toHaveLength(12);
    expect(s.split('\n')[11]).toBe('#12 [EXAMPLE] Site 12');
    // Long entries: '#nn ' (4) + 60-char name + ' (book p.9999; bottom right; near ' (34) + 40 + ')' = 139 chars, so
    // whole entries stop at 5 (5 x 139 + 4 newlines = 699; a 6th would make 839).
    const long = Array.from({ length: 70 }, (_, i) => m(String(i + 10), {
      name: 'n'.repeat(60), ref_page: 9999, area: 'bottom right', near: 'r'.repeat(40),
    }));
    const body = formatMapLegend(long, 'zzz')!;
    expect(body.length).toBeLessThanOrEqual(700);
    expect(body.split('\n')).toHaveLength(5);
    for (const l of body.split('\n')) expect(l).toBe(`#${l.slice(1, 3)} ${'n'.repeat(60)} (book p.9999; bottom right; near ${'r'.repeat(40)})`);
  });

  it('returns null when no marker has a name', () => {
    expect(formatMapLegend([m('1'), m('2')], 'zzz')).toBeNull();
    expect(formatMapLegend([], 'zzz')).toBeNull();
    // A stored label of another shape never reaches the output, whatever it holds.
    expect(formatMapLegend([m('(a+)+$', { name: 'ok' })], '(a+)+$ ok')).toBeNull();
  });
});
