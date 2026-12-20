// #332 Phase 2: compose overlay, kept hash, region columns, retention (plan .omc/02_plans/resolved/issue-332.md,
// iteration 5; milestone REQUIRED item 2). Expected values come from the plan, not from the code. Fixtures are
// synthetic: no RTG text. Coordinates: integer tenths of a point; the helpers take points.
import { createHash } from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { DatabaseService } from '../database/sqlite.js';
import { makeFileRegionRowsWriter, makeRegionRowsWriter } from '../sourcebooks/conversion.js';
import { rollBack, rollForward, type JournalRow } from '../sourcebooks/editionSwap.js';
import { encodeRegion, encodeTextlayerGz } from './codec.js';
import { compose } from './compose.js';
import { DEFAULT_COMPOSE_LIMITS, handleComposeRequest, sanitiseOcrOverlay, sanitiseOverlay } from './compose.child.js';
import { tableLines } from './format.js';
import { linesJsonKept } from './linesJsonKept.js';
import { backfillContentHashes, sweepOrphanAnswers } from './llmAssist/cache.js';
import * as eligibility from './llmAssist/eligibility.js';
import { hashFromEncoded, hashFromTextLines } from './llmAssist/hash.js';
import { overlayForEncoded, overlayForPdf, overlayRows, selectOverlayRows } from './llmAssist/overlay.js';
import {
  picToken,
  recoveryWord,
  type ComposeFileRequest,
  type ComposeImportRequest,
  type ComposeOverlayEntry,
  type ComposeRegionReport,
  type EncodedRegion,
  type RegionRecord,
  type TextLine,
  type TextlayerFile,
} from './types.js';
import { RECOVERY_VERSION } from './version.js';

// F1: every applicable-answer query must call the one builder; wrap it so the calls are visible.
vi.mock('./llmAssist/eligibility.js', async (importOriginal) => {
  const m = await importOriginal<typeof import('./llmAssist/eligibility.js')>();
  return { ...m, applicableAnswerWhere: vi.fn(m.applicableAnswerWhere) };
});

const NONCE = 'a1b2c3d4e5f60718';
const SHA_A = 'a'.repeat(64);
const LLM_LABEL_P3 = '[Recovered table, PDF p.3, LLM-assisted, verified]';
const T = (v: number): number => Math.round(v * 10);
const rid = (name: string): string => createHash('sha256').update(name).digest('hex');

let seq = 0;
function line(text: string, x: number, baseline: number, o: { size?: number; hidden?: number } = {}): TextLine {
  const size = o.size ?? 10;
  const w = 0.5 * size;
  return {
    seq: seq++,
    dir: 0,
    hidden: o.hidden ?? 0,
    bbox: [T(x), T(baseline - 0.8 * size), T(x + Math.max(1, text.length) * w), T(baseline + 0.2 * size)],
    text,
    chars: [...text].map((c, i) => ({
      c, x0: T(x + i * w), x1: T(x + (i + 1) * w), baseline: T(baseline), size: T(size), flags: 0,
    })),
  };
}
function region(name: string, page: number, lines: TextLine[], o: Partial<RegionRecord> = {}): RegionRecord {
  return {
    id: rid(name), page, ordinal: 0, bbox: [T(40), T(80), T(560), T(700)], pageSize: [T(612), T(792)],
    placement: 'token', error: null, lines, ...o,
  };
}

// Class `unknown`, rendered `lines_low` (no grid, 8 medium lines).
const UNK_TEXT = [
  ['Station relay tower northside', 'Corridor eastern wing three'],
  ['Maintenance shaft accessway', 'Lounge and the bar areaxx'],
  ['Storage closet alphabetic', 'Cargo bay doors openinged'],
  ['Medical bay second floorxx', 'Armory locked at nighttime'],
];
function unknownLines(): TextLine[] {
  return [
    line(UNK_TEXT[0][0], 50, 100), line(UNK_TEXT[0][1], 230, 112), line(UNK_TEXT[1][0], 70, 131), line(UNK_TEXT[1][1], 300, 139),
    line(UNK_TEXT[2][0], 120, 163), line(UNK_TEXT[2][1], 260, 171), line(UNK_TEXT[3][0], 40, 196), line(UNK_TEXT[3][1], 330, 204),
  ];
}
const unknownTable = (): string[] => tableLines(UNK_TEXT[0], UNK_TEXT.slice(1));

// Plan fixture F, lines 10 pt apart: class `table`, rendered `lines_low`.
function fLines(): TextLine[] {
  return [line('Roll', 60, 110), line('Result', 110, 110), line('1-3', 60, 120), line('Gang fight', 110, 120),
    line('4-6', 60, 130), line('Corp raid', 110, 130)];
}
const fTable = (): string[] => tableLines(['Roll', 'Result'], [['1-3', 'Gang fight'], ['4-6', 'Corp raid']]);
// The same table 15 pt apart: `table_high`.
function highLines(): TextLine[] {
  return [line('Roll', 60, 110), line('Result', 160, 110), line('1-3', 60, 125), line('Gang fight', 160, 125),
    line('4-6', 60, 140), line('Corp raid', 160, 140)];
}
// `stat_block` (HP + INIT + MOVE + 2 labels).
function statLines(): TextLine[] {
  return [line('Vex Arlo', 50, 100), line('HP 40', 50, 115), line('INIT 12', 120, 115), line('MOVE 5', 190, 115),
    line('REP 4', 50, 130), line('INT 5 REF 6 DEX 7', 50, 145)];
}

function mdFor(regions: RegionRecord[]): string {
  return ['## Page 3', '', 'Native text.', '', ...regions.flatMap((r) => [picToken(r.id), '']), '## Page 4', '', 'End.', ''].join('\n');
}
function composeWith(regions: RegionRecord[], overlay?: Map<string, { contentHash: string; lines: string[] }>) {
  return compose(mdFor(regions), { regions }, RECOVERY_VERSION, NONCE, overlay ? { llmOverlay: overlay } : {});
}
const entryFor = (r: RegionRecord, lines: string[]) => new Map([[r.id, { contentHash: hashFromTextLines(r.lines), lines }]]);
const count = (hay: string, needle: string): number => hay.split(needle).length - 1;

