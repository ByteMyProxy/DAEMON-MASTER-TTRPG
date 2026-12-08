// #273 Phase 0 tests (plan .omc/02_plans/resolved/issue-273.md Phase 0, appendix §A, §E).
// Expected values come from the plan, not from the code. Child fixtures are synthetic scripts written to the
// per-file DATA_DIR temp directory.
import { spawn, type ChildProcess, type SpawnOptions } from 'child_process';
import fs from 'fs';
import path from 'path';
import { pathToFileURL } from 'url';
import {
  BOOT_CWD, COMPOSE_STATUSES, FifoSlot, ImportScheduler, TEXTLAYER_STATUSES, childEnv, childSemaphore,
  childSpawnPlan, isRunnerFailure, resolveChildEntry, runIsolated, sanitizeChildStderrLine, type ChildEntry,
  type RunIsolatedOptions,
} from './isolatedChild.js';
import { ALL_PARTIAL_REASONS, CHILD_PARTIAL_REASONS, isChildPartialReason, isPartialReason } from '../services/recovery/types.js';
import { TEXTLAYER_IMPORT_BUDGET_MS, TEXTLAYER_QUEUE_WAIT_PER_JOB_MS } from '../services/recovery/caps.js';

const FIXTURE = `
process.on('disconnect', () => process.exit(0));
process.once('message', (m) => {
  switch (m.mode) {
    case 'echo': process.send({ status: 'ok', buf: m.buf }); break;
    case 'sleep': setTimeout(() => {}, 60000); break;
    case 'signal': process.kill(process.pid, 'SIGKILL'); break;
    case 'exitcode': process.exit(3);
    case 'double': process.send({ status: 'ok', n: 1 }); process.send({ status: 'ok', n: 2 }); break;
    case 'reply': process.send(m.reply); break;
    case 'stderr': process.stderr.write(m.text, () => process.send({ status: 'ok' })); break;
    case 'env': process.send({ status: 'ok', env: Object.keys(process.env), execArgv: process.execArgv, cwd: process.cwd() }); break;
    case 'quiet': process.exit(0);
  }
});
`;

const CHILD_MAIN_FIXTURE = (isolatedChildPath: string) => `
import { childMain } from ${JSON.stringify(isolatedChildPath)};
childMain(async (req) => ({ status: 'ok', seen: req.value }));
`;

let dir: string;
let entry: ChildEntry;
let tsEntry: ChildEntry;

beforeAll(() => {
  dir = fs.mkdtempSync(path.join(process.env.DATA_DIR!, 'child-'));
  const fixturePath = path.join(dir, 'fixture.child.mjs');
  fs.writeFileSync(fixturePath, FIXTURE);
  entry = { entryPath: fixturePath, nodeArgs: [] };
  const tsPath = path.join(dir, 'main.child.mts');
  fs.writeFileSync(tsPath, CHILD_MAIN_FIXTURE(path.resolve('src/main/utils/isolatedChild.ts')));
  tsEntry = { entryPath: tsPath, nodeArgs: ['--import', 'tsx'] };
});

afterAll(() => {
  fs.rmSync(dir, { recursive: true, force: true });
});

afterEach(() => {
  vi.useRealTimers();
  childSemaphore._reset();
});

function opts(over: Partial<RunIsolatedOptions> = {}): RunIsolatedOptions {
  return { stem: 'fx', allowedStatuses: TEXTLAYER_STATUSES, timeoutMs: 10_000, log: () => undefined, ...over };
}

