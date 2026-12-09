// Tests for #457 (plan .omc/02_plans/issue-457.md Phase 1, milestone 2026-12-09 amendment 2): a recovered block's repeated
// prefix is capped at 250 chars (owner decision 2026-12-09, was 300 in the plan). Expected values come from the plan, not from the code. Fixtures are synthetic: no RTG text.
import { describe, it, expect } from 'vitest';
import { DocumentChunker, RECOVERED_BLOCK_MAX_CHARS } from './chunking.js';

const NONCE = '0123456789abcdef';
const RID = 'ab'.repeat(32);
const LABEL = '[Recovered table, PDF p.3, high confidence]'; // 43 chars
const ROWS = Array.from({ length: 30 }, (_, i) => ('| r' + String(i).padStart(2, '0') + ' ').padEnd(98, 'x') + ' |'); // 100 each
const ISSUE_HEADER = '| ' + 'H'.repeat(1296) + ' |'; // 1300 chars

function block(lines: string[]): string {
  return [`<!-- dm:block ${NONCE} ${RID} -->`, ...lines, `<!-- /dm:block ${NONCE} -->`].join('\n');
}

const chunker = new DocumentChunker();
function parts(inner: string[]): string[] {
  return chunker.chunkSections([{ index: 1, text: '## Page 3\n' + block(inner) }], { blockNonce: NONCE })
    .filter(c => c.region_ids).map(c => c.content);
}
const lens = (ps: string[]): number[] => ps.map(p => p.length);
const total = (ps: string[]): number => ps.reduce((n, p) => n + p.length, 0);
const label = (n: number): string => '[L' + 'a'.repeat(n - 3) + ']';
const headerFor = (p: number): string => '| ' + 'H'.repeat(p - 54) + ' |'; // LABEL + \n + header + \n + '|---|' = p chars

function noLeadingNewlineOrBlank(ps: string[]): void {
  for (const p of ps) {
    expect(p.startsWith('\n')).toBe(false);
    expect(p.trim()).not.toBe('');
  }
}

