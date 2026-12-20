// #397 Phase 1: gap segments in prompt lines (plan .omc/02_plans/resolved/issue-397.md Phase 1, S3, A1, A7). Expected
// values are the plan's hand-worked S1 fixture values, not read from the code. Invented [EXAMPLE] text only.
import { describe, expect, it } from 'vitest';
import type { EncodedChar, EncodedLine } from '../types.js';
import { lineSegments } from './segments.js';
import { askLineCount, formatPromptLine, promptLines } from './prompt.js';

const ch = (c: string, x0: number, x1: number, size = 100): EncodedChar => [c, x0, x1, 0, size, 0];

/** S1 (tenths, every size 100): glyphs Z 100-160, e 160-220, d 220-280, 1 600-650, 2 650-700, 3 740-790, 4 790-840. */
function s1(o: { chars?: EncodedChar[] | null; text?: string; dir?: number; x0?: number; x1?: number } = {}): EncodedLine {
  const chars = o.chars === undefined
    ? [ch('Z', 100, 160), ch('e', 160, 220), ch('d', 220, 280), ch('1', 600, 650), ch('2', 650, 700), ch('3', 740, 790), ch('4', 790, 840)]
    : o.chars;
  return [0, o.dir ?? 0, 0, o.x0 ?? 100, 200, o.x1 ?? 840, 300, o.text ?? 'Zed 12 34', chars];
}

describe('#397 Phase 1: lineSegments', () => {
  it('splits S1 at the wide gap and keeps the narrow one', () => {
    expect(lineSegments(s1())).toEqual([{ text: 'Zed', x0: 100, x1: 280 }, { text: '12 34', x0: 600, x1: 840 }]);
  });

  it('split edge: a gap of 80 tenths (800 is not > 800) is null, 81 splits', () => {
    const at = (start: number): EncodedLine => s1({
      chars: [ch('Z', 100, 160), ch('e', 160, 220), ch('d', 220, 280),
        ch('1', start, start + 50), ch('2', start + 50, start + 100), ch('3', start + 140, start + 190), ch('4', start + 190, start + 240)],
      x1: start + 240,
    });
    expect(lineSegments(at(360))).toBeNull();
    expect(lineSegments(at(361))).toEqual([{ text: 'Zed', x0: 100, x1: 280 }, { text: '12 34', x0: 361, x1: 601 }]);
  });

  it('fails closed', () => {
    expect(lineSegments(s1({ chars: null }))).toBeNull();
    expect(lineSegments(s1({ dir: 1 }))).toBeNull();
    // a glyph that is not in the text
    expect(lineSegments(s1({ text: 'Zed 12 3Q' }))).toBeNull();
    // the text was cut: glyph '4' has no text left
    expect(lineSegments(s1({ text: 'Zed 12 3' }))).toBeNull();
    // a glyph with x1 < x0, a glyph outside the line box
    const bad = s1().slice() as EncodedLine;
    expect(lineSegments(s1({ chars: [ch('Z', 160, 100), ...(bad[8] as EncodedChar[]).slice(1)] }))).toBeNull();
    expect(lineSegments(s1({ x0: 110 }))).toBeNull();
    // 17 segments (over LLM_ASSIST_SEGMENTS_MAX); 16 is still split
    const spaced = (n: number): EncodedLine => {
      const letters = 'abcdefghijklmnopq'.slice(0, n).split('');
      return [0, 0, 0, 0, 0, n * 200, 100, letters.join(' '), letters.map((c, i) => ch(c, i * 200, i * 200 + 50))];
    };
    expect(lineSegments(spaced(17))).toBeNull();
    expect(lineSegments(spaced(16))).toHaveLength(16);
    // a segment of only a private-use glyph (A1)
    expect(lineSegments(s1({ text: 'Zed \uE000', chars: [ch('Z', 100, 160), ch('e', 160, 220), ch('d', 220, 280), ch('\uE000', 600, 650)], x1: 650 })))
      .toBeNull();
    // no split point at all
    expect(lineSegments(s1({ text: 'Zed', chars: [ch('Z', 100, 160), ch('e', 160, 220), ch('d', 220, 280)], x1: 280 }))).toBeNull();
  });
});

describe('#397 Phase 1: prompt view and askability (S3)', () => {
  it('emits one prompt line per segment; the printed format is unchanged', () => {
    const lines = promptLines([s1()], [0, 0, 2000, 1000]);
    expect(lines.map(formatPromptLine)).toEqual(['10 20 18 | Zed', '60 20 24 | 12 34']);
    expect(lines.map((l) => [l.index, l.seg, l.h, l.rotated])).toEqual([[0, 0, 10, false], [0, 1, 10, false]]);
    // unsplit (chars null): today's single line
    expect(promptLines([s1({ chars: null })], [0, 0, 2000, 1000]).map(formatPromptLine)).toEqual(['10 20 74 | Zed 12 34']);
  });

  it('counts distinct encoded lines, never segments', () => {
    expect(askLineCount(promptLines([s1()], [0, 0, 2000, 1000]))).toBe(1);
    const second: EncodedLine = [1, 0, 0, 100, 400, 300, 500, 'Foo', null];
    expect(askLineCount(promptLines([s1(), second], [0, 0, 2000, 1000]))).toBe(2);
  });
});
