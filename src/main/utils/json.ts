import fs from 'fs/promises';
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'fs';
import path from 'path';
import { randomUUID } from 'crypto';
import { ValidationError } from '../../shared/errors.js';
import { settleReputation } from '../../shared/rules/reputation.js';
import { getDataDir } from './dataDir.js';

export function validatePath(filePath: string, allowedDir: string): void {
  // NULL BYTE PROTECTION (TIER 1 Fix #7d)
  if (filePath.includes('\0')) {
    throw new ValidationError('Path contains null byte');
  }

  // This function IS the traversal guard: both paths are resolved here and the resolved file path
  // must be inside the resolved allowed dir (checked below), otherwise a ValidationError is thrown.
  const resolved = path.resolve(filePath); // nosemgrep: path-join-resolve-traversal -- resolving is the first step of the containment check below
  const allowed = path.resolve(allowedDir); // nosemgrep: path-join-resolve-traversal -- allowedDir is code/operator-supplied (getDataDir default), not request input

  if (!resolved.startsWith(allowed + path.sep) && resolved !== allowed) {
    throw new ValidationError('Path traversal detected');
  }
}

export async function writeJsonAtomic<T>(
  filePath: string,
  data: T,
  allowedDir: string = getDataDir()
): Promise<void> {
  validatePath(filePath, allowedDir);

  const dir = path.dirname(filePath);
  await fs.mkdir(dir, { recursive: true });

  // M-5: Use unique temporary filename to prevent race conditions (randomUUID: two writes in the
  // same millisecond from one process must not share a temp file)
  const tmpPath = `${filePath}.tmp.${process.pid}.${Date.now()}.${randomUUID()}`;
  const content = JSON.stringify(data, null, 2);

  try {
    await fs.writeFile(tmpPath, content, 'utf8');
    await fs.rename(tmpPath, filePath);
  } catch (error) {
    // Clean up temp file on failure
    await fs.rm(tmpPath, { force: true }).catch(() => {});
    throw error;
  }
}

export async function readJson<T>(
  filePath: string,
  defaultValue: T,
  allowedDir: string = getDataDir()
): Promise<T> {
  validatePath(filePath, allowedDir);

  try {
    const content = await fs.readFile(filePath, 'utf8');
    const data = JSON.parse(content) as T;
    // #625: here, since every service checks the whole file against the schema before it writes any part of it
    if (path.basename(filePath) === 'world-state.json') settleReputation(data);
    return data;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return structuredClone(defaultValue); // callers change what they get; the default is shared
    }
    throw error;
  }
}

// Per-file promise queue: read-modify-write cycles on one path run one at a time (in-process only;
// the app runs as a single process). The stored tail never rejects, so one failed update cannot
// poison later ones; an entry is removed once its last queued update settles.
const queues = new Map<string, Promise<void>>();

/** Test hook: number of paths with a pending update. */
export function __queueSize(): number {
  return queues.size;
}

export async function updateJson<T>(
  filePath: string,
  updater: (data: T) => T,
  defaultValue: T,
  allowedDir: string = getDataDir()
): Promise<void> {
  await enqueue(filePath, allowedDir, async () => {
    const data = await readJson(filePath, defaultValue, allowedDir);
    await writeJsonAtomic(filePath, updater(data), allowedDir);
  });
}

/**
 * Replaces a file that `updateJson` also writes, in the same queue, so an update already running cannot write its older
 * copy over it. The old content is not read (it may be damaged). `before` runs holding it.
 */
export async function replaceJson<T>(filePath: string, data: T, allowedDir: string = getDataDir(), before?: () => void): Promise<void> {
  await enqueue(filePath, allowedDir, () => { before?.(); return writeJsonAtomic(filePath, data, allowedDir); });
}

/** Deletes a file that `updateJson` also writes, in the same queue, so an update already running cannot bring it back. `before` runs holding it. */
export async function removeJson(filePath: string, allowedDir: string = getDataDir(), before?: () => void): Promise<void> {
  await enqueue(filePath, allowedDir, async () => { before?.(); await fs.unlink(filePath); });
}

/** `task` alone in the queues of several files, taken in the order given (#789). Nobody may wait for one of them while holding another. */
export async function holdFiles(paths: readonly string[], task: () => Promise<void>, allowedDir: string = getDataDir()): Promise<void> {
  const [first, ...rest] = paths;
  await (first === undefined ? task() : enqueue(first, allowedDir, () => holdFiles(rest, task, allowedDir)));
}

export interface FileContent { path: string; /** Null: there is no such file. */ content: string | null }

/**
 * Replaces several files at once, synchronously, so it can be the last step of a SQLite transaction (#789). All new contents are on disk before the
 * first file changes; when one cannot be put in place, those before it get their old content back. Answers the old contents. Hold the files (`holdFiles`).
 */
export function swapFiles(files: readonly FileContent[], allowedDir: string = getDataDir()): FileContent[] {
  for (const f of files) validatePath(f.path, allowedDir);
  const old = files.map(({ path: file }): FileContent => {
    try { return { path: file, content: readFileSync(file, 'utf8') }; } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { path: file, content: null };
      throw error;
    }
  });
  const staged = files.map((f) => ({ ...f, tmp: `${f.path}.tmp.${process.pid}.${randomUUID()}` }));
  let done = 0;
  try {
    for (const { path: file, content, tmp } of staged) {
      if (content === null) continue;
      mkdirSync(path.dirname(file), { recursive: true });
      writeFileSync(tmp, content, 'utf8');
    }
    for (const { path: file, content, tmp } of staged) {
      if (content === null) rmSync(file, { force: true });
      else renameSync(tmp, file);
      done += 1;
    }
  } catch (error) {
    for (const { tmp } of staged) rmSync(tmp, { force: true });
    if (done > 0) swapFiles(old.slice(0, done), allowedDir);
    throw error;
  }
  return old;
}

async function enqueue(filePath: string, allowedDir: string, task: () => Promise<void>): Promise<void> {
  validatePath(filePath, allowedDir);
  const key = path.resolve(filePath); // nosemgrep: path-join-resolve-traversal -- queue key only; validatePath above confines filePath to allowedDir
  const run = (queues.get(key) ?? Promise.resolve()).then(task);
  const tail = run.catch(() => undefined);
  queues.set(key, tail);
  try {
    await run;
  } finally {
    if (queues.get(key) === tail) queues.delete(key);
  }
}