let tmp: string;
let dbs: DatabaseService | null = null;
beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dm332-overlay-'));
  vi.mocked(eligibility.applicableAnswerWhere).mockClear();
});
afterEach(() => {
  dbs?.close();
  dbs = null;
  fs.rmSync(tmp, { recursive: true, force: true });
});

function openDb(): DatabaseService {
  dbs = new DatabaseService(path.join(tmp, 'db.sqlite'));
  return dbs;
}
function insertDoc(db: DatabaseService, id: string, name: string, sha: string): void {
  db.getDatabase().prepare(
    `INSERT INTO documents (id, scope, source_name, filename, file_hash, file_size_bytes, uploaded_at, status, game_data_status, enabled, md_cache_path, pdf_source_hash)
     VALUES (?, 'global', ?, ?, ?, 1, '2026-11-25T00:00:00.000Z', 'ready', 'complete', 1, ?, ?)`,
  ).run(id, name, `${name}.md`, 'f'.repeat(64), `${name}.md`, sha);
}
function insertAnswer(
  db: DatabaseService, hash: string, markdown: string | null,
  o: { pv?: number; model?: string; status?: string; at?: string } = {},
): void {
  db.getDatabase().prepare(
    'INSERT INTO region_llm_answers (content_hash, prompt_version, model, status, markdown, reason, created_at) VALUES (?, ?, ?, ?, ?, NULL, ?)',
  ).run(hash, o.pv ?? 1, o.model ?? 'm', o.status ?? 'accepted', markdown, o.at ?? '2026-11-25T00:00:00.000Z');
}
function report(r: EncodedRegion, cls: ComposeRegionReport['cls'], outcome: ComposeRegionReport['outcome'], kept: string | null): ComposeRegionReport {
  return { id: r.id, page: r.page, ordinal: r.ordinal, cls, confidence: 'low', outcome, placement: 'token', hidden_count: 0, features: null, kept_hash: kept };
}
function writeRows(db: DatabaseService, docId: string, encoded: EncodedRegion[], cls: Array<ComposeRegionReport['cls']>, outcomes?: Array<ComposeRegionReport['outcome']>): void {
  makeRegionRowsWriter(db, encoded, encoded.map((e, i) => report(e, cls[i], outcomes?.[i] ?? 'lines_low', hashFromEncoded(e.lines))), new Map())(docId);
}
function regionRow(db: DatabaseService, docId: string, id: string) {
  return db.getDatabase().prepare(
    'SELECT content_hash, kept_hash, llm_note, lines_json, outcome FROM document_picture_regions WHERE document_id = ? AND id = ?',
  ).get(docId, id) as { content_hash: string | null; kept_hash: string | null; llm_note: string | null; lines_json: string | null; outcome: string };
}
function answerHashes(db: DatabaseService): string[] {
  return (db.getDatabase().prepare('SELECT content_hash FROM region_llm_answers ORDER BY content_hash').pluck().all() as string[]);
}
/** A small encoded region whose markdown answer is `md` lines (page/ordinal set by the caller). */
function encodedSmall(name: string, page: number, ordinal: number, text: string): EncodedRegion {
  return encodeRegion(region(name, page, [line(text, 60, 110 + ordinal)], { ordinal }));
}

/** Docling md + gz in `tmp` for the compose child, and the two request builders. */
function childFiles(regions: RegionRecord[]) {
  const file: TextlayerFile = {
    format: 1, pdf_sha256: SHA_A, nonce: NONCE, pages: [3, 4].map((page) => ({ page, width: T(612), height: T(792) })),
    status: 'ok', hidden_counts: {}, regions,
  };
  const mdPath = path.join(tmp, 'book.docling.md');
  const gzPath = path.join(tmp, 'book.textlayer.json.gz');
  fs.writeFileSync(mdPath, mdFor(regions));
  fs.writeFileSync(gzPath, encodeTextlayerGz(file));
  const fileReq = (overlay?: ComposeOverlayEntry[]): ComposeFileRequest => ({
    mode: 'file', doclingMdPath: mdPath, gzPath, version: RECOVERY_VERSION, nonce: NONCE, expectSha: SHA_A, ...(overlay ? { overlay } : {}),
  });
  const importReq = (overlay?: ComposeOverlayEntry[]): ComposeImportRequest => ({
    mode: 'import', doclingMdPath: mdPath, header: { pdf_sha256: SHA_A, nonce: NONCE, status: 'ok', hidden_counts: {} },
    pages: file.pages, regions: regions.map((r) => encodeRegion(r)), gzTmpPath: path.join(tmp, 'book.textlayer.json.gz.tmp'),
    version: RECOVERY_VERSION, nonce: NONCE, ...(overlay ? { overlay } : {}),
  });
  return { fileReq, importReq };
}

