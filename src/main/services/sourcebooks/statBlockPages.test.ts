// #634: the pages with stat blocks of a kept PDF, and what a missing PDF and a failed child mean.
import fs from 'fs';
import path from 'path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { statBlockPages } from './statBlockPages.js';
import { pdfDirResolved } from './dirs.js';

const SHA = 'ab'.repeat(32);
const db = (sha: unknown) => ({ getDatabase: () => ({ prepare: () => ({ get: () => (sha === undefined ? undefined : { sha }) }) }) }) as never;
const file = () => path.join(pdfDirResolved(), `${SHA}.pdf`);
const keep = () => { fs.mkdirSync(pdfDirResolved(), { recursive: true }); fs.writeFileSync(file(), '%PDF-'); };
const reply = (r: unknown) => vi.fn(async () => r) as never;

describe('statBlockPages', () => {
  afterEach(() => { fs.rmSync(file(), { force: true }); });

  it('gives only the pages with Skill Bases, read with caps of its own', async () => {
    keep();
    const run = reply({ status: 'ok', pages: [{ page: 1, text: 'A story' }, { page: 2, text: '▶Skill Bases\nExample 3' }] });
    expect(await statBlockPages(db(SHA), 'doc', run)).toEqual(['▶Skill Bases\nExample 3']);
    expect(run).toHaveBeenCalledWith({ pdfPath: file(), maxPages: 1000, maxTextBytes: 4 * 1024 * 1024 });
  });

  it('says where a page could not be read', async () => {
    keep();
    const run = reply({ status: 'ok', pages: [{ page: 1, text: '', failed: true }, { page: 2, text: '' }, { page: 3, text: '▶Skill Bases' }] });
    expect(await statBlockPages(db(SHA), 'doc', run)).toEqual([null, '▶Skill Bases']);
  });

  it.each([[undefined], [null], ['../../etc/passwd'], ['AB'.repeat(32)], [SHA]])('starts no child without a kept PDF (%s)', async (sha) => {
    const run = reply({ status: 'ok', pages: [] });
    expect(await statBlockPages(db(sha), 'doc', run)).toBeNull();
    expect(run).not.toHaveBeenCalled();
  });

  it.each([{ status: 'failed', reason: 'timeout' }, { status: 'rejected' }, { status: 'over_cap', reason: 'text' }])('a child that did not answer throws: %j', async (r) => {
    keep();
    await expect(statBlockPages(db(SHA), 'doc', reply(r))).rejects.toThrow(/^page text/);
  });
});
