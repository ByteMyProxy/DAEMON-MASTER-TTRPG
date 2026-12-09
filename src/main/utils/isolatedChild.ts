// #273 Phase 0: the isolated child runner, the one-message IPC protocol, the shared child semaphore, the import
// scheduler and the process-wide slots (plan .omc/02_plans/resolved/issue-273.md Phase 0; appendix §A, §E).
// Read-only for P1-P6.
//
// Slots (all FIFO semaphores of 1 unless stated): `childSemaphore` (one recovery child at a time, wait capped per
// job by `TEXTLAYER_QUEUE_WAIT_PER_JOB_MS`), `indexingSlot` (one indexing md at a time, `INDEXING_SLOT_WAIT_MS` or the
// per-call `INDEXING_SLOT_ROUTE_WAIT_MS`), `doclingSlot` (one Docling conversion at a time, `DOCLING_SLOT_WAIT_MS`),
// `campaignIndexSlot` (no queue, `tryRun`) and `ragUploadGate` (two counters, no queue). Lock order (appendix §E.4):
// the only nesting allowed is doclingSlot -> childSemaphore. A nested acquire of the same slot throws synchronously.
import { spawn as nodeSpawn, type ChildProcess, type SpawnOptions } from 'child_process';
import { AsyncLocalStorage } from 'async_hooks';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import {
  CHILD_STDERR_LINE_MAX,
  CHILD_STDERR_MAX_BYTES,
  DOCLING_SLOT_WAIT_MS,
  INDEXING_SLOT_WAIT_MS,
  MAX_RAG_UPLOADS_IN_FLIGHT,
  RAG_UPLOAD_ADMIN_SLOTS,
  TEXTLAYER_IMPORT_BUDGET_MS,
  TEXTLAYER_QUEUE_WAIT_PER_JOB_MS,
  TEXTLAYER_RSS_CAP_BYTES,
} from '../services/recovery/caps.js';
import { ALL_PARTIAL_REASONS, isChildPartialReason, isPartialReason, type PartialReason } from '../services/recovery/types.js';

/** The repo root: `process.cwd()` at boot. Every child runs there (appendix §E.1). */
export const BOOT_CWD = process.cwd();

// ---------------------------------------------------------------------------------------------------------------
// FIFO semaphore of 1 with an AsyncLocalStorage holder token
// ---------------------------------------------------------------------------------------------------------------

export interface SlotPermit {
  /** Idempotent. */
  release(): void;
}

export type AcquireResult =
  | { status: 'ok'; permit: SlotPermit; waitedMs: number }
  | { status: 'timeout'; waitedMs: number };

export type SlotRunResult<T> =
  | { status: 'ok'; value: T; waitedMs: number }
  | { status: 'timeout'; waitedMs: number };

interface HolderToken {
  held: boolean;
}

interface Waiter {
  resolve: (r: AcquireResult) => void;
  timer: NodeJS.Timeout | null;
  startedAt: number;
}

/**
 * A process-wide FIFO semaphore of 1 (appendix §A `indexingSlot`, §E.4 `childSemaphore`).
 * - `acquire({ waitMs })` resolves `{ status: 'timeout' }` after the cap (never a throw); the timer callback and
 *   `release()` each dequeue synchronously, so a timed-out waiter is never granted and a granted permit is used or
 *   released, never dropped.
 * - `run(fn)` executes `fn` inside an `AsyncLocalStorage` holder token `{ held: true }`; `release()` sets
 *   `held = false`. An `acquire()` while the current async context's token has `held === true` throws synchronously
 *   `<name>: nested acquire` before enqueuing, so a self-deadlock is a test failure, never a hang. A continuation
 *   that outlives `run(fn)` sees `held === false` and enqueues normally (architect fix 4).
 */
export class FifoSlot {
  private readonly als = new AsyncLocalStorage<HolderToken>();
  private readonly queue: Waiter[] = [];
  private holderCount = 0;

  constructor(readonly name: string, readonly defaultWaitMs: number) {}

  /** 0 or 1. */
  get holders(): number {
    return this.holderCount;
  }

