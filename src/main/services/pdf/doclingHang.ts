// #430 (plan .omc/02_plans/resolved/issue-430.md A12, Phase 6; owner decision 2026-12-08 "Shared hang flag"): a
// docling-http conversion that ended in a timeout marks Docling as possibly wedged (its single worker may still be busy
// with that book). While the record is set, startup Phase D and R2 skip docling-http conversions without counting an
// attempt, so the next book is not charged for the previous one's wedge. Persisted as `$DATA_DIR/docling-hang.json`
// `{"v":1,"at":<ms>}` so the next boot skips once too. Fixed shape, no book data; every log line is fixed text; no
// function here throws.
import fs from 'fs';
import { getDataDir } from '../../utils/dataDir.js';
import { confinedPath } from '../sourcebooks/dirs.js';

const RECORD_FILE = 'docling-hang.json';
const RECORD_MAX_BYTES = 64;
/** A record dated this far in the future is still accepted (clock skew between boots). */
const FUTURE_SLACK_MS = 60_000;

/** A timeout seen by this process (import, swap, Phase D, R2). */
let thisProcessAt: number | null = null;
/** The record carried from the previous boot, until `endCarriedHang` or a Docling answer. */
let carriedAt: number | null = null;
let loaded = false;

function recordPath(): string {
  return confinedPath(getDataDir(), RECORD_FILE);
}

function tmpPath(): string {
  return confinedPath(getDataDir(), `${RECORD_FILE}.tmp`);
}

function code(err: unknown): unknown {
  return err !== null && typeof err === 'object' ? (err as { code?: unknown }).code : undefined;
}

/** Removes the record (or an empty directory in its place). Never throws. */
function removeRecord(): void {
  let p: string;
  try {
    p = recordPath();
  } catch {
    console.warn('[docling] hang record not removed');
    return;
  }
  try {
    fs.unlinkSync(p);
  } catch (err) {
    const c = code(err);
    if (c === 'ENOENT') return;
    if (c === 'EISDIR' || c === 'EPERM') {
      try {
        fs.rmdirSync(p); // only an empty directory; never recursive
        return;
      } catch {
        // fall through
      }
    }
    console.warn('[docling] hang record not removed');
  }
}

function validAt(text: string): number | null {
  let v: unknown;
  try {
    v = JSON.parse(text);
  } catch {
    return null;
  }
  if (v === null || typeof v !== 'object' || Array.isArray(v) || Object.getPrototypeOf(v) !== Object.prototype) return null;
  const keys = Object.keys(v).sort();
  if (keys.length !== 2 || keys[0] !== 'at' || keys[1] !== 'v') return null;
  const rec = v as { v: unknown; at: unknown };
  if (rec.v !== 1 || typeof rec.at !== 'number' || !Number.isSafeInteger(rec.at)) return null;
  if (rec.at < 0 || rec.at > Date.now() + FUTURE_SLACK_MS) return null;
  return rec.at;
}

/**
 * Security advisory C: the record is read through an fd opened with O_NOFOLLOW (a symlink is refused) and O_NONBLOCK
 * (a FIFO cannot block the boot), must be a regular file of at most 64 bytes, and must have the exact shape. Absent ->
 * null, silently; anything else invalid -> null, removed best effort, `[docling] hang record ignored`.
 */
function readRecord(): number | null {
  let p: string;
  try {
    p = recordPath();
  } catch {
    return null;
  }
  let text: string | null = null;
  let fd: number | null = null;
  try {
    fd = fs.openSync(p, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
    const st = fs.fstatSync(fd);
    if (st.isFile() && st.size <= RECORD_MAX_BYTES) {
      const buf = Buffer.alloc(RECORD_MAX_BYTES + 1);
      const n = fs.readSync(fd, buf, 0, buf.length, 0);
      if (n <= RECORD_MAX_BYTES) text = buf.subarray(0, n).toString('utf8');
    }
  } catch (err) {
    if (code(err) === 'ENOENT') return null;
  } finally {
    if (fd !== null) {
      try {
        fs.closeSync(fd);
      } catch {
        // nothing to do
      }
    }
  }
  const at = text === null ? null : validAt(text);
  if (at === null) {
    removeRecord();
    console.warn('[docling] hang record ignored');
  }
  return at;
}

function writeRecord(at: number): void {
  try {
    const tmp = tmpPath();
    try {
      fs.unlinkSync(tmp);
    } catch (err) {
      if (code(err) !== 'ENOENT') throw err;
    }
    // O_EXCL ('wx'): never follows a symlink planted at the tmp path; 0600: owner only.
    fs.writeFileSync(tmp, `{"v":1,"at":${at}}`, { flag: 'wx', mode: 0o600 });
    fs.renameSync(tmp, recordPath());
  } catch {
    // The in-memory flag still covers this boot.
    console.warn('[docling] hang record not written');
  }
}

/**
 * Boot (Adv-6): the first synchronous statement of `startIife`, so before every startup phase and before `listen`.
 * Loads a valid record left by the previous boot. A no-op once loaded or once this process recorded a timeout.
 */
export function loadDoclingHang(): void {
  if (loaded || thisProcessAt !== null) return;
  loaded = true;
  const at = readRecord();
  if (at !== null) {
    carriedAt = at;
    console.warn('[docling] hang record carried; restart the docling container if conversions keep timing out');
  }
}

/** A docling-http conversion timed out (client abort, undici headers/body timeout, or a non-2xx after the full wait). */
export function recordDoclingTimeout(): void {
  thisProcessAt = Date.now();
  writeRecord(thisProcessAt);
}

/** A validated 2xx chunk answer: Docling's single worker answered, so it is free. Clears memory and the file. */
export function noteDoclingAnswered(): void {
  if (thisProcessAt === null && carriedAt === null) return;
  thisProcessAt = null;
  carriedAt = null;
  removeRecord();
}

/** True while a timeout of this process or a carried record is unresolved. */
export function doclingHangSeen(): boolean {
  return thisProcessAt !== null || carriedAt !== null;
}

/**
 * After R2 (whatever R2 did): a carried record costs exactly one skip boot. The file is removed only when it still holds
 * the carried `at`; a newer record written by this process survives for the next boot. Never throws.
 */
export function endCarriedHang(): void {
  if (carriedAt === null) return;
  const carried = carriedAt;
  carriedAt = null;
  if (readRecord() === carried) removeRecord();
}

/** Tests only: forget every in-memory state (the file is left alone). */
export function resetDoclingHangForTest(): void {
  thisProcessAt = null;
  carriedAt = null;
  loaded = false;
}