describe('#332 Phase 2: compose overlay, kept hash, region columns, retention', () => {
  it('substitutes a matching overlay for a lines_low unknown region', () => {
    const r = region('unk', 3, unknownLines());
    const plain = composeWith([r]);
    expect(plain.regions[0]).toMatchObject({ cls: 'unknown', outcome: 'lines_low' });
    const out = composeWith([r], entryFor(r, unknownTable()));
    expect(out.regions[0]).toMatchObject({ outcome: 'table_llm', confidence: 'high' });
    expect(count(out.md, LLM_LABEL_P3)).toBe(1);
    expect(out.md).toContain(`${LLM_LABEL_P3}\n${unknownTable().join('\n')}\n`);
    expect(out.counts.table_llm).toBe(1);
    expect(out.counts.lines_low).toBe(0);
    // a table_medium region of an LLM class is asked too, so it substitutes as well
    const f = region('f', 3, fLines());
    expect(composeWith([f]).regions[0]).toMatchObject({ cls: 'table', outcome: 'lines_low' });
    expect(composeWith([f], entryFor(f, fTable())).regions[0].outcome).toBe('table_llm');
  });

  it('ignores a content-hash mismatch', () => {
    const r = region('unk', 3, unknownLines());
    const out = composeWith([r], new Map([[r.id, { contentHash: 'f'.repeat(64), lines: unknownTable() }]]));
    expect(out.md).toBe(composeWith([r]).md);
    expect(out.regions[0].outcome).toBe('lines_low');
  });

  it('ignores table_high and stat_block regions', () => {
    const high = region('high', 3, highLines());
    expect(composeWith([high]).regions[0].outcome).toBe('table_high');
    expect(composeWith([high], entryFor(high, fTable())).md).toBe(composeWith([high]).md);
    const stat = region('stat', 3, statLines());
    expect(composeWith([stat]).regions[0].outcome).toBe('stat_block');
    const statTable = tableLines(['Vex Arlo', 'HP 40', 'INIT 12'], [['MOVE 5', 'REP 4', 'INT 5 REF 6 DEX 7']]);
    expect(composeWith([stat], entryFor(stat, statTable)).md).toBe(composeWith([stat]).md);
  });

  it('ignores a non-conserving overlay', () => {
    const r = region('unk', 3, unknownLines());
    const plain = composeWith([r]).md;
    const extraWord = tableLines(UNK_TEXT[0], [...UNK_TEXT.slice(1), ['Injected', 'row']]);
    const droppedRow = tableLines(UNK_TEXT[0], UNK_TEXT.slice(1, 3));
    expect(composeWith([r], entryFor(r, extraWord)).md).toBe(plain);
    expect(composeWith([r], entryFor(r, droppedRow)).md).toBe(plain);
  });

  it('is pure with an empty overlay', () => {
    const regions = [region('unk', 3, unknownLines()), region('f', 3, fLines(), { ordinal: 1 }), region('stat', 4, statLines())];
    const md = mdFor(regions);
    const none = compose(md, { regions }, RECOVERY_VERSION, NONCE, {});
    const empty = compose(md, { regions }, RECOVERY_VERSION, NONCE, { llmOverlay: new Map() });
    expect(empty.md).toBe(none.md);
    expect(compose(md, { regions }, RECOVERY_VERSION, NONCE).md).toBe(none.md);
    const overlay = entryFor(regions[0], unknownTable());
    const a = compose(md, { regions }, RECOVERY_VERSION, NONCE, { llmOverlay: overlay });
    const b = compose(md, { regions }, RECOVERY_VERSION, NONCE, { llmOverlay: overlay });
    expect(a.md).toBe(b.md);
    expect(a.md).not.toBe(none.md);
  });

  it('reports kept_hash per region (A11)', () => {
    const plain = region('unk', 3, unknownLines());
    const shadowed = unknownLines();
    const shadow: TextLine = { ...shadowed[0], seq: seq++, bbox: [shadowed[0].bbox[0] + 2, shadowed[0].bbox[1] + 2, shadowed[0].bbox[2] + 2, shadowed[0].bbox[3] + 2] };
    const withShadow = region('shadow', 4, [...shadowed, shadow]);
    const errored = region('err', 4, fLines(), { error: 'page_box_mismatch', placement: 'page_end' });
    const out = composeWith([plain, withShadow, errored]);
    const byId = new Map(out.regions.map((x) => [x.id, x]));
    expect(byId.get(plain.id)!.kept_hash).toBe(hashFromTextLines(plain.lines));
    expect(byId.get(withShadow.id)!.kept_hash).not.toBe(hashFromTextLines(withShadow.lines));
    expect(byId.get(withShadow.id)!.kept_hash).toBe(hashFromTextLines(shadowed));
    expect(byId.get(errored.id)!.kept_hash).toBeNull();
  });

  it('sanitises the overlay in the compose child (S4)', () => {
    const r = region('unk', 3, unknownLines());
    const { fileReq } = childFiles([r]);
    const plain = handleComposeRequest(fileReq());
    expect(plain.status).toBe('ok');
    const good = (): ComposeOverlayEntry => ({ regionId: r.id, contentHash: hashFromTextLines(r.lines), lines: unknownTable() });
    const withLine = (l: string): ComposeOverlayEntry => ({ ...good(), lines: [...unknownTable(), l] });
    const bad: ComposeOverlayEntry[][] = [
      [{ ...good(), regionId: '../x' }],
      [withLine(`<!-- dm:block ${NONCE} ${r.id} -->`)],
      [withLine('## Page 2')],
      [withLine('| a | b')],
      [withLine('| #x | y |')],
      [good(), { regionId: rid('other'), contentHash: 'c'.repeat(64), lines: [`| ${'x'.repeat(8 * 1024 * 1024)} |`] }],
    ];
    for (const overlay of bad) {
      const res = handleComposeRequest(fileReq(overlay));
      expect(res.status).toBe('ok');
      expect(res.md).toBe(plain.md);
    }
    // the valid entry alone applies
    expect(handleComposeRequest(fileReq([good()])).md).toContain(LLM_LABEL_P3);
  });

  it('applies a valid overlay in both import and file mode', () => {
    const r = region('unk', 3, unknownLines());
    const { fileReq, importReq } = childFiles([r]);
    const overlay: ComposeOverlayEntry[] = [{ regionId: r.id, contentHash: hashFromEncoded(encodeRegion(r).lines), lines: unknownTable() }];
    const imp = handleComposeRequest(importReq(overlay));
    const file = handleComposeRequest(fileReq(overlay));
    for (const res of [imp, file]) {
      expect(res.status).toBe('ok');
      expect(count(res.md!, LLM_LABEL_P3)).toBe(1);
      expect(res.regions!.find((x) => x.id === r.id)!.outcome).toBe('table_llm');
      expect(res.sidecarCounts!.counts.table_llm).toBe(1);
    }
    expect(imp.md).toBe(file.md);
  });

  it('writes content_hash and kept_hash with the region rows', () => {
    const db = openDb();
    insertDoc(db, 'doc-1', 'book', SHA_A);
    const encoded = [encodeRegion(region('a', 3, unknownLines())), encodeRegion(region('b', 3, fLines(), { ordinal: 1 }))];
    const keptA = 'd'.repeat(64);
    makeRegionRowsWriter(db, encoded, [report(encoded[0], 'unknown', 'lines_low', keptA), report(encoded[1], 'table', 'lines_low', null)], new Map())('doc-1');
    expect(regionRow(db, 'doc-1', encoded[0].id)).toMatchObject({ content_hash: hashFromEncoded(encoded[0].lines), kept_hash: keptA, llm_note: null });
    expect(regionRow(db, 'doc-1', encoded[1].id)).toMatchObject({ content_hash: hashFromEncoded(encoded[1].lines), kept_hash: null, llm_note: null });

    // File-mode writer: sets kept_hash, keeps 'inapplicable'.
    const contentA = hashFromEncoded(encoded[0].lines);
    const raw = db.getDatabase();
    raw.prepare("UPDATE document_picture_regions SET llm_note = 'inapplicable' WHERE id = ?").run(encoded[0].id);
    makeFileRegionRowsWriter(db, [report(encoded[0], 'unknown', 'lines_low', 'e'.repeat(64))])('doc-1');
    expect(regionRow(db, 'doc-1', encoded[0].id)).toMatchObject({ kept_hash: 'e'.repeat(64), llm_note: 'inapplicable' });
    // F2: 'inapplicable' + kept_hash === content_hash -> kept
    makeFileRegionRowsWriter(db, [report(encoded[0], 'unknown', 'lines_low', contentA)])('doc-1');
    expect(regionRow(db, 'doc-1', encoded[0].id)).toMatchObject({ kept_hash: contentA, llm_note: 'inapplicable' });
    // F2: 'kept_mismatch' + still different -> kept
    raw.prepare("UPDATE document_picture_regions SET llm_note = 'kept_mismatch' WHERE id = ?").run(encoded[0].id);
    makeFileRegionRowsWriter(db, [report(encoded[0], 'unknown', 'lines_low', 'e'.repeat(64))])('doc-1');
    expect(regionRow(db, 'doc-1', encoded[0].id).llm_note).toBe('kept_mismatch');
    // F2: 'kept_mismatch' + new kept_hash === content_hash -> NULL
    makeFileRegionRowsWriter(db, [report(encoded[0], 'unknown', 'lines_low', contentA)])('doc-1');
    expect(regionRow(db, 'doc-1', encoded[0].id).llm_note).toBeNull();

    // An UPDATE that writes a different content_hash (the backfill) sets llm_note NULL in the same statement.
    raw.prepare("UPDATE document_picture_regions SET content_hash = NULL, llm_note = 'inapplicable' WHERE id = ?").run(encoded[1].id);
    expect(backfillContentHashes(raw, 'doc-1')).toBe(1);
    expect(regionRow(db, 'doc-1', encoded[1].id)).toMatchObject({ content_hash: hashFromEncoded(encoded[1].lines), llm_note: null });
  });

  it('builds the overlay rows from eligible rows (R2)', () => {
    const db = openDb();
    insertDoc(db, 'doc-1', 'book', SHA_A);
    const e = {
      applied: encodedSmall('applied', 1, 0, 'applied'),
      stat: encodedSmall('stat', 1, 1, 'stat'),
      older: encodedSmall('older', 2, 0, 'older'),
      noLines: encodedSmall('nolines', 2, 1, 'nolines'),
      inapplicable: encodedSmall('inapp', 3, 0, 'inapp'),
      mismatch: encodedSmall('mismatch', 3, 1, 'mismatch'),
      newest: encodedSmall('newest', 4, 0, 'newest'),
      model: encodedSmall('model', 4, 1, 'model'),
    };
    const all = Object.values(e);
    writeRows(db, 'doc-1', all, ['table', 'stat_block', 'table', 'table', 'table', 'table', 'table', 'unknown'],
      ['table_llm', 'stat_block', 'lines_low', 'lines_low', 'lines_low', 'lines_low', 'table_medium', 'lines_low']);
    for (const x of all) insertAnswer(db, hashFromEncoded(x.lines), `| ${x.id.slice(0, 4)} |`, { pv: x === e.older ? 1 : 2 });
    const raw = db.getDatabase();
    raw.prepare('UPDATE document_picture_regions SET lines_json = NULL WHERE id = ?').run(e.noLines.id);
    raw.prepare("UPDATE document_picture_regions SET llm_note = 'inapplicable' WHERE id = ?").run(e.inapplicable.id);
    raw.prepare("UPDATE document_picture_regions SET llm_note = 'kept_mismatch' WHERE id = ?").run(e.mismatch.id);
    // F6: equal created_at -> the higher prompt_version wins; equal both -> the higher model.
    insertAnswer(db, hashFromEncoded(e.newest.lines), '| pv3 |', { pv: 3 });
    insertAnswer(db, hashFromEncoded(e.model.lines), '| mz |', { pv: 2, model: 'z' });

    const rows = overlayRows(raw, { pdfSha: SHA_A });
    expect(rows.map((r) => r.regionId)).toEqual([e.applied.id, e.stat.id, e.older.id, e.newest.id, e.model.id]);
    expect(rows.find((r) => r.regionId === e.newest.id)!.markdown).toBe('| pv3 |');
    expect(rows.find((r) => r.regionId === e.model.id)!.markdown).toBe('| mz |');
    expect(rows.find((r) => r.regionId === e.older.id)!.markdown).toBe(`| ${e.older.id.slice(0, 4)} |`);
  });

  it('sweeps orphan answers on delete and swap (S5)', () => {
    const db = openDb();
    const raw = db.getDatabase();
    insertDoc(db, '11111111-1111-4111-8111-111111111111', 'book-a', SHA_A);
    insertDoc(db, '22222222-2222-4222-8222-222222222222', 'book-b', 'b'.repeat(64));
    const onlyA = encodedSmall('only-a', 1, 0, 'only a');
    const shared = encodedSmall('shared', 1, 1, 'shared');
    writeRows(db, '11111111-1111-4111-8111-111111111111', [onlyA, shared], ['table', 'table']);
    writeRows(db, '22222222-2222-4222-8222-222222222222', [shared], ['table']);
    const hOnlyA = hashFromEncoded(onlyA.lines);
    const hShared = hashFromEncoded(shared.lines);
    insertAnswer(db, hOnlyA, '| a |');
    insertAnswer(db, hShared, '| s |');
    // DELETE of book A (the route runs the row DELETE, then the sweep)
    raw.prepare('DELETE FROM documents WHERE id = ?').run('11111111-1111-4111-8111-111111111111');
    sweepOrphanAnswers(raw);
    expect(answerHashes(db)).toEqual([hShared]);

    // rollForward deletes the old edition's row and sweeps its hashes in the same transaction
    const OLD = '33333333-3333-4333-8333-333333333333';
    const NEW = '44444444-4444-4444-8444-444444444444';
    insertDoc(db, OLD, 'swap-book', 'c'.repeat(64));
    insertDoc(db, NEW, 'swap-book-new', 'd'.repeat(64));
    const oldRegion = encodedSmall('old-ed', 1, 0, 'old edition');
    const newRegion = encodedSmall('new-ed', 1, 0, 'new edition');
    writeRows(db, OLD, [oldRegion], ['table']);
    writeRows(db, NEW, [newRegion], ['table']);
    insertAnswer(db, hashFromEncoded(oldRegion.lines), '| o |');
    insertAnswer(db, hashFromEncoded(newRegion.lines), '| n |');
    const dirs = { cacheDir: path.join(tmp, 'md'), stagingDir: path.join(tmp, 'staging'), expansionsDir: path.join(tmp, 'exp'), pdfDir: path.join(tmp, 'pdf') };
    for (const d of Object.values(dirs)) fs.mkdirSync(d, { recursive: true });
    const row: JournalRow = { name: 'swap-book', old_id: OLD, new_id: NEW, new_pdf_sha: 'd'.repeat(64), phase: 'tested', updated_at: '2026-11-25T00:00:00.000Z' };
    rollForward({
      db, dirs, log: () => undefined, recordOutcome: () => undefined,
      pdfStore: { renameTmp: () => undefined, canCommit: () => true, release: () => undefined, releaseIfUnreferenced: () => undefined },
    }, row);
    expect(answerHashes(db).sort()).toEqual([hShared, hashFromEncoded(newRegion.lines)].sort());

    // rollBack (swap abort) deletes the new edition's row and sweeps its now-orphan answers
    const KEEP = '55555555-5555-4555-8555-555555555555';
    const ABORTED = '66666666-6666-4666-8666-666666666666';
    insertDoc(db, KEEP, 'abort-book', 'e'.repeat(64));
    raw.prepare('UPDATE documents SET file_hash = ? WHERE id = ?').run('9'.repeat(64), KEEP); // (source_name, file_hash) is unique
    insertDoc(db, ABORTED, 'abort-book', 'f'.repeat(64));
    const abortedRegion = encodedSmall('aborted-ed', 1, 0, 'aborted edition');
    writeRows(db, ABORTED, [abortedRegion], ['table']);
    insertAnswer(db, hashFromEncoded(abortedRegion.lines), '| x |');
    const abortRow: JournalRow = { name: 'abort-book', old_id: KEEP, new_id: ABORTED, new_pdf_sha: 'f'.repeat(64), phase: 'tested', updated_at: '2026-11-25T00:00:00.000Z' };
    rollBack({
      db, dirs, log: () => undefined, recordOutcome: () => undefined,
      pdfStore: { renameTmp: () => undefined, canCommit: () => true, release: () => undefined, releaseIfUnreferenced: () => undefined },
    }, abortRow);
    expect(raw.prepare('SELECT 1 FROM documents WHERE id = ?').get(ABORTED)).toBeUndefined();
    expect(answerHashes(db).sort()).toEqual([hShared, hashFromEncoded(newRegion.lines)].sort());
  });

  it('backfills missing content hashes', () => {
    const db = openDb();
    insertDoc(db, 'doc-1', 'book', SHA_A);
    const encoded = [encodedSmall('a', 1, 0, 'alpha'), encodedSmall('b', 1, 1, 'beta'), encodedSmall('c', 1, 2, 'gamma')];
    writeRows(db, 'doc-1', encoded, ['table', 'table', 'table']);
    const raw = db.getDatabase();
    raw.prepare('UPDATE document_picture_regions SET content_hash = NULL').run();
    raw.prepare('UPDATE document_picture_regions SET lines_json = NULL WHERE id = ?').run(encoded[2].id);
    expect(backfillContentHashes(raw, 'doc-1')).toBe(2);
    expect(regionRow(db, 'doc-1', encoded[0].id).content_hash).toBe(hashFromEncoded(encoded[0].lines));
    expect(regionRow(db, 'doc-1', encoded[1].id).content_hash).toBe(hashFromEncoded(encoded[1].lines));
    expect(regionRow(db, 'doc-1', encoded[2].id).content_hash).toBeNull();
    expect(backfillContentHashes(raw, 'doc-1')).toBe(0);
  });

  it('allowlists the new words', () => {
    for (const w of ['table_llm', 'idle', 'running', 'paused', 'budget', 'cli_unavailable', 'inapplicable']) {
      expect(recoveryWord(w)).toBe(w);
    }
  });

  it('selects the same ids in overlayForPdf, overlayForEncoded and replace with a small budget (R2)', () => {
    const db = openDb();
    insertDoc(db, 'doc-1', 'book', SHA_A);
    // A (table, 8 bytes), B (stat_block, 5), C (table, 8), D (table, 6); budget 16: A + B = 13, C and D no longer fit.
    // A class filter would keep A and D (14).
    const A = encodedSmall('A', 1, 0, 'region a');
    const B = encodedSmall('B', 1, 1, 'region b');
    const C = encodedSmall('C', 2, 0, 'region c');
    const D = encodedSmall('D', 2, 1, 'region d');
    writeRows(db, 'doc-1', [A, B, C, D], ['table', 'stat_block', 'table', 'table']);
    insertAnswer(db, hashFromEncoded(A.lines), '| aaaa |');
    insertAnswer(db, hashFromEncoded(B.lines), '| b |');
    insertAnswer(db, hashFromEncoded(C.lines), '| cccc |');
    insertAnswer(db, hashFromEncoded(D.lines), '| dd |');
    const raw = db.getDatabase();
    const expected = [A.id, B.id];
    expect(overlayForPdf(raw, SHA_A, { maxBytes: 16 }).map((x) => x.regionId)).toEqual(expected);
    expect(overlayForEncoded(raw, { docId: 'doc-1', regions: [A, B, C, D] }, { maxBytes: 16 }).map((x) => x.regionId)).toEqual(expected);
    // the live patch's target selection (Phase 3) is `selectOverlayRows` on the doc's PDF
    expect(selectOverlayRows(raw, { pdfSha: SHA_A }, { maxBytes: 16 }).map((x) => x.regionId)).toEqual(expected);
  });

  it('drops only the failing overlay entry before the budget (R2)', () => {
    const db = openDb();
    insertDoc(db, 'doc-1', 'book', SHA_A);
    const good = region('unk', 3, unknownLines());
    const badRegion = region('f', 3, fLines(), { ordinal: 1 });
    const encoded = [encodeRegion(good), encodeRegion(badRegion)];
    writeRows(db, 'doc-1', encoded, ['unknown', 'table']);
    insertAnswer(db, hashFromEncoded(encoded[0].lines), unknownTable().join('\n'));
    insertAnswer(db, hashFromEncoded(encoded[1].lines), ['| Roll | Result |', '| --- | --- |', '| a | b'].join('\n'));
    const logs: string[] = [];
    const overlay = overlayForPdf(db.getDatabase(), SHA_A, { log: (l) => logs.push(l) });
    expect(overlay.map((x) => x.regionId)).toEqual([good.id]);
    expect(logs).toEqual(['[llm-assist] bad_markdown']);
    expect(regionRow(db, 'doc-1', badRegion.id).llm_note).toBe('inapplicable');
    expect(regionRow(db, 'doc-1', good.id).llm_note).toBeNull();
    const { fileReq } = childFiles([good, badRegion]);
    const res = handleComposeRequest(fileReq(overlay));
    expect(res.regions!.find((x) => x.id === good.id)!.outcome).toBe('table_llm');
    expect(count(res.md!, LLM_LABEL_P3)).toBe(1);
    // the child's own check stays all or nothing: both entries sent raw -> nothing applied
    const both: ComposeOverlayEntry[] = [
      ...overlay,
      { regionId: badRegion.id, contentHash: hashFromEncoded(encoded[1].lines), lines: ['| Roll | Result |', '| --- | --- |', '| a | b'] },
    ];
    expect(handleComposeRequest(fileReq(both)).md).toBe(handleComposeRequest(fileReq()).md);
  });

  it('keeps the same lines_json id set in the writer and import overlay (F3)', () => {
    const db = openDb();
    insertDoc(db, 'doc-1', 'book', SHA_A);
    const encoded = [
      encodedSmall('r0', 1, 0, 'x'.repeat(40)),
      encodedSmall('r1', 1, 1, 'y'.repeat(40)),
      encodedSmall('r2', 1, 2, 'z'.repeat(400)),
      encodedSmall('r3', 1, 3, 'w'),
    ];
    const sizes = encoded.map((e) => Buffer.byteLength(JSON.stringify(e.lines)));
    // the running total crosses the fake doc cap at r2; r3 is small enough to still fit
    const limits = { rowMax: 1024 * 1024, docMax: sizes[0] + sizes[1] + sizes[3] };
    const kept = linesJsonKept(encoded, limits);
    expect([...kept]).toEqual([encoded[0].id, encoded[1].id, encoded[3].id]);
    for (const e of encoded) insertAnswer(db, hashFromEncoded(e.lines), '| ok |');
    const considered = overlayForEncoded(db.getDatabase(), { docId: 'doc-1', regions: encoded, linesLimits: limits }).map((x) => x.regionId);
    makeRegionRowsWriter(db, encoded, encoded.map((e) => report(e, 'table', 'lines_low', null)), new Map(), limits)('doc-1');
    const stored = db.getDatabase().prepare(
      'SELECT id FROM document_picture_regions WHERE document_id = ? AND lines_json IS NOT NULL ORDER BY page, ordinal',
    ).pluck().all('doc-1') as string[];
    expect(new Set(stored)).toEqual(kept);
    expect(new Set(considered)).toEqual(kept);
    expect(regionRow(db, 'doc-1', encoded[2].id)).toMatchObject({ lines_json: null, content_hash: null, outcome: 'error' });
  });

  it('import mode never joins existing rows (REQUIRED item 2)', () => {
    const db = openDb();
    insertDoc(db, 'doc-1', 'book', SHA_A);
    const r = region('unk', 3, unknownLines());
    const encoded = encodeRegion(r);
    writeRows(db, 'doc-1', [encoded], ['unknown']);
    db.getDatabase().prepare("UPDATE document_picture_regions SET llm_note = 'inapplicable' WHERE id = ?").run(r.id);
    insertAnswer(db, hashFromEncoded(encoded.lines), unknownTable().join('\n'));
    // file mode honours the stale note; an in-place re-import does not
    expect(overlayForPdf(db.getDatabase(), SHA_A)).toEqual([]);
    const overlay = overlayForEncoded(db.getDatabase(), { docId: 'doc-1', regions: [encoded] });
    expect(overlay.map((x) => x.regionId)).toEqual([r.id]);
    const { importReq } = childFiles([r]);
    const res = handleComposeRequest(importReq(overlay));
    expect(res.regions!.find((x) => x.id === r.id)!.outcome).toBe('table_llm');
    // a fresh import (no rows at all) gets the same overlay
    db.getDatabase().prepare('DELETE FROM document_picture_regions').run();
    insertAnswer(db, hashFromEncoded(encoded.lines), unknownTable().join('\n'), { pv: 2 });
    expect(overlayForEncoded(db.getDatabase(), { docId: 'doc-1', regions: [encoded] }).map((x) => x.regionId)).toEqual([r.id]);
  });

  it('builds every applicable-answer query from one predicate (F1)', () => {
    // Phase 2 caller: overlayRows (both source kinds). The fallback poll query and Phase L step 6 arrive in Phase 4
    // (queue.ts) and are covered by queue.test.ts.
    const db = openDb();
    insertDoc(db, 'doc-1', 'book', SHA_A);
    const e = encodedSmall('a', 1, 0, 'alpha');
    writeRows(db, 'doc-1', [e], ['table']);
    insertAnswer(db, hashFromEncoded(e.lines), '| a |');
    const spy = vi.mocked(eligibility.applicableAnswerWhere);
    spy.mockClear();
    const viaPdf = overlayRows(db.getDatabase(), { pdfSha: SHA_A });
    const viaEncoded = overlayRows(db.getDatabase(), { docId: 'doc-1', regions: [e] });
    expect(spy).toHaveBeenCalledTimes(2);
    expect(spy.mock.calls).toEqual([['r', { unapplied: false }], ['r', { unapplied: false }]]);
    expect(viaPdf.map((x) => x.regionId)).toEqual(viaEncoded.map((x) => x.regionId));
  });
});

