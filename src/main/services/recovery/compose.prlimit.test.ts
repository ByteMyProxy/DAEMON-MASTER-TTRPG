// #437 item 2 opt-in check (milestone .omc/03_milestones/2026-12-08_issue-437-ralplan-review.md, "Decision on the
// opt-in real-compose prlimit test"): runs a real compose through the BUILT dist entry under
// `prlimit --as=COMPOSE_AS_CAP_BYTES` and reads the child's `/proc/<pid>/limits`.
// Opt-in only (`RUN_PRLIMIT_TESTS=1`, after `npm run build`): the default suite never runs a possibly stale dist build
// under RLIMIT_AS. When opted in, a missing prlimit or dist entry FAILS (never skips). It is never completion
// evidence for #437 (that is the unit tests, the measurement table and the container check).
import { spawn, type ChildProcess, type SpawnOptions } from 'child_process';
import { createHash } from 'crypto';
import fs from 'fs';
import path from 'path';
import { childSpawnPlan, COMPOSE_STATUSES, runIsolated } from '../../utils/isolatedChild.js';
import { PRLIMIT_PATH, _resetPrlimitForTests, _setPrlimitForTests, composeLimitOpts } from '../../utils/prlimit.js';
import { COMPOSE_AS_CAP_BYTES, COMPOSE_HEAP_MB } from './caps.js';
import { encodeTextlayerGz } from './codec.js';
import { picToken, type ComposeFileRequest, type ComposeResponse, type TextLine, type TextlayerFile } from './types.js';
import { RECOVERY_VERSION } from './version.js';

const RUN_PRLIMIT = process.env.RUN_PRLIMIT_TESTS === '1';
const DIST_ENTRY = path.resolve('dist/main/services/recovery/compose.child.js');
const NONCE = 'a1b2c3d4e5f60718';
const SHA = 'c'.repeat(64);
const T = (v: number): number => Math.round(v * 10);

function line(text: string, x: number, baseline: number, s: number): TextLine {
  const w = 5;
  return {
    seq: s, dir: 0, hidden: 0, bbox: [T(x), T(baseline - 8), T(x + text.length * w), T(baseline + 2)], text,
    chars: [...text].map((c, i) => ({ c, x0: T(x + i * w), x1: T(x + (i + 1) * w), baseline: T(baseline), size: T(10), flags: 0 })),
  };
}

describe.runIf(RUN_PRLIMIT)('compose child under prlimit --as (#437 item 2, opt-in RUN_PRLIMIT_TESTS=1)', () => {
  afterEach(() => _resetPrlimitForTests());

  it('the built compose child runs under --as=COMPOSE_AS_CAP_BYTES (Max address space in /proc/<pid>/limits) and answers ok', async () => {
    expect(fs.existsSync(PRLIMIT_PATH), `${PRLIMIT_PATH} missing`).toBe(true);
    expect(fs.existsSync(DIST_ENTRY), 'dist compose.child.js missing: run npm run build').toBe(true);
    const dir = fs.mkdtempSync(path.join(process.env.DATA_DIR!, 'prlimit437-'));
    const id = createHash('sha256').update('[EXAMPLE] grid').digest('hex');
    const lines: TextLine[] = [];
    let s = 0;
    for (let r = 0; r < 4; r++) for (let c = 0; c < 3; c++) lines.push(line(`EX${r}${c}`, 50 + 100 * c, 100 + 15 * r, s++));
    const file: TextlayerFile = {
      format: 1, pdf_sha256: SHA, nonce: NONCE, pages: [{ page: 1, width: T(612), height: T(792) }], status: 'ok', hidden_counts: {},
      regions: [{ id, page: 1, ordinal: 0, bbox: [T(40), T(80), T(560), T(200)], pageSize: [T(612), T(792)], placement: 'token', error: null, lines }],
    };
    const mdPath = path.join(dir, 'book.docling.md');
    const gzPath = path.join(dir, 'book.textlayer.json.gz');
    fs.writeFileSync(mdPath, `## Page 1\n\nAn [EXAMPLE] paragraph.\n\n${picToken(id)}\n\n`);
    fs.writeFileSync(gzPath, encodeTextlayerGz(file));
    const req: ComposeFileRequest = { mode: 'file', doclingMdPath: mdPath, gzPath, version: RECOVERY_VERSION, nonce: NONCE, expectSha: SHA };

    _setPrlimitForTests(PRLIMIT_PATH);
    const entry = { entryPath: DIST_ENTRY, nodeArgs: [`--max-old-space-size=${COMPOSE_HEAP_MB}`] };
    const limitOpts = composeLimitOpts(entry);
    expect(childSpawnPlan(entry, limitOpts).cmd).toBe(PRLIMIT_PATH);
    let limits = '';
    const spawnImpl = (cmd: string, args: string[], options: SpawnOptions): ChildProcess => {
      const child = spawn(cmd, args, options); // nosemgrep: detect-child-process -- test spy around the real spawn of the compose child
      // the reply arrives while the child is alive (it exits on disconnect)
      child.on('message', () => {
        limits = fs.readFileSync(`/proc/${child.pid}/limits`, 'utf8');
      });
      return child;
    };
    try {
      const r = await runIsolated<ComposeResponse>(entry, req, {
        ...limitOpts, timeoutMs: 60_000, stem: 'compose.child', allowedStatuses: COMPOSE_STATUSES, spawnImpl, log: () => undefined,
      });
      expect(r.status).toBe('ok');
      const m = /^Max address space\s+(\d+)\s+(\d+)\s+bytes/m.exec(limits);
      expect(m).not.toBeNull();
      expect(Number(m![1])).toBe(COMPOSE_AS_CAP_BYTES);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }, 60_000);
});
