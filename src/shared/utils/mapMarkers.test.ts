// #339 Phase 2: expected values come from .omc/02_plans/resolved/issue-339.md (A3a, A10, Phase 2 Success Criteria),
// computed by hand. Synthetic [EXAMPLE] data only, no RTG text.
import { cleanAndCap, cleanMapText, parseMapMarkers } from './mapMarkers.js';

const ASTRAL = '\u{20000}';
const one = (fields: Record<string, unknown>): string => JSON.stringify([{ label: '7', x: 0.5, y: 0.5, ...fields }]);

describe('parseMapMarkers and cleanMapText (#339)', () => {
  it('clamps x and y to 0..1 and drops invalid optional fields', () => {
    expect(parseMapMarkers('[{"label":"7","x":1.4,"y":-2,"name":5,"ref_page":0,"near":"x","area":"north"}]'))
      .toEqual([{ label: '7', x: 1, y: 0, near: 'x' }]);
    // Valid fields are kept as stored.
    expect(parseMapMarkers(one({ name: '[EXAMPLE] Dock', ref_page: 9999, near: '[EXAMPLE] HARBOR', area: 'bottom right' })))
      .toEqual([{ label: '7', x: 0.5, y: 0.5, name: '[EXAMPLE] Dock', ref_page: 9999, near: '[EXAMPLE] HARBOR', area: 'bottom right' }]);
  });

  it('drops a marker with a non-finite coordinate or an empty or 17-code-point label', () => {
    expect(parseMapMarkers(JSON.stringify([
      { label: '1', x: null, y: 0.5 },
      { label: '2', x: '0.5', y: 0.5 },
      { label: '3', x: 0.5 },
      { label: '', x: 0.5, y: 0.5 },
      { label: 'a'.repeat(17), x: 0.5, y: 0.5 },
      { label: 4, x: 0.5, y: 0.5 },
      null, 'x', [1, 2],
    ]))).toEqual([]);
    // 1e999 parses to Infinity.
    expect(parseMapMarkers('[{"label":"1","x":1e999,"y":0.5}]')).toEqual([]);
  });

  it('counts the label in code points', () => {
    expect(parseMapMarkers(JSON.stringify([{ label: ASTRAL.repeat(16), x: 0, y: 0 }]))).toEqual([{ label: ASTRAL.repeat(16), x: 0, y: 0 }]);
    expect(parseMapMarkers(JSON.stringify([{ label: ASTRAL.repeat(17), x: 0, y: 0 }]))).toEqual([]);
  });

  it('returns [] for malformed JSON or a non-array', () => {
    expect(parseMapMarkers('{')).toEqual([]);
    expect(parseMapMarkers('{}')).toEqual([]);
    expect(parseMapMarkers('null')).toEqual([]);
  });

  it('drops a name over 60 code points, a near over 40 and a non-integer ref_page', () => {
    expect(parseMapMarkers(one({ name: 'a'.repeat(61), near: 'b'.repeat(41), ref_page: 1.5 })))
      .toEqual([{ label: '7', x: 0.5, y: 0.5 }]);
    expect(parseMapMarkers(one({ name: ASTRAL.repeat(60), near: ASTRAL.repeat(40), ref_page: 1 })))
      .toEqual([{ label: '7', x: 0.5, y: 0.5, name: ASTRAL.repeat(60), near: ASTRAL.repeat(40), ref_page: 1 }]);
    expect(parseMapMarkers(one({ name: ASTRAL.repeat(61), near: ASTRAL.repeat(41), ref_page: 10000 })))
      .toEqual([{ label: '7', x: 0.5, y: 0.5 }]);
    expect(parseMapMarkers(one({ name: '', near: '', ref_page: '12', area: 'north' }))).toEqual([{ label: '7', x: 0.5, y: 0.5 }]);
  });

  it('drops legend fields when the label is not a marker shape', () => {
    expect(parseMapMarkers(JSON.stringify([{ label: '(a+)+$', x: 0.5, y: 0.5, name: 'ok', ref_page: 3, near: 'x', area: 'top' }])))
      .toEqual([{ label: '(a+)+$', x: 0.5, y: 0.5 }]);
    // Marker shapes: up to 3 digits with an optional lowercase letter, or one capital letter.
    for (const label of ['1', '999', '4b', 'B']) expect(parseMapMarkers(JSON.stringify([{ label, x: 0, y: 0, name: 'ok' }]))[0].name).toBe('ok');
    for (const label of ['1000', '4B', 'ab', 'b']) expect(parseMapMarkers(JSON.stringify([{ label, x: 0, y: 0, name: 'ok' }]))[0]).not.toHaveProperty('name');
  });

  it('drops a name or near that cleanMapText would change', () => {
    for (const bad of ['Ga\u202Ete', 'Ga\u200Bte', 'Ga\u2028te', 'Gate\uD800', ' Gate', 'Gate ', 'Ga  te', 'Ga\tte']) {
      expect(parseMapMarkers(one({ name: bad, near: bad }))).toEqual([{ label: '7', x: 0.5, y: 0.5 }]);
    }
  });

  it('cleanMapText is idempotent', () => {
    const samples = ['  #1\t[EXAMPLE]\nDock  ', 'Ga\u202Ete\u200B \uD800', `${ASTRAL} x\u2028y`, '\uFF21\uFF22\uFF23\u3000\uFF44\uFF45\uFF46', 'a\u0000b\u00A0\u00A0c'];
    for (const s of samples) expect(cleanMapText(cleanMapText(s))).toBe(cleanMapText(s));
    expect(cleanMapText('  #1\t[EXAMPLE]\nDock  ')).toBe('#1 [EXAMPLE] Dock');
    expect(cleanMapText('Ga\u202Ete\u200B \uD800')).toBe('Gate');
    // NFKC folds full-width forms; the ideographic space and NBSP collapse to one space.
    expect(cleanMapText('\uFF21\uFF22\uFF23\u3000\uFF44\uFF45\uFF46')).toBe('ABC def');
    expect(cleanMapText('a\u0000b\u00A0\u00A0c')).toBe('ab c');
  });

  it('trims after the cap, so a value whose 60th code point is a space round-trips', () => {
    const name = cleanAndCap(`${'a'.repeat(59)} ${'b'.repeat(10)}`, 60);
    expect(name).toBe('a'.repeat(59));
    expect(parseMapMarkers(one({ name }))[0].name).toBe('a'.repeat(59));
  });
});
