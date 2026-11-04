/**
 * Root directory for runtime data (SQLite DB, campaigns, expansions, sourcebook cache).
 *
 * `DATA_DIR` env var if set and non-empty, else `./data` (relative to cwd; in Docker that is
 * /app/data, the named volume). The test suite points this at a throwaway temp dir
 * (vitest.global-setup.ts) so tests never touch the developer's real ./data.
 *
 * Read at call time, but several modules capture it in module-level constants, so set it in the
 * process environment before startup (a value in .env is loaded by server.ts after imports).
 */
export function getDataDir(): string {
  const dir = process.env.DATA_DIR?.trim();
  return dir ? dir : './data';
}