describe('splitBlock prefix cap (#457)', () => {
  it('issue fixture (1300-char header): 4 parts [1200, 1103, 1154, 1053], label on every part, header once', () => {
    const inner = [LABEL, ISSUE_HEADER, '|---|', ...ROWS];
    expect(inner.join('\n').length).toBe(4380);
    const ps = parts(inner);
    expect(lens(ps)).toEqual([1200, 1103, 1154, 1053]);
    expect(total(ps)).toBeLessThanOrEqual(2 * 4380);
    expect(ps.length).toBeLessThanOrEqual(Math.ceil(4380 / 599) + 1);
    for (const p of ps) expect(p.startsWith(LABEL + '\n')).toBe(true);
    expect(ps[0]).toBe(`${LABEL}\n${ISSUE_HEADER.slice(0, 1156)}`);
    expect(ps[1]).toBe(`${LABEL}\n${ISSUE_HEADER.slice(1156)}\n|---|\n${ROWS.slice(0, 9).join('\n')}`);
    expect(ps[2]).toBe(`${LABEL}\n${ROWS.slice(9, 20).join('\n')}`);
    expect(ps[3]).toBe(`${LABEL}\n${ROWS.slice(20).join('\n')}`);
  });

  it('regression guard (same on master): a prefix of exactly 250 chars repeats label + header + separator on every part', () => {
    const header = headerFor(250);
    expect([LABEL, header, '|---|'].join('\n').length).toBe(250);
    const ps = parts([LABEL, header, '|---|', ...ROWS]);
    expect(lens(ps)).toEqual([1159, 1159, 1159, 553]);
    expect(total(ps)).toBe(4030);
    for (const p of ps) expect(p.split('\n').slice(0, 3)).toEqual([LABEL, header, '|---|']);
  });

  it('a prefix of 251 chars repeats the label only: 3 parts [1160, 1154, 1053], header line in exactly one part', () => {
    const header = headerFor(251);
    expect([LABEL, header, '|---|'].join('\n').length).toBe(251);
    const ps = parts([LABEL, header, '|---|', ...ROWS]);
    expect(lens(ps)).toEqual([1160, 1154, 1053]);
    expect(total(ps)).toBe(3367);
    expect(ps.filter(p => p.split('\n').includes(header))).toHaveLength(1);
    for (const p of ps) expect(p.startsWith(LABEL + '\n')).toBe(true);
  });

  it.each([
    [251, 4588, [251, 1200, 1116, 1110, 908], 4585],
    [703, 5040, [703, 1200, 1116, 1110, 908], 5037],
  ])('a label of %i chars (over the cap) is not repeated: inner %i -> parts %j (%i chars)', (n, innerLen, expected, sum) => {
    const l = label(n);
    const inner = [l, ISSUE_HEADER, '|---|', ...ROWS];
    expect(inner.join('\n').length).toBe(innerLen);
    const ps = parts(inner);
    expect(lens(ps)).toEqual(expected);
    expect(total(ps)).toBe(sum);
    expect(ps.filter(p => p.includes(l))).toHaveLength(1);
    for (const p of ps) expect(p.length).toBeLessThanOrEqual(RECOVERED_BLOCK_MAX_CHARS);
    noLeadingNewlineOrBlank(ps);
  });

  it('never emits a blank part: [label703, x*1200, "", y*1200] -> 3 parts [703, 1200, 1200]', () => {
    const inner = [label(703), 'x'.repeat(1200), '', 'y'.repeat(1200)];
    expect(inner.join('\n').length).toBe(3106);
    const ps = parts(inner);
    expect(lens(ps)).toEqual([703, 1200, 1200]);
    expect(ps.map(p => p.slice(0, 3))).toEqual(['[La', 'xxx', 'yyy']);
    noLeadingNewlineOrBlank(ps);
  });

  it('no part starts with \\n after a blank row with no prefix (label 703 or blank label, then x*1200, "", short tail)', () => {
    const a = parts([label(703), 'x'.repeat(1200), '', 'short']);
    noLeadingNewlineOrBlank(a);
    expect(a[a.length - 1]).toBe('short');
    const b = parts(['', 'x'.repeat(1200), '', 'short tail']);
    noLeadingNewlineOrBlank(b);
    expect(b).toEqual(['x'.repeat(1200), 'short tail']);
  });

  it('a block over 1200 chars with a blank label and only whitespace rows yields no chunk (never an empty one)', () => {
    const inner = ['', ...Array.from({ length: 700 }, () => ' ')]; // 700 one-space rows: whitespace collapse cannot shrink them
    expect(inner.join('\n').length).toBeGreaterThan(RECOVERED_BLOCK_MAX_CHARS);
    expect(parts(inner)).toEqual([]);
  });

  it('a blank label is not a prefix and no part starts with \\n', () => {
    const small = ['', '| A | B |', '|---|', ...ROWS];
    expect(small.join('\n').length).toBe(3046);
    const ps = parts(small);
    expect(lens(ps)).toEqual([1126, 1110, 807]);
    noLeadingNewlineOrBlank(ps);
    const wide = ['', ISSUE_HEADER, '|---|', ...ROWS];
    expect(wide.join('\n').length).toBe(4337);
    const pw = parts(wide);
    expect(lens(pw)).toEqual([1200, 1116, 1110, 908]);
    noLeadingNewlineOrBlank(pw);
  });

  it('sweep: prefix 200..1300 x row width x row count keeps every part <= 1200, part count and output linear', () => {
    const widths = [10, 57, 100, 301, 450, 451, 599, 899, 900, 1199, 2500];
    const failures: string[] = [];
    let cases = 0;
    for (let P = 200; P <= 1300; P += 25) {
      const header = headerFor(P);
      for (const W of widths) {
        for (const R of [3, 30]) {
          cases++;
          const rows = Array.from({ length: R }, (_, i) => ('| ' + i + ' ').padEnd(W - 2, 'y') + ' |');
          const inner = [LABEL, header, '|---|', ...rows];
          const len = inner.join('\n').length;
          const ps = parts(inner);
          const ok = ps.every(p => p.length <= RECOVERED_BLOCK_MAX_CHARS && !p.startsWith('\n') && p.trim() !== '')
            && ps.length <= 2 * Math.ceil(len / 599) + 1
            && total(ps) <= (1449 / 949) * len + 1450;
          if (!ok) failures.push(`P=${P} W=${W} R=${R}: ${ps.length} parts, ${total(ps)} chars, longest ${Math.max(...lens(ps))}`);
        }
      }
    }
    expect(cases).toBe(990);
    expect(failures.length, `first failing case ${failures[0]}`).toBe(0);
  });
});
