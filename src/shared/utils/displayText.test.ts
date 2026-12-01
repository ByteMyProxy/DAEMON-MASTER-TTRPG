// #255 Phase 4 (S2, F6, I-2, A1): the one invisible-character strip and the shared filename projection.
// Invisible characters are written as escapes; expected values come from the plan/milestone.
import { describe, it, expect } from 'vitest';
import { stripInvisible, capCodePoints, projectFilenameText } from './displayText';

describe('stripInvisible (#255)', () => {
  it('drops a bidi override', () => {
    expect(stripInvisible('Evil\u202Egnp')).toBe('Evilgnp');
  });

  it.each([
    ['ALM (Cf)', 'a\u061Cb'],
    ['word joiner (Cf)', 'a\u2060b'],
    ['tag character (Cf)', 'a\u{E0041}b'],
    ['line separator (Zl)', 'a\u2028b'],
    ['private use (Co)', 'a\uE000b'],
    ['unassigned (Cn)', 'a\u0378b'],
    ['Hangul filler U+3164', 'a\u3164b'],
    ['halfwidth Hangul filler U+FFA0', 'a\uFFA0b'],
    ['Hangul choseong filler U+115F', 'a\u115Fb'],
    ['combining grapheme joiner (default ignorable, I-2)', 'a\u034Fb'],
    ['variation selector (default ignorable, I-2)', 'a\uFE0Fb'],
  ])('%s -> "ab"', (_label, input) => {
    expect(stripInvisible(input)).toBe('ab');
  });
});

describe('capCodePoints (#255)', () => {
  it('counts code points, never splitting a surrogate pair', () => {
    expect(capCodePoints('\u{1F600}\u{1F600}x', 1)).toBe('\u{1F600}');
  });
});

describe('projectFilenameText (#255 A1)', () => {
  it('caps at 120 code points and is idempotent', () => {
    const once = projectFilenameText('a'.repeat(500));
    expect(Array.from(once).length).toBe(120);
    expect(projectFilenameText(once)).toBe(once);
  });

  it('a cap that ends on a space is trimmed, so re-projection is stable', () => {
    const name = 'a'.repeat(119) + ' b.md';
    const once = projectFilenameText(name);
    expect(once).toBe('a'.repeat(119));
    expect(projectFilenameText(once)).toBe(once);
  });
});
