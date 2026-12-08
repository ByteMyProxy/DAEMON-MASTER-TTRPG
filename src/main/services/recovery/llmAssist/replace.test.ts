// #332 Phase 3: per-block replacement and patch journal (plan .omc/02_plans/resolved/issue-332.md, iteration 5).
// Expected values come from the plan: the patched md must equal `compose` with the overlay, the chunks must equal a
// full `reindexFromMarkdown` of the patched md. Fixtures are synthetic (no RTG text). Real SQLite in a temp dir, a
// real VectorizationService over a mock Chroma client, the compose child run in-process.
import { createHash } from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';

vi.mock('../compose.child.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../compose.child.js')>();
  return { ...actual, runComposeChild: vi.fn(async (req: unknown) => actual.handleComposeRequest(req)) };
});
vi.mock('../format.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../format.js')>();
  return { ...actual, sameInk: vi.fn(actual.sameInk) };
});

import type { LLMClient } from '../../llm/LLMClient.js';
import { _resetGmActivity, gmActivityBegin } from '../../llm/gmActivity.js';
import { DatabaseService } from '../../database/sqlite.js';
import { MarkdownExtractor, markdownFileHash } from '../../markdown/MarkdownExtractor.js';
import type { ChromaDBService } from '../../rag/chromadb.js';
import { pagesAligned } from '../../rag/SelfTest.js';
import { VectorizationService } from '../../rag/VectorizationService.js';
import { composeFromFiles, unlinkTmpCompanions, type ConversionDeps } from '../../sourcebooks/conversion.js';
import { swapPaths, type SwapDirs } from '../../sourcebooks/editionSwap.js';
import { readSidecar } from '../../sourcebooks/sidecar.js';
import { sweepTmpFiles } from '../../sourcebooks/startupRecovery.js';
import { beginDelete, endDelete, isIngesting, isIngestingName } from '../../../utils/extractionGuard.js';
import { indexingSlot } from '../../../utils/isolatedChild.js';
import { runComposeChild } from '../compose.child.js';
import { encodeRegion, encodeTextlayerGz } from '../codec.js';
import { compose } from '../compose.js';
import { LLM_ASSIST_CLI_RETRIES, LLM_ASSIST_REPLACE_MD_FACTOR, MiB } from '../caps.js';
import { sameInk, tableLines } from '../format.js';
import { BLOCK_OPEN_RE, picToken, type RegionRecord, type TextLine, type TextlayerFile } from '../types.js';
import { DOCLING_FORMAT, RECOVERY_VERSION, SIDECAR_FORMAT, TEXTLAYER_FORMAT } from '../version.js';
import { makeRegionRowsWriter } from '../../sourcebooks/conversion.js';
import { hashFromTextLines } from './hash.js';
import { replayPatchJournal } from './journal.js';
import { overlayForPdf } from './overlay.js';
import { applyAcceptedAnswers, type ReplaceDeps } from './replace.js';

const NONCE = 'a1b2c3d4e5f60718';
const SHA = 'b'.repeat(64);
const NAME = 'book';
const DOC = '11111111-1111-4111-8111-111111111111';
const LABEL_P3 = '[Recovered table, PDF p.3, LLM-assisted, verified]';
const COLLECTION = `global_${NAME}_chunks`;
const T = (v: number): number => Math.round(v * 10);
const rid = (name: string): string => createHash('sha256').update(name).digest('hex');

let seq = 0;
function line(text: string, x: number, baseline: number): TextLine {
  const size = 10;
  const w = 0.5 * size;
  return {
    seq: seq++, dir: 0, hidden: 0,
    bbox: [T(x), T(baseline - 0.8 * size), T(x + Math.max(1, text.length) * w), T(baseline + 0.2 * size)],
    text,
    chars: [...text].map((c, i) => ({ c, x0: T(x + i * w), x1: T(x + (i + 1) * w), baseline: T(baseline), size: T(size), flags: 0 })),
  };
}
function regionRec(name: string, page: number, lines: TextLine[]): RegionRecord {
  return { id: rid(name), page, ordinal: 0, bbox: [T(40), T(80), T(580), T(760)], pageSize: [T(612), T(792)], placement: 'token', error: null, lines };
}

// Region R: a two-column table of 25 rows, 10 pt apart (class `table`, rendered `lines_low`); its LLM table body is
// over RECOVERED_BLOCK_MAX_CHARS (2 chunks) while the lines_low body is under it (1 chunk).
const WORDS = ('alpha bravo charlie delta echo foxtrot golf hotel india juliet kilo lima mike november oscar papa quebec '
  + 'romeo sierra tango uniform victor whiskey xray yankee zulu amber basalt cobalt dune ember fjord granite harbor iris '
  + 'jade kelp lagoon marble nectar onyx pebble quartz reef slate tundra umber violet willow').split(' ');
function cellText(i: number): string {
  if (i === 0) return 'Gang roster alpha';
  return [0, 1, 2].map((j) => WORDS[(i * 3 + j) % WORDS.length] + (j === 0 ? String(i) : '')).join(' ');
}
const R_CELLS: string[][] = Array.from({ length: 25 }, (_, r) => [cellText(2 * r), cellText(2 * r + 1)]);
function rLines(): TextLine[] {
  const maxLen = Math.max(...R_CELLS.map((c) => c[0].length));
  return R_CELLS.flatMap((row, r) => [line(row[0], 60, 100 + r * 10), line(row[1], 60 + maxLen * 5 + 30, 100 + r * 10)]);
}
const R_TABLE = tableLines(R_CELLS[0], R_CELLS.slice(1));
// Region R2 (page 4): a small two-column table in the plan's fixture F layout.
const R2_CELLS = [['Dice', 'Event'], ['1-3', 'Street race'], ['4-6', 'Bar brawl']];
function r2Lines(): TextLine[] {
  return [line('Dice', 60, 110), line('Event', 110, 110), line('1-3', 60, 120), line('Street race', 110, 120),
    line('4-6', 60, 130), line('Bar brawl', 110, 130)];
}
const R2_TABLE = tableLines(R2_CELLS[0], R2_CELLS.slice(1));

const FILLER_A = 'The quick narrator walks along the neon boulevard while rain falls on chrome towers. '.repeat(17);
const FILLER_B = 'Somewhere below the overpass a courier counts the minutes until the market opens. '.repeat(17);

interface Book {
  root: string;
  dirs: SwapDirs;
  db: DatabaseService;
  regions: RegionRecord[];
  doclingMd: string;
  md: string;
  r: RegionRecord;
  r2: RegionRecord | null;
}

let book: Book;
const openDbs: DatabaseService[] = [];

function doclingMdFor(regions: RegionRecord[], filler = FILLER_A): string {
  const tok = (page: number): string[] => regions.filter((x) => x.page === page).flatMap((x) => [picToken(x.id), '']);
  return ['## Page 3', '', filler, '', ...tok(3), FILLER_B, '', '## Page 4', '', ...tok(4), 'End of the chapter.', ''].join('\n');
}

