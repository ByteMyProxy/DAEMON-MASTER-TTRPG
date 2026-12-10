// #468 Phase 2: situational-modifiers table parse and evidence gate. Invented [EXAMPLE] tables only (never the book's).
// Expected values come from the approved plan (.omc/02_plans/resolved/issue-468.md), never from running the code.
import { chunkHasEvidence, deriveFields, hasEvidence, parseSignedInt, parseSituationalModifierTable } from './extractorRules.js';
import { normalizeDoclingMarkdown } from './GameDataExtractor.js';

const TABLE = [
  '| Condition | ModValue |',
  '|---|---|',
  '| [EXAMPLE] Fog | −2 |',
  '| [EXAMPLE] Rain | -1 |',
];
const MD = ['## ▶ [EXAMPLE] negative MODIFIER Examples', ...TABLE, '## [EXAMPLE] Next Section', 'Prose.'].join('\n');

describe('situational modifiers table parse (#468)', () => {
  it('parses a two-column condition/modifier table under its heading into rows', () => {
    expect(parseSituationalModifierTable(MD)).toEqual({
      rows: [{ name: '[EXAMPLE] Fog', value: -2 }, { name: '[EXAMPLE] Rain', value: -1 }],
      complete: true,
      bodyRows: 2,
    });
  });

  it('survives normalizeDoclingMarkdown (the extractor parses the normalized text)', () => {
    const { markdown } = normalizeDoclingMarkdown(MD);
    const parsed = parseSituationalModifierTable(markdown);
    expect(parsed.rows).toEqual([{ name: '[EXAMPLE] Fog', value: -2 }, { name: '[EXAMPLE] Rain', value: -1 }]);
    expect(parsed.complete).toBe(true);
  });

  it('a singular "Modifier Example" heading parses; two evidence headings give rows from both', () => {
    const singular = ['## [EXAMPLE] Modifier Example', ...TABLE].join('\n');
    expect(parseSituationalModifierTable(singular).rows).toHaveLength(2);

    const two = [
      '## [EXAMPLE] Negative Modifier Examples', ...TABLE,
      '## [EXAMPLE] Other', 'Prose.',
      '### [EXAMPLE] More Modifier Examples', '| Situation | Modifier |', '|---|---|', '| [EXAMPLE] Smoke | –4 |', '| [EXAMPLE] Fog | -3 |',
    ].join('\n');
    const parsed = parseSituationalModifierTable(two);
    // a repeated name keeps the first row
    expect(parsed.rows).toEqual([
      { name: '[EXAMPLE] Fog', value: -2 }, { name: '[EXAMPLE] Rain', value: -1 }, { name: '[EXAMPLE] Smoke', value: -4 },
    ]);
    expect(parsed.complete).toBe(true);
  });

  it('is gated on the heading: no heading -> no rows and no evidence', () => {
    const other = ['## [EXAMPLE] Weapon Table', ...TABLE].join('\n');
    expect(parseSituationalModifierTable(other)).toEqual({ rows: [], complete: false, bodyRows: 0 });
    expect(hasEvidence('situational-modifiers', other)).toBe(false);
    expect(hasEvidence('situational-modifiers', MD)).toBe(true);
    expect(chunkHasEvidence('situational-modifiers', MD)).toBe(true);
    // only the first table under the heading; a table after the next heading is not read
    const later = ['## [EXAMPLE] Modifier Examples', 'Prose.', '## [EXAMPLE] Next', ...TABLE].join('\n');
    expect(parseSituationalModifierTable(later).rows).toEqual([]);
    // a page marker does not end the section
    const paged = ['## [EXAMPLE] Modifier Examples', '## Page 12', ...TABLE].join('\n');
    expect(parseSituationalModifierTable(paged).rows).toHaveLength(2);
  });

  it('refuses values outside -10..10 and non-integer values; the table is then incomplete', () => {
    const bad = (cell: string) => ['## [EXAMPLE] Modifier Examples', '| Condition | Modifier |', '|---|---|',
      '| [EXAMPLE] Fog | -2 |', `| [EXAMPLE] Odd | ${cell} |`].join('\n');
    for (const cell of ['abc', '-11', '12', '-1.5', '2 3', '']) {
      const parsed = parseSituationalModifierTable(bad(cell));
      expect(parsed.rows).toEqual([{ name: '[EXAMPLE] Fog', value: -2 }]);
      expect(parsed.complete).toBe(false);
      expect(parsed.bodyRows).toBe(2);
    }
    // a header that is not condition/modifier, or not 2 cells, is not parsed
    const header3 = ['## [EXAMPLE] Modifier Examples', '| A | Modifier | C |', '|---|---|---|', '| x | -2 | y |'].join('\n');
    expect(parseSituationalModifierTable(header3).rows).toEqual([]);
    const noMod = ['## [EXAMPLE] Modifier Examples', '| A | B |', '|---|---|', '| x | -2 |'].join('\n');
    expect(parseSituationalModifierTable(noMod).rows).toEqual([]);
  });

  it('parseSignedInt and deriveFields coerce the minus forms', () => {
    expect(parseSignedInt('-2')).toBe(-2);
    expect(parseSignedInt('−2')).toBe(-2);
    expect(parseSignedInt('–2')).toBe(-2);
    expect(parseSignedInt('+3')).toBe(3);
    expect(parseSignedInt('4')).toBe(4);
    expect(parseSignedInt('-')).toBeUndefined();
    expect(parseSignedInt('100')).toBeUndefined();
    const { items } = deriveFields('situational-modifiers', [{ name: 'a', value: '−3' }, { name: 'b', value: 'x' }]);
    expect(items).toEqual([{ name: 'a', value: -3 }, { name: 'b', value: 'x' }]);
  });

  it('long lines are skipped (bounded work)', () => {
    const huge = ['## [EXAMPLE] Modifier Examples', '| Condition | Modifier |', '|---|---|', `| ${'x'.repeat(3000)} | -2 |`].join('\n');
    const parsed = parseSituationalModifierTable(huge);
    expect(parsed.rows).toEqual([]);
    expect(parsed.complete).toBe(false);
  });
});
