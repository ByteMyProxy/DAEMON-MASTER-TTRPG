// Tests for #273 (plan .omc/02_plans/resolved/issue-273.md P6). Expected values come from the plan, not from the
// code. Fixtures are synthetic: no RTG text.
import fs from 'fs';
import os from 'os';
import path from 'path';
import { DatabaseService } from '../database/sqlite.js';
import { pickProbes, runSelfTest, type SelfTestDeps } from './SelfTest.js';
import { RECOVERY_VERSION } from '../recovery/version.js';
import { blockOpen, blockClose } from '../recovery/types.js';
import { FifoSlot } from '../../utils/isolatedChild.js';

const NONCE = '0123456789abcdef';
const REGION_A = 'a'.repeat(64);
const REGION_B = 'b'.repeat(64);
const DOC = '11111111-1111-4111-8111-111111111111';
const NAME = 'synthetic-book';

let tmp: string;
let dbs: DatabaseService;

/** `n` distinct synthetic words with a prefix, e.g. `alpha0 alpha1 ...`. */
function synth(prefix: string, n: number): string {
  return Array.from({ length: n }, (_, i) => `${prefix}${i}`).join(' ');
}

interface ChunkSpec { id: string; content: string; start?: number | null; end?: number | null }

function seed(chunks: ChunkSpec[], opts: { md?: string; sidecar?: Record<string, unknown> | null } = {}): void {
  const raw = dbs.getDatabase();
  raw.prepare(
    `INSERT INTO documents (id, scope, source_name, filename, file_hash, uploaded_at, status, md_cache_path, pdf_source_hash)
     VALUES (?, 'global', ?, 'synthetic.pdf', ?, ?, 'ready', ?, ?)`,
  ).run(DOC, NAME, 'f'.repeat(64), new Date().toISOString(), `${NAME}.md`, 'e'.repeat(64));
  const ins = raw.prepare(
    `INSERT INTO text_chunks (id, document_id, chunk_index, content, page_start, page_end, token_count, pdf_page_start, pdf_page_end)
     VALUES (?, ?, ?, ?, 1, 1, 0, ?, ?)`,
  );
  chunks.forEach((c, i) => ins.run(c.id, DOC, i, c.content, c.start ?? null, c.end ?? null));
  fs.writeFileSync(path.join(tmp, `${NAME}.md`), opts.md ?? chunks.map((c) => c.content).join('\n\n'));
  if (opts.sidecar !== null) {
    fs.writeFileSync(path.join(tmp, `${NAME}.regions.json`), JSON.stringify({
      format: 1, pdf_sha256: 'e'.repeat(64), nonce: NONCE, page_box_mismatch_pages: 0, ...(opts.sidecar ?? {}),
    }));
  }
}

function words(s: string): string {
  return (s.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []).join(' ');
}

/** Retrieval fake: chunk ids whose words contain the query, minus `miss`. */
function retriever(miss: Set<string> = new Set()) {
  return async (_doc: string, query: string): Promise<string[]> => {
    const rows = dbs.getDatabase().prepare('SELECT id, content FROM text_chunks WHERE document_id = ?').all(DOC) as Array<{ id: string; content: string }>;
    return rows.filter((r) => !miss.has(r.id) && words(r.content).includes(query)).map((r) => r.id);
  };
}

/** `selfTestRetrieve` fake (ChunkResult shape) over the same matcher. */
function hybridRetriever(miss: Set<string> = new Set()) {
  const ids = retriever(miss);
  return async (doc: string, query: string) =>
    (await ids(doc, query)).map((chunk_id) => ({ chunk_id, content: '', score: 1, metadata: {} })) as never;
}

interface Over {
  count?: (target: unknown, id: string) => Promise<number>;
  sources?: string[];
  bm25?: SelfTestDeps['bm25'];
  hybrid?: ReturnType<typeof hybridRetriever>;
  rebuild?: SelfTestDeps['rebuild'];
  slot?: SelfTestDeps['slot'];
}

