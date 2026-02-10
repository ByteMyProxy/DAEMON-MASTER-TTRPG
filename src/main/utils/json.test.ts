import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { writeJsonAtomic, readJson, updateJson, validatePath } from './json.js';
import fs from 'fs/promises';
import path from 'path';

const TEST_DIR = './test-data-json';

beforeEach(async () => {
  await fs.mkdir(TEST_DIR, { recursive: true });
});

afterEach(async () => {
  await fs.rm(TEST_DIR, { recursive: true, force: true });
});

describe('validatePath - security', () => {
  it('blocks directory traversal with ../', () => {
    expect(() => validatePath('../../etc/passwd', TEST_DIR))
      .toThrow('Path traversal detected');
  });

  it('blocks absolute path outside allowed dir', () => {
    expect(() => validatePath('/tmp/evil.json', TEST_DIR))
      .toThrow('Path traversal detected');
  });

  it('blocks null bytes in path', () => {
    expect(() => validatePath('file\0.json', TEST_DIR))
      .toThrow('Path contains null byte');
  });

  it('allows paths within allowed directory', () => {
    expect(() => validatePath(
      path.join(TEST_DIR, 'safe.json'), TEST_DIR
    )).not.toThrow();
  });

  it('allows subdirectories within allowed directory', () => {
    expect(() => validatePath(
      path.join(TEST_DIR, 'sub', 'deep', 'file.json'), TEST_DIR
    )).not.toThrow();
  });
});

describe('writeJsonAtomic', () => {
  it('writes JSON data to file', async () => {
    const filePath = path.join(TEST_DIR, 'test.json');
    await writeJsonAtomic(filePath, { hello: 'world' }, TEST_DIR);

    const content = await fs.readFile(filePath, 'utf8');
    expect(JSON.parse(content)).toEqual({ hello: 'world' });
  });

  it('creates parent directories', async () => {
    const filePath = path.join(TEST_DIR, 'sub', 'nested', 'test.json');
    await writeJsonAtomic(filePath, { nested: true }, TEST_DIR);

    const content = await fs.readFile(filePath, 'utf8');
    expect(JSON.parse(content)).toEqual({ nested: true });
  });

  it('overwrites existing files atomically', async () => {
    const filePath = path.join(TEST_DIR, 'overwrite.json');
    await writeJsonAtomic(filePath, { v: 1 }, TEST_DIR);
    await writeJsonAtomic(filePath, { v: 2 }, TEST_DIR);

    const content = await fs.readFile(filePath, 'utf8');
    expect(JSON.parse(content)).toEqual({ v: 2 });
  });

  it('rejects paths outside allowed directory', async () => {
    await expect(
      writeJsonAtomic('/tmp/evil.json', {}, TEST_DIR)
    ).rejects.toThrow('Path traversal detected');
  });
});

describe('readJson', () => {
  it('reads existing JSON file', async () => {
    const filePath = path.join(TEST_DIR, 'read.json');
    await fs.writeFile(filePath, JSON.stringify({ data: 42 }));

    const result = await readJson(filePath, null, TEST_DIR);
    expect(result).toEqual({ data: 42 });
  });

  it('returns default on missing file', async () => {
    const result = await readJson(
      path.join(TEST_DIR, 'missing.json'),
      { default: true },
      TEST_DIR
    );
    expect(result).toEqual({ default: true });
  });

  it('throws on parse error (not ENOENT)', async () => {
    const filePath = path.join(TEST_DIR, 'bad.json');
    await fs.writeFile(filePath, 'not json');

    await expect(
      readJson(filePath, null, TEST_DIR)
    ).rejects.toThrow();
  });
});

describe('updateJson', () => {
  it('reads, modifies, and writes back', async () => {
    const filePath = path.join(TEST_DIR, 'update.json');
    await writeJsonAtomic(filePath, { count: 0 }, TEST_DIR);

    await updateJson<{ count: number }>(
      filePath,
      (data) => ({ count: data.count + 1 }),
      { count: 0 },
      TEST_DIR
    );

    const result = await readJson(filePath, null, TEST_DIR);
    expect(result).toEqual({ count: 1 });
  });

  it('uses default value for missing file', async () => {
    const filePath = path.join(TEST_DIR, 'new-update.json');

    await updateJson<{ items: string[] }>(
      filePath,
      (data) => ({ items: [...data.items, 'first'] }),
      { items: [] },
      TEST_DIR
    );

    const result = await readJson(filePath, null, TEST_DIR);
    expect(result).toEqual({ items: ['first'] });
  });
});
