/**
 * #437 Phase 2 measurement worker (test-only, committed so the recorded numbers in
 * `.omc/state/issue-437-measurements.md` can be re-run).
 *
 *   npm run build
 *   node --import tsx src/main/services/recovery/__fixtures__/composeAsWorker.mts [import|file] [asGiB|none] [regions|max] [reserveMiB]
 *
 * Builds the largest compose request the caps allow from invented `[EXAMPLE]` data (no RTG text, never `./data`):
 * a Docling md just under `COMPOSE_DOCLING_MD_MAX_BYTES` (1000 `## Page N` pages, one `dm:pic` token per region) and
 * `MAX_REGIONS_PER_BOOK` grid regions (each line with chars) whose encoded JSON fills `TEXTLAYER_BOOK_MAX_BYTES`.
 * It spawns the BUILT entry `dist/main/services/recovery/compose.child.js` with `--max-old-space-size=COMPOSE_HEAP_MB`,
 * directly or under `/usr/bin/prlimit --as=<asGiB GiB> --` (prlimit execs node: same pid), sends the request and, when
 * the reply arrives (the child is still alive and waits for the disconnect), reads VmPeak and VmHWM from
 * `/proc/<child pid>/status`, then disconnects. Prints one JSON line.
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { encodeRegion, encodeTextlayerGz } from '../codec.js';
import { COMPOSE_DOCLING_MD_MAX_BYTES, COMPOSE_HEAP_MB, MAX_RECOVERY_PAGES, MAX_REGIONS_PER_BOOK, TEXTLAYER_BOOK_MAX_BYTES } from '../caps.js';
import { picToken, type ComposeFileRequest, type ComposeImportRequest, type PageSize, type RegionRecord, type TextLine, type TextlayerFile } from '../types.js';
import { RECOVERY_VERSION } from '../version.js';

const [modeArg = 'import', asArg = 'none', regionsArg, reserveArg] = process.argv.slice(2);
const mode = modeArg === 'file' ? 'file' : 'import';
const asBytes = asArg === 'none' ? null : Math.round(Number(asArg) * 1024 * 1024 * 1024);
const regionCount = regionsArg && regionsArg !== 'max' ? Number(regionsArg) : MAX_REGIONS_PER_BOOK;
/** Bytes kept free under the md cap (MiB): with a small reserve the composed md exceeds MAX_INDEX_MD_BYTES (`over_cap`, md not sent). */
const reserveBytes = Math.round(Number(reserveArg ?? '0.0625') * 1024 * 1024);
const NONCE = 'e1a2b3c4d5e6f708';
const SHA = 'e'.repeat(64);
const T = (v: number): number => Math.round(v * 10);
const entryPath = path.resolve('dist/main/services/recovery/compose.child.js');
if (!fs.existsSync(entryPath)) throw new Error('run npm run build first (dist compose.child.js missing)');

let seq = 0;
function line(text: string, x: number, baseline: number): TextLine {
  const size = 9;
  const w = 0.5 * size;
  return {
    seq: seq++, dir: 0, hidden: 0,
    bbox: [T(x), T(baseline - 0.8 * size), T(x + Math.max(1, text.length) * w), T(baseline + 0.2 * size)],
    text,
    chars: [...text].map((c, i) => ({ c, x0: T(x + i * w), x1: T(x + (i + 1) * w), baseline: T(baseline), size: T(size), flags: 0 })),
  };
}

/** A grid region of invented `[EXAMPLE]` cells; `rows` grows until the encoded size reaches `targetBytes`. */
function gridRegion(n: number, page: number, rows: number): RegionRecord {
  const lines: TextLine[] = [];
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < 4; c++) lines.push(line(r === 0 ? `EXAMPLE${c}` : `Ex${n}-${r}-${c}`, 50 + 110 * c, 100 + 12 * r));
  }
  const id = n.toString(16).padStart(64, '0');
  return { id, page, ordinal: n, bbox: [T(40), T(80), T(560), T(100 + 12 * rows)], pageSize: [T(612), T(792)], placement: 'token', error: null, lines };
}

