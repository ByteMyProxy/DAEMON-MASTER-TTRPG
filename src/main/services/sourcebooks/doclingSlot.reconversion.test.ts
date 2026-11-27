// #333 Phase 3 (plan .omc/02_plans/resolved/issue-333.md, Phase 3): imports and Phase D share doclingSlot (FIFO of 1).
// Seam: convertAndCompose with the real doclingSlot; converters are mocks with deferreds. No live Docling. The text
// layer and compose child are mocked as in sourcebooks.reconversion.test.ts (per-file DATA_DIR, real SQLite).
import { describe, it, expect, vi, beforeEach, beforeAll } from 'vitest';
import fs from 'fs';
import path from 'path';
import { gzipSync } from 'zlib';
import { createHash } from 'crypto';

vi.hoisted(() => {
  process.env.UPLOAD_TEMP_DIR = `${process.env.DATA_DIR}/temp-uploads`;
});

const textLayerMock = vi.hoisted(() => ({ runTextLayer: vi.fn() }));
const composeMock = vi.hoisted(() => ({ runComposeChild: vi.fn() }));

vi.mock('../pdf/textlayer/runTextLayer.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../pdf/textlayer/runTextLayer.js')>();
  return { ...actual, runTextLayer: textLayerMock.runTextLayer };
});
vi.mock('../recovery/compose.child.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../recovery/compose.child.js')>();
  return { ...actual, runComposeChild: composeMock.runComposeChild };
});

import { DatabaseService } from '../database/sqlite.js';
import { DIRS, pdfStoreFor } from './importPipeline.js';
import { convertAndCompose, unlinkTmpCompanions } from './conversion.js';
import { _resetQueuedIds, stageOf } from './queuedIds.js';
import { parentBudget } from '../recovery/caps.js';
import { childSemaphore, doclingSlot, indexingSlot } from '../../utils/isolatedChild.js';
import type { PdfConverter } from '../pdf/PdfConverter.js';

const DATA_DIR = process.env.DATA_DIR!;
let db: DatabaseService;

function deferred(): { promise: Promise<void>; resolve: () => void } {
  let resolve!: () => void;
  const promise = new Promise<void>((r) => { resolve = r; });
  return { promise, resolve };
}

/** A kept PDF on disk for `name`; returns its path and sha. */
function pdfFor(name: string): { pdfPath: string; pdfSha: string } {
  const bytes = Buffer.from(`%PDF-1.4 synthetic ${name}\n%%EOF`);
  const pdfSha = createHash('sha256').update(bytes).digest('hex');
  const pdfPath = path.join(DIRS.pdfDir, `${pdfSha}.pdf`);
  fs.writeFileSync(pdfPath, bytes);
  return { pdfPath, pdfSha };
}

/** A mock docling-http converter that logs `<tag>-start`/`<tag>-end` around `gate` and tracks concurrency. */
function gatedConverter(tag: string, calls: string[], conc: { now: number; max: number }, gate?: Promise<void>) {
  const convert = vi.fn(async () => {
    calls.push(`${tag}-start`);
    conc.now++;
    conc.max = Math.max(conc.max, conc.now);
    try {
      if (gate) await gate;
    } finally {
      conc.now--;
      calls.push(`${tag}-end`);
    }
    return { markdown: `# ${tag}\n\n## Page 1\n\nalpha beta\n`, imagePageAnalysis: [], regions: [], pageSizes: [{ page: 1, width: 6120, height: 7920 }], chunkMeta: [] };
  });
  return { kind: 'docling-http' as PdfConverter['kind'], convert } as unknown as PdfConverter & { convert: typeof convert };
}

function run(name: string, id: string, converter: PdfConverter, slotWaitMs?: number) {
  const { pdfPath, pdfSha } = pdfFor(name);
  return convertAndCompose(
    { db, dirs: DIRS, pdfStore: pdfStoreFor(db), converter, log: () => undefined },
    { id, name, pdfPath, pdfSha, carry: null, ...(slotWaitMs !== undefined ? { slotWaitMs } : {}) },
  ).finally(() => {
    pdfStoreFor(db).release(pdfSha);
    unlinkTmpCompanions(DIRS, name);
  });
}

/** Yields to the event loop until `pred` holds (bounded). */
async function until(pred: () => boolean): Promise<void> {
  for (let i = 0; i < 200 && !pred(); i++) await new Promise((r) => setTimeout(r, 5));
  expect(pred()).toBe(true);
}

