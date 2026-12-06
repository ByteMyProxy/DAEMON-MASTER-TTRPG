// #422: expected values from .omc/03_milestones/2026-12-06_issue-422-ralplan-review.md (TIER 1 items 1-2) and the
// research rule (.omc/research-273/dm273-agents/classifier/boilerplate.mjs), counted by hand. Synthetic [EXAMPLE] text.
import {
  TEMPLATE_MIN_LINES, TEMPLATE_MIN_SIGNATURE_CHARS, findTemplates, templateKey, templateSignature, textWords, uniqueLineCount,
} from './boilerplate.js';
import type { TextLine } from './types.js';

let seq = 0;
function L(text: string, y = 100): TextLine {
  return { seq: seq++, dir: 0, hidden: 0, bbox: [500, y, 900, y + 100], text, chars: null };
}
const lines = (...texts: string[]): TextLine[] => texts.map((t, i) => L(t, 100 + 120 * i));
const HEX64 = /^[0-9a-f]{64}$/;

describe('templateKey (#422 research candidate rule)', () => {
  it('constants: at least 3 lines and a signature of at least 20 characters', () => {
    expect(TEMPLATE_MIN_LINES).toBe(3);
    expect(TEMPLATE_MIN_SIGNATURE_CHARS).toBe(20);
  });

  it('refuses fewer than 3 lines, whatever the signature length', () => {
    expect(templateKey(lines('[EXAMPLE] Northern Harbor District', '[EXAMPLE] Southern Market Quarter'))).toBeNull();
  });

  it('signature counts separators: 3 lines of 6+6+5 folded chars = 19 -> null; 6+6+6 = 20 -> a 64-hex key', () => {
    // 'abcdef|ghijkl|mnopq' = 6 + 1 + 6 + 1 + 5 = 19; 'abcdef|ghijkl|mnopqr' = 20.
    expect(templateSignature(['Abc-Def', 'GHI jkl', 'mno.pq']).length).toBe(19);
    expect(templateKey(lines('Abc-Def', 'GHI jkl', 'mno.pq'))).toBeNull();
    expect(templateSignature(['Abc-Def', 'GHI jkl', 'mno.pqr']).length).toBe(20);
    expect(templateKey(lines('Abc-Def', 'GHI jkl', 'mno.pqr'))).toMatch(HEX64);
  });

  it('has no unique-line cap: 13 and 40 unique lines give a key', () => {
    const many = (n: number) => lines(...Array.from({ length: n }, (_, i) => `[EXAMPLE] Nav entry ${i + 1}`));
    expect(templateKey(many(13))).toMatch(HEX64);
    expect(templateKey(many(40))).toMatch(HEX64);
  });

  it('line order and repeated lines do not change the key; a different line set does', () => {
    const a = templateKey(lines('[EXAMPLE] Home', '[EXAMPLE] Gear', '[EXAMPLE] Rules'));
    const b = templateKey(lines('[EXAMPLE] Rules', '[EXAMPLE] Home', '[EXAMPLE] Gear', '[EXAMPLE] Home'));
    expect(a).toMatch(HEX64);
    expect(b).toBe(a);
    expect(templateKey(lines('[EXAMPLE] Home', '[EXAMPLE] Gear', '[EXAMPLE] Index'))).not.toBe(a);
  });

  it('empty or whitespace-only texts give no key', () => {
    expect(templateKey(lines('', '   ', '\t'))).toBeNull();
  });

  it('templateSignature folds case and punctuation, drops empty and repeated folds, and sorts', () => {
    expect(templateSignature(['Gear!', 'home', 'HOME', '***', 'Rules (page 9)'])).toBe('gear|home|rulespage9');
  });

  it('uniqueLineCount counts non-empty normalised texts once', () => {
    expect(uniqueLineCount(lines('[EXAMPLE] A', '[EXAMPLE]  A', '', '[EXAMPLE] B'))).toBe(2);
  });
});

describe('findTemplates (#422)', () => {
  const strip = () => lines('[EXAMPLE] Home', '[EXAMPLE] Gear', '[EXAMPLE] Rules', '[EXAMPLE] Index', '[EXAMPLE] Maps');
  const no = () => false;

  it('a strip on 4 pages is one group of 4; on 3 pages it is none', () => {
    expect(findTemplates([1, 2, 3, 4].map((page) => ({ page, lines: strip() })), no)).toEqual([[0, 1, 2, 3]]);
    expect(findTemplates([1, 2, 3].map((page) => ({ page, lines: strip() })), no)).toEqual([]);
  });

  it('a 20-line strip on 4 pages is a group (no cap)', () => {
    const big = () => lines(...Array.from({ length: 20 }, (_, i) => `[EXAMPLE] Section ${i + 1}`));
    expect(findTemplates([1, 2, 3, 4].map((page) => ({ page, lines: big() })), no)).toEqual([[0, 1, 2, 3]]);
  });

  it('a 2-line label on 6 pages never forms a group', () => {
    const label = () => lines('[EXAMPLE] Chapter Banner Title', '[EXAMPLE] Running Head Text');
    expect(findTemplates([1, 2, 3, 4, 5, 6].map((page) => ({ page, lines: label() })), no)).toEqual([]);
  });

  it('a member whose grid gate is high is dropped from its group', () => {
    expect(findTemplates([1, 2, 3, 4].map((page) => ({ page, lines: strip() })), (i) => i === 2)).toEqual([[0, 1, 3]]);
  });
});

describe('textWords (#422 number tokens)', () => {
  it('keeps letter words of 3+ characters and any token with a digit', () => {
    expect([...textWords('Range 50m, cost 1000eb')].sort()).toEqual(['1000eb', '50m', 'cost', 'range']);
    expect([...textWords('a 7 of')]).toEqual(['7']);
  });

  it('a letter token next to digits is one token (hp30, not hp)', () => {
    expect([...textWords('hp30 armor')].sort()).toEqual(['armor', 'hp30']);
  });
});