describe('runIsolated (#273 P0)', () => {
  it("resolveChildEntry from a .ts module returns { entryPath: '<dir>/<stem>.ts', nodeArgs: ['--import', 'tsx', ...caps] }", () => {
    const url = pathToFileURL('/srv/app/src/main/services/pdf/textlayer/runTextLayer.ts').href;
    expect(resolveChildEntry(url, 'textlayer.child', ['--max-old-space-size=512'])).toEqual({
      entryPath: '/srv/app/src/main/services/pdf/textlayer/textlayer.child.ts',
      nodeArgs: ['--import', 'tsx', '--max-old-space-size=512'],
    });
  });

  it("resolveChildEntry from a .js module returns { entryPath: '<dir>/<stem>.js', nodeArgs } with only the caps flags", () => {
    const url = pathToFileURL('/app/dist/main/services/recovery/compose.js').href;
    expect(resolveChildEntry(url, 'compose.child', ['--max-old-space-size=1024'])).toEqual({
      entryPath: '/app/dist/main/services/recovery/compose.child.js',
      nodeArgs: ['--max-old-space-size=1024'],
    });
    expect(resolveChildEntry(url, 'compose.child').nodeArgs).toEqual([]);
  });

  it('resolveChildEntry rejects a stem that is a path (separator, ..) so the entry stays a sibling module', () => {
    const url = pathToFileURL('/app/dist/main/services/recovery/compose.js').href;
    for (const stem of ['../server', 'a/b', '..', 'x\\y', '', '/etc/passwd']) {
      expect(() => resolveChildEntry(url, stem)).toThrow('invalid stem');
    }
  });

  it('passes node flags in the spawn args with shell:false (spawn has no execArgv): without prlimit cmd = process.execPath, args = [...nodeArgs, entryPath]', async () => {
    const e = { entryPath: entry.entryPath, nodeArgs: ['--max-old-space-size=64'] };
    expect(childSpawnPlan(e)).toEqual({ cmd: process.execPath, args: ['--max-old-space-size=64', entry.entryPath] });
    let seen: { cmd: string; args: string[]; options: SpawnOptions } | null = null;
    const spawnImpl = (cmd: string, args: string[], options: SpawnOptions): ChildProcess => {
      seen = { cmd, args, options };
      return spawn(cmd, args, options); // nosemgrep: detect-child-process -- test spy around the real spawn of the fixture child
    };
    const r = await runIsolated(e, { mode: 'env' }, opts({ spawnImpl }));
    expect(r).toMatchObject({ status: 'ok', execArgv: ['--max-old-space-size=64'] });
    expect(seen!.cmd).toBe(process.execPath);
    expect(seen!.args).toEqual(['--max-old-space-size=64', entry.entryPath]);
    expect(seen!.options.shell).toBe(false);
    expect(seen!.options.stdio).toEqual(['ignore', 'ignore', 'pipe', 'ipc']);
    expect(seen!.options.serialization).toBe('advanced');
    expect('execArgv' in seen!.options).toBe(false);
  });

  it("with prlimit enabled, cmd = '/usr/bin/prlimit' and args = ['--as=<n>', '--', process.execPath, ...nodeArgs, entryPath]", () => {
    const e = { entryPath: '/app/dist/x.child.js', nodeArgs: ['--max-old-space-size=512'] };
    expect(childSpawnPlan(e, { prlimitPath: '/usr/bin/prlimit', asCapBytes: 3 * 1024 * 1024 * 1024 })).toEqual({
      cmd: '/usr/bin/prlimit',
      args: ['--as=3221225472', '--', process.execPath, '--max-old-space-size=512', '/app/dist/x.child.js'],
    });
    expect(childSpawnPlan(e, { prlimitPath: null, asCapBytes: 1 }).cmd).toBe(process.execPath);
  });

  it('spawns with cwd equal to the repo root (process.cwd() at boot)', async () => {
    expect(BOOT_CWD).toBe(process.cwd());
    const r = await runIsolated(entry, { mode: 'env' }, opts());
    expect(r).toMatchObject({ status: 'ok', cwd: fs.realpathSync(BOOT_CWD) });
  });

  it('never inherits the parent execArgv (a parent flag is absent from the child process.execArgv)', async () => {
    const r = await runIsolated(entry, { mode: 'env' }, opts()) as { status: string; execArgv: string[] };
    expect(r.status).toBe('ok');
    expect(r.execArgv).toEqual([]);
    for (const flag of process.execArgv) expect(r.execArgv).not.toContain(flag);
  });

  it('passes only the allowlisted env (PATH, HOME, LANG, TZ, NODE_ENV): a parent ADMIN_TOKEN is absent in the child', async () => {
    const before = process.env.ADMIN_TOKEN;
    process.env.ADMIN_TOKEN = 'not-a-real-token';
    try {
      expect(Object.keys(childEnv(process.env))).not.toContain('ADMIN_TOKEN');
      const r = await runIsolated(entry, { mode: 'env' }, opts()) as { status: string; env: string[] };
      expect(r.status).toBe('ok');
      expect(r.env).not.toContain('ADMIN_TOKEN');
      expect(r.env).not.toContain('DATA_DIR');
      for (const k of r.env) expect(['PATH', 'HOME', 'LANG', 'TZ', 'NODE_ENV', 'NODE_CHANNEL_FD', 'NODE_CHANNEL_SERIALIZATION_MODE']).toContain(k);
    } finally {
      if (before === undefined) delete process.env.ADMIN_TOKEN; else process.env.ADMIN_TOKEN = before;
    }
  });

  it("resolves { status: 'partial', reason: 'timeout' } when the child exceeds its timeout, and the child is gone", async () => {
    let child: ChildProcess | null = null;
    const spawnImpl = (cmd: string, args: string[], options: SpawnOptions) => (child = spawn(cmd, args, options)); // nosemgrep: detect-child-process -- test spy around the real spawn of the fixture child
    const r = await runIsolated(entry, { mode: 'sleep' }, opts({ timeoutMs: 300, spawnImpl }));
    expect(r).toEqual({ status: 'partial', reason: 'timeout' });
    expect(child!.exitCode !== null || child!.signalCode !== null).toBe(true);
    expect(() => process.kill(child!.pid!, 0)).toThrow();
  });

  it("resolves { status: 'partial', reason: 'crash' } when the child exits by signal (appendix §A: 'crash' is the exit-by-signal or non-zero reason), without throwing", async () => {
    const r = await runIsolated(entry, { mode: 'signal' }, opts());
    expect(r).toEqual({ status: 'partial', reason: 'crash' });
  });

  it('moves a Buffer over IPC with advanced serialization (a 1 MiB buffer arrives byte-identical)', async () => {
    const buf = Buffer.alloc(1024 * 1024);
    for (let i = 0; i < buf.length; i++) buf[i] = (i * 7) & 0xff;
    const r = await runIsolated(entry, { mode: 'echo', buf }, opts()) as { status: string; buf: Buffer | Uint8Array };
    expect(r.status).toBe('ok');
    expect(Buffer.from(r.buf).equals(buf)).toBe(true);
  });
});

