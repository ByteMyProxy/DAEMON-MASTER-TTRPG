// #336 A10 (milestone TIER 1 items 1-6): the harness file-system guard. `repoRoot` is the repository root; `<root>`
// is the harness root `<repoRoot>/.omc/region-harness`, the only output root (`pdfs/` is read-only input). Every
// error is fixed text (`HarnessRefusal`, exit 3 in the CLI); no path or book text is echoed.
// The appendix §B.3 grep rule applies (no locale comparison, Intl, Date or random): temp names use randomBytes.
import { randomBytes } from 'crypto';
import fs from 'fs';
import path from 'path';

/** A refused path or input (fixed text; the CLI exits 3). */
export class HarnessRefusal extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'HarnessRefusal';
  }
}

const BOOK_KEY_RE = /^[a-z0-9][a-z0-9-]{0,63}$/;
const RESERVED_KEYS: ReadonlySet<string> = new Set(['research', 'tmp', 'eval']);
const HARNESS_NAME_RE = /^[A-Za-z0-9._-]{1,128}$/;
const REGION_ID_RE = /^[0-9a-f]{64}$/;

/** A `--book` key: `^[a-z0-9][a-z0-9-]{0,63}$`, not `research`, `tmp` or `eval`. */
export function isBookKey(s: string): boolean {
  return BOOK_KEY_RE.test(s) && !RESERVED_KEYS.has(s);
}

/** A `--name` value: `^[A-Za-z0-9._-]{1,128}$`, not `.` or `..`. */
export function isHarnessName(s: string): boolean {
  return HARNESS_NAME_RE.test(s) && s !== '.' && s !== '..';
}

/** A region id: 64 lowercase hex. */
export function isRegionId(s: string): boolean {
  return REGION_ID_RE.test(s);
}

/**
 * The one place the harness joins a base and variable parts: each part must be a single, non-empty path segment (no
 * separator, not `.` or `..`, no NUL), so a join can never leave `base`. Fixed text on refusal.
 */
export function harnessJoin(base: string, ...parts: string[]): string {
  for (const part of parts) {
    if (part === '' || part === '.' || part === '..' || part.includes('/') || part.includes('\\') || part.includes('\0')) {
      throw new HarnessRefusal('harness: invalid path segment');
    }
  }
  return path.join(base, ...parts); // nosemgrep: path-join-resolve-traversal -- every part is checked to be a single segment above
}

/** `<repoRoot>/.omc/region-harness` (lexical). */
export function harnessRootOf(repoRoot: string): string {
  return harnessJoin(path.resolve(repoRoot), '.omc', 'region-harness'); // nosemgrep: path-join-resolve-traversal -- repoRoot is the CLI's own repository root (or a test temp dir), never user input
}

function under(p: string, base: string): boolean {
  return p.startsWith(base + path.sep);
}

function lstatOrNull(p: string): fs.Stats | null {
  try {
    return fs.lstatSync(p);
  } catch {
    return null;
  }
}

function realRootOf(repoRoot: string): string {
  try {
    return fs.realpathSync(harnessRootOf(repoRoot));
  } catch {
    throw new HarnessRefusal('harness: harness root missing');
  }
}

/**
 * Milestone note 1: creates `<root>` once (`mkdirSync` recursive), then requires it to be a real directory and not
 * a symlink, before any other guard runs. Returns `<root>`.
 */
export function ensureHarnessRoot(repoRoot: string): string {
  const root = harnessRootOf(repoRoot);
  fs.mkdirSync(root, { recursive: true });
  const st = lstatOrNull(root);
  if (st === null || !st.isDirectory() || st.isSymbolicLink()) throw new HarnessRefusal('harness: harness root is not a real directory');
  return root;
}

/**
 * A10 file guard: `candidate` (resolved against `repoRoot`) must lexically start with `<root>/`, its existing parent's
 * realpath must be `realpath(<root>)` or under it, and an existing final component must be a regular file (lstat:
 * a symlink, directory or other type is refused). Returns the resolved path.
 */
export function assertHarnessWritePath(repoRoot: string, candidate: string): string {
  const root = harnessRootOf(repoRoot);
  const resolved = path.resolve(repoRoot, candidate); // nosemgrep: path-join-resolve-traversal -- checked lexically and by realpath to stay under the harness root just below
  if (!under(resolved, root)) throw new HarnessRefusal('harness: path outside the harness root');
  const realRoot = realRootOf(repoRoot);
  let realParent: string;
  try {
    realParent = fs.realpathSync(path.dirname(resolved));
  } catch {
    throw new HarnessRefusal('harness: parent directory missing');
  }
  if (realParent !== realRoot && !under(realParent, realRoot)) throw new HarnessRefusal('harness: path outside the harness root');
  const st = lstatOrNull(resolved);
  if (st !== null && !st.isFile()) throw new HarnessRefusal('harness: target is not a regular file');
  return resolved;
}

