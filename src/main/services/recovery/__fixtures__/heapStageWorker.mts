/**
 * #426 heap measurement worker (test-only, committed so every recorded number can be re-run).
 *
 *   node --expose-gc --import tsx src/main/services/recovery/__fixtures__/heapStageWorker.mts \
 *     <kind> <MiB> [nonce|null] [stages] [two] [div=<n>] [over] [param=<n>]
 *
 * Writes the `heapFixture(kind)` md into an `os.tmpdir()` mkdtemp dir (never `./data`), then:
 * - default mode: `processUpload` + `vectorizeDocument` (mock Chroma), sampling `used_heap_size` with no forced GC
 *   (as `runHeapWorker` in codec.test.ts) at `after_parseSections`, `after_join` (chunker `heapProbe`),
 *   `after_chunkSections`, `after_storeParentSections` (right after the private method returns) and `inside_add`;
 *   prints one JSON line with the overall peak ratio (B per md byte) and every sample's ratio.
 * - `stages`: each stage alone (read+decode, `parseSections`, block scan, `chunkSections`), reporting `live`
 *   (retained after gc), `peak` (max used before any GC in the stage, from `v8.GCProfiler`) and `alloc` (B/md byte).
 * One forced GC runs before the baseline (after the fixture is written), so the fixture string is not counted.
 * `param=<n>` sets case (e)'s table count and case (bx)'s block prefix length (#457, default 250); `two` makes bx two-byte.
 */
import v8 from 'node:v8';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseService } from '../../database/sqlite.js';
import { MarkdownExtractor } from '../../markdown/MarkdownExtractor.js';
import { VectorizationService } from '../../rag/VectorizationService.js';
import * as chunking from '../../../utils/chunking.js';
import { HEAP_NONCE, heapFixture, type HeapKind } from './heapFixtures.js';

const [kindArg, mibArg, nonceArg = 'nonce', ...rest] = process.argv.slice(2);
const kind = kindArg as HeapKind;
const MiB = 1024 * 1024;
const target = Number(mibArg) * MiB;
const nonce = nonceArg === 'null' ? null : HEAP_NONCE;
const stagesMode = rest.includes('stages');
const twoByte = rest.includes('two');
const divArg = rest.find((a) => a.startsWith('div='));
const divisor = divArg ? Number(divArg.slice(4)) : undefined;
const overCap = rest.includes('over');
const paramArg = rest.find((a) => a.startsWith('param='));
const param = paramArg ? Number(paramArg.slice(6)) : (kind === 'e' ? 3500 : 0);
const gc = (globalThis as { gc?: () => void }).gc ?? ((): void => {});

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'heap426-'));
const mdPath = path.join(dir, 'fixture.md');
fs.writeFileSync(mdPath, heapFixture(kind, target, { twoByte, divisor, overCap, param }));
const mdBytes = fs.statSync(mdPath).size;
const used = (): number => v8.getHeapStatistics().used_heap_size;
const db = new DatabaseService(path.join(dir, 'heap.sqlite'));
const extractor = new MarkdownExtractor(db, { maxFileSizeMB: 200 });
const ex = extractor as unknown as Record<string, (...a: unknown[]) => unknown>;
const r2 = (x: number): number => Math.round(x * 100) / 100;
const out: Record<string, unknown> = { kind, MiB: Number(mibArg), nonce: nonce !== null, twoByte, divisor: divisor ?? 256, overCap,
  mode: stagesMode ? 'stages' : 'peak', mdBytes };

let warns = 0;
const origWarn = console.warn;
console.warn = (...a: unknown[]): void => {
  if (a[0] === chunking.TABLE_FALLBACK_WARNING) warns++;
  else if (!stagesMode) origWarn(...a);
};

