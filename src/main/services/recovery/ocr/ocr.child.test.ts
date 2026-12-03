// #335 (plan .omc/02_plans/resolved/issue-335.md Phases 1 and 3, C7, D1, D2 d): the OCR child on synthetic
// [EXAMPLE] PDFs with the real mupdf and tesseract.js. Tests assert invariants (verdicts, counts, words present),
// never an exact OCR string (A11: recognition can differ across CPUs). No RTG text.
import fs from 'fs';
import path from 'path';
import { BroadcastChannel } from 'worker_threads';
import { artPixmap, buildRasterPdf, scatteredPixmap, tablePixmap } from './__fixtures__/rasterPdf.js';
import { engDataDir, OCR_OFFLINE_CHANNEL, ocrWorkerPath, resolveOcrConfig } from './config.js';
import { handleOcrRequest, ocrTmpDir, runOcrChild, startOcrEngine, type OcrRequest } from './ocr.child.js';
import { validateOcrReply, type OcrReply } from './reply.js';

const DIR = path.join(process.env.DATA_DIR!, 'ocr-child-test');
const id = (c: string): string => c.repeat(64);

/** Counts calls of the worker-thread fetch stub (announced on `OCR_OFFLINE_CHANNEL`). */
let stubCalls = 0;
let channel: BroadcastChannel;

beforeAll(() => {
  fs.mkdirSync(DIR, { recursive: true });
  channel = new BroadcastChannel(OCR_OFFLINE_CHANNEL);
  channel.onmessage = () => {
    stubCalls++;
  };
});

afterAll(() => {
  channel.close();
});

function writePdf(name: string, pdf: Buffer): string {
  const p = path.join(DIR, name); // nosemgrep: path-join-resolve-traversal -- test-only; fixed names in this test's own temp dir
  fs.writeFileSync(p, pdf);
  return p;
}

const settle = (): Promise<void> => new Promise((r) => setTimeout(r, 100));

/** Three different ruled [EXAMPLE] tables on page 1. */
function threeTables(): { pdfPath: string; regions: OcrRequest['regions'] } {
  const { pdf, regions } = buildRasterPdf([{
    images: [
      { pix: tablePixmap([['Item', 'Cost', 'Mass'], ['Alpha', '10', '2']]), x: 30, y: 30 },
      { pix: tablePixmap([['Name', 'Rate', 'Size'], ['Gamma', '30', '4']]), x: 30, y: 250 },
      { pix: tablePixmap([['Kind', 'Load', 'Rank'], ['Delta', '50', '6']]), x: 30, y: 470 },
    ],
  }]);
  const pdfPath = writePdf('three.pdf', pdf);
  return { pdfPath, regions: regions[0].map((r, i) => ({ id: id(['a', 'b', 'c'][i]), page: r.page, bbox: r.bbox })) };
}

describe('OCR child offline smoke (C7)', () => {
  it("offline smoke (Phase 1): a worker with langPath 'https://example.invalid/' rejects with 'OCR is offline' (stub installed); then the local langPath recognises an [EXAMPLE] word and the stub was never called", async () => {
    const cfg = resolveOcrConfig({ langDir: engDataDir(), workerPath: ocrWorkerPath() });
    const before = stubCalls;
    // Test-only URL langPath (resolveOcrConfig refuses URLs): the worker's fetch must be the stub.
    await expect(startOcrEngine({ ...cfg, langPath: 'https://example.invalid/' })).rejects.toThrow(/OCR is offline/);
    await settle();
    expect(stubCalls).toBeGreaterThan(before);

    const after = stubCalls;
    const { pdf, regions } = buildRasterPdf([{ images: [{ pix: tablePixmap(), x: 40, y: 40 }] }]);
    const pdfPath = writePdf('smoke.pdf', pdf);
    const reply = await handleOcrRequest({ pdfPath, regions: [{ id: id('a'), ...regions[0][0] }], skipHashes: [], maxEngineRuns: 1 });
    expect(reply.status).toBe('ok');
    expect(reply.engineRuns).toBe(1);
    expect(reply.results[0].verdict).toBe('candidate');
    expect(reply.results[0].text ?? '').toMatch(/alpha/i);
    await settle();
    expect(stubCalls).toBe(after);
  }, 60_000);
});