describe('IPC protocol (#273 P0, appendix §E.1)', () => {
  it('accepts exactly one message with an allowed status, then disconnects; the child exits on disconnect (exit code 0)', async () => {
    let child: ChildProcess | null = null;
    const exit = new Promise<{ code: number | null; signal: string | null }>((resolve) => {
      const spawnImpl = (cmd: string, args: string[], options: SpawnOptions) => {
        child = spawn(cmd, args, options); // nosemgrep: detect-child-process -- test spy around the real spawn of the fixture child
        child.on('exit', (code, signal) => resolve({ code, signal }));
        return child;
      };
      void runIsolated(tsEntry, { value: 42 }, opts({ spawnImpl, stem: 'main' })).then((r) => {
        expect(r).toEqual({ status: 'ok', seen: 42 });
        expect(child!.connected).toBe(false);
      });
    });
    expect(await exit).toEqual({ code: 0, signal: null });
  }, 30_000);

  it("a second message from the child kills it and resolves { status: 'partial', reason: 'protocol' }", async () => {
    const r = await runIsolated(entry, { mode: 'double' }, opts());
    expect(r).toEqual({ status: 'partial', reason: 'protocol' });
  });

  it("an unknown status value ('done') kills the child and resolves { status: 'partial', reason: 'protocol' }", async () => {
    expect(await runIsolated(entry, { mode: 'reply', reply: { status: 'done' } }, opts())).toEqual({ status: 'partial', reason: 'protocol' });
    expect(await runIsolated(entry, { mode: 'reply', reply: 'ok' }, opts())).toEqual({ status: 'partial', reason: 'protocol' });
    expect(await runIsolated(entry, { mode: 'reply', reply: ['ok'] }, opts())).toEqual({ status: 'partial', reason: 'protocol' });
    // exit 0 without any message is a protocol failure too; a non-zero exit is a crash
    expect(await runIsolated(entry, { mode: 'quiet' }, opts())).toEqual({ status: 'partial', reason: 'protocol' });
    expect(await runIsolated(entry, { mode: 'exitcode' }, opts())).toEqual({ status: 'partial', reason: 'crash' });
    expect(await runIsolated({ entryPath: path.join(dir, 'missing.mjs'), nodeArgs: [] }, {}, opts())).toEqual({ status: 'partial', reason: 'crash' });
  });
});