try {
  if (!stagesMode) {
    const samples: Record<string, number> = {};
    let maxSample = 0;
    const sample = (k: string): void => {
      const u = used();
      samples[k] = Math.max(samples[k] ?? 0, u);
      maxSample = Math.max(maxSample, u);
    };
    const chroma = { isHealthy: async () => true, generateEmbeddings: async (t: string[]) => t.map(() => [0]),
      addDocuments: async () => { sample('inside_add'); } };
    const vectorizer = new VectorizationService(chroma as never, db);
    let table: chunking.TableReport | null = null;
    let sections = 0;
    const orig = chunking.DocumentChunker.prototype.chunkSections;
    chunking.DocumentChunker.prototype.chunkSections = function (s, o) {
      sample('after_parseSections');
      sections = s.length;
      const r = orig.call(this, s, { ...o!, heapProbe: () => sample('after_join') });
      sample('after_chunkSections');
      table = this.lastTableReport;
      return r;
    };
    const proto = MarkdownExtractor.prototype as unknown as Record<string, (...a: unknown[]) => unknown>;
    const origStore = proto.storeParentSections;
    proto.storeParentSections = function (...a: unknown[]) {
      const r = origStore.apply(this, a);
      sample('after_storeParentSections');
      return r;
    };
    gc();
    const baseline = used();
    const t0 = Date.now();
    const { document, chunks } = await extractor.processUpload('global', null, 'heap-fixture', mdPath, 'heap.md', mdBytes,
      undefined, nonce === null ? undefined : { blockNonce: nonce });
    const nChunks = chunks.length;
    await vectorizer.vectorizeDocument({ scope: 'global', sourceName: 'heap-fixture' }, document.id, chunks, 'heap.md');
    const t = table as chunking.TableReport | null;
    Object.assign(out, { sections, chunks: nChunks, ratio: r2((maxSample - baseline) / mdBytes),
      ...Object.fromEntries(Object.entries(samples).map(([k, v]) => ['ratio_' + k, r2((v - baseline) / mdBytes)])),
      warns, tableMode: t?.mode ?? null, tables: t ? t.whole + t.split + t.carried : null, H: t?.H ?? null,
      N: t?.N ?? null, W: t?.W ?? null, ms: Date.now() - t0 });
  } else {
    const chunker = new chunking.DocumentChunker({ chunkSize: 1024, chunkOverlap: 150 });
    const stage = async <T,>(name: string, fn: () => T | Promise<T>): Promise<T> => {
      gc();
      const start = used();
      const prof = new v8.GCProfiler();
      prof.start();
      const res = await fn();
      const endNoGc = used();
      const stats = prof.stop();
      let collected = 0;
      let peak = endNoGc;
      for (const s of stats.statistics) {
        collected += Math.max(0, s.beforeGC.heapStatistics.usedHeapSize - s.afterGC.heapStatistics.usedHeapSize);
        peak = Math.max(peak, s.beforeGC.heapStatistics.usedHeapSize);
      }
      gc();
      out[name] = { live: r2((used() - start) / mdBytes), peak: r2((peak - start) / mdBytes),
        alloc: r2((endNoGc - start + collected) / mdBytes) };
      return res;
    };
    // Read stage as processUpload steps 3-6 at 95d6bc1 (decode, CRLF to LF, byte length).
    const md = await stage('read_decode', () => {
      const buf = fs.readFileSync(mdPath);
      let text = new TextDecoder('utf-8', { fatal: true }).decode(buf);
      if (text.includes('\r\n')) text = text.replace(/\r\n/g, '\n');
      Buffer.byteLength(text, 'utf-8');
      return text;
    });
    const parseOut: { source?: string } = {};
    const sections = await stage('parseSections', () =>
      ex.parseSections(md, nonce !== null, nonce !== null, parseOut) as chunking.Section[]);
    out.sections = sections.length;
    if (nonce !== null) {
      const joined = parseOut.source ?? sections.map((s) => chunking.normalizeNonceSection(s.text)).join('\n');
      const mod = chunking as unknown as Record<string, ((t: string, n: string) => unknown[]) | undefined>;
      const scan = mod.findBlockSpans ?? chunking.findBlocks;
      await stage('block_scan', () => scan(joined, nonce).length);
    }
    await stage('chunkSections', () => {
      const r = chunker.chunkSections(sections, { blockNonce: nonce, ...(parseOut.source !== undefined ? { sourceText: parseOut.source } : {}) } as chunking.ChunkOptions);
      out.chunks = r.length;
      return r;
    });
    out.tableMode = chunker.lastTableReport?.mode ?? null;
    out.warns = warns;
  }
} catch (err) {
  out.error = err instanceof Error ? err.message : String(err);
}
process.stdout.write(JSON.stringify(out) + '\n');
db.close();
fs.rmSync(dir, { recursive: true, force: true });
process.exit(0);