  get queueLength(): number {
    return this.queue.length;
  }

  /** True while the current async context runs inside this slot's `run(fn)` and the permit is still held. */
  get heldByCurrentContext(): boolean {
    return this.als.getStore()?.held === true;
  }

  private assertNotNested(): void {
    if (this.heldByCurrentContext) throw new Error(`${this.name}: nested acquire`);
  }

  private makePermit(token: HolderToken): SlotPermit {
    let released = false;
    return {
      release: () => {
        if (released) return;
        released = true;
        token.held = false;
        this.release();
      },
    };
  }

  private grant(startedAt: number): AcquireResult {
    this.holderCount++;
    const token: HolderToken = { held: true };
    return { status: 'ok', permit: this.makePermit(token), waitedMs: Date.now() - startedAt };
  }

  private release(): void {
    this.holderCount--;
    const next = this.queue.shift();
    if (!next) return;
    if (next.timer) clearTimeout(next.timer);
    next.resolve(this.grant(next.startedAt));
  }

  /** Tests only: drops the holder and resolves every waiter with `timeout`. */
  _reset(): void {
    this.holderCount = 0;
    for (const w of this.queue.splice(0)) {
      if (w.timer) clearTimeout(w.timer);
      w.resolve({ status: 'timeout', waitedMs: Date.now() - w.startedAt });
    }
  }

  /**
   * Throws synchronously on a nested acquire. Resolves `{ status: 'ok', permit }` or `{ status: 'timeout' }`.
   * Prefer `run(fn)`: a bare permit carries no holder token, so a nested acquire under it is not detected.
   */
  acquire(opts: { waitMs?: number } = {}): Promise<AcquireResult> {
    this.assertNotNested();
    const waitMs = opts.waitMs ?? this.defaultWaitMs;
    const startedAt = Date.now();
    if (this.holderCount === 0 && this.queue.length === 0) {
      return Promise.resolve(this.grant(startedAt));
    }
    return new Promise<AcquireResult>((resolve) => {
      const waiter: Waiter = { resolve, timer: null, startedAt };
      if (Number.isFinite(waitMs)) {
        waiter.timer = setTimeout(() => {
          const i = this.queue.indexOf(waiter);
          if (i < 0) return; // already granted: the grant wins
          this.queue.splice(i, 1);
          resolve({ status: 'timeout', waitedMs: Date.now() - startedAt });
        }, waitMs);
        waiter.timer.unref?.();
      }
      this.queue.push(waiter);
    });
  }

  /** Acquires, runs `fn` under the holder token and releases in `finally`; `onGranted` runs right after the grant. */
  async run<T>(fn: () => Promise<T> | T, opts: { waitMs?: number; onGranted?: () => void } = {}): Promise<SlotRunResult<T>> {
    const acquired = await this.acquire({ waitMs: opts.waitMs });
    if (acquired.status === 'timeout') return acquired;
    opts.onGranted?.();
    const token: HolderToken = { held: true };
    try {
      const value = await this.als.run(token, () => fn());
      return { status: 'ok', value, waitedMs: acquired.waitedMs };
    } finally {
      token.held = false;
      acquired.permit.release();
    }
  }
}

/** One recovery child (text-layer chunk or compose) at a time, process-wide (appendix §E.4). */
export const childSemaphore = new FifoSlot('childSemaphore', TEXTLAYER_QUEUE_WAIT_PER_JOB_MS);
/** One indexing md (`processUpload` + `vectorizeDocument`) at a time, process-wide (O14). */
export const indexingSlot = new FifoSlot('indexingSlot', INDEXING_SLOT_WAIT_MS);
/** One Docling conversion at a time, process-wide (O19). */
export const doclingSlot = new FifoSlot('doclingSlot', DOCLING_SLOT_WAIT_MS);

// ---------------------------------------------------------------------------------------------------------------
// Campaign slot: a semaphore of 1 with no queue (O17)
// ---------------------------------------------------------------------------------------------------------------

class NoQueueSlot {
  private holderCount = 0;

  get holders(): number {
    return this.holderCount;
  }