function buildBook(opts: { r2?: boolean; filler?: string } = {}): Book {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dm332-replace-'));
  const dirs: SwapDirs = {
    cacheDir: path.join(root, 'sourcebook-md'), stagingDir: path.join(root, 'expansions', 'staging'),
    expansionsDir: path.join(root, 'expansions'), pdfDir: path.join(root, 'pdfs'),
  };
  for (const d of Object.values(dirs)) fs.mkdirSync(d, { recursive: true });
  const db = new DatabaseService(path.join(root, 'db.sqlite'));
  openDbs.push(db);
  const r = regionRec('R', 3, rLines());
  const r2 = opts.r2 ? regionRec('R2', 4, r2Lines()) : null;
  const regions = r2 ? [r, r2] : [r];
  const doclingMd = doclingMdFor(regions, opts.filler);
  const out = compose(doclingMd, { regions }, RECOVERY_VERSION, NONCE);
  const md = out.md;
  const p = swapPaths(dirs, NAME);
  const file: TextlayerFile = {
    format: TEXTLAYER_FORMAT, pdf_sha256: SHA, nonce: NONCE, pages: [3, 4].map((page) => ({ page, width: T(612), height: T(792) })),
    status: 'ok', hidden_counts: {}, regions,
  };
  fs.writeFileSync(p.docling.final, doclingMd);
  fs.writeFileSync(p.textlayer.final, encodeTextlayerGz(file));
  fs.writeFileSync(p.md.final, md);
  fs.writeFileSync(p.staging.final, md);
  fs.writeFileSync(p.sidecar.final, JSON.stringify({
    format: SIDECAR_FORMAT, pdf_sha256: SHA, nonce: NONCE, recovery_version: RECOVERY_VERSION, docling_format: DOCLING_FORMAT,
    textlayer_format: TEXTLAYER_FORMAT, md_sha: markdownFileHash(md), counts: out.counts, hidden_counts: {}, page_box_mismatch_pages: 0,
    textlayer_status: 'ok', partial_reasons: [], compose: 'ok', suppressed_content_words: 0, phase_r_attempts: { version: RECOVERY_VERSION, count: 1 },
  }));
  insertDoc(db, DOC, NAME, markdownFileHash(md), SHA);
  makeRegionRowsWriter(db, regions.map((x) => encodeRegion(x)), out.regions, new Map())(DOC);
  return { root, dirs, db, regions, doclingMd, md, r, r2 } satisfies Book;
}

async function indexBook(b: Book): Promise<void> {
  await new MarkdownExtractor(b.db).reindexFromMarkdown(DOC, b.md, { blockNonce: NONCE });
  b.db.getDatabase().prepare("UPDATE documents SET status = 'ready' WHERE id = ?").run(DOC);
  b.db.getDatabase().prepare(
    "INSERT INTO document_retrieval_checks (document_id, recovery_version, attempt, result, reason, created_at) VALUES (?, ?, 1, 'pass', NULL, '2026-11-25T00:00:00.000Z')",
  ).run(DOC, RECOVERY_VERSION);
}

function insertDoc(db: DatabaseService, id: string, name: string, fileHash: string, sha: string, o: { gds?: string } = {}): void {
  db.getDatabase().prepare(
    `INSERT INTO documents (id, scope, source_name, filename, file_hash, file_size_bytes, uploaded_at, status, game_data_status, enabled, md_cache_path, pdf_source_hash)
     VALUES (?, 'global', ?, ?, ?, 1, '2026-11-25T00:00:00.000Z', 'ready', ?, 1, ?, ?)`,
  ).run(id, name, `${name}.pdf`, fileHash, o.gds ?? 'extraction_complete', `${name}.md`, sha);
}

function insertAnswer(db: DatabaseService, contentHash: string, markdown: string): void {
  db.getDatabase().prepare(
    "INSERT INTO region_llm_answers (content_hash, prompt_version, model, status, markdown, reason, created_at) VALUES (?, 1, 'm', 'accepted', ?, NULL, '2026-11-25T00:00:00.000Z')",
  ).run(contentHash, markdown);
}

/** A mock Chroma client; `vs` is a real VectorizationService over it. */
function chromaMock() {
  const state = { healthy: true };
  const chroma = {
    isHealthy: vi.fn(async () => state.healthy),
    generateEmbeddings: vi.fn(async (texts: string[]) => texts.map(() => [0.1, 0.2])),
    addDocuments: vi.fn(async (_c: string, _d: string[], _m: unknown[], _ids: string[]) => undefined),
    deleteDocuments: vi.fn(async (_c: string, _ids: string[]) => undefined),
    deleteWhereIfExists: vi.fn(async (_c: string, _where: Record<string, unknown>) => undefined),
  };
  return { chroma, state };
}

function makeDeps(b: Book, o: { llm?: Pick<LLMClient, 'complete' | 'parseJSON'>; overlayMaxBytes?: number; maxMdBytes?: number } = {}) {
  const { chroma, state } = chromaMock();
  const vs = new VectorizationService(chroma as unknown as ChromaDBService, b.db, undefined, o.llm as LLMClient | undefined);
  const logs: string[] = [];
  const deps: ReplaceDeps = {
    db: b.db, dirs: b.dirs, vectorService: vs, markdownExtractor: new MarkdownExtractor(b.db), log: (l) => logs.push(l),
    overlayMaxBytes: o.overlayMaxBytes, maxMdBytes: o.maxMdBytes,
  };
  return { deps, chroma, state, vs, logs };
}

const q = (b: Book) => b.db.getDatabase();
function chunks(b: Book, docId = DOC) {
  return q(b).prepare(
    `SELECT id, chunk_index, content, page_start, page_end, section_title, section_path, pdf_page_start, pdf_page_end, content_type
       FROM text_chunks WHERE document_id = ? ORDER BY chunk_index`,
  ).all(docId) as Array<{ id: string; chunk_index: number; content: string; page_start: number; page_end: number; section_title: string | null;
    section_path: string | null; pdf_page_start: number | null; pdf_page_end: number | null; content_type: string | null }>;
}
function regionChunkIds(b: Book, regionId: string, docId = DOC): string[] {
  return q(b).prepare(
    'SELECT c.id FROM text_chunks c JOIN chunk_regions cr ON cr.chunk_id = c.id WHERE cr.document_id = ? AND cr.region_id = ? ORDER BY c.chunk_index',
  ).pluck().all(docId, regionId) as string[];
}
function regionRow(b: Book, regionId: string) {
  return q(b).prepare('SELECT outcome, llm_note, kept_hash, content_hash, class FROM document_picture_regions WHERE document_id = ? AND id = ?')
    .get(DOC, regionId) as { outcome: string; llm_note: string | null; kept_hash: string | null; content_hash: string; class: string };
}
const journalRows = (b: Book) => q(b).prepare('SELECT * FROM llm_patch_journal ORDER BY document_id').all() as Array<{ document_id: string; state: string; add_ids_json: string; delete_ids_json: string }>;
const mdOnDisk = (b: Book): string => fs.readFileSync(swapPaths(b.dirs, NAME).md.final, 'utf8');
const stagingOnDisk = (b: Book): string => fs.readFileSync(swapPaths(b.dirs, NAME).staging.final, 'utf8');
const fileHash = (b: Book): string => q(b).prepare('SELECT file_hash FROM documents WHERE id = ?').pluck().get(DOC) as string;
const overlayMd = (b: Book, entries: Array<[RegionRecord, string[]]>): string =>
  compose(b.doclingMd, { regions: b.regions }, RECOVERY_VERSION, NONCE, {
    llmOverlay: new Map(entries.map(([r, lines]) => [r.id, { contentHash: hashFromTextLines(r.lines), lines }])),
  }).md;