describe('child stderr (#273 P0, appendix §E.6)', () => {
  it("logs stderr sanitised: '\\u001b[31mFAKE\\u001b[0m\\rline' is logged as '[child:<stem>] FAKE line' (ANSI removed, control chars -> space)", async () => {
    expect(sanitizeChildStderrLine('\u001b[31mFAKE\u001b[0m\rline')).toBe('FAKE line');
    const lines: string[] = [];
    const r = await runIsolated(entry, { mode: 'stderr', text: '\u001b[31mFAKE\u001b[0m\rline' }, opts({ log: (l) => lines.push(l) }));
    expect(r).toEqual({ status: 'ok' });
    expect(lines).toEqual(['[child:fx] FAKE line']);
  });

  it('caps each stderr line at 512 chars and total stderr at 8 KiB', async () => {
    const lines: string[] = [];
    const text = 'y'.repeat(600) + '\n' + Array.from({ length: 2000 }, () => 'q'.repeat(10)).join('\n');
    const r = await runIsolated(entry, { mode: 'stderr', text }, opts({ log: (l) => lines.push(l) }));
    expect(r).toEqual({ status: 'ok' });
    expect(lines[0]).toBe('[child:fx] ' + 'y'.repeat(512));
    for (const l of lines) expect(l.length).toBeLessThanOrEqual('[child:fx] '.length + 512);
    // 8192 bytes: 601 for the first line, then 11 bytes per 'q' line -> at most 690 more lines
    expect(lines.length).toBeLessThanOrEqual(1 + 691);
    expect(lines.length).toBeGreaterThanOrEqual(1 + 689);
  });

  it('never returns stderr in the result object (no key contains stderr text)', async () => {
    const r = await runIsolated(entry, { mode: 'stderr', text: 'SECRET-STDERR-TEXT\n' }, opts());
    expect(JSON.stringify(r)).not.toContain('SECRET-STDERR-TEXT');
    expect(r).toEqual({ status: 'ok' });
  });
});

/** A job that blocks until released, for the scheduler tests. */
function blocker(): { job: () => Promise<void>; release: () => void; started: Promise<void> } {
  let release!: () => void;
  let markStarted!: () => void;
  const gate = new Promise<void>((r) => { release = r; });
  const started = new Promise<void>((r) => { markStarted = r; });
  return { job: () => { markStarted(); return gate; }, release, started };
}

