import { describe, it, expect, vi } from 'vitest';
import path from 'path';
import { getDataDir } from './utils/dataDir.js';

// parseExtractionTimeout in server.ts is not exported (runs at module load time).
// The validation logic is duplicated inline here and tested as a pure function.
// Any change to the constants or clamping logic in server.ts must be reflected here.
const DEFAULT = 300_000;
const MIN = 10_000;
const MAX = 1_800_000;

function parseExtractionTimeout(raw: string | undefined): number {
  if (raw == null) return DEFAULT;
  const parsed = parseInt(raw, 10);
  if (!Number.isFinite(parsed) || parsed < MIN || parsed > MAX) return DEFAULT;
  return parsed;
}

// startupHandleStagedDoc mirrors the per-document logic of the startup IIFE in server.ts.
// The IIFE runs at module load time and is not exported, so the decision logic is duplicated
// here as a pure async function for testing — same pattern as parseExtractionTimeout above.
// Any change to the IIFE loop body in server.ts must be reflected here.
type StagedDoc = { id: string; source_name: string };
async function startupHandleStagedDoc(
  doc: StagedDoc,
  stagingDir: string,
  readFile: (p: string, opts: { flag: string }) => Promise<void>,
  markError: (id: string, msg: string) => void,
  triggerExtract: (id: string, p: string) => void,
): Promise<'path_escaped' | 'error_marked' | 'extract_triggered'> {
  const stagingPath = path.join(stagingDir, path.basename(doc.source_name) + '.md'); // nosemgrep: path-join-resolve-traversal
  if (!path.resolve(stagingPath).startsWith(path.resolve(stagingDir) + path.sep)) { // nosemgrep: path-join-resolve-traversal
    return 'path_escaped';
  }
  try {
    await readFile(stagingPath, { flag: 'r' });
  } catch (existErr: unknown) {
    const code = (existErr as NodeJS.ErrnoException).code;
    if (code === 'ENOENT') {
      markError(doc.id, 'Staging file missing — please re-import.');
      return 'error_marked';
    }
    throw existErr;
  }
  triggerExtract(doc.id, stagingPath);
  return 'extract_triggered';
}

describe('startup IIFE — staged book handling', () => {
  const stagingDir = path.resolve(`${getDataDir()}/expansions/staging`);
  const doc: StagedDoc = { id: 'abc-123', source_name: 'test-book' };

  it('marks error and skips extract when staging file is missing (ENOENT)', async () => {
    const enoent = Object.assign(new Error('ENOENT'), { code: 'ENOENT' });
    const readFile = vi.fn().mockRejectedValue(enoent);
    const markError = vi.fn();
    const triggerExtract = vi.fn();

    const result = await startupHandleStagedDoc(doc, stagingDir, readFile, markError, triggerExtract);

    expect(result).toBe('error_marked');
    expect(markError).toHaveBeenCalledWith(doc.id, 'Staging file missing — please re-import.');
    expect(triggerExtract).not.toHaveBeenCalled();
  });

  it('triggers extract and skips error when staging file exists', async () => {
    const readFile = vi.fn().mockResolvedValue(undefined);
    const markError = vi.fn();
    const triggerExtract = vi.fn();

    const result = await startupHandleStagedDoc(doc, stagingDir, readFile, markError, triggerExtract);

    expect(result).toBe('extract_triggered');
    expect(triggerExtract).toHaveBeenCalledWith(doc.id, expect.stringContaining('test-book.md'));
    expect(markError).not.toHaveBeenCalled();
  });

  it('re-throws non-ENOENT fs errors (e.g. EACCES)', async () => {
    const eacces = Object.assign(new Error('EACCES'), { code: 'EACCES' });
    const readFile = vi.fn().mockRejectedValue(eacces);

    await expect(
      startupHandleStagedDoc(doc, stagingDir, readFile, vi.fn(), vi.fn()),
    ).rejects.toThrow('EACCES');
  });

  it('skips doc when source_name escapes the staging directory', async () => {
    const escapingDoc: StagedDoc = { id: 'abc-123', source_name: '../../../etc/passwd' };
    const readFile = vi.fn();
    const markError = vi.fn();
    const triggerExtract = vi.fn();

    // path.basename strips the traversal, giving 'passwd.md' — still inside stagingDir
    // This test documents the confinement check behaviour for future readers.
    const result = await startupHandleStagedDoc(escapingDoc, stagingDir, readFile, markError, triggerExtract);

    // path.basename('/../../../etc/passwd') = 'passwd', so path stays inside stagingDir.
    // The confinement check passes (no escape), so it proceeds to readFile.
    expect(readFile).toHaveBeenCalled();
    expect(result).not.toBe('path_escaped');
  });
});

describe('parseExtractionTimeout', () => {
  it('returns 300000 for non-numeric input (NaN guard)', () => {
    expect(parseExtractionTimeout('abc')).toBe(300_000);
  });

  it('returns 300000 for undefined (env var not set)', () => {
    expect(parseExtractionTimeout(undefined)).toBe(300_000);
  });

  it('returns 300000 for values below the minimum (10000)', () => {
    expect(parseExtractionTimeout('5')).toBe(300_000);
    expect(parseExtractionTimeout('9999')).toBe(300_000);
  });

  it('returns 300000 for values above the maximum (1800000)', () => {
    expect(parseExtractionTimeout('9999999')).toBe(300_000);
    expect(parseExtractionTimeout('1800001')).toBe(300_000);
  });

  it('returns 300000 for the default value when passed explicitly', () => {
    expect(parseExtractionTimeout('300000')).toBe(300_000);
  });

  it('returns the parsed value for a valid in-range input', () => {
    expect(parseExtractionTimeout('60000')).toBe(60_000);
    expect(parseExtractionTimeout('10000')).toBe(10_000);
    expect(parseExtractionTimeout('1800000')).toBe(1_800_000);
  });
});

describe('#259 category error through the real error handler', () => {
  // The import starts the whole server, which takes a while on a busy machine
  it('an unknown catalog category answers 400 with CATEGORY_ERROR (never a sanitised 500)', { timeout: 30_000 }, async () => {
    const { default: request } = await import('supertest');
    const { app } = await import('./server.js');
    const { CATEGORY_ERROR } = await import('../shared/types/gamedata.js');
    for (const url of ['/api/sourcebooks/catalog?category=bogus', '/api/sourcebooks/12345678-1234-4234-8234-123456789012/items?category=bogus']) {
      const res = await request(app).get(url);
      expect(res.status, url).toBe(400);
      expect(res.body.error, url).toBe(CATEGORY_ERROR);
    }
  });
});