beforeAll(() => {
  db = new DatabaseService(path.join(DATA_DIR, 'doclingslot.sqlite'));
});

beforeEach(() => {
  for (const d of [DIRS.cacheDir, DIRS.stagingDir, DIRS.pdfDir, process.env.UPLOAD_TEMP_DIR!]) {
    fs.rmSync(d, { recursive: true, force: true });
    fs.mkdirSync(d, { recursive: true });
  }
  textLayerMock.runTextLayer.mockReset();
  composeMock.runComposeChild.mockReset();
  composeMock.runComposeChild.mockImplementation(async (req: Record<string, unknown>) => {
    const md = fs.readFileSync(req.doclingMdPath as string, 'utf8');
    fs.writeFileSync(req.gzTmpPath as string, gzipSync(Buffer.from('{"format":1}')));
    return {
      status: 'ok', md, gzBytes: 10, suppressedContentWords: 0,
      sidecarCounts: { counts: {}, hidden_counts: {}, page_box_mismatch_pages: 0 }, regions: [],
    };
  });
  pdfStoreFor(db)._reset();
  parentBudget._reset();
  _resetQueuedIds();
  indexingSlot._reset();
  doclingSlot._reset();
  childSemaphore._reset();
});

describe('#333 P3 doclingSlot serialises imports and Phase D', () => {
  it("an import started while Phase D converts waits: call order ['phaseD-start','phaseD-end','import-start'], max concurrent converts 1", async () => {
    const calls: string[] = [];
    const conc = { now: 0, max: 0 };
    const gate = deferred();
    const phaseD = gatedConverter('phaseD', calls, conc, gate.promise);
    const imp = gatedConverter('import', calls, conc);
    const dRun = run('bookd', crypto.randomUUID(), phaseD, 30_000);
    await until(() => calls.includes('phaseD-start'));
    const importId = crypto.randomUUID();
    const iRun = run('booki', importId, imp);
    await until(() => stageOf(importId) === 'queued');
    expect(imp.convert).toHaveBeenCalledTimes(0);
    gate.resolve();
    const [d, i] = await Promise.all([dRun, iRun]);
    expect(d.status).toBe('ok');
    expect(i.status).toBe('ok');
    expect(calls.slice(0, 3)).toEqual(['phaseD-start', 'phaseD-end', 'import-start']);
    expect(conc.max).toBe(1);
  });

  it("an import holding the slot first runs before Phase D (FIFO); Phase D's row shows stage 'queued' while it waits", async () => {
    const calls: string[] = [];
    const conc = { now: 0, max: 0 };
    const gate = deferred();
    const imp = gatedConverter('import', calls, conc, gate.promise);
    const phaseD = gatedConverter('phaseD', calls, conc);
    const iRun = run('booki', crypto.randomUUID(), imp);
    await until(() => calls.includes('import-start'));
    const phaseDId = crypto.randomUUID();
    const dRun = run('bookd', phaseDId, phaseD, 30_000);
    await until(() => stageOf(phaseDId) === 'queued');
    expect(phaseD.convert).toHaveBeenCalledTimes(0);
    gate.resolve();
    const [i, d] = await Promise.all([iRun, dRun]);
    expect(i.status).toBe('ok');
    expect(d.status).toBe('ok');
    expect(calls.slice(0, 3)).toEqual(['import-start', 'import-end', 'phaseD-start']);
    expect(conc.max).toBe(1);
    expect(stageOf(phaseDId)).toBeUndefined();
  });

  it("an import holding the slot longer than Phase D's slotWaitMs (test: 50 ms) -> Phase D's convertAndCompose returns 'busy' and its converter is never called; the import is unaffected", async () => {
    const calls: string[] = [];
    const conc = { now: 0, max: 0 };
    const gate = deferred();
    const imp = gatedConverter('import', calls, conc, gate.promise);
    const phaseD = gatedConverter('phaseD', calls, conc);
    const iRun = run('booki', crypto.randomUUID(), imp);
    await until(() => calls.includes('import-start'));
    const d = await run('bookd', crypto.randomUUID(), phaseD, 50);
    expect(d.status).toBe('busy');
    expect(phaseD.convert).toHaveBeenCalledTimes(0);
    gate.resolve();
    const i = await iRun;
    expect(i.status).toBe('ok');
    expect(imp.convert).toHaveBeenCalledTimes(1);
    expect(calls).toEqual(['import-start', 'import-end']);
  });
});
