// #438 item 1 (plan .omc/02_plans/resolved/issue-438.md Phase 2, owner decision 2026-12-08): confinement stays lexical
// and refuses a NUL in either part with each helper's existing fixed text. Symlink resolution is #453 (not tested here).
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'fs';
import path from 'path';
import { confinedPath } from './dirs.js';
import { confined as recoveryConfined } from './startupRecovery.js';
import { confined as selfTestConfined } from '../rag/SelfTest.js';
import { swapPaths } from './editionSwap.js';

const OUTSIDE = 'sourcebooks: path outside its directory';
let tmp: string;

beforeEach(() => { tmp = fs.mkdtempSync(path.join(process.env.DATA_DIR!, 'dirs-')); });
afterEach(() => { fs.rmSync(tmp, { recursive: true, force: true }); });

function thrown(fn: () => unknown): Error {
  try { fn(); } catch (e) { return e as Error; }
  throw new Error('expected a throw');
}

describe('confinedPath NUL rejection (#438 item 1)', () => {
  it('throws the fixed text for a NUL in the file name, without the tmp path', () => {
    const e = thrown(() => confinedPath(tmp, 'a\0b'));
    expect(e.message).toBe(OUTSIDE);
    expect(e.message).not.toContain(tmp);
  });

  it('throws the fixed text for a NUL in the directory, without the tmp path', () => {
    const e = thrown(() => confinedPath(`${tmp}\0`, 'a'));
    expect(e.message).toBe(OUTSIDE);
    expect(e.message).not.toContain(tmp);
  });

  it('regression guard: a plain name resolves inside the directory', () => {
    expect(confinedPath(tmp, 'a.json')).toBe(path.join(tmp, 'a.json'));
  });

  it('regression guard: ../ and an absolute outside path still throw the fixed text', () => {
    expect(thrown(() => confinedPath(tmp, '../x')).message).toBe(OUTSIDE);
    expect(thrown(() => confinedPath(tmp, path.resolve(tmp, '..', 'elsewhere'))).message).toBe(OUTSIDE);
  });
});

describe('confinement copies refuse a NUL (#438 item 1)', () => {
  it('startupRecovery.confined returns null for a NUL in the name or the directory', () => {
    expect(recoveryConfined(tmp, 'a\0b')).toBeNull();
    expect(recoveryConfined(`${tmp}\0`, 'a')).toBeNull();
    expect(recoveryConfined(tmp, 'a.md')).toBe(path.join(tmp, 'a.md'));
  });

  it('SelfTest.confined returns null for a NUL in the name or the directory', () => {
    expect(selfTestConfined(tmp, 'a\0b')).toBeNull();
    expect(selfTestConfined(`${tmp}\0`, 'a')).toBeNull();
    expect(selfTestConfined(tmp, 'a.md')).toBe(path.join(tmp, 'a.md'));
  });

  it("editionSwap's confinedJoin (via swapPaths) throws its own text for a NUL in a directory", () => {
    const dirs = { cacheDir: tmp, stagingDir: tmp, expansionsDir: tmp, pdfDir: tmp };
    const e = thrown(() => swapPaths({ ...dirs, cacheDir: `${dirs.cacheDir}\0` }, 'valid-name'));
    expect(e.message).toBe('swap: path outside its directory');
    expect(e.message).not.toContain(tmp);
    expect(swapPaths(dirs, 'valid-name').md.final).toBe(path.join(tmp, 'valid-name.md'));
  });
});