/** Writes through `assertHarnessWritePath`: `wx` to a random temp name in the same directory, then rename. */
export function writeHarnessFile(repoRoot: string, candidate: string, data: string | Uint8Array): void {
  const target = assertHarnessWritePath(repoRoot, candidate);
  // The temp file goes in the parent's verified realpath, so it is created where the guard checked.
  const tmp = harnessJoin(fs.realpathSync(path.dirname(target)), `.${randomBytes(8).toString('hex')}.tmp`);
  try {
    fs.writeFileSync(tmp, data, { flag: 'wx' });
    fs.renameSync(tmp, target);
  } catch (err) {
    fs.rmSync(tmp, { force: true });
    throw err;
  }
}

/**
 * A10 directory guard (milestone TIER 1 item 2): (1) lexical prefix `<root>/`; (2) the realpath of the deepest
 * existing ancestor is `realpath(<root>)` or under it; (3) an existing final component must be a real directory
 * (lstat, not a symlink); (4) `mkdirSync` recursive; (5) lstat and realpath re-checked. Returns the real path.
 */
export function ensureHarnessDir(repoRoot: string, dir: string): string {
  const root = harnessRootOf(repoRoot);
  const resolved = path.resolve(repoRoot, dir); // nosemgrep: path-join-resolve-traversal -- checked lexically and by realpath to stay under the harness root just below
  if (!under(resolved, root)) throw new HarnessRefusal('harness: directory outside the harness root');
  const realRoot = realRootOf(repoRoot);
  const inside = (p: string): boolean => p === realRoot || under(p, realRoot);
  let ancestor = resolved;
  while (lstatOrNull(ancestor) === null) {
    const up = path.dirname(ancestor);
    if (up === ancestor) throw new HarnessRefusal('harness: directory outside the harness root');
    ancestor = up;
  }
  let realAncestor: string;
  try {
    realAncestor = fs.realpathSync(ancestor);
  } catch {
    throw new HarnessRefusal('harness: directory outside the harness root');
  }
  if (!inside(realAncestor)) throw new HarnessRefusal('harness: directory outside the harness root');
  const existing = lstatOrNull(resolved);
  if (existing !== null && (!existing.isDirectory() || existing.isSymbolicLink())) {
    throw new HarnessRefusal('harness: not a real directory');
  }
  fs.mkdirSync(resolved, { recursive: true });
  const after = lstatOrNull(resolved);
  if (after === null || !after.isDirectory() || after.isSymbolicLink()) throw new HarnessRefusal('harness: not a real directory');
  const real = fs.realpathSync(resolved);
  if (!under(real, realRoot)) throw new HarnessRefusal('harness: directory outside the harness root');
  return real;
}

/** Milestone note 4: reads a file only when lstat says it is a regular file (no symlink follow). */
export function readRegularFile(p: string): Buffer {
  const st = lstatOrNull(p);
  if (st === null || !st.isFile()) throw new HarnessRefusal('harness: input is not a regular file');
  return fs.readFileSync(p);
}

/**
 * Milestone TIER 1 item 4: the companions directory `<root>/<book>/in`, accepted only when its realpath equals
 * `harnessJoin(realpath(<root>), <book>, 'in')` exactly. Never created. Returns that path.
 */
export function companionsDir(repoRoot: string, book: string): string {
  if (!isBookKey(book)) throw new HarnessRefusal('harness: invalid book key');
  const expected = harnessJoin(realRootOf(repoRoot), book, 'in');
  let real: string;
  try {
    real = fs.realpathSync(harnessJoin(harnessRootOf(repoRoot), book, 'in'));
  } catch {
    throw new HarnessRefusal('harness: companions directory missing');
  }
  if (real !== expected) throw new HarnessRefusal('harness: companions directory is not the expected directory');
  return expected;
}

/**
 * Milestone TIER 1 item 5: copies a PDF to `<root>/tmp/<sha>.pdf`. An existing regular file is removed first, any
 * other type is refused, then `copyFileSync` with `COPYFILE_EXCL`. Returns the target path.
 */
export function copyPdfIntoTmp(repoRoot: string, src: string, sha: string): string {
  if (!isRegionId(sha)) throw new HarnessRefusal('harness: invalid sha256');
  const dir = ensureHarnessDir(repoRoot, harnessJoin(harnessRootOf(repoRoot), 'tmp'));
  const target = assertHarnessWritePath(repoRoot, harnessJoin(dir, `${sha}.pdf`));
  if (lstatOrNull(target) !== null) fs.unlinkSync(target);
  fs.copyFileSync(src, target, fs.constants.COPYFILE_EXCL);
  return target;
}

/**
 * Milestone TIER 1 item 6: before `renderRegions`, every id must be a region id and each `<id>.png` and
 * `<id>.png.tmp` in `cropsDir` must be absent or a regular file (render.ts follows symlinks).
 */
export function assertCropTargets(cropsDir: string, ids: readonly string[]): void {
  for (const id of ids) {
    if (!isRegionId(id)) throw new HarnessRefusal('harness: invalid region id');
    for (const name of [`${id}.png`, `${id}.png.tmp`]) {
      const p = harnessJoin(cropsDir, name);
      const st = lstatOrNull(p);
      if (st !== null && !st.isFile()) throw new HarnessRefusal('harness: crop target is not a regular file');
      // render.ts writes `<id>.png.tmp` with a plain writeFileSync: a stale (possibly hard-linked) one is removed
      // first, so the write always creates a fresh file in cropsDir.
      if (st !== null && name.endsWith('.tmp')) fs.unlinkSync(p);
    }
  }
}