describe('OCR child request handling (in process)', () => {
  it('D1 child (Phase 3): maxEngineRuns 1 with 3 [EXAMPLE] text crops -> engineRuns 1, one result with text, two results verdict capped / rule capped with no text or confidence', async () => {
    const { pdfPath, regions } = threeTables();
    const reply = await handleOcrRequest({ pdfPath, regions, skipHashes: [], maxEngineRuns: 1 });
    expect(reply.engineRuns).toBe(1);
    expect(reply.results.filter((r) => r.text !== undefined)).toHaveLength(1);
    const capped = reply.results.filter((r) => r.verdict === 'capped');
    expect(capped).toHaveLength(2);
    for (const r of capped) {
      expect(r.rule).toBe('capped');
      expect(r.text).toBeUndefined();
      expect(r.confidence).toBeUndefined();
    }
    expect(validateOcrReply(regions.map((r) => r.id), reply, { maxEngineRuns: 1, skipHashes: [] }).protocolFailure).toBe(false);
  }, 60_000);

  it("D2 (d) child (Phase 3): soft deadline 0 ms with 3 regions -> status 'partial', the first region has a full result, the other 2 ids are unprocessed", async () => {
    const { pdfPath, regions } = threeTables();
    const reply = await handleOcrRequest({ pdfPath, regions, skipHashes: [], maxEngineRuns: 3 }, { softDeadlineMs: 0 });
    expect(reply.status).toBe('partial');
    expect(reply.results.map((r) => r.id)).toEqual([id('a')]);
    expect(reply.results[0].text).toBeDefined();
    expect(reply.unprocessed).toEqual([id('b'), id('c')]);
    expect(validateOcrReply(regions.map((r) => r.id), reply, { maxEngineRuns: 3, skipHashes: [] }).protocolFailure).toBe(false);
  }, 60_000);

  it('a crop hash in skipHashes never reaches the engine: candidate without text, engineRuns 0 (engine factory never called)', async () => {
    const { pdfPath, regions } = threeTables();
    const first = await handleOcrRequest({ pdfPath, regions: [regions[0]], skipHashes: [], maxEngineRuns: 0 });
    const hash = first.results[0].cropHash;
    let started = 0;
    const engine = async () => {
      started++;
      throw new Error('engine must not start');
    };
    const reply = await handleOcrRequest({ pdfPath, regions: [regions[0]], skipHashes: [hash], maxEngineRuns: 1 }, { softDeadlineMs: 90_000, engine });
    expect(started).toBe(0);
    expect(reply.engineRuns).toBe(0);
    expect(reply.results[0]).toEqual({ id: id('a'), verdict: 'candidate', rule: 'ruled', cropHash: hash });
  });

  it('an engine failure on one crop does not poison a duplicate crop: the reply passes validateOcrReply and only the failed region is marked failed', async () => {
    const pix = tablePixmap([['Item', 'Cost', 'Mass'], ['Alpha', '10', '2']]);
    const { pdf, regions } = buildRasterPdf([{ images: [{ pix, x: 30, y: 30 }] }]);
    const pdfPath = writePdf('dup.pdf', pdf);
    // The same crop under two ids: pixel-identical, so one crop hash.
    const reqRegions = ['a', 'b'].map((c) => ({ id: id(c), page: regions[0][0].page, bbox: regions[0][0].bbox }));
    let calls = 0;
    const engine = async () => ({
      recognize: async () => {
        if (++calls === 1) throw new Error('engine failure');
        return { text: 'Alpha 10 2', confidence: 90 };
      },
      terminate: async () => undefined,
    });
    const request = { pdfPath, regions: reqRegions, skipHashes: [], maxEngineRuns: 2 };
    const reply = await handleOcrRequest(request, { softDeadlineMs: 90_000, engine });
    const check = validateOcrReply(reqRegions.map((r) => r.id), reply, { maxEngineRuns: 2, skipHashes: [] });
    expect(check.protocolFailure).toBe(false);
    if (check.protocolFailure) return;
    expect(check.failed).toEqual([id('a')]);
    expect(check.kept.map((k) => k.id)).toEqual([id('b')]);
    expect(check.kept[0].text).toBe('Alpha 10 2');
  });

  it('art and map-like crops get their verdict without an engine run', async () => {
    const { pdf, regions } = buildRasterPdf([{ images: [{ pix: artPixmap(), x: 40, y: 40 }, { pix: scatteredPixmap(), x: 300, y: 300 }] }]);
    const pdfPath = writePdf('art.pdf', pdf);
    const engine = async () => {
      throw new Error('engine must not start');
    };
    const reply = await handleOcrRequest({ pdfPath, regions: regions[0].map((r, i) => ({ id: id(['a', 'b'][i]), ...r })), skipHashes: [], maxEngineRuns: 2 }, { softDeadlineMs: 90_000, engine });
    expect(reply.engineRuns).toBe(0);
    expect(reply.results.map((r) => [r.verdict, r.rule])).toEqual([['art', 'tones'], ['map_like', 'scattered']]);
  });

  it("rejects an invalid request with { status: 'rejected' }: relative path, non-pdf suffix, 9 regions, a bad id, a duplicate id, maxEngineRuns 9, a bad skip hash, a missing file", async () => {
    const { pdfPath, regions } = threeTables();
    const ok: OcrRequest = { pdfPath, regions, skipHashes: [], maxEngineRuns: 1 };
    const nine = Array.from({ length: 9 }, (_, i) => ({ ...regions[0], id: String(i).repeat(64) }));
    const bad: unknown[] = [
      { ...ok, pdfPath: 'three.pdf' }, { ...ok, pdfPath: `${pdfPath}.txt` }, { ...ok, regions: nine },
      { ...ok, regions: [{ ...regions[0], id: 'x' }] }, { ...ok, regions: [regions[0], regions[0]] }, { ...ok, maxEngineRuns: 9 },
      { ...ok, skipHashes: ['z'] }, { ...ok, pdfPath: path.join(DIR, 'missing.pdf') }, null, [],
    ];
    for (const req of bad) expect(await handleOcrRequest(req)).toEqual({ status: 'rejected', engineRuns: 0, results: [], unprocessed: [] });
  });
});

describe('OCR child process (runOcrChild)', () => {
  it('runs in a fresh child with the empty confined cwd and writes nothing there; the table is recognised, art is not sent to the engine', async () => {
    const { pdf, regions } = buildRasterPdf([{ images: [{ pix: tablePixmap(), x: 40, y: 40 }, { pix: artPixmap(), x: 40, y: 300 }] }]);
    const pdfPath = writePdf('child.pdf', pdf);
    const cwd = ocrTmpDir();
    expect(cwd).toBe(path.join(path.resolve(process.env.DATA_DIR!), 'ocr-tmp'));
    const result = await runOcrChild({ pdfPath, regions: regions[0].map((r, i) => ({ id: id(['a', 'b'][i]), ...r })), skipHashes: [], maxEngineRuns: 2 });
    expect(result.status).toBe('ok');
    const reply = result as OcrReply;
    expect(reply.engineRuns).toBe(1);
    expect(reply.results[0].text ?? '').toMatch(/beta/i);
    expect(reply.results[1].verdict).toBe('art');
    expect(fs.readdirSync(cwd)).toEqual([]);
  }, 60_000);
});