// The child's caps are part of its contract: the overlay limit is the plan's 8 MiB.
it('compose child overlay cap is LLM_ASSIST_OVERLAY_MAX_BYTES', () => {
  expect(DEFAULT_COMPOSE_LIMITS.overlayMaxBytes).toBe(8 * 1024 * 1024);
});

// #335 (plan .omc/02_plans/resolved/issue-335.md Phase 4, A1, A2, D6): the OCR overlay in compose and the compose
// child. Synthetic [EXAMPLE] lines only.
describe('#335 OCR overlay in compose', () => {
  const OCR_LABEL_P3 = '[Recovered text (OCR), PDF p.3, low confidence]';
  const pic = (): RegionRecord => region('ocr-pic', 3, []);
  const ocrMap = (r: RegionRecord, lines: string[]) => new Map([[r.id, { lines }]]);
  const composeOcr = (regions: RegionRecord[], ocrOverlay?: Map<string, { lines: string[] }>) =>
    compose(mdFor(regions), { regions }, RECOVERY_VERSION, NONCE, ocrOverlay ? { ocrOverlay } : {});

  it('an empty OCR overlay gives a byte-identical md; counts carry text_ocr: 0', () => {
    const regions = [pic(), region('unk', 3, unknownLines())];
    const plain = composeOcr(regions);
    const empty = composeOcr(regions, new Map());
    expect(empty.md).toBe(plain.md);
    expect(plain.counts.text_ocr).toBe(0);
    expect(plain.regions.find((r) => r.id === regions[0].id)).toMatchObject({ cls: 'unknown', outcome: 'no_text', placement: 'none' });
  });

  it("an entry for a class-unknown no_text region gives a 'text_ocr' block with the OCR label, low confidence, at its token", () => {
    const r = pic();
    const out = composeOcr([r], ocrMap(r, ['Item Cost Mass', 'Alpha 10 2']));
    expect(out.md).toContain(`${OCR_LABEL_P3}\nItem Cost Mass\nAlpha 10 2`);
    expect(out.regions[0]).toMatchObject({ outcome: 'text_ocr', confidence: 'low', placement: 'token' });
    expect(out.counts.text_ocr).toBe(1);
    expect(out.counts.no_text).toBe(0);
  });

  it('an entry for a non-no_text region (lines_low) is ignored', () => {
    const r = region('unk', 3, unknownLines());
    const plain = composeOcr([r]);
    const out = composeOcr([r], ocrMap(r, ['Alpha 10 2']));
    expect(out.md).toBe(plain.md);
    expect(out.regions[0].outcome).toBe(plain.regions[0].outcome);
  });

  it('an entry for an error region is ignored', () => {
    const r = region('err', 3, [], { error: 'page_box_mismatch', placement: 'page_end' });
    const plain = composeOcr([r]);
    expect(composeOcr([r], ocrMap(r, ['Alpha 10 2'])).md).toBe(plain.md);
  });

  it('D6 compose (Phase 4, compose.overlay.test.ts): an OCR overlay entry for a region classified art with kept lines is ignored: outcome no_text, md byte-identical to the compose without the overlay', () => {
    const r = region('art', 3, [line(' ', 60, 110)]);
    const plain = composeOcr([r]);
    expect(plain.regions[0]).toMatchObject({ cls: 'art', outcome: 'no_text' });
    const out = composeOcr([r], ocrMap(r, ['Alpha 10 2']));
    expect(out.regions[0].outcome).toBe('no_text');
    expect(out.md).toBe(plain.md);
  });

  it('hardening 10: an OCR line holding U+2028 then a page-marker text renders on one line and creates no new page marker', () => {
    const r = pic();
    const plain = composeOcr([r], ocrMap(r, ['Alpha 10 2']));
    const out = composeOcr([r], ocrMap(r, ['Alpha 10 2\u2028## Page 9']));
    const markers = (md: string) => md.split(/\r\n|\n|\r|\u2028|\u2029|\u0085|\v|\f/).filter((l) => /^## Page 9\b/.test(l));
    expect(markers(out.md)).toEqual(markers(plain.md));
    expect(out.md).not.toMatch(/\u2028/);
    expect(out.md.split('\n').filter((l) => l.includes('Alpha 10 2')).length).toBe(1);
    expect(out.md.split('\n').some((l) => l.includes('Alpha 10 2') && l.includes('## Page 9'))).toBe(true);
  });

  it('the OCR body is never a table: no line is a separator row and every pipe is escaped', () => {
    const r = pic();
    const out = composeOcr([r], ocrMap(r, ['| Item | Cost |', '|---|---|', '| Alpha | 10 |']));
    const lines = out.md.split('\n');
    expect(lines.some((l) => /^\|( *:?-{3,}:? *\|)+$/.test(l))).toBe(false);
    expect(out.md).toContain('\\| Item \\| Cost \\|');
  });

  it('compose (Phase 4, compose.overlay.test.ts): an OCR line sharing all words of a template group does not keep it suppressed; the text-layer copy is still emitted', () => {
    const nav = (): TextLine[] => [line('Harborgate', 560, 100), line('Ledgerline', 560, 115), line('Quaywatch', 560, 130)];
    const regions: RegionRecord[] = [1, 2, 3, 4].map((p) => region(`nav${p}`, p, nav(), { placement: 'page_end' }));
    const ocr = region('ocr-pic', 1, [], { placement: 'page_end', bbox: [T(40), T(400), T(300), T(500)] });
    const md = ['## Page 1', '', 'a', '## Page 2', '', 'b', '## Page 3', '', 'c', '## Page 4', '', 'd'].join('\n');
    const plain = compose(md, { regions: [...regions, ocr] }, RECOVERY_VERSION, NONCE);
    expect(plain.counts.skipped_class).toBe(3);
    const out = compose(md, { regions: [...regions, ocr] }, RECOVERY_VERSION, NONCE, {
      ocrOverlay: new Map([[ocr.id, { lines: ['Harborgate Ledgerline Quaywatch'] }]]),
    });
    expect(out.counts.text_ocr).toBe(1);
    expect(out.counts.skipped_class).toBe(3);
    // one copy from the OCR block, one from the kept text-layer nav strip
    expect(count(out.md, 'Ledgerline')).toBe(2);
  });
});

describe('#335 OCR overlay in the compose child (A1 shared budget)', () => {
  const RID = 'c'.repeat(64);
  const llm = (lines: string[]): ComposeOverlayEntry[] => [{ regionId: 'a'.repeat(64), contentHash: 'b'.repeat(64), lines }];

  it('combined LLM + OCR bytes over the limit drop only the OCR list; within the limit both stay', () => {
    const limits = { ...DEFAULT_COMPOSE_LIMITS, overlayMaxBytes: 10 };
    const llmS = sanitiseOverlay(llm(['| a | b |']), limits);
    expect(llmS.entries.size).toBe(1);
    expect(llmS.bytes).toBe(9);
    expect(sanitiseOcrOverlay([{ regionId: RID, lines: ['xy'] }], limits, llmS.bytes).entries.size).toBe(0);
    expect(sanitiseOcrOverlay([{ regionId: RID, lines: ['x'] }], limits, llmS.bytes).entries.size).toBe(1);
  });

  it('an invalid OCR entry drops the whole OCR list (bad id, duplicate id, no lines, 201 lines, a 4097-char line, a non-string line)', () => {
    const bad: unknown[] = [
      [{ regionId: 'x', lines: ['a'] }],
      [{ regionId: RID, lines: ['a'] }, { regionId: RID, lines: ['b'] }],
      [{ regionId: RID, lines: [] }],
      [{ regionId: RID, lines: Array(201).fill('a') }],
      [{ regionId: RID, lines: ['a'.repeat(4097)] }],
      [{ regionId: RID, lines: [7] }],
      'x',
    ];
    for (const raw of bad) expect(sanitiseOcrOverlay(raw, DEFAULT_COMPOSE_LIMITS, 0).entries.size).toBe(0);
    expect(sanitiseOcrOverlay([{ regionId: RID, lines: Array(200).fill('a') }], DEFAULT_COMPOSE_LIMITS, 0).entries.size).toBe(1);
  });
});

// #397 (plan .omc/02_plans/resolved/issue-397.md Testing Strategy, Compose): a segment-built answer and a caption
// answer substitute under the unchanged conservation rule. Invented [EXAMPLE] text only.
describe('#397: compose with segment and caption answers', () => {
  /** One text-layer line whose parts sit at the given x (points): a wide gap between them, as on a split line. */
  function gapLine(parts: Array<[string, number]>, baseline: number): TextLine {
    const pieces = parts.map(([t, x]) => line(t, x, baseline));
    const chars = pieces.flatMap((p) => p.chars!);
    const last = pieces[pieces.length - 1];
    return { ...pieces[0], bbox: [pieces[0].bbox[0], pieces[0].bbox[1], last.bbox[2], last.bbox[3]], text: parts.map(([t]) => t).join(' '), chars };
  }

  it('a G1 answer over the kept split lines conserves and substitutes', () => {
    const g = region('g1', 3, [gapLine([['Item', 60], ['Cost', 110]], 110), gapLine([['Widget', 60], ['10eb', 110]], 120),
      gapLine([['Gadget', 60], ['20eb', 110]], 130)]);
    const plain = composeWith([g]).regions[0];
    expect(['table', 'composite', 'unknown']).toContain(plain.cls);
    expect(['lines_low', 'table_medium']).toContain(plain.outcome);
    const out = composeWith([g], entryFor(g, tableLines(['Item', 'Cost'], [['Widget', '10eb'], ['Gadget', '20eb']])));
    expect(out.regions[0].outcome).toBe('table_llm');
  });

  it('a C answer (caption above the table) over C\'s lines substitutes; no overlay is byte-identical', () => {
    const c = region('c', 3, [line('Example Gizmo Prices', 60, 100), line('Item', 60, 120), line('Cost', 110, 120),
      line('Widget', 60, 130), line('10eb', 110, 130), line('Sprocket', 60, 140), line('20eb', 110, 140)]);
    const cMd = ['Example Gizmo Prices', ...tableLines(['Item', 'Cost'], [['Widget', '10eb'], ['Sprocket', '20eb']])];
    const out = composeWith([c], entryFor(c, cMd));
    expect(out.regions[0].outcome).toBe('table_llm');
    expect(out.md).toContain(`${LLM_LABEL_P3}\n${cMd.join('\n')}\n`);
    expect(composeWith([c], new Map()).md).toBe(composeWith([c]).md);
  });
});