describe('shared child semaphore and budget (#273 P0, appendix §A, §E.4)', () => {
  afterEach(() => vi.useRealTimers());

  it('a compose job waits for a running text-layer job: one recovery child process at a time across both kinds', async () => {
    const textLayer = new ImportScheduler();
    const compose = new ImportScheduler();
    const first = blocker();
    const p1 = textLayer.run(first.job);
    await first.started;
    const composeStarted = vi.fn();
    const p2 = compose.run(async () => { composeStarted(); return 'composed'; });
    await new Promise((r) => setTimeout(r, 20));
    expect(composeStarted).not.toHaveBeenCalled();
    expect(childSemaphore.holders).toBe(1);
    expect(childSemaphore.queueLength).toBe(1);
    first.release();
    await p1;
    expect(await p2).toMatchObject({ status: 'ok', value: 'composed' });
    expect(childSemaphore.holders).toBe(0);
  });

  it('serves waiting jobs FIFO (two imports interleave chunk by chunk: order A1, B1, A2, B2)', async () => {
    const order: string[] = [];
    const a = new ImportScheduler();
    const b = new ImportScheduler();
    const first = blocker();
    const hold = a.run(first.job);
    await first.started;
    const step = (label: string) => async () => { order.push(label); await new Promise((r) => setTimeout(r, 1)); };
    const runs = [a.run(step('A1')), b.run(step('B1')), a.run(step('A2')), b.run(step('B2'))];
    expect(childSemaphore.queueLength).toBe(4);
    first.release();
    await hold;
    await Promise.all(runs);
    expect(order).toEqual(['A1', 'B1', 'A2', 'B2']);
  });

  it("semaphore wait is excluded from TEXTLAYER_IMPORT_BUDGET_MS: budget 1 s, 2 s wait, 0.5 s run -> status 'ok'", async () => {
    vi.useFakeTimers();
    expect(TEXTLAYER_IMPORT_BUDGET_MS).toBe(900_000);
    const semaphore = new FifoSlot('childSemaphore', TEXTLAYER_QUEUE_WAIT_PER_JOB_MS);
    const other = new ImportScheduler({ semaphore });
    const mine = new ImportScheduler({ semaphore, budgetMs: 1000 });
    const hold = blocker();
    const holding = other.run(hold.job);
    await hold.started;
    const job = mine.run(() => new Promise<string>((r) => setTimeout(() => r('ran'), 500)));
    await vi.advanceTimersByTimeAsync(2000);
    hold.release();
    await holding;
    await vi.advanceTimersByTimeAsync(500);
    expect(await job).toMatchObject({ status: 'ok', value: 'ran', waitedMs: 2000 });
    expect(mine.heldMs).toBe(500);
    expect(mine.status).toBe('ok');
    // the budget counts held time only: the next job is admitted (500 < 1000), the one after that is skipped
    await vi.advanceTimersByTimeAsync(0);
    const second = mine.run(() => new Promise<string>((r) => setTimeout(() => r('two'), 600)));
    await vi.advanceTimersByTimeAsync(600);
    expect((await second).status).toBe('ok');
    expect(await mine.run(async () => 'three')).toEqual({ status: 'skipped', reason: 'budget' });
    expect([...mine.reasons]).toEqual(['budget']);
  });

  it("a single job waiting longer than TEXTLAYER_QUEUE_WAIT_PER_JOB_MS (10 min; test cap 1 s, wait 1.5 s) skips that job and the import's remaining chunks with reason 'queue_timeout'", async () => {
    vi.useFakeTimers();
    expect(TEXTLAYER_QUEUE_WAIT_PER_JOB_MS).toBe(600_000);
    const semaphore = new FifoSlot('childSemaphore', 1000);
    const other = new ImportScheduler({ semaphore });
    const mine = new ImportScheduler({ semaphore, queueWaitMs: 1000 });
    const hold = blocker();
    const holding = other.run(hold.job);
    await hold.started;
    const chunk1 = vi.fn(async () => 'c1');
    const job = mine.run(chunk1);
    await vi.advanceTimersByTimeAsync(1500);
    expect(await job).toEqual({ status: 'skipped', reason: 'queue_timeout' });
    hold.release();
    await holding;
    const chunk2 = vi.fn(async () => 'c2');
    expect(await mine.run(chunk2)).toEqual({ status: 'skipped', reason: 'queue_timeout' });
    expect(chunk1).not.toHaveBeenCalled();
    expect(chunk2).not.toHaveBeenCalled();
    expect(mine.status).toBe('partial');
    expect([...mine.reasons]).toEqual(['queue_timeout']);
    expect(semaphore.holders).toBe(0);
  });

  it('the queue cap is per job, not cumulative: 20 jobs each waiting 0.9 s under a 1 s per-job cap -> status ok (18 s total wait)', async () => {
    vi.useFakeTimers();
    const semaphore = new FifoSlot('childSemaphore', 1000);
    const other = new ImportScheduler({ semaphore });
    const mine = new ImportScheduler({ semaphore, queueWaitMs: 1000 });
    let totalWait = 0;
    for (let i = 0; i < 20; i++) {
      const hold = blocker();
      const holding = other.run(hold.job);
      await hold.started;
      const job = mine.run(async () => i);
      await vi.advanceTimersByTimeAsync(900);
      hold.release();
      await holding;
      const r = await job;
      expect(r).toMatchObject({ status: 'ok', value: i, waitedMs: 900 });
      if (r.status === 'ok') totalWait += r.waitedMs;
    }
    expect(totalWait).toBe(18_000);
    expect(mine.status).toBe('ok');
  });

  it('with N = 3 live imports a job waits behind at most N-1 = 2 jobs (FIFO; queue position <= 2)', async () => {
    const semaphore = new FifoSlot('childSemaphore', TEXTLAYER_QUEUE_WAIT_PER_JOB_MS);
    const imports = [new ImportScheduler({ semaphore }), new ImportScheduler({ semaphore }), new ImportScheduler({ semaphore })];
    let maxQueue = 0;
    const jobs: Promise<unknown>[] = [];
    for (let round = 0; round < 3; round++) {
      for (const imp of imports) {
        jobs.push(imp.run(async () => {
          maxQueue = Math.max(maxQueue, semaphore.queueLength);
          await new Promise((r) => setTimeout(r, 1));
        }));
      }
      await Promise.all(jobs.splice(0, jobs.length));
    }
    expect(maxQueue).toBeLessThanOrEqual(2);
  });

  it("an exit by signal or a non-zero exit is recorded with the transient partial reason 'crash'", async () => {
    const s = new ImportScheduler();
    const r1 = await s.runChild(entry, { mode: 'signal' }, opts());
    expect(r1).toMatchObject({ status: 'ok', value: { status: 'partial', reason: 'crash' } });
    const r2 = await s.runChild(entry, { mode: 'exitcode' }, opts());
    expect(r2).toMatchObject({ status: 'ok', value: { status: 'partial', reason: 'crash' } });
    expect([...s.reasons]).toEqual(['crash']);
    expect(s.status).toBe('partial');
    // a child's own partial reply is recorded too
    await s.runChild(entry, { mode: 'reply', reply: { status: 'partial', reasons: ['pages'] } }, opts());
    expect([...s.reasons]).toEqual(['crash', 'pages']);
  });
});