  /** Tests only. */
  _reset(): void {
    this.holderCount = 0;
  }

  /** Runs `fn` when free (released in `finally`); otherwise returns `{ status: 'busy' }` synchronously. The Promise
   *  resolves `ok` or rejects with `fn`'s error; it never resolves `busy` (#395). */
  tryRun<T>(fn: () => Promise<T> | T): Promise<{ status: 'ok'; value: T }> | { status: 'busy' } {
    if (this.holderCount > 0) return { status: 'busy' };
    this.holderCount++;
    return (async () => {
      try {
        return { status: 'ok' as const, value: await fn() };
      } finally {
        this.holderCount--;
      }
    })();
  }
}

/** Campaign-scope `POST /api/rag/upload` and manual vectorize only; never waits, never queues. */
export const campaignIndexSlot = new NoQueueSlot();

// ---------------------------------------------------------------------------------------------------------------
// rag upload gate: a public pool and an admin pool, no queue (O23, O26)
// ---------------------------------------------------------------------------------------------------------------

export const ragUploadGate = {
  _public: 0,
  _admin: 0,
  /** Bumped by `_reset()`: a release taken before a reset is a no-op after it (#373). */
  _gen: 0,
  get publicInFlight(): number {
    return this._public;
  },
  get adminInFlight(): number {
    return this._admin;
  },
  /**
   * `admin`: the reserved admin slot, else a free public slot; otherwise the public pool. Returns a once-only
   * release that returns the slot to the pool it came from, or `null` when full (nothing queued).
   */
  tryEnter(opts: { admin: boolean }): (() => void) | null {
    let pool: '_public' | '_admin' | null = null;
    if (opts.admin && this._admin < RAG_UPLOAD_ADMIN_SLOTS) pool = '_admin';
    else if (this._public < MAX_RAG_UPLOADS_IN_FLIGHT) pool = '_public';
    if (!pool) return null;
    this[pool]++;
    let released = false;
    const taken = pool;
    const gen = this._gen;
    return () => {
      if (released) return;
      released = true;
      if (gen !== this._gen) return;
      this[taken]--;
    };
  },
  /** Tests only. */
  _reset(): void {
    this._public = 0;
    this._admin = 0;
    this._gen++;
  },
};

// ---------------------------------------------------------------------------------------------------------------
// Child entry resolution and spawn plan (appendix §E.1, §E.2)
// ---------------------------------------------------------------------------------------------------------------

export interface ChildEntry {
  entryPath: string;
  nodeArgs: string[];
}

/**
 * `resolveChildEntry(import.meta.url, 'textlayer.child', ['--max-old-space-size=512'])`: a `.ts` caller (dev,
 * vitest) gets `<dir>/<stem>.ts` with `--import tsx`; a `.js` caller (dist) gets `<dir>/<stem>.js` with the cap
 * flags only. The parent's own `execArgv` is never forwarded.
 */
export function resolveChildEntry(moduleUrl: string, stem: string, capFlags: readonly string[] = []): ChildEntry {
  // The stem is a sibling module name (a code constant), never a path: no separator, no '..'.
  if (!/^[A-Za-z0-9_-]+(\.[A-Za-z0-9_-]+)*$/.test(stem)) throw new Error('resolveChildEntry: invalid stem');
  const file = fileURLToPath(moduleUrl);
  const dir = path.dirname(file);
  if (file.endsWith('.ts')) {
    // nosemgrep: path-join-resolve-traversal -- stem validated above (no separator or '..'); dir is the caller's own
    return { entryPath: path.join(dir, `${stem}.ts`), nodeArgs: ['--import', 'tsx', ...capFlags] };
  }
  // nosemgrep: path-join-resolve-traversal -- stem validated above (no separator or '..'); dir is the caller's own
  return { entryPath: path.join(dir, `${stem}.js`), nodeArgs: [...capFlags] };
}

const CHILD_ENV_KEYS = ['PATH', 'HOME', 'LANG', 'TZ', 'NODE_ENV'] as const;