function deps(over: Over = {}): SelfTestDeps & { rebuildCalls: string[] } {
  const rebuildCalls: string[] = [];
  const chunkCount = async () => (dbs.getDatabase().prepare('SELECT COUNT(*) AS n FROM text_chunks WHERE document_id = ?').get(DOC) as { n: number }).n;
  return {
    db: dbs,
    cacheDir: tmp,
    vectors: { countByDocumentId: (over.count ?? chunkCount) as SelfTestDeps['vectors']['countByDocumentId'] },
    search: { globalSourceNames: () => over.sources ?? [NAME], selfTestRetrieve: over.hybrid ?? hybridRetriever() },
    bm25: 'bm25' in over ? over.bm25 : retriever(),
    rebuild: over.rebuild ?? (async (id: string) => { rebuildCalls.push(id); return 'busy'; }),
    slot: over.slot,
    rebuildCalls,
  };
}

function checks(): Array<{ attempt: number; result: string; reason: string | null }> {
  return dbs.getDatabase().prepare(
    'SELECT attempt, result, reason FROM document_retrieval_checks WHERE document_id = ? AND recovery_version = ? ORDER BY attempt',
  ).all(DOC, RECOVERY_VERSION) as Array<{ attempt: number; result: string; reason: string | null }>;
}

/** 12 chunks of distinct words, one per page 1..12, with matching `## Page N` md. */
function twelvePages(): { chunks: ChunkSpec[]; md: string } {
  const chunks = Array.from({ length: 12 }, (_, i) => ({ id: `c${i}`, content: synth(`w${i}x`, 60), start: i + 1, end: i + 1 }));
  const md = chunks.map((c, i) => `## Page ${i + 1}\n${c.content}`).join('\n');
  return { chunks, md };
}

beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'selftest-'));
  dbs = new DatabaseService(path.join(tmp, 'db.sqlite'));
});

afterEach(() => {
  dbs.close();
  fs.rmSync(tmp, { recursive: true, force: true });
});

