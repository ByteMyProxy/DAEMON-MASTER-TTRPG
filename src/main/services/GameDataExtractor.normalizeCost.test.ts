// Epic #675 audit (CWE-407, CWE-1333): normalizeDoclingMarkdown runs on the main thread over third-party text that has no
// line or table limit, so its work must stay linear. Every text is invented. Before the fix each case took over a second.
import { describe, it, expect } from 'vitest';
import { normalizeDoclingMarkdown } from './GameDataExtractor.js';

const BUDGET_MS = 600;
const N = 64_000;
const ROW = '| [EXAMPLE] Gun | 2d6 | 10 | 50eb |';
const REPEATED = '|x|x|x|x|';

describe('normalizeDoclingMarkdown cost', () => {
  it.each([
    ['repeated rows after one data row', `${ROW}\n${`${REPEATED}\n`.repeat(12_000)}`],
    ['repeated rows after one very wide data row', `|a|b${'|c'.repeat(16_000)}|\n${`${REPEATED}\n`.repeat(8_000)}`],
    ['repeated rows after prose, no data row', 'plain prose\n'.repeat(N / 2) + `${REPEATED}\n`.repeat(N / 2)],
    ['repeated rows after separator rows', '|-|-|-|-|-|-|\n'.repeat(8_000) + `${REPEATED}\n`.repeat(8_000)],
    ['a digit run', `cost ${'1'.repeat(2 * N)}`],
    ['a digit run in a cell', `|a|${'1'.repeat(N)}|`],
    ['a spaced-letter run that does not end a heading', `## Weapons ${'a '.repeat(N / 2)}X`],
    ['a whitespace run inside a data row', `|a${' '.repeat(2 * N)}b|c|\n${REPEATED}`],
    ['a run of capitals', `${'A'.repeat(2 * N)}!`],
    ['a drop-cap heading of capitals before a CR', `## V ${'A'.repeat(2 * N)}\r`],
    ['a drop-cap heading of capitals before U+2028', `## V ${'A'.repeat(2 * N)}\u2028x`],
    ['many prices before a whitespace run in a cell', `|a|${'1eb'.repeat(66)}${' '.repeat(4 * N)}x|`],
  ])('%s is linear', (_name, md) => {
    const started = performance.now();
    normalizeDoclingMarkdown(md);
    expect(performance.now() - started).toBeLessThan(BUDGET_MS);
  });
});

describe('normalizeDoclingMarkdown output is unchanged by the bounds', () => {
  const out = (...lines: string[]) => normalizeDoclingMarkdown(lines.join('\n')).markdown;

  it('repeated rows merge into the last data row, past separators and prose; without one they are dropped', () => {
    expect(out(REPEATED, ROW, '|---|---|---|---|', 'prose', REPEATED, REPEATED))
      .toBe(`${ROW.slice(0, -2)} | x | x |\n|---|---|---|---|\nprose`);
  });

  it('a short row that becomes a repeated row hands the next merge to the data row before it', () => {
    expect(out(ROW, '|y|y|y|', '|y|y|y|y|', REPEATED)).toBe(`${ROW.slice(0, -2)} | x |\n|y|y|y | y |`);
  });

  it('a data row takes 32 merges; the next ones are dropped', () => {
    expect(out(ROW, ...Array(40).fill(REPEATED))).toBe(`${ROW.slice(0, -2)}${' | x'.repeat(32)} |`);
  });

  it('price spacing, spaced heading noise and form labels are cleaned as before', () => {
    expect(out('Knife 1250eb(Costly)')).toBe('Knife 1250eb (Costly)');
    expect(out('## Weapons w e a p o n s', '## Tools t o o ')).toBe('## Weapons\n## Tools');
    expect(out('A kept line.', 'GeaR', 'WounDeD', 'ABC', 'A dropped line.', '## Next')).toBe('A kept line.\n## Next');
  });

  it('two prices in one cell give a warning, with the name cleaned like the other texts', () => {
    const { warnings } = normalizeDoclingMarkdown('|A\u0007 B|100eb (Premium) 50eb|');
    expect(warnings).toEqual([{
      type: 'merged_row', rawLine: '|A B|100eb (Premium) 50eb|', costCell: '100eb (Premium) 50eb', candidate_names: ['A B'],
    }]);
  });
});