describe('iteration-9 child semaphore (#273 P0, architect iteration 8 fixes 1 and 3)', () => {
  it("a nested childSemaphore acquire inside a held permit (AsyncLocalStorage holder token) throws synchronously 'childSemaphore: nested acquire' before enqueuing; queue length stays 0 and holder count stays 1", async () => {
    await childSemaphore.run(async () => {
      expect(() => childSemaphore.acquire()).toThrow('childSemaphore: nested acquire');
      expect(childSemaphore.queueLength).toBe(0);
      expect(childSemaphore.holders).toBe(1);
      const s = new ImportScheduler();
      await expect(s.run(async () => 'x')).rejects.toThrow('childSemaphore: nested acquire');
    });
    expect(childSemaphore.holders).toBe(0);
  });

  it("a compose child answering { status: 'over_cap' } is accepted by the IPC protocol (resolves status 'over_cap', not { status: 'partial', reason: 'protocol' })", async () => {
    expect(COMPOSE_STATUSES).toEqual(['ok', 'unreadable', 'over_cap']);
    const r = await runIsolated(entry, { mode: 'reply', reply: { status: 'over_cap' } }, opts({ allowedStatuses: COMPOSE_STATUSES }));
    expect(r).toEqual({ status: 'over_cap' });
    const u = await runIsolated(entry, { mode: 'reply', reply: { status: 'unreadable' } }, opts({ allowedStatuses: COMPOSE_STATUSES }));
    expect(u).toEqual({ status: 'unreadable' });
  });

  it("a text-layer child answering { status: 'over_cap' } is still a protocol error (text-layer enum stays ok|partial)", async () => {
    expect(TEXTLAYER_STATUSES).toEqual(['ok', 'partial']);
    const r = await runIsolated(entry, { mode: 'reply', reply: { status: 'over_cap' } }, opts({ allowedStatuses: TEXTLAYER_STATUSES }));
    expect(r).toEqual({ status: 'partial', reason: 'protocol' });
  });
});

