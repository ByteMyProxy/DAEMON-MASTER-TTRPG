// #437 item 2 (plan .omc/02_plans/resolved/issue-437.md Phase 2; owner decision 2026-12-08): `prlimit --as` wraps the
// BUILT compose child only, when /usr/bin/prlimit exists; the tsx dev entry and every WASM child are never wrapped.
// Expected values come from the plan. Tests never depend on the host's prlimit: detection is injected or forced.
import fs from 'fs';
import path from 'path';
import type { ChildProcess, SpawnOptions } from 'child_process';

const spawned = vi.hoisted(() => [] as Array<{ cmd: string; args: string[] }>);
vi.mock('child_process', async (importOriginal) => {
  const actual = await importOriginal<typeof import('child_process')>();
  return {
    ...actual,
    // records the planned command, then fails the spawn (the runner settles `crash`; no process starts)
    spawn: (cmd: string, args: string[], _options: SpawnOptions): ChildProcess => {
      spawned.push({ cmd, args });
      throw new Error('spawn disabled in this test');
    },
  };
});

import { COMPOSE_AS_CAP_BYTES } from '../services/recovery/caps.js';
import { runComposeChild } from '../services/recovery/compose.child.js';
import { runTextLayer, TEXTLAYER_REQUEST_CAPS } from '../services/pdf/textlayer/runTextLayer.js';
import { runPageTextChild } from '../services/pdf/pagetext.child.js';
import { runRenderChild } from '../services/maps/render.child.js';
import { runOcrChild } from '../services/recovery/ocr/ocr.child.js';
import { RECOVERY_VERSION } from '../services/recovery/version.js';
import { childSemaphore, childSpawnPlan } from './isolatedChild.js';
import { PRLIMIT_PATH, _resetPrlimitForTests, _setPrlimitForTests, composeLimitOpts, detectPrlimit } from './prlimit.js';

const MISSING_LINE = '[children] prlimit not found, compose runs without an address-space cap';
const quiet = { log: () => undefined };

afterEach(() => {
  _resetPrlimitForTests();
  vi.restoreAllMocks();
  childSemaphore._reset();
  spawned.length = 0;
});

describe('detectPrlimit (#437 item 2)', () => {
  it("returns '/usr/bin/prlimit' when it exists", () => {
    expect(PRLIMIT_PATH).toBe('/usr/bin/prlimit');
    const exists = vi.fn(() => true);
    expect(detectPrlimit({ exists })).toBe('/usr/bin/prlimit');
    expect(exists).toHaveBeenCalledWith('/usr/bin/prlimit');
  });

  it('returns null when absent and logs exactly one fixed line across two calls (cached)', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const exists = vi.fn(() => false);
    expect(detectPrlimit({ exists })).toBeNull();
    expect(detectPrlimit({ exists })).toBeNull();
    expect(exists).toHaveBeenCalledTimes(1);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn).toHaveBeenCalledWith(MISSING_LINE);
  });
});

describe('composeLimitOpts (#437 item 2)', () => {
  const built = { entryPath: '/app/dist/main/services/recovery/compose.child.js', nodeArgs: ['--max-old-space-size=1024'] };
  const dev = { entryPath: '/app/src/main/services/recovery/compose.child.ts', nodeArgs: ['--import', 'tsx', '--max-old-space-size=1024'] };

  it('wraps the built .js entry when prlimit is present: prlimit --as=<COMPOSE_AS_CAP_BYTES> -- node ...', () => {
    _setPrlimitForTests('/usr/bin/prlimit');
    const o = composeLimitOpts(built);
    expect(o).toEqual({ prlimitPath: '/usr/bin/prlimit', asCapBytes: COMPOSE_AS_CAP_BYTES });
    const plan = childSpawnPlan(built, o);
    expect(plan.cmd).toBe('/usr/bin/prlimit');
    expect(plan.args[0]).toBe(`--as=${COMPOSE_AS_CAP_BYTES}`);
    expect(plan.args.slice(1, 3)).toEqual(['--', process.execPath]);
  });

  it('never wraps the tsx dev entry (.ts with --import tsx)', () => {
    _setPrlimitForTests('/usr/bin/prlimit');
    expect(childSpawnPlan(dev, composeLimitOpts(dev)).cmd).toBe(process.execPath);
  });

  it('no wrapper when prlimit is absent', () => {
    _setPrlimitForTests(null);
    expect(childSpawnPlan(built, composeLimitOpts(built)).cmd).toBe(process.execPath);
  });

  it('under NODE_ENV=test the wrapper is opt-in: no wrapper unless a test forced detection', () => {
    expect(process.env.NODE_ENV).toBe('test');
    const exists = vi.spyOn(fs, 'existsSync');
    expect(childSpawnPlan(built, composeLimitOpts(built)).cmd).toBe(process.execPath);
    expect(exists).not.toHaveBeenCalledWith('/usr/bin/prlimit');
  });

  it('COMPOSE_AS_CAP_BYTES is a multiple of 256 MiB, above the 1 GiB compose heap and below the 4 GiB cgroup', () => {
    const MiB = 1024 * 1024;
    expect(COMPOSE_AS_CAP_BYTES % (256 * MiB)).toBe(0);
    expect(COMPOSE_AS_CAP_BYTES).toBeGreaterThan(1024 * MiB);
    expect(COMPOSE_AS_CAP_BYTES).toBeLessThan(4096 * MiB);
  });
});

describe('spawn plans with detection forced present (#437 item 2)', () => {
  beforeEach(() => _setPrlimitForTests('/usr/bin/prlimit'));
  const pdfPath = path.join(process.env.DATA_DIR!, 'none.pdf');

  it('runComposeChild under vitest (tsx entry) spawns process.execPath', async () => {
    const r = await runComposeChild({ mode: 'file', doclingMdPath: '/x.md', gzPath: '/x.gz', version: RECOVERY_VERSION, nonce: 'a1b2c3d4e5f60718', expectSha: 'a'.repeat(64) }, quiet);
    expect(r).toEqual({ status: 'partial', reason: 'crash' });
    expect(spawned).toHaveLength(1);
    expect(spawned[0].cmd).toBe(process.execPath);
  });

  it('the WASM children (textlayer, pagetext, maps render, OCR) spawn process.execPath, never prlimit', async () => {
    await runTextLayer({ chunk: Buffer.alloc(0), pageOffset: 0, pages: [], caps: TEXTLAYER_REQUEST_CAPS }, { isolated: quiet });
    await runPageTextChild({ pdfPath, maxPages: 1, maxTextBytes: 1 }, { isolated: quiet });
    await runRenderChild({ pdfPath, outDir: process.env.DATA_DIR!, regions: [] }, quiet);
    await runOcrChild({ pdfPath, regions: [], skipHashes: [], maxEngineRuns: 0 }, quiet);
    expect(spawned).toHaveLength(4);
    for (const s of spawned) {
      expect(s.cmd).toBe(process.execPath);
      expect(s.args.some((a) => a.startsWith('--as='))).toBe(false);
    }
  });
});
