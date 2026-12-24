import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { writeJsonAtomic, readJson, updateJson, validatePath, __queueSize } from './json.js';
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

describe('readJson default value', () => {
  it('a missing file gives each caller its own copy: a change to one never reaches the next', async () => {
    const DEFAULT = { character: null as string | null, npcs: [] as string[] };
    const first = await readJson(path.join(TEST_DIR, 'none-1.json'), DEFAULT, TEST_DIR);
    first.character = '[EXAMPLE] V';
    first.npcs.push('x');
    expect(await readJson(path.join(TEST_DIR, 'none-2.json'), DEFAULT, TEST_DIR)).toEqual({ character: null, npcs: [] });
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

  it('two writes to one file in the same millisecond both succeed', async () => {
    const filePath = path.join(TEST_DIR, 'same-ms.json');
    const nowSpy = vi.spyOn(Date, 'now').mockReturnValue(1_700_000_000_000);
    try {
      await expect(Promise.all([
        writeJsonAtomic(filePath, { v: 1 }, TEST_DIR),
        writeJsonAtomic(filePath, { v: 2 }, TEST_DIR),
      ])).resolves.toBeDefined();
    } finally {
      nowSpy.mockRestore();
    }
    const result = await readJson<{ v: number } | null>(filePath, null, TEST_DIR);
    expect([1, 2]).toContain(result?.v);
    const leftovers = (await fs.readdir(TEST_DIR)).filter((f) => f.includes('.tmp.'));
    expect(leftovers).toEqual([]);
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

  it('serializes concurrent updates to one file: 20 parallel increments => 20', async () => {
    const filePath = path.join(TEST_DIR, 'concurrent.json');
    await Promise.all(Array.from({ length: 20 }, () =>
      updateJson<{ count: number }>(filePath, (data) => ({ count: data.count + 1 }), { count: 0 }, TEST_DIR)
    ));
    expect(await readJson(filePath, null, TEST_DIR)).toEqual({ count: 20 });
  });

  it('a throwing updater rejects only its own call and the next update succeeds', async () => {
    const filePath = path.join(TEST_DIR, 'isolated.json');
    const inc = (data: { count: number }) => ({ count: data.count + 1 });
    const results = await Promise.allSettled([
      updateJson<{ count: number }>(filePath, inc, { count: 0 }, TEST_DIR),
      updateJson<{ count: number }>(filePath, () => { throw new Error('boom'); }, { count: 0 }, TEST_DIR),
      updateJson<{ count: number }>(filePath, inc, { count: 0 }, TEST_DIR),
    ]);
    expect(results.map((r) => r.status)).toEqual(['fulfilled', 'rejected', 'fulfilled']);
    expect((results[1] as PromiseRejectedResult).reason).toBeInstanceOf(Error);
    await updateJson<{ count: number }>(filePath, inc, { count: 0 }, TEST_DIR);
    expect(await readJson(filePath, null, TEST_DIR)).toEqual({ count: 3 });
  });

  it('leaves no queue entries behind once updates settle', async () => {
    const a = path.join(TEST_DIR, 'queue-a.json');
    const b = path.join(TEST_DIR, 'queue-b.json');
    const pending = [
      updateJson<{ n: number }>(a, (d) => ({ n: d.n + 1 }), { n: 0 }, TEST_DIR),
      updateJson<{ n: number }>(b, (d) => ({ n: d.n + 1 }), { n: 0 }, TEST_DIR),
      updateJson<{ n: number }>(a, () => { throw new Error('boom'); }, { n: 0 }, TEST_DIR),
    ];
    expect(__queueSize()).toBe(2);
    await Promise.allSettled(pending);
    expect(__queueSize()).toBe(0);
  });
});
