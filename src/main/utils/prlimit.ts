// #437 item 2 (owner decision 2026-12-08): `prlimit --as` for the compose child only. Compose is pure JS, so an
// address-space cap bounds it; the WASM children (textlayer, pagetext, maps render, OCR) are never wrapped (V8
// reserves ~10 GiB per Wasm memory, #273 P2 spike; see `COMPOSE_AS_CAP_BYTES` in recovery/caps.ts).
import fs from 'fs';
import { COMPOSE_AS_CAP_BYTES } from '../services/recovery/caps.js';
import type { ChildEntry } from './isolatedChild.js';

/** The one path used (`util-linux-misc` on Alpine): fixed and absolute, never looked up on PATH. */
export const PRLIMIT_PATH = '/usr/bin/prlimit';

const MISSING_LINE = '[children] prlimit not found, compose runs without an address-space cap';

let detected: string | null | undefined;
let forced: string | null | undefined;

/** `PRLIMIT_PATH` when it exists, else null with one fixed log line. Cached: checked once per process. */
export function detectPrlimit(opts: { exists?: (p: string) => boolean } = {}): string | null {
  if (detected !== undefined) return detected;
  const exists = opts.exists ?? ((p: string) => fs.existsSync(p));
  detected = exists(PRLIMIT_PATH) ? PRLIMIT_PATH : null;
  if (detected === null) console.warn(MISSING_LINE);
  return detected;
}

/**
 * The `runIsolated` options that wrap a compose child: only a built `.js` entry (never the `--import tsx` dev
 * entry, so tsx/esbuild never run under RLIMIT_AS) and only when prlimit was detected. Under `NODE_ENV=test` it is
 * opt-in: nothing unless a test forced detection with `_setPrlimitForTests`.
 */
export function composeLimitOpts(entry: ChildEntry): { prlimitPath?: string; asCapBytes?: number } {
  const p = forced !== undefined ? forced : process.env.NODE_ENV === 'test' ? null : detectPrlimit();
  if (p === null || !entry.entryPath.endsWith('.js')) return {};
  return { prlimitPath: p, asCapBytes: COMPOSE_AS_CAP_BYTES };
}

/** Tests only: forces the detection result `composeLimitOpts` uses. */
export function _setPrlimitForTests(p: string | null): void {
  forced = p;
}

/** Tests only: clears the forced value and the detection cache. */
export function _resetPrlimitForTests(): void {
  forced = undefined;
  detected = undefined;
}
