import fs from 'fs/promises';
import path from 'path';
import { ValidationError } from '../../shared/errors.js';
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

  // M-5: Use unique temporary filename to prevent race conditions
  const tmpPath = `${filePath}.tmp.${process.pid}.${Date.now()}`;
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
    return JSON.parse(content) as T;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return defaultValue;
    }
    throw error;
  }
}

export async function updateJson<T>(
  filePath: string,
  updater: (data: T) => T,
  defaultValue: T,
  allowedDir: string = getDataDir()
): Promise<void> {
  const data = await readJson(filePath, defaultValue, allowedDir);
  const updated = updater(data);
  await writeJsonAtomic(filePath, updated, allowedDir);
}