describe('retrieval self-test (#273 P6)', () => {
  it("fails with reason 'chroma_count_mismatch' when the Chroma count differs from the chunk count and runs exactly one rebuild (transient)", async () => {
    const { chunks, md } = twelvePages();
    seed(chunks, { md });
    const d = deps({
      count: async () => 11,
      rebuild: async (id) => { d.rebuildCalls.push(id); return 'ok'; },
    });
    const out = await runSelfTest(d, DOC);
    expect(out.result).toBe('failed');
    expect(out.reason).toBe('chroma_count_mismatch');
    expect(d.rebuildCalls).toEqual([DOC]);
  });

  it('fails when the book is not among the global sources search() queries', async () => {
    const { chunks, md } = twelvePages();
    seed(chunks, { md });
    const out = await runSelfTest(deps({ sources: ['other-book'] }), DOC, { retry: false });
    expect(out.result).toBe('failed');
    expect(out.reason).toBe('not_reachable');
  });

  it('flags a misaligned ## Page section (coverage of page N+1 higher than page N) and ignores sections under 40 words', async () => {
    // Page 1's 50 words are in the chunk labelled page 2 and vice versa: misaligned.
    const p1 = synth('alpha', 50);
    const p2 = synth('beta', 50);
    seed(
      [{ id: 'c1', content: p2, start: 1, end: 1 }, { id: 'c2', content: p1, start: 2, end: 2 }],
      { md: `## Page 1\n${p1}\n## Page 2\n${p2}` },
    );
    const out = await runSelfTest(deps(), DOC, { retry: false });
    expect(out.result).toBe('failed');
    expect(out.reason).toBe('page_misaligned');
  });

  it('ignores a misaligned section under 40 words', async () => {
    const { chunks, md } = twelvePages();
    const short = synth('gamma', 39);
    // The 39-word page 13 text is only in a chunk labelled page 14.
    seed([...chunks, { id: 'c-short', content: short, start: 14, end: 14 }], { md: `${md}\n## Page 13\n${short}` });
    const out = await runSelfTest(deps(), DOC, { retry: false });
    expect(out.result).toBe('passed');
  });

  it('does not retry a deterministic failure (misalignment or suppressed words > 0): 0 rebuilds', async () => {
    const p1 = synth('alpha', 50);
    const p2 = synth('beta', 50);
    seed(
      [{ id: 'c1', content: p2, start: 1, end: 1 }, { id: 'c2', content: p1, start: 2, end: 2 }],
      { md: `## Page 1\n${p1}\n## Page 2\n${p2}`, sidecar: { suppressed_content_words: 3 } },
    );
    // A transient failure on top: still deterministic overall, so no rebuild.
    const d = deps({ count: async () => 0, rebuild: async (id) => { d.rebuildCalls.push(id); return 'ok'; } });
    const out = await runSelfTest(d, DOC);
    expect(out.result).toBe('failed');
    expect(d.rebuildCalls).toEqual([]);
  });

  it('does not retry suppressed words > 0 on its own: 0 rebuilds', async () => {
    const { chunks, md } = twelvePages();
    seed(chunks, { md, sidecar: { suppressed_content_words: 1 } });
    const d = deps({ rebuild: async (id) => { d.rebuildCalls.push(id); return 'ok'; } });
    const out = await runSelfTest(d, DOC);
    expect(out).toMatchObject({ result: 'failed', reason: 'suppressed_words' });
    expect(d.rebuildCalls).toEqual([]);
  });

  it('passes when BM25 finds 12/12 probes and hybrid top-8 finds >= 11/12', async () => {
    const { chunks, md } = twelvePages();
    seed(chunks, { md });
    const out = await runSelfTest(deps({ hybrid: hybridRetriever(new Set(['c5'])) }), DOC);
    expect(out.result).toBe('passed');
    expect(checks()).toEqual([{ attempt: 1, result: 'passed', reason: null }]);
  });

  it("never probes an 'index' chunk, which BM25 excludes by design: 12 index chunks next to 12 content chunks -> passes", async () => {
    const { chunks, md } = twelvePages();
    const index = Array.from({ length: 12 }, (_, i) => ({ id: `ix${i}`, content: synth(`toc${i}x`, 30) }));
    // Interleaved, so an even spread over all 24 would land on index chunks.
    seed(chunks.flatMap((c, i) => [index[i], c]), { md });
    dbs.getDatabase().prepare("UPDATE text_chunks SET content_type = 'index' WHERE id LIKE 'ix%'").run();
    const indexIds = new Set(index.map((c) => c.id));
    const out = await runSelfTest(deps({ bm25: retriever(indexIds) }), DOC);
    expect(out).toMatchObject({ result: 'passed', reason: null });
    expect(pickProbes([...index.map((c) => ({ ...c, content_type: 'index' })), ...chunks]).map((p) => p.chunkId))
      .toEqual(chunks.map((c) => c.id));
  });

  it('probes a window of >= 6 words of 3+ characters with a letter, nearest the middle; a chunk without one is not probed (regression, live run)', () => {
    // Live run: a weapon-table chunk was probed with a mostly numeric middle row, which BM25 cannot tell apart from
    // the other table chunks, so a book whose retrieval worked was reported degraded.
    const prose = 'harbor lanterns flicker above quiet canals while merchants';
    const row = '| pistol | 2d6 | 1 | 2 | 12 | 50 | 3 | 4 | 5 | 6 | 7 | 8 | 9 | 10 |';
    const mixed = { id: 'm', content: `${prose} ${row}` };
    const numeric = { id: 'n', content: '| 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9 | 10 | 11 | 12 | 13 | 14 |' };
    const probes = pickProbes([mixed, numeric]);
    expect(probes.map((p) => p.chunkId)).toEqual(['m']);
    // 22 words, middle window start 7; tried in the order 7, 6, 8, 5, 9, 4: start 4 is the first with 6 such words
    // (quiet canals while merchants pistol 2d6).
    expect(probes[0].query).toBe('quiet canals while merchants pistol 2d6 1 2');
  });

  it('never probes a window that also occurs in another chunk; a chunk with no unique window gives way to the next one (regression, live run)', () => {
    // Live run: an NPC skill line shared by several stat blocks was probed; BM25 ranked other stat blocks first.
    const shared = 'first aid eight human perception ten local expert';
    const a = { id: 'a', content: shared };
    const b = { id: 'b', content: `${shared}` };
    const c = { id: 'c', content: `harbor lanterns flicker above quiet canals while merchants ${shared}` };
    const probes = pickProbes([a, b, c]);
    expect(probes.map((p) => p.chunkId)).toEqual(['c']);
    // a and b have one window each, the shared line, which also occurs in c: neither is probed. c has 16 words, so
    // the middle start is 4; that window occurs in no other chunk and has 8 content words.
    expect(probes[0].query).toBe('quiet canals while merchants first aid eight human');
  });

  it('does not pass when hybrid finds 10/12 or BM25 finds 11/12', async () => {
    const { chunks, md } = twelvePages();
    seed(chunks, { md });
    expect((await runSelfTest(deps({ hybrid: hybridRetriever(new Set(['c1', 'c2'])) }), DOC)).result).not.toBe('passed');
    expect((await runSelfTest(deps({ bm25: retriever(new Set(['c3'])) }), DOC)).result).not.toBe('passed');
  });

  it('stops after 3 attempts per (document, recovery_version)', async () => {
    const { chunks, md } = twelvePages();
    seed(chunks, { md });
    const d = deps({ count: async () => 0 });
    for (let i = 0; i < 3; i++) expect((await runSelfTest(d, DOC, { retry: false })).result).toBe('failed');
    const fourth = await runSelfTest(d, DOC);
    expect(fourth.result).toBe('capped');
    expect(checks().map((c) => c.attempt)).toEqual([1, 2, 3]);
    expect(d.rebuildCalls).toEqual([]);
  });

  it('a rebuild deletes the row checks, so the next run is attempt 1', async () => {
    const { chunks, md } = twelvePages();
    seed(chunks, { md });
    let healthy = false;
    const d = deps({
      count: async () => (healthy ? 12 : 0),
      rebuild: async (id) => {
        d.rebuildCalls.push(id);
        dbs.getDatabase().prepare('DELETE FROM document_retrieval_checks WHERE document_id = ?').run(id);
        healthy = true;
        return 'ok';
      },
    });
    const out = await runSelfTest(d, DOC);
    expect(out).toMatchObject({ result: 'passed', attempt: 1, rebuilt: true });
    expect(checks()).toEqual([{ attempt: 1, result: 'passed', reason: null }]);
  });

  it('runSelfTest(id, { retry: false }) never schedules a rebuild (swap path)', async () => {
    const { chunks, md } = twelvePages();
    seed(chunks, { md });
    const d = deps({ count: async () => 0, sources: [], rebuild: async (id) => { d.rebuildCalls.push(id); return 'ok'; } });
    const out = await runSelfTest(d, DOC, { retry: false });
    expect(out.result).toBe('failed');
    expect(d.rebuildCalls).toEqual([]);
  });

  it('compares countByDocumentId(docId) with the row chunk count, not the collection count: a shared collection with 100 old + 80 new vectors and 80 new chunks -> passes', async () => {
    const chunks = Array.from({ length: 80 }, (_, i) => ({ id: `n${i}`, content: synth(`v${i}x`, 30), start: i + 1, end: i + 1 }));
    seed(chunks, { md: chunks.map((c, i) => `## Page ${i + 1}\n${c.content}`).join('\n') });
    const collection = [
      ...Array.from({ length: 100 }, () => ({ document_id: '22222222-2222-4222-8222-222222222222' })),
      ...Array.from({ length: 80 }, () => ({ document_id: DOC })),
    ];
    const out = await runSelfTest(deps({
      count: async (_t, id) => collection.filter((v) => v.document_id === id).length,
    }), DOC, { retry: false });
    expect(out.result).toBe('passed');
  });

  it("fails with reason 'block_missing' when an emitted block's region has no chunk_regions row", async () => {
    const { chunks, md } = twelvePages();
    const block = `${blockOpen(NONCE, REGION_A)}\n[Recovered table, PDF p.1, high confidence]\n${synth('cell', 10)}\n${blockClose(NONCE)}`;
    seed([...chunks, { id: 'cb', content: block, start: 1, end: 1 }], { md: `${md}\n${block}` });
    // A chunk_regions row for another region does not count.
    dbs.getDatabase().prepare('INSERT INTO chunk_regions (chunk_id, document_id, region_id) VALUES (?, ?, ?)').run('cb', DOC, REGION_B);
    const out = await runSelfTest(deps(), DOC, { retry: false });
    expect(out).toMatchObject({ result: 'failed', reason: 'block_missing' });

    dbs.getDatabase().prepare('INSERT INTO chunk_regions (chunk_id, document_id, region_id) VALUES (?, ?, ?)').run('cb', DOC, REGION_A);
    expect((await runSelfTest(deps(), DOC, { retry: false })).result).not.toBe('failed');
  });

  it("reports 'degraded' (not 'passed') when the sidecar page_box_mismatch_pages is 1 and every other check passes (A7)", async () => {
    const { chunks, md } = twelvePages();
    seed(chunks, { md, sidecar: { page_box_mismatch_pages: 1 } });
    const out = await runSelfTest(deps(), DOC);
    expect(out).toMatchObject({ result: 'degraded', reason: 'page_box_mismatch' });
  });

  it('refuses to run inside indexingSlot (H2)', async () => {
    const { chunks, md } = twelvePages();
    seed(chunks, { md });
    const slot = new FifoSlot('testSlot', 1000);
    const res = await slot.run(async () => {
      await expect(runSelfTest(deps({ slot }), DOC)).rejects.toThrow('runSelfTest: inside indexingSlot');
      return true;
    });
    expect(res.status).toBe('ok');
    expect(checks()).toEqual([]);
  });

  it('runs the local part inside indexingSlot (caps 9b) and the network part (vector count, probes) and the retry rebuild outside it (security run-3 leads)', async () => {
    const { chunks, md } = twelvePages();
    seed(chunks, { md });
    const slot = new FifoSlot('testSlot', 1000);
    const order: string[] = [];
    const run = slot.run.bind(slot);
    (slot as { run: typeof slot.run }).run = (async (fn: () => unknown, o?: object) => { order.push('slot'); return run(fn as never, o); }) as never;
    let heldInRebuild: boolean | null = null;
    const out = await runSelfTest(deps({
      slot,
      count: async () => { order.push(slot.heldByCurrentContext ? 'count-in-slot' : 'count-outside'); return 0; }, // transient -> retry
      rebuild: async () => { heldInRebuild = slot.heldByCurrentContext; return 'busy'; },
    }), DOC);
    expect(out.result).toBe('failed');
    expect(order).toEqual(['slot', 'count-outside']);
    expect(heldInRebuild).toBe(false);
  });

  it("a self-test that cannot get indexingSlot in time returns 'busy' and records no check (the swap maps it to rejected_busy)", async () => {
    const { chunks, md } = twelvePages();
    seed(chunks, { md });
    const slot = new FifoSlot('testSlot', 10);
    const held = await slot.acquire();
    if (held.status !== 'ok') throw new Error('test setup');
    try {
      const out = await runSelfTest(deps({ slot }), DOC);
      expect(out).toMatchObject({ result: 'busy', attempt: null });
      expect(checks()).toEqual([]);
    } finally {
      held.permit.release();
    }
  });
});
