// #438 item 8 (plan .omc/02_plans/resolved/issue-438.md Phase 5): regression guard, green before #438. Book text can
// never become a page marker a page reader trusts: the readers (PAGE_MARKER_RE) need `#` at column 0 and an exact
// whole-line match after a `\n` split, and neutraliseDoclingMd rewrites every forged heading's `#`. Variants and
// expected outcomes are the plan's table. GameDataExtractor's looser readers are #452.
import { describe, it, expect } from 'vitest';
import { neutraliseDoclingMd, PAGE_MARKER_RE } from './types.js';

const NONCE = 'a1b2c3d4e5f60718';

const REWRITTEN = ['## Page 3', '## Page 3\r', '## Page\r 3', '## page 3', '###### Page 3', '#\tPage 3'];
const LEFT_AS_IS = [' ## Page 3', '\t## Page 3', '####### Page 3', '## Page 3 extra', 'x\u2028## Page 3', 'x\u2029## Page 3', '## Page 3\u2028x'];

function outputLines(variant: string): string[] {
  return neutraliseDoclingMd(`before\n${variant}\nafter`, NONCE).split('\n').map((l) => l.replace(/\r$/, ''));
}

function trustedMarker(line: string): boolean {
  return line.charCodeAt(0) === 0x23 && PAGE_MARKER_RE.test(line);
}

describe('page-marker contract (#438 item 8, regression guard)', () => {
  it.each(REWRITTEN)('rewrites a forged heading %j: the line starts with a fullwidth number sign', (variant) => {
    const lines = outputLines(variant);
    expect(lines[1].startsWith('＃')).toBe(true);
    expect(lines.some(trustedMarker)).toBe(false);
  });

  it.each(LEFT_AS_IS)('leaves %j as is, and no output line is a trusted page marker', (variant) => {
    const lines = outputLines(variant);
    expect(lines[1]).toBe(variant.replace(/\r$/, ''));
    expect(lines.some(trustedMarker)).toBe(false);
  });
});