describe('iteration-10 child semaphore token (#273 P0, architect iteration 9 fix 4)', () => {
  it("a continuation started inside a held childSemaphore permit that acquires after the permit was released (store.held === false) does not throw 'childSemaphore: nested acquire' and is granted", async () => {
    let released!: () => void;
    const gate = new Promise<void>((r) => { released = r; });
    let later!: Promise<unknown>;
    await childSemaphore.run(async () => {
      later = gate.then(() => childSemaphore.run(async () => 'again'));
    });
    expect(childSemaphore.heldByCurrentContext).toBe(false);
    released();
    expect(await later).toMatchObject({ status: 'ok', value: 'again' });
    expect(childSemaphore.holders).toBe(0);
  });

  it("an acquire while the permit is still held (store.held === true) still throws 'childSemaphore: nested acquire' before enqueuing; queue length stays 0", async () => {
    await childSemaphore.run(async () => {
      await new Promise((r) => setTimeout(r, 5));
      expect(childSemaphore.heldByCurrentContext).toBe(true);
      expect(() => childSemaphore.acquire()).toThrow('childSemaphore: nested acquire');
      expect(childSemaphore.queueLength).toBe(0);
    });
  });
});

// #437 item 1 (plan .omc/02_plans/resolved/issue-437.md Phase 1): runner failures are branded by provenance; a
// child reply is recorded only when it passes the caller's check, and only with child partial reasons.
describe('runner-failure provenance and reason allowlist (#437 item 1)', () => {
  it('a runner timeout or crash is a runner failure; a child reply of the same shape is not', async () => {
    const t = await runIsolated(entry, { mode: 'sleep' }, opts({ timeoutMs: 200 }));
    expect(t).toEqual({ status: 'partial', reason: 'timeout' });
    expect(isRunnerFailure(t)).toBe(true);
    const c = await runIsolated(entry, { mode: 'signal' }, opts());
    expect(isRunnerFailure(c)).toBe(true);
    const forged = await runIsolated(entry, { mode: 'reply', reply: { status: 'partial', reason: 'crash' } }, opts());
    expect(forged).toEqual({ status: 'partial', reason: 'crash' });
    expect(isRunnerFailure(forged)).toBe(false);
    expect(isRunnerFailure(null)).toBe(false);
    expect(isRunnerFailure('timeout')).toBe(false);
  });

  it("a child reply carrying a runner reason ('crash') is not recorded; a real runner crash still is (regression guard)", async () => {
    const s = new ImportScheduler();
    await s.runChild(entry, { mode: 'reply', reply: { status: 'partial', reason: 'crash' } }, opts());
    expect([...s.reasons]).toEqual([]);
    await s.runChild(entry, { mode: 'signal' }, opts());
    expect([...s.reasons]).toEqual(['crash']);
  });

  it('records only child partial reasons from a child reply (unknown and transient strings dropped)', async () => {
    const s = new ImportScheduler();
    await s.runChild(entry, { mode: 'reply', reply: { status: 'partial', reasons: ['bogus', 'x'.repeat(10_000), 'timeout', 'lines'] } }, opts());
    expect([...s.reasons]).toEqual(['lines']);
  });

  it('records nothing from a child reply the caller check rejects', async () => {
    const s = new ImportScheduler();
    await s.runChild(entry, { mode: 'reply', reply: { status: 'partial', reasons: ['pages'] } }, opts(), () => false);
    expect([...s.reasons]).toEqual([]);
    await s.runChild(entry, { mode: 'reply', reply: { status: 'partial', reasons: ['pages'] } }, opts(), () => true);
    expect([...s.reasons]).toEqual(['pages']);
  });

  it('record of 100 copies of one reason adds one entry (a Set; regression guard)', () => {
    const s = new ImportScheduler();
    s.record({ status: 'partial', reasons: Array.from({ length: 100 }, () => 'lines') });
    expect([...s.reasons]).toEqual(['lines']);
  });

  it('partial reason lists: CHILD_PARTIAL_REASONS are the 5 child cap reasons, all members of ALL_PARTIAL_REASONS', () => {
    expect([...CHILD_PARTIAL_REASONS].sort()).toEqual(['chars', 'lines', 'pages', 'regions', 'response']);
    for (const r of CHILD_PARTIAL_REASONS) expect(isPartialReason(r)).toBe(true);
    expect(isPartialReason('bogus')).toBe(false);
    expect(isChildPartialReason('crash')).toBe(false);
    expect(isChildPartialReason('response')).toBe(true);
    expect(ALL_PARTIAL_REASONS).toHaveLength(14);
  });
});