async function setup(o: { r2?: boolean; answers?: boolean } = {}): Promise<Book> {
  book = buildBook({ r2: o.r2 });
  await indexBook(book);
  if (o.answers !== false) {
    insertAnswer(book.db, hashFromTextLines(book.r.lines), R_TABLE.join('\n'));
    if (book.r2) insertAnswer(book.db, hashFromTextLines(book.r2.lines), R2_TABLE.join('\n'));
  }
  return book;
}

function composeDeps(b: Book): ConversionDeps {
  return { db: b.db, dirs: b.dirs, pdfStore: {} as ConversionDeps['pdfStore'], converter: {} as ConversionDeps['converter'], log: () => undefined };
}

beforeEach(() => {
  vi.mocked(sameInk).mockClear();
  vi.mocked(runComposeChild).mockClear();
  _resetGmActivity();
  delete process.env.LLM_ASSIST_MAX_ASKS_PER_DAY;
  delete process.env.LLM_ASSIST_MAX_ASKS_PER_DOC;
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  indexingSlot._reset();
  for (const db of openDbs.splice(0)) db.close();
  if (book) fs.rmSync(book.root, { recursive: true, force: true });
  delete process.env.LLM_ASSIST_MAX_ASKS_PER_DAY;
});

describe('#332 Phase 3: per-block replacement and patch journal', () => {
  it('patches the md block, sidecar md_sha, file_hash and staging', async () => {
    const b = await setup();
    // Fixture preconditions (not the result under test): R renders lines_low as one chunk at index 2 of 5.
    expect(regionRow(b, b.r.id)).toMatchObject({ class: 'table', outcome: 'lines_low' });
    expect(chunks(b)).toHaveLength(5);
    expect(regionChunkIds(b, b.r.id)).toEqual([chunks(b)[2].id]);

    const { deps } = makeDeps(b);
    expect(await applyAcceptedAnswers(deps, DOC)).toBe('ok');
    const newMd = mdOnDisk(b);
    expect(newMd).toContain(`<!-- dm:block ${NONCE} ${b.r.id} -->\n${LABEL_P3}\n${R_TABLE.join('\n')}\n<!-- /dm:block ${NONCE} -->`);
    const sc = readSidecar(swapPaths(b.dirs, NAME).sidecar.final)!;
    expect(sc.md_sha).toBe(markdownFileHash(newMd));
    expect(fileHash(b)).toBe(markdownFileHash(newMd));
    expect(stagingOnDisk(b)).toBe(newMd);
    expect(sc.counts.table_llm).toBe(1);
    expect(sc.counts.lines_low).toBe(0);
    expect(sc.phase_r_attempts).toEqual({ version: RECOVERY_VERSION, count: 1 });
  });

  it('renumbers chunk_index contiguously', async () => {
    const b = await setup();
    const { deps } = makeDeps(b);
    expect(await applyAcceptedAnswers(deps, DOC)).toBe('ok');
    expect(chunks(b).map((c) => c.chunk_index)).toEqual([0, 1, 2, 3, 4, 5]);
    const rIds = regionChunkIds(b, b.r.id);
    expect(rIds).toHaveLength(2);
    expect(chunks(b).slice(2, 4).map((c) => c.id)).toEqual(rIds);
  });

  it('keeps FTS in sync', async () => {
    const b = await setup();
    const oldId = regionChunkIds(b, b.r.id)[0];
    const { deps } = makeDeps(b);
    expect(await applyAcceptedAnswers(deps, DOC)).toBe('ok');
    const hits = q(b).prepare("SELECT chunk_id FROM chunks_fts WHERE chunks_fts MATCH 'Gang' ORDER BY chunk_id").pluck().all() as string[];
    expect(hits).toEqual([...regionChunkIds(b, b.r.id)].sort());
    expect(hits).not.toContain(oldId);
  });

  it('adds and deletes only the block vectors', async () => {
    const b = await setup();
    const oldId = regionChunkIds(b, b.r.id)[0];
    const { deps, chroma } = makeDeps(b);
    expect(await applyAcceptedAnswers(deps, DOC)).toBe('ok');
    expect(chroma.addDocuments).toHaveBeenCalledTimes(1);
    expect(chroma.addDocuments.mock.calls[0][0]).toBe(COLLECTION);
    expect([...chroma.addDocuments.mock.calls[0][3]].sort()).toEqual([...regionChunkIds(b, b.r.id)].sort());
    expect(chroma.deleteDocuments).toHaveBeenCalledTimes(1);
    expect(chroma.deleteDocuments).toHaveBeenCalledWith(COLLECTION, [oldId]);
    expect(journalRows(b)).toHaveLength(0);
  });

  it('patches the parent section and the region row', async () => {
    const b = await setup();
    const checksBefore = q(b).prepare('SELECT COUNT(*) FROM document_retrieval_checks WHERE document_id = ?').pluck().get(DOC);
    const { deps } = makeDeps(b);
    expect(await applyAcceptedAnswers(deps, DOC)).toBe('ok');
    const parentId = q(b).prepare('SELECT parent_chunk_id FROM text_chunks WHERE id = ?').pluck().get(regionChunkIds(b, b.r.id)[0]) as string;
    const parent = q(b).prepare('SELECT content FROM parent_sections WHERE id = ?').pluck().get(parentId) as string;
    expect(parent).toContain('LLM-assisted, verified');
    expect(regionRow(b, b.r.id).outcome).toBe('table_llm');
    expect(q(b).prepare('SELECT game_data_status FROM documents WHERE id = ?').pluck().get(DOC)).toBe('extraction_complete');
    expect(q(b).prepare('SELECT COUNT(*) FROM document_retrieval_checks WHERE document_id = ?').pluck().get(DOC)).toBe(checksBefore);
  });

  it('#334 TIER 1 item 2: a block with an empty header row ("|  |  |", stored normalised as "| | |" in the parent) is replaced and the parent then holds the new text', async () => {
    book = buildBook();
    const b = book;
    const lines = b.md.split('\n');
    const open = lines.findIndex((l) => BLOCK_OPEN_RE.exec(l)?.[2] === b.r.id);
    expect(open).toBeGreaterThanOrEqual(0);
    lines.splice(open + 2, 0, '|  |  |'); // empty header row right after the label: no ink, so sameInk still holds
    b.md = lines.join('\n');
    const p = swapPaths(b.dirs, NAME);
    fs.writeFileSync(p.md.final, b.md);
    fs.writeFileSync(p.staging.final, b.md);
    fs.writeFileSync(p.sidecar.final, JSON.stringify({ ...readSidecar(p.sidecar.final)!, md_sha: markdownFileHash(b.md) }));
    q(b).prepare('UPDATE documents SET file_hash = ? WHERE id = ?').run(markdownFileHash(b.md), DOC);
    await indexBook(b);
    insertAnswer(b.db, hashFromTextLines(b.r.lines), R_TABLE.join('\n'));
    const parentId = q(b).prepare('SELECT parent_chunk_id FROM text_chunks WHERE id = ?').pluck().get(regionChunkIds(b, b.r.id)[0]) as string;
    const parentOf = () => q(b).prepare('SELECT content FROM parent_sections WHERE id = ?').pluck().get(parentId) as string;
    expect(parentOf()).toContain('| | |');
    expect(parentOf()).not.toContain('|  |  |');
    const { deps } = makeDeps(b);
    expect(await applyAcceptedAnswers(deps, DOC)).toBe('ok');
    const parent = q(b).prepare('SELECT content FROM parent_sections WHERE id = ?').pluck()
      .get(q(b).prepare('SELECT parent_chunk_id FROM text_chunks WHERE id = ?').pluck().get(regionChunkIds(b, b.r.id)[0])) as string;
    expect(parent).toContain('LLM-assisted, verified');
    expect(parent).not.toContain('| | |');
    // The patched parent equals the parent a full reindex of the new md stores.
    const REF = '33333333-3333-4333-8333-333333333333';
    insertDoc(b.db, REF, 'ref-book-334', 'e'.repeat(64), 'f'.repeat(64));
    await new MarkdownExtractor(b.db).reindexFromMarkdown(REF, mdOnDisk(b), { blockNonce: NONCE });
    const parents = (docId: string) => q(b).prepare('SELECT content FROM parent_sections WHERE document_id = ? ORDER BY page_start').pluck().all(docId);
    expect(parents(DOC)).toEqual(parents(REF));
  });

  it('matches a full reindex and keeps self-test invariants', async () => {
    const b = await setup();
    const { deps } = makeDeps(b);
    expect(await applyAcceptedAnswers(deps, DOC)).toBe('ok');
    const newMd = mdOnDisk(b);
    const REF = '22222222-2222-4222-8222-222222222222';
    insertDoc(b.db, REF, 'ref-book', 'c'.repeat(64), 'd'.repeat(64));
    await new MarkdownExtractor(b.db).reindexFromMarkdown(REF, newMd, { blockNonce: NONCE });
    const strip = (rows: ReturnType<typeof chunks>) => rows.map(({ id: _id, ...rest }) => rest);
    expect(strip(chunks(b))).toEqual(strip(chunks(b, REF)));
    const contents = (ids: string[]) => ids.map((id) => q(b).prepare('SELECT content FROM text_chunks WHERE id = ?').pluck().get(id));
    expect(contents(regionChunkIds(b, b.r.id))).toEqual(contents(regionChunkIds(b, b.r.id, REF)));
    const parents = (docId: string) => q(b).prepare('SELECT content FROM parent_sections WHERE document_id = ? ORDER BY page_start').pluck().all(docId);
    expect(parents(DOC)).toEqual(parents(REF));
    // Self-test hard checks: every block of the md has a chunk_regions row; pages aligned.
    const linked = q(b).prepare('SELECT 1 FROM chunk_regions WHERE document_id = ? AND region_id = ?');
    for (const l of newMd.split('\n')) {
      const m = BLOCK_OPEN_RE.exec(l);
      if (m && m[1] === NONCE) expect(linked.get(DOC, m[2])).toBeTruthy();
    }
    const paged = chunks(b).map((c) => ({ content: c.content, start: c.pdf_page_start as number, end: c.pdf_page_end as number }));
    expect(pagesAligned(newMd, paged)).toBe(true);
  });

  it('matches compose with the overlay byte for byte', async () => {
    const b = await setup();
    const { deps } = makeDeps(b);
    expect(await applyAcceptedAnswers(deps, DOC)).toBe('ok');
    expect(mdOnDisk(b)).toBe(overlayMd(b, [[b.r, R_TABLE]]));
  });

  it('keeps table_llm on a file-mode re-compose (B3)', async () => {
    const b = await setup();
    const { deps } = makeDeps(b);
    expect(await applyAcceptedAnswers(deps, DOC)).toBe('ok');
    const composed = await composeFromFiles(composeDeps(b), { name: NAME, expectSha: SHA });
    // conversion.ts put the overlay on the child request.
    expect(runComposeChild).toHaveBeenCalledTimes(1);
    const req = vi.mocked(runComposeChild).mock.calls[0][0] as { mode: string; overlay?: Array<{ regionId: string; contentHash: string; lines: string[] }> };
    expect(req.mode).toBe('file');
    expect(req.overlay).toEqual([{ regionId: b.r.id, contentHash: hashFromTextLines(b.r.lines), lines: R_TABLE }]);
    expect(composed.status).toBe('ok');
    if (composed.status !== 'ok') return;
    composed.writeRegionRows(DOC);
    expect(regionRow(b, b.r.id).outcome).toBe('table_llm');
    const derivedHash = markdownFileHash(fs.readFileSync(composed.paths.md.tmp, 'utf8'));
    const stagingHash = markdownFileHash(stagingOnDisk(b));
    expect(derivedHash).toBe(stagingHash);
    const gds = q(b).prepare('SELECT game_data_status FROM documents WHERE id = ?').pluck().get(DOC) as string;
    // Phase R's rule (startupRecovery.ts): writeStaging = pending || staging hash !== derived hash.
    const writeStaging = gds === 'pending' || stagingHash !== derivedHash;
    expect(writeStaging).toBe(false);
    expect(gds).not.toBe('staged');
  });

  it('renames in rebuild order with the .llm.tmp suffix (A4, A12)', async () => {
    const b = await setup();
    const spy = vi.spyOn(fs, 'renameSync');
    const { deps } = makeDeps(b);
    expect(await applyAcceptedAnswers(deps, DOC)).toBe('ok');
    const p = swapPaths(b.dirs, NAME);
    expect(spy.mock.calls.map((c) => [c[0], c[1]])).toEqual([
      [`${p.staging.final}.llm.tmp`, p.staging.final],
      [`${p.sidecar.final}.llm.tmp`, p.sidecar.final],
      [`${p.md.final}.llm.tmp`, p.md.final],
    ]);
    spy.mockRestore();
    const tmps = [`${p.staging.final}.llm.tmp`, `${p.sidecar.final}.llm.tmp`, `${p.md.final}.llm.tmp`];
    for (const f of tmps) fs.writeFileSync(f, 'x');
    unlinkTmpCompanions(b.dirs, NAME);
    for (const f of tmps) expect(fs.existsSync(f)).toBe(false);
    for (const f of tmps) fs.writeFileSync(f, 'x');
    sweepTmpFiles({ dirs: b.dirs, pdfStore: { sweepSync: () => undefined } as never });
    for (const f of tmps) expect(fs.existsSync(f)).toBe(false);
    expect(fs.existsSync(p.md.final)).toBe(true);
  });

  it('journals Chroma adds and deletes (A5)', async () => {
    const b = await setup();
    const oldId = regionChunkIds(b, b.r.id)[0];
    const { deps, chroma } = makeDeps(b);
    const seen: Array<{ op: string; state: string | undefined }> = [];
    const stateNow = () => (q(b).prepare('SELECT state FROM llm_patch_journal WHERE document_id = ?').pluck().get(DOC) as string | undefined);
    chroma.addDocuments.mockImplementation(async () => { seen.push({ op: 'add', state: stateNow() }); });
    chroma.deleteDocuments.mockImplementation(async () => { seen.push({ op: 'delete', state: stateNow() }); });
    expect(await applyAcceptedAnswers(deps, DOC)).toBe('ok');
    expect(seen).toEqual([{ op: 'add', state: 'pending' }, { op: 'delete', state: 'committed' }]);
    expect(journalRows(b)).toHaveLength(0);

    // replayPatchJournal: committed -> the old ids, pending -> the new ids, rows removed.
    const OTHER = '33333333-3333-4333-8333-333333333333';
    insertDoc(b.db, OTHER, 'other-book', 'e'.repeat(64), 'f'.repeat(64));
    const ins = q(b).prepare("INSERT INTO llm_patch_journal (document_id, source_name, state, add_ids_json, delete_ids_json, created_at) VALUES (?, ?, ?, ?, ?, '2026-11-25T00:00:00.000Z')");
    ins.run(DOC, NAME, 'committed', JSON.stringify(['n1', 'n2']), JSON.stringify([oldId]));
    ins.run(OTHER, 'other-book', 'pending', JSON.stringify(['n3', 'n4']), JSON.stringify(['o9']));
    chroma.deleteDocuments.mockClear();
    chroma.deleteDocuments.mockImplementation(async () => undefined);
    expect(await replayPatchJournal({ db: b.db, vectorService: deps.vectorService })).toBe(2);
    expect(chroma.deleteDocuments).toHaveBeenCalledWith(COLLECTION, [oldId]);
    expect(chroma.deleteDocuments).toHaveBeenCalledWith('global_other-book_chunks', ['n3', 'n4']);
    expect(chroma.deleteDocuments).toHaveBeenCalledTimes(2);
    expect(journalRows(b)).toHaveLength(0);
  });

  it('removes a deleted book\'s vectors by document_id on replay (#430), and drops a pending row even when removal fails', async () => {
    const b = await setup();
    const { deps, chroma } = makeDeps(b);
    const GONE = '44444444-4444-4444-8444-444444444444'; // no documents row: deleted after a crash
    const ins = q(b).prepare("INSERT INTO llm_patch_journal (document_id, source_name, state, add_ids_json, delete_ids_json, created_at) VALUES (?, ?, ?, ?, ?, '2026-11-25T00:00:00.000Z')");
    ins.run(GONE, NAME, 'pending', JSON.stringify(['a1', 'a2']), JSON.stringify(['o1']));
    chroma.deleteDocuments.mockClear();
    chroma.deleteDocuments.mockImplementation(async () => undefined);
    expect(await replayPatchJournal({ db: b.db, vectorService: deps.vectorService })).toBe(1);
    // #430: by document_id (never recreates a dropped collection), not by the add ids.
    expect(chroma.deleteWhereIfExists).toHaveBeenCalledWith(COLLECTION, { document_id: GONE });
    expect(chroma.deleteWhereIfExists).toHaveBeenCalledTimes(1);
    expect(chroma.deleteDocuments).not.toHaveBeenCalled();
    expect(journalRows(b)).toHaveLength(0);

    // A pending row: the removal throws, the row still goes (never retried forever).
    ins.run(GONE, NAME, 'pending', JSON.stringify(['a3']), JSON.stringify([]));
    chroma.deleteWhereIfExists.mockImplementationOnce(async () => { throw new Error('chroma refused'); });
    expect(await replayPatchJournal({ db: b.db, vectorService: deps.vectorService })).toBe(1);
    expect(journalRows(b)).toHaveLength(0);

    // #430 item 4: a committed row of a deleted book removes the book's vectors by document_id, then drops the row.
    ins.run(GONE, NAME, 'committed', JSON.stringify(['a4']), JSON.stringify(['o4']));
    chroma.deleteWhereIfExists.mockClear();
    chroma.deleteDocuments.mockClear();
    expect(await replayPatchJournal({ db: b.db, vectorService: deps.vectorService })).toBe(1);
    expect(chroma.deleteWhereIfExists).toHaveBeenCalledWith(COLLECTION, { document_id: GONE });
    expect(chroma.deleteWhereIfExists).toHaveBeenCalledTimes(1);
    expect(chroma.deleteDocuments).not.toHaveBeenCalled();
    expect(journalRows(b)).toHaveLength(0);

    // A committed row whose removal is refused is kept for the next replay, which drops it.
    ins.run(GONE, NAME, 'committed', JSON.stringify(['a5']), JSON.stringify(['o5']));
    chroma.deleteWhereIfExists.mockImplementationOnce(async () => { throw new Error('chroma refused'); });
    expect(await replayPatchJournal({ db: b.db, vectorService: deps.vectorService })).toBe(0);
    expect(journalRows(b)).toHaveLength(1);
    expect(await replayPatchJournal({ db: b.db, vectorService: deps.vectorService })).toBe(1);
    expect(journalRows(b)).toHaveLength(0);
  });

  it('returns nothing before taking the slot when no target applies (A3)', async () => {
    const runSpy = vi.spyOn(indexingSlot, 'run');
    // No accepted answer.
    let b = await setup({ answers: false });
    expect(await applyAcceptedAnswers(makeDeps(b).deps, DOC)).toBe('nothing');
    expect(runSpy).not.toHaveBeenCalled();
    // A non-sameInk answer (one extra word) -> inapplicable, then nothing.
    q(b).prepare('DELETE FROM region_llm_answers').run();
    insertAnswer(b.db, hashFromTextLines(b.r.lines), tableLines(R_CELLS[0], [...R_CELLS.slice(1), ['Injected', 'row']]).join('\n'));
    const before = mdOnDisk(b);
    expect(await applyAcceptedAnswers(makeDeps(b).deps, DOC)).toBe('nothing');
    expect(regionRow(b, b.r.id).llm_note).toBe('inapplicable');
    expect(mdOnDisk(b)).toBe(before);
    runSpy.mockClear();
    expect(await applyAcceptedAnswers(makeDeps(b).deps, DOC)).toBe('nothing');
    expect(runSpy).not.toHaveBeenCalled();
    // Fallback sidecar -> nothing, targets inapplicable, no slot (R1).
    for (const db of openDbs.splice(0)) db.close();
    fs.rmSync(b.root, { recursive: true, force: true });
    b = await setup();
    const scPath = swapPaths(b.dirs, NAME).sidecar.final;
    fs.writeFileSync(scPath, JSON.stringify({ ...readSidecar(scPath), compose: 'fallback' }));
    runSpy.mockClear();
    expect(await applyAcceptedAnswers(makeDeps(b).deps, DOC)).toBe('nothing');
    expect(regionRow(b, b.r.id).llm_note).toBe('inapplicable');
    expect(runSpy).not.toHaveBeenCalled();
  });

  it('honours the #289 guards and fails closed', async () => {
    const b = await setup();
    const before = { md: mdOnDisk(b), chunks: chunks(b) };
    const unchanged = (): void => {
      expect(mdOnDisk(b)).toBe(before.md);
      expect(chunks(b)).toEqual(before.chunks);
      expect(regionRow(b, b.r.id).outcome).toBe('lines_low');
    };
    // isDeleting(id)
    beginDelete(DOC, NAME);
    try {
      const { deps, chroma } = makeDeps(b);
      expect(await applyAcceptedAnswers(deps, DOC)).toBe('busy');
      expect(chroma.addDocuments).not.toHaveBeenCalled();
    } finally {
      endDelete(DOC, NAME);
    }
    unchanged();
    // A same-name live extraction.
    const SIB = '44444444-4444-4444-8444-444444444444';
    insertDoc(b.db, SIB, NAME, '9'.repeat(64), SHA, { gds: 'extracting' });
    expect(await applyAcceptedAnswers(makeDeps(b).deps, DOC)).toBe('busy');
    unchanged();
    q(b).prepare('DELETE FROM documents WHERE id = ?').run(SIB);
    // addDocuments throws -> error, md unchanged, no journal row.
    {
      const { deps, chroma } = makeDeps(b);
      chroma.addDocuments.mockRejectedValue(new Error('chroma down'));
      expect(await applyAcceptedAnswers(deps, DOC)).toBe('error');
      unchanged();
      expect(journalRows(b)).toHaveLength(0);
    }
    // Security: isDeleting set between steps 4 and 5 -> no rename, no row change, the adds removed via the journal.
    {
      const { deps, chroma } = makeDeps(b);
      chroma.addDocuments.mockImplementation(async () => { beginDelete(DOC, NAME); });
      try {
        expect(await applyAcceptedAnswers(deps, DOC)).toBe('busy');
      } finally {
        endDelete(DOC, NAME);
      }
      unchanged();
      expect(stagingOnDisk(b)).toBe(before.md);
      const added = chroma.addDocuments.mock.calls[0][3];
      expect(chroma.deleteDocuments).toHaveBeenCalledWith(COLLECTION, added);
      expect(journalRows(b)).toHaveLength(0);
      const p = swapPaths(b.dirs, NAME);
      for (const f of [p.md.final, p.sidecar.final, p.staging.final]) expect(fs.existsSync(`${f}.llm.tmp`)).toBe(false);
    }
  });

  it('classifies new chunks after the claim and slot are released (A6)', async () => {
    const b = await setup();
    const results = (ids: number) => JSON.stringify({ results: Array.from({ length: ids }, (_, id) => ({ id, content_type: 'table', tags: [] })) });
    const llm = { complete: vi.fn(async (_s: string, user: string) => ({ text: results((JSON.parse(user) as unknown[]).length) })), parseJSON: (t: string) => JSON.parse(t) };
    const { deps, vs } = makeDeps(b, { llm: llm as unknown as Pick<LLMClient, 'complete' | 'parseJSON'> });
    const at: Array<{ ingesting: boolean; holders: number }> = [];
    const real = vs.classifyChunkSubset.bind(vs);
    vi.spyOn(vs, 'classifyChunkSubset').mockImplementation((...args) => {
      at.push({ ingesting: isIngestingName(NAME), holders: indexingSlot.holders });
      return real(...args);
    });
    vi.useFakeTimers();
    const endGm = gmActivityBegin();
    let classified: Promise<void> | null = null;
    expect(await applyAcceptedAnswers(deps, DOC, { onClassify: (p) => { classified = p; } })).toBe('ok');
    expect(at).toEqual([{ ingesting: false, holders: 0 }]);
    expect(classified).not.toBeNull();
    await vi.advanceTimersByTimeAsync(300_000);
    expect(llm.complete).not.toHaveBeenCalled(); // GM still in flight
    endGm();
    await vi.advanceTimersByTimeAsync(119_000);
    expect(llm.complete).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(2_000);
    await classified;
    expect(llm.complete).toHaveBeenCalledTimes(1);
    const newIds = regionChunkIds(b, b.r.id);
    expect(newIds.map((id) => q(b).prepare('SELECT content_type FROM text_chunks WHERE id = ?').pluck().get(id))).toEqual(['table', 'table']);
    vi.useRealTimers();
    _resetGmActivity(); // the GM end above was stamped on the fake clock

    // Day cap reached -> 0 CLI calls, new chunks content_type NULL.
    for (const db of openDbs.splice(0)) db.close();
    fs.rmSync(b.root, { recursive: true, force: true });
    const b2 = await setup();
    process.env.LLM_ASSIST_MAX_ASKS_PER_DAY = '1';
    q(b2).prepare('INSERT INTO llm_assist_day_asks (day, asks) VALUES (?, 1)').run(new Date().toISOString().slice(0, 10));
    const llm2 = { complete: vi.fn(async () => ({ text: results(2) })), parseJSON: (t: string) => JSON.parse(t) };
    const d2 = makeDeps(b2, { llm: llm2 as unknown as Pick<LLMClient, 'complete' | 'parseJSON'> });
    let classified2: Promise<void> | null = null;
    expect(await applyAcceptedAnswers(d2.deps, DOC, { onClassify: (p) => { classified2 = p; } })).toBe('ok');
    await classified2;
    expect(llm2.complete).not.toHaveBeenCalled();
    expect(regionChunkIds(b2, b2.r.id).map((id) => q(b2).prepare('SELECT content_type FROM text_chunks WHERE id = ?').pluck().get(id))).toEqual([null, null]);
  });

  it('classifies through the region-assist client, never the shared retrying client (spend caps bound every CLI run)', async () => {
    const b = await setup();
    const results = (n: number) => JSON.stringify({ results: Array.from({ length: n }, (_, id) => ({ id, content_type: 'table', tags: [] })) });
    // The vector service's own client (default maxRetries 3) must not be used for #332 classification.
    const shared = { complete: vi.fn(async () => ({ text: results(2) })), parseJSON: (t: string) => JSON.parse(t) };
    const assist = { complete: vi.fn(async (_s: string, user: string) => ({ text: results((JSON.parse(user) as unknown[]).length) })), parseJSON: (t: string) => JSON.parse(t) };
    const { deps } = makeDeps(b, { llm: shared as unknown as Pick<LLMClient, 'complete' | 'parseJSON'> });
    deps.classifyLlm = assist as unknown as Pick<LLMClient, 'complete' | 'parseJSON'>;
    let classified: Promise<void> | null = null;
    expect(await applyAcceptedAnswers(deps, DOC, { onClassify: (p) => { classified = p; } })).toBe('ok');
    await classified;
    // 2 new chunks = 1 batch = exactly 1 counted day ask and 1 CLI run, on the assist client.
    expect(assist.complete).toHaveBeenCalledTimes(1);
    expect(shared.complete).not.toHaveBeenCalled();
    expect(q(b).prepare('SELECT asks FROM llm_assist_day_asks').pluck().get()).toBe(1);
  });

  it('#436 note (a): while cliUnavailable() holds, step 7 takes no day ask and makes no CLI call; flipped, it takes one', async () => {
    const b = await setup();
    const results = (n: number) => JSON.stringify({ results: Array.from({ length: n }, (_, id) => ({ id, content_type: 'table', tags: [] })) });
    const llm = { complete: vi.fn(async (_s: string, user: string) => ({ text: results((JSON.parse(user) as unknown[]).length) })), parseJSON: (t: string) => JSON.parse(t) };
    const { deps, vs } = makeDeps(b);
    deps.classifyLlm = llm as unknown as Pick<LLMClient, 'complete' | 'parseJSON'>;
    let take: (() => boolean) | null = null;
    const real = vs.classifyChunkSubset.bind(vs);
    vi.spyOn(vs, 'classifyChunkSubset').mockImplementation((id, newChunks, opts) => {
      take = opts.takeDayAsk;
      return real(id, newChunks, opts);
    });
    const dayRows = (): number => q(b).prepare('SELECT COALESCE(SUM(asks), 0) FROM llm_assist_day_asks').pluck().get() as number;
    let down = true;
    let classified: Promise<void> | null = null;
    expect(await applyAcceptedAnswers(deps, DOC, { cliUnavailable: () => down, onClassify: (p) => { classified = p; } })).toBe('ok');
    await classified;
    expect(llm.complete).not.toHaveBeenCalled();
    expect(regionChunkIds(b, b.r.id).map((id) => q(b).prepare('SELECT content_type FROM text_chunks WHERE id = ?').pluck().get(id))).toEqual([null, null]);
    expect(dayRows()).toBe(0);
    expect(take).not.toBeNull();
    expect(take!()).toBe(false);
    expect(dayRows()).toBe(0);
    down = false;
    expect(take!()).toBe(true);
    expect(dayRows()).toBe(1);
  });

  it('runs the CLI once per counted ask: the region-assist client has no internal retries', () => {
    expect(LLM_ASSIST_CLI_RETRIES).toBe(0);
  });

  it('stays within the replace memory budget (A7)', async () => {
    // A ~32 MiB md: the filler before the block brings the book just under MAX_INDEX_MD_BYTES.
    const unit = 'The quick narrator walks along the neon boulevard while rain falls on chrome towers.\n';
    book = buildBook({ filler: unit.repeat(Math.floor((32 * MiB - 8 * 1024) / unit.length)) });
    const b = book;
    await indexBook(b);
    insertAnswer(b.db, hashFromTextLines(b.r.lines), R_TABLE.join('\n'));
    const { deps } = makeDeps(b);
    const gc = (globalThis as { gc?: () => void }).gc;
    gc?.();
    const before = process.memoryUsage().heapUsed;
    expect(await applyAcceptedAnswers(deps, DOC)).toBe('ok');
    gc?.();
    const growth = process.memoryUsage().heapUsed - before;
    expect(growth).toBeLessThanOrEqual(LLM_ASSIST_REPLACE_MD_FACTOR * 32 * MiB);
    expect(mdOnDisk(b)).toContain(LABEL_P3);
  }, 120_000);

  it('skips a patch whose new md would pass MAX_INDEX_MD_BYTES (R1)', async () => {
    const b = await setup();
    const before = mdOnDisk(b);
    const { deps } = makeDeps(b, { maxMdBytes: Buffer.byteLength(before) + 10 });
    expect(await applyAcceptedAnswers(deps, DOC)).toBe('skipped');
    expect(regionRow(b, b.r.id).llm_note).toBe('inapplicable');
    expect(mdOnDisk(b)).toBe(before);
  });

  it('replays or defers a leftover journal row at step 1', async () => {
    const b = await setup();
    const ins = q(b).prepare("INSERT INTO llm_patch_journal (document_id, source_name, state, add_ids_json, delete_ids_json, created_at) VALUES (?, ?, 'committed', ?, ?, '2026-11-24T00:00:00.000Z')");
    ins.run(DOC, NAME, JSON.stringify(['x-new']), JSON.stringify(['x-old']));
    // Chroma unhealthy -> busy, row kept.
    {
      const { deps, state } = makeDeps(b);
      state.healthy = false;
      expect(await applyAcceptedAnswers(deps, DOC)).toBe('busy');
      expect(journalRows(b)).toHaveLength(1);
      expect(regionRow(b, b.r.id).outcome).toBe('lines_low');
    }
    // Healthy -> the leftover's delete ids are removed, the row goes, then the patch applies.
    const { deps, chroma } = makeDeps(b);
    expect(await applyAcceptedAnswers(deps, DOC)).toBe('ok');
    expect(chroma.deleteDocuments.mock.calls[0]).toEqual([COLLECTION, ['x-old']]);
    expect(journalRows(b)).toHaveLength(0);
    expect(regionRow(b, b.r.id).outcome).toBe('table_llm');
  });

  it('keeps the journal row pending when the add cleanup fails', async () => {
    const b = await setup();
    const OTHER = '33333333-3333-4333-8333-333333333333';
    insertDoc(b.db, OTHER, 'other-book', 'e'.repeat(64), 'f'.repeat(64));
    q(b).prepare("INSERT INTO llm_patch_journal (document_id, source_name, state, add_ids_json, delete_ids_json, created_at) VALUES (?, 'other-book', 'committed', '[\"a\"]', '[\"b\"]', '2026-11-24T00:00:00.000Z')").run(OTHER);
    const { deps, chroma } = makeDeps(b);
    chroma.addDocuments.mockRejectedValue(new Error('add failed'));
    chroma.deleteDocuments.mockRejectedValue(new Error('delete failed'));
    const before = mdOnDisk(b);
    expect(await applyAcceptedAnswers(deps, DOC)).toBe('error');
    const rows = journalRows(b);
    expect(rows.find((r) => r.document_id === DOC)?.state).toBe('pending');
    expect(rows.find((r) => r.document_id === OTHER)).toMatchObject({ state: 'committed', add_ids_json: '["a"]', delete_ids_json: '["b"]' });
    expect(mdOnDisk(b)).toBe(before);
  });

  it('refuses stored markdown with a block sentinel before sameInk', async () => {
    const b = await setup({ answers: false });
    insertAnswer(b.db, hashFromTextLines(b.r.lines), [...R_TABLE, `<!-- dm:block ${NONCE} ${b.r.id} -->`].join('\n'));
    const before = mdOnDisk(b);
    expect(await applyAcceptedAnswers(makeDeps(b).deps, DOC)).toBe('nothing');
    expect(regionRow(b, b.r.id).llm_note).toBe('inapplicable');
    expect(sameInk).not.toHaveBeenCalled();
    expect(mdOnDisk(b)).toBe(before);
  });

  it('returns busy when the slot wait times out (30 s)', async () => {
    const b = await setup();
    const held = await indexingSlot.acquire({ waitMs: 0 });
    expect(held.status).toBe('ok');
    vi.useFakeTimers();
    let result: string | null = null;
    const p = applyAcceptedAnswers(makeDeps(b).deps, DOC).then((r) => { result = r; });
    await vi.advanceTimersByTimeAsync(29_999);
    expect(result).toBeNull();
    await vi.advanceTimersByTimeAsync(1);
    await p;
    expect(result).toBe('busy');
    expect(isIngesting(DOC)).toBe(false);
    if (held.status === 'ok') held.permit.release();
    expect(regionRow(b, b.r.id).outcome).toBe('lines_low');
  });

  it('never patches a target beyond the overlay byte budget', async () => {
    const b = await setup({ r2: true });
    expect(regionRow(b, b.r2!.id)).toMatchObject({ class: 'table', outcome: 'lines_low' }); // fixture precondition
    const budget = Buffer.byteLength(R_TABLE.join('\n')) + 1; // R fits, R2 (page 4, after R) does not
    const { deps } = makeDeps(b, { overlayMaxBytes: budget });
    const selectedBefore = overlayForPdf(b.db.getDatabase(), SHA, { maxBytes: budget, log: () => undefined }).map((e) => e.regionId);
    expect(await applyAcceptedAnswers(deps, DOC)).toBe('ok');
    expect(selectedBefore).toEqual([b.r.id]);
    expect(regionRow(b, b.r.id).outcome).toBe('table_llm');
    expect(regionRow(b, b.r2!.id)).toMatchObject({ outcome: 'lines_low', llm_note: 'inapplicable' });
    expect(mdOnDisk(b)).toBe(overlayMd(b, [[b.r, R_TABLE]]));
    expect(overlayForPdf(b.db.getDatabase(), SHA, { maxBytes: budget, log: () => undefined }).map((e) => e.regionId)).toEqual(selectedBefore);
    const composed = await composeFromFiles(composeDeps(b), { name: NAME, expectSha: SHA });
    expect(composed.status).toBe('ok');
    if (composed.status !== 'ok') return;
    const derived = fs.readFileSync(composed.paths.md.tmp, 'utf8');
    expect(derived).toBe(stagingOnDisk(b));
    expect(derived).toBe(mdOnDisk(b));
  });

  it('removes chunk vectors through the new wrapper', async () => {
    const b = await setup();
    const { vs, chroma } = makeDeps(b);
    await vs.removeChunkVectors({ scope: 'global', sourceName: NAME }, ['a', 'b']);
    expect(chroma.deleteDocuments).toHaveBeenCalledTimes(1);
    expect(chroma.deleteDocuments).toHaveBeenCalledWith(COLLECTION, ['a', 'b']);
  });

  it('returns busy when the replay fails while Chroma is healthy (R7)', async () => {
    const b = await setup();
    q(b).prepare("INSERT INTO llm_patch_journal (document_id, source_name, state, add_ids_json, delete_ids_json, created_at) VALUES (?, ?, 'pending', '[\"x\"]', '[\"y\"]', '2026-11-24T00:00:00.000Z')").run(DOC, NAME);
    const before = mdOnDisk(b);
    const { deps, chroma } = makeDeps(b);
    chroma.deleteDocuments.mockRejectedValue(new Error('delete failed'));
    let r: string | undefined;
    await expect((async () => { r = await applyAcceptedAnswers(deps, DOC); })()).resolves.toBeUndefined();
    expect(r).toBe('busy');
    expect(journalRows(b)).toEqual([expect.objectContaining({ document_id: DOC, state: 'pending', add_ids_json: '["x"]' })]);
    expect(chroma.addDocuments).not.toHaveBeenCalled();
    expect(mdOnDisk(b)).toBe(before);
  });

  it('applies an answer only when kept_hash equals content_hash (F2)', async () => {
    const b = await setup({ r2: true });
    q(b).prepare('UPDATE document_picture_regions SET kept_hash = NULL WHERE document_id = ? AND id = ?').run(DOC, b.r.id);
    q(b).prepare('UPDATE document_picture_regions SET kept_hash = ? WHERE document_id = ? AND id = ?').run('f'.repeat(64), DOC, b.r2!.id);
    const before = mdOnDisk(b);
    const { deps, chroma } = makeDeps(b);
    expect(await applyAcceptedAnswers(deps, DOC)).toBe('nothing');
    expect(regionRow(b, b.r.id)).toMatchObject({ outcome: 'lines_low', llm_note: 'kept_mismatch' });
    expect(regionRow(b, b.r2!.id)).toMatchObject({ outcome: 'lines_low', llm_note: 'kept_mismatch' });
    expect(sameInk).not.toHaveBeenCalled();
    expect(chroma.addDocuments).not.toHaveBeenCalled();
    expect(mdOnDisk(b)).toBe(before);
    const composed = await composeFromFiles(composeDeps(b), { name: NAME, expectSha: SHA });
    expect(composed.status).toBe('ok');
    if (composed.status !== 'ok') return;
    expect(fs.readFileSync(composed.paths.md.tmp, 'utf8')).toBe(mdOnDisk(b));
  });

  it('marks class and outcome mismatches at step 0 (F4)', async () => {
    const b = await setup({ r2: true });
    q(b).prepare("UPDATE document_picture_regions SET class = 'stat_block' WHERE document_id = ? AND id = ?").run(DOC, b.r.id);
    q(b).prepare("UPDATE document_picture_regions SET outcome = 'table_high' WHERE document_id = ? AND id = ?").run(DOC, b.r2!.id);
    const runSpy = vi.spyOn(indexingSlot, 'run');
    const { deps, logs } = makeDeps(b);
    expect(await applyAcceptedAnswers(deps, DOC)).toBe('nothing');
    expect(regionRow(b, b.r.id).llm_note).toBe('inapplicable');
    expect(regionRow(b, b.r2!.id).llm_note).toBe('inapplicable');
    expect(logs).toEqual(expect.arrayContaining(['[llm-assist] class_mismatch', '[llm-assist] outcome_mismatch']));
    expect(runSpy).not.toHaveBeenCalled();
  });
});