/** The allowlisted child environment (Node adds `NODE_CHANNEL_FD` itself). No secrets. */
export function childEnv(parentEnv: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const k of CHILD_ENV_KEYS) if (parentEnv[k] !== undefined) env[k] = parentEnv[k];
  return env;
}

/** `spawn` has no `execArgv`: node flags go in `args`; with prlimit the IPC fd is inherited across its `exec`. */
export function childSpawnPlan(
  entry: ChildEntry,
  opts: { prlimitPath?: string | null; asCapBytes?: number } = {},
): { cmd: string; args: string[] } {
  if (opts.prlimitPath && opts.asCapBytes) {
    return { cmd: opts.prlimitPath, args: [`--as=${opts.asCapBytes}`, '--', process.execPath, ...entry.nodeArgs, entry.entryPath] };
  }
  return { cmd: process.execPath, args: [...entry.nodeArgs, entry.entryPath] };
}

// ---------------------------------------------------------------------------------------------------------------
// Child stderr sanitising (appendix §E.6)
// ---------------------------------------------------------------------------------------------------------------

// CSI sequences (ESC [ ... final byte) and any other lone ESC-introduced byte.
const ANSI_RE = /\u001b\[[0-?]*[ -/]*[@-~]|\u001b[@-Z\\-_]/g;
const CONTROL_RE = /[\u0000-\u001f\u007f-\u009f]/g;

/** ANSI removed, remaining C0/DEL/C1 -> space, capped at `CHILD_STDERR_LINE_MAX`. */
export function sanitizeChildStderrLine(line: string): string {
  return line.replace(ANSI_RE, '').replace(CONTROL_RE, ' ').slice(0, CHILD_STDERR_LINE_MAX);
}

/** Collects at most `CHILD_STDERR_MAX_BYTES` and logs sanitised, prefixed lines; never returns them. */
class StderrSink {
  private bytes = 0;
  private pending = '';

  constructor(private readonly stem: string, private readonly log: (line: string) => void) {}

  push(chunk: Buffer): void {
    if (this.bytes >= CHILD_STDERR_MAX_BYTES) return;
    const room = CHILD_STDERR_MAX_BYTES - this.bytes;
    const slice = chunk.length > room ? chunk.subarray(0, room) : chunk;
    this.bytes += slice.length;
    this.pending += slice.toString('utf8');
    let nl: number;
    while ((nl = this.pending.indexOf('\n')) >= 0) {
      this.emit(this.pending.slice(0, nl));
      this.pending = this.pending.slice(nl + 1);
    }
  }

  flush(): void {
    if (this.pending.length > 0) this.emit(this.pending);
    this.pending = '';
  }

  private emit(line: string): void {
    const clean = sanitizeChildStderrLine(line);
    if (clean.trim().length === 0) return;
    this.log(`[child:${this.stem}] ${clean}`);
  }
}

// ---------------------------------------------------------------------------------------------------------------
// runIsolated: spawn, one-message IPC, watchdog (appendix §E.1, §E.7)
// ---------------------------------------------------------------------------------------------------------------

/** Fixed failure codes of the runner; every one of them is a transient partial reason. */
export type IsolatedFailureReason = 'timeout' | 'rss' | 'crash' | 'protocol';

export interface IsolatedFailure {
  status: 'partial';
  reason: IsolatedFailureReason;
}

export type IsolatedResult<T extends { status: string }> = T | IsolatedFailure;

// #437: every failure `runIsolated` settles itself is added here. A child reply is a fresh deserialised object and
// can never be a member, so membership (not shape) tells a runner failure from a child that sends `{ reason }`.
// No property is added to the object (equality checks on results stay unchanged).
const branded = new WeakSet<object>();

function runnerFailure(reason: IsolatedFailureReason): IsolatedFailure {
  const failure: IsolatedFailure = { status: 'partial', reason };
  branded.add(failure);
  return failure;
}

/** True only for a failure object `runIsolated` settled itself (pass it on by reference, never copied). */
export function isRunnerFailure(v: unknown): v is IsolatedFailure {
  return typeof v === 'object' && v !== null && branded.has(v);
}

/** Settle time between the accepted message and `disconnect()` (a second message in that window is `protocol`). */
const ACCEPT_SETTLE_MS = 20;

/** The status enums the parent accepts (appendix §E.1). */
export const TEXTLAYER_STATUSES: readonly string[] = ['ok', 'partial'];
export const COMPOSE_STATUSES: readonly string[] = ['ok', 'unreadable', 'over_cap'];

export interface RunIsolatedOptions {
  /** Log prefix `[child:<stem>]`. */
  stem: string;
  /** `TEXTLAYER_STATUSES` or `COMPOSE_STATUSES`. */
  allowedStatuses: readonly string[];
  /** SIGKILL after it; reason `timeout`. */
  timeoutMs: number;
  /** RSS watchdog cap (default `TEXTLAYER_RSS_CAP_BYTES`); reason `rss`. */
  rssCapBytes?: number;
  /** Watchdog period (default 250 ms). */
  rssPollMs?: number;
  /** `prlimit --as`: #437, the compose child only (`utils/prlimit.ts` `composeLimitOpts`); WASM children never. */
  prlimitPath?: string | null;
  asCapBytes?: number;
  /** Defaults to `BOOT_CWD`. */
  cwd?: string;
  /** Defaults to `childEnv(process.env)`. */
  env?: NodeJS.ProcessEnv;
  /** Defaults to `console.warn`; receives the sanitised stderr lines. */
  log?: (line: string) => void;
  /** Grace after `disconnect()` before SIGKILL (default 5 s); the accepted message is still returned. */
  exitGraceMs?: number;
  /** Tests only. */
  spawnImpl?: (cmd: string, args: string[], options: SpawnOptions) => ChildProcess;
}

function isAllowedMessage(msg: unknown, allowed: readonly string[]): msg is { status: string } {
  if (!msg || typeof msg !== 'object' || Array.isArray(msg)) return false;
  const status = (msg as { status?: unknown }).status;
  return typeof status === 'string' && allowed.includes(status);
}

function readRssBytes(pid: number): number | null {
  try {
    const text = fs.readFileSync(`/proc/${pid}/status`, 'utf8');
    const m = /VmRSS:\s+(\d+)\s+kB/.exec(text);
    return m ? Number(m[1]) * 1024 : null;
  } catch {
    return null;
  }
}

/**
 * Spawns the child, sends `request` as the one IPC message, accepts exactly one reply whose `status` is in
 * `allowedStatuses`, then disconnects and waits for the exit. A second message, an unknown status or a malformed
 * shape kills the child (`protocol`); an exit by signal or a non-zero exit before a reply is `crash`; the watchdog
 * and the timeout kill with `rss` and `timeout`. Nothing throws; stderr goes to `log` only (sanitised).
 */
export function runIsolated<T extends { status: string }>(
  entry: ChildEntry,
  request: unknown,
  opts: RunIsolatedOptions,
): Promise<IsolatedResult<T>> {
  const log = opts.log ?? ((line: string) => console.warn(line));
  const spawnImpl = opts.spawnImpl ?? nodeSpawn;
  const { cmd, args } = childSpawnPlan(entry, { prlimitPath: opts.prlimitPath, asCapBytes: opts.asCapBytes });
  const rssCap = opts.rssCapBytes ?? TEXTLAYER_RSS_CAP_BYTES;
  const stderr = new StderrSink(opts.stem, log);

  return new Promise<IsolatedResult<T>>((resolve) => {
    let settled = false;
    let accepted: T | null = null;
    let failure: IsolatedFailureReason | null = null;
    let timeoutTimer: NodeJS.Timeout | null = null;
    let graceTimer: NodeJS.Timeout | null = null;
    let disconnectTimer: NodeJS.Timeout | null = null;
    let watchdog: NodeJS.Timeout | null = null;
    let child: ChildProcess;

    const clearTimers = (): void => {
      if (timeoutTimer) clearTimeout(timeoutTimer);
      if (graceTimer) clearTimeout(graceTimer);
      if (disconnectTimer) clearTimeout(disconnectTimer);
      if (watchdog) clearInterval(watchdog);
      timeoutTimer = graceTimer = disconnectTimer = watchdog = null;
    };
    const settle = (result: IsolatedResult<T>): void => {
      if (settled) return;
      settled = true;
      clearTimers();
      stderr.flush();
      resolve(result);
    };
    const kill = (reason: IsolatedFailureReason): void => {
      if (accepted === null && failure === null) failure = reason;
      try {
        child.kill('SIGKILL');
      } catch {
        /* already gone */
      }
    };

    try {
      child = spawnImpl(cmd, args, {
        shell: false,
        cwd: opts.cwd ?? BOOT_CWD,
        stdio: ['ignore', 'ignore', 'pipe', 'ipc'],
        serialization: 'advanced',
        env: opts.env ?? childEnv(process.env),
      });
    } catch {
      settle(runnerFailure('crash'));
      return;
    }

    child.stderr?.on('data', (chunk: Buffer) => stderr.push(chunk));

    child.on('error', () => {
      kill('crash');
      settle(runnerFailure(failure ?? 'crash'));
    });

    child.on('message', (msg: unknown) => {
      if (accepted !== null) {
        // a second message
        failure = 'protocol';
        accepted = null;
        kill('protocol');
        return;
      }
      if (failure !== null) return;
      if (!isAllowedMessage(msg, opts.allowedStatuses)) {
        kill('protocol');
        return;
      }
      accepted = msg as T;
      // Disconnect on the next turn after a short settle so a second message the child already wrote is still
      // read (and refused as `protocol`) instead of being dropped with the channel.
      disconnectTimer = setTimeout(() => {
        if (child.connected) child.disconnect();
      }, ACCEPT_SETTLE_MS);
      graceTimer = setTimeout(() => kill('crash'), opts.exitGraceMs ?? 5_000);
      graceTimer.unref?.();
    });

    child.on('exit', (code, signal) => {
      if (failure !== null) {
        settle(runnerFailure(failure));
        return;
      }
      if (accepted !== null) {
        settle(accepted);
        return;
      }
      if (signal !== null || code !== 0) {
        settle(runnerFailure('crash'));
        return;
      }
      settle(runnerFailure('protocol'));
    });

    timeoutTimer = setTimeout(() => kill('timeout'), opts.timeoutMs);
    timeoutTimer.unref?.();
    if (child.pid !== undefined) {
      const pid = child.pid;
      watchdog = setInterval(() => {
        const rss = readRssBytes(pid);
        if (rss !== null && rss > rssCap) kill('rss');
      }, opts.rssPollMs ?? 250);
      watchdog.unref?.();
    }

    child.send(request as object, (err) => {
      if (err) kill('crash');
    });
  });
}

/**
 * The child side of the protocol, for every child entry (appendix §E.1, §E.7): writes `1000` to
 * `/proc/self/oom_score_adj` (errors ignored), exits at once without an IPC channel, answers the one request with
 * `handler`'s result and exits when the parent disconnects. A throwing handler exits non-zero (parent: `crash`).
 */
export function childMain<Req, Res extends { status: string }>(handler: (request: Req) => Promise<Res> | Res): void {
  try {
    fs.writeFileSync('/proc/self/oom_score_adj', '1000');
  } catch {
    /* unprivileged or not Linux */
  }
  if (typeof process.send !== 'function') {
    process.exit(0);
  }
  process.on('disconnect', () => process.exit(0));
  process.once('message', (request: unknown) => {
    void (async () => {
      let response: Res;
      try {
        response = await handler(request as Req);
      } catch {
        process.exit(1);
      }
      process.send!(response, (err: Error | null) => {
        if (err) process.exit(1);
      });
    })();
  });
}

// ---------------------------------------------------------------------------------------------------------------
// Import scheduler: per-import budget, per-job queue cap, shared semaphore (appendix §A, §E.4)
// ---------------------------------------------------------------------------------------------------------------

export type ScheduledResult<T> =
  | { status: 'ok'; value: T; waitedMs: number }
  | { status: 'skipped'; reason: 'queue_timeout' | 'budget' };

/**
 * One per import. `run(job)` takes a `childSemaphore` permit (wait capped per job, not cumulative), runs `job`
 * and counts only the held time against `TEXTLAYER_IMPORT_BUDGET_MS`. A queue timeout or an exhausted budget skips
 * that job and every later one (`partial`, reason `queue_timeout` / `budget`). `runChild` wraps `runIsolated` and
 * records its failure reasons; a child's own `{ status: 'partial', reasons }` reply is recorded too, only when it
 * passes the caller's `accept` check and only with `CHILD_PARTIAL_REASONS` (#437).
 */
export class ImportScheduler {
  readonly reasons = new Set<PartialReason>();
  private heldMsTotal = 0;
  private skipReason: 'queue_timeout' | 'budget' | null = null;
  private readonly budgetMs: number;
  private readonly queueWaitMs: number;
  private readonly semaphore: FifoSlot;

  constructor(opts: { budgetMs?: number; queueWaitMs?: number; semaphore?: FifoSlot } = {}) {
    this.budgetMs = opts.budgetMs ?? TEXTLAYER_IMPORT_BUDGET_MS;
    this.queueWaitMs = opts.queueWaitMs ?? TEXTLAYER_QUEUE_WAIT_PER_JOB_MS;
    this.semaphore = opts.semaphore ?? childSemaphore;
  }

  /** Child run time so far (semaphore wait excluded). */
  get heldMs(): number {
    return this.heldMsTotal;
  }

  get partial(): boolean {
    return this.reasons.size > 0;
  }

  get status(): 'ok' | 'partial' {
    return this.partial ? 'partial' : 'ok';
  }

  async run<T>(job: () => Promise<T> | T): Promise<ScheduledResult<T>> {
    if (this.skipReason !== null) return { status: 'skipped', reason: this.skipReason };
    if (this.heldMsTotal >= this.budgetMs) {
      this.skipReason = 'budget';
      this.reasons.add('budget');
      return { status: 'skipped', reason: 'budget' };
    }
    const result = await this.semaphore.run(async () => {
      const startedAt = Date.now();
      try {
        return await job();
      } finally {
        this.heldMsTotal += Date.now() - startedAt;
      }
    }, { waitMs: this.queueWaitMs });
    if (result.status === 'timeout') {
      this.skipReason = 'queue_timeout';
      this.reasons.add('queue_timeout');
      return { status: 'skipped', reason: 'queue_timeout' };
    }
    return { status: 'ok', value: result.value, waitedMs: result.waitedMs };
  }

  /**
   * `accept` (optional) is the caller's reply check (`isValidReply`); a child reply it rejects records nothing. A
   * runner failure is always recorded. The reply value is returned by reference (`isRunnerFailure` needs it).
   */
  async runChild<T extends { status: string }>(
    entry: ChildEntry,
    request: unknown,
    opts: RunIsolatedOptions,
    accept?: (reply: unknown) => boolean,
  ): Promise<ScheduledResult<IsolatedResult<T>>> {
    const scheduled = await this.run(() => runIsolated<T>(entry, request, opts));
    if (scheduled.status === 'ok' && (isRunnerFailure(scheduled.value) || !accept || accept(scheduled.value))) this.record(scheduled.value);
    return scheduled;
  }

  /**
   * Records the partial reasons of a child result: any `PartialReason` of a runner failure, only
   * `CHILD_PARTIAL_REASONS` of anything else (a child reply). At most `ALL_PARTIAL_REASONS.length` entries are read.
   */
  record(result: IsolatedResult<{ status: string; reasons?: unknown }>): void {
    if (result.status !== 'partial') return;
    const allowed = isRunnerFailure(result) ? isPartialReason : isChildPartialReason;
    if ('reason' in result && allowed(result.reason)) this.reasons.add(result.reason);
    if ('reasons' in result && Array.isArray(result.reasons)) {
      const n = Math.min(result.reasons.length, ALL_PARTIAL_REASONS.length);
      for (let i = 0; i < n; i++) {
        const r: unknown = result.reasons[i];
        if (allowed(r)) this.reasons.add(r);
      }
    }
  }
}