const pages = Math.min(MAX_RECOVERY_PAGES, 1000);
const perRegionBudget = Math.floor((TEXTLAYER_BOOK_MAX_BYTES * 0.97) / regionCount);
let rows = 2;
while (JSON.stringify(encodeRegion(gridRegion(regionCount, 1, rows + 1))).length <= perRegionBudget && rows < 200) rows++;
const regions: RegionRecord[] = [];
for (let i = 0; i < regionCount; i++) regions.push(gridRegion(i + 1, 1 + (i % pages), rows));
const pageSizes: PageSize[] = Array.from({ length: pages }, (_, i) => ({ page: i + 1, width: T(612), height: T(792) }));
const file: TextlayerFile = { format: 1, pdf_sha256: SHA, nonce: NONCE, pages: pageSizes, status: 'ok', hidden_counts: {}, regions };

// Docling md: per page a marker, its region tokens and invented filler prose, total just under the md cap.
const byPage = new Map<number, string[]>();
for (const r of regions) (byPage.get(r.page) ?? byPage.set(r.page, []).get(r.page)!).push(r.id);
const head = (p: number): string => `## Page ${p}\n\n${(byPage.get(p) ?? []).map((id) => `${picToken(id)}\n\n`).join('')}`;
const heads = Array.from({ length: pages }, (_, i) => head(i + 1));
const headBytes = heads.reduce((s, h) => s + Buffer.byteLength(h), 0);
const fillerPerPage = Math.floor((COMPOSE_DOCLING_MD_MAX_BYTES - reserveBytes - headBytes) / pages);
const sentence = 'An [EXAMPLE] paragraph of invented prose about a fictional market stall and its opening hours. ';
const filler = (sentence.repeat(Math.ceil(fillerPerPage / sentence.length)).slice(0, fillerPerPage - 2)) + '\n\n';
const md = heads.map((h) => h + filler).join('');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'compose437-'));
const mdPath = path.join(dir, 'book.docling.md');
fs.writeFileSync(mdPath, md);
const gzPath = path.join(dir, 'book.textlayer.json.gz');
const encodedRegions = regions.map((r) => encodeRegion(r));
const encodedBytes = encodedRegions.reduce((s, r) => s + JSON.stringify(r).length, 0);
let request: ComposeImportRequest | ComposeFileRequest;
if (mode === 'file') {
  fs.writeFileSync(gzPath, encodeTextlayerGz(file));
  request = { mode: 'file', doclingMdPath: mdPath, gzPath, version: RECOVERY_VERSION, nonce: NONCE, expectSha: SHA };
} else {
  request = {
    mode: 'import', doclingMdPath: mdPath, header: { pdf_sha256: SHA, nonce: NONCE, status: 'ok', hidden_counts: {} },
    pages: pageSizes, regions: encodedRegions, gzTmpPath: `${gzPath}.tmp`, version: RECOVERY_VERSION, nonce: NONCE,
  };
}

const nodeArgs = [`--max-old-space-size=${COMPOSE_HEAP_MB}`, entryPath];
const cmd = asBytes === null ? process.execPath : '/usr/bin/prlimit';
const args = asBytes === null ? nodeArgs : [`--as=${asBytes}`, '--', process.execPath, ...nodeArgs];
const started = Date.now();
const child = spawn(cmd, args, { shell: false, stdio: ['ignore', 'ignore', 'pipe', 'ipc'], serialization: 'advanced', env: { PATH: process.env.PATH } });
let stderr = '';
child.stderr!.on('data', (b: Buffer) => { if (stderr.length < 2000) stderr += b.toString(); });
let out: Record<string, unknown> = {};
const kib = (re: RegExp, text: string): number | null => {
  const m = re.exec(text);
  return m ? Number(m[1]) : null;
};
const GiB = (k: number | null): number | null => (k === null ? null : Math.round((k / (1024 * 1024)) * 1000) / 1000);
child.on('message', (msg: { status?: string; md?: string }) => {
  const status = fs.readFileSync(`/proc/${child.pid}/status`, 'utf8');
  out = {
    reply: msg?.status ?? null, mdOutBytes: typeof msg?.md === 'string' ? msg.md.length : null,
    vmPeakGiB: GiB(kib(/VmPeak:\s+(\d+)\s+kB/, status)), vmHwmGiB: GiB(kib(/VmHWM:\s+(\d+)\s+kB/, status)),
    ms: Date.now() - started,
  };
  child.disconnect();
});
child.on('exit', (code, signal) => {
  console.log(JSON.stringify({
    mode, asGiB: asArg, regions: regionCount, rowsPerRegion: rows, mdBytes: Buffer.byteLength(md), encodedRegionBytes: encodedBytes,
    ...out, exitCode: code, signal, stderr: out.reply ? undefined : stderr.slice(0, 400),
  }));
  fs.rmSync(dir, { recursive: true, force: true });
});
child.send(request);
