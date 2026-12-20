// #332 (plan .omc/02_plans/resolved/issue-332.md Phase 2, R2/F3/F4/F6; milestone REQUIRED item 2): the accepted
// answers a compose run substitutes. ONE row selection (`overlayRows`) for file mode (`overlayForPdf`), import mode
// (`overlayForEncoded`) and the live patch's target selection, then the same per-entry `overlayLinesOk` filter and
// the same `selectWithinBudget` walk, so a live patch and every later rebuild pick the identical set.
import type Database from 'better-sqlite3';
import { LLM_ASSIST_OVERLAY_MAX_BYTES } from '../caps.js';
import { linesJsonKept } from '../linesJsonKept.js';
import type { ComposeOverlayEntry, EncodedRegion } from '../types.js';
import { applicableAnswerWhere } from './eligibility.js';
import { hashFromEncoded } from './hash.js';
import { overlayLinesOk } from './overlayLines.js';

/** One region with an applicable accepted answer. `documentId` is null in import mode (no existing row is read). */
export interface OverlayRow {
  documentId: string | null;
  regionId: string;
  page: number;
  ordinal: number;
  contentHash: string;
  /** The newest accepted answer's table lines joined by `\n` (no label). */
  markdown: string;
}

/**
 * `{ pdfSha }`: the region rows of the documents of that PDF (file mode, live patch). `{ docId, regions }`: import
 * mode; the rows are built from the encoded regions in `linesJsonKept(regions)` (the ones the writer stores with
 * `lines_json`), never from existing rows of `docId`, which are absent (fresh import) or stale (in-place rebuild).
 */
export type OverlaySource =
  | { pdfSha: string }
  | { docId: string; regions: EncodedRegion[]; linesLimits?: { rowMax: number; docMax: number } };

// F6: the newest accepted answer under any (prompt_version, model).
const NEWEST_ACCEPTED =
  `(SELECT a.markdown FROM region_llm_answers a WHERE a.content_hash = r.content_hash AND a.status = 'accepted'
     ORDER BY a.created_at DESC, a.prompt_version DESC, a.model DESC LIMIT 1)`;

/**
 * Every region matching `applicableAnswerWhere('r', { unapplied: false })` with its newest accepted answer, ordered
 * `(page, ordinal)`. No class and no outcome filter (F4): compose and the live patch gate those where they act.
 */
export function overlayRows(db: Database.Database, src: OverlaySource): OverlayRow[] {
  const where = applicableAnswerWhere('r', { unapplied: false });
  if ('pdfSha' in src) {
    const rows = db.prepare(
      `SELECT r.document_id AS documentId, r.id AS regionId, r.page AS page, r.ordinal AS ordinal,
              r.content_hash AS contentHash, ${NEWEST_ACCEPTED} AS markdown
         FROM document_picture_regions r JOIN documents d ON d.id = r.document_id
        WHERE d.pdf_source_hash = ? AND ${where}
        ORDER BY r.page, r.ordinal, r.id, r.document_id`,
    ).all(src.pdfSha) as OverlayRow[];
    // Two rows of one PDF share region ids and lines: the first one per region id stands for it.
    const seen = new Set<string>();
    return rows.filter((r) => (seen.has(r.regionId) ? false : (seen.add(r.regionId), true)));
  }
  const kept = linesJsonKept(src.regions, src.linesLimits);
  const values = src.regions
    .filter((e) => kept.has(e.id))
    .map((e) => [e.id, e.page, e.ordinal, hashFromEncoded(e.lines)]);
  if (values.length === 0) return [];
  // REQUIRED item 2: alias `r` is a CTE over the bound list (lines stored, fresh hash, no note); no existing row is joined.
  return db.prepare(
    `WITH r(id, page, ordinal, lines_json, content_hash, llm_note) AS (
       SELECT json_extract(value, '$[0]'), json_extract(value, '$[1]'), json_extract(value, '$[2]'), 1,
              json_extract(value, '$[3]'), NULL
         FROM json_each(?))
     SELECT NULL AS documentId, r.id AS regionId, r.page AS page, r.ordinal AS ordinal,
            r.content_hash AS contentHash, ${NEWEST_ACCEPTED} AS markdown
       FROM r WHERE ${where}
      ORDER BY r.page, r.ordinal, r.id`,
  ).all(JSON.stringify(values)) as OverlayRow[];
}

/** Walks `rows` in order with one running UTF-8 total, keeping a row only while the total stays <= `maxBytes`. */
export function selectWithinBudget(rows: OverlayRow[], maxBytes: number = LLM_ASSIST_OVERLAY_MAX_BYTES): OverlayRow[] {
  const out: OverlayRow[] = [];
  let total = 0;
  for (const r of rows) {
    const bytes = Buffer.byteLength(r.markdown);
    if (total + bytes > maxBytes) continue;
    total += bytes;
    out.push(r);
  }
  return out;
}

export interface OverlayOptions {
  /** `LLM_ASSIST_OVERLAY_MAX_BYTES` (tests lower it). */
  maxBytes?: number;
  /** Fixed log lines only; default `console.warn`. */
  log?: (line: string) => void;
}

/**
 * The overlay rows that survive the per-entry `overlayLinesOk` check (a failing row with a stored region row is
 * marked `llm_note = 'inapplicable'`; in import mode it is just dropped), then the budget walk.
 */
export function selectOverlayRows(db: Database.Database, src: OverlaySource, opts: OverlayOptions = {}): OverlayRow[] {
  const log = opts.log ?? ((l: string) => console.warn(l));
  const mark = db.prepare(
    "UPDATE document_picture_regions SET llm_note = 'inapplicable' WHERE document_id = ? AND id = ? AND content_hash = ?",
  );
  const ok: OverlayRow[] = [];
  for (const r of overlayRows(db, src)) {
    if (overlayLinesOk(r.markdown.split('\n'))) {
      ok.push(r);
      continue;
    }
    log('[llm-assist] bad_markdown');
    if (r.documentId !== null) mark.run(r.documentId, r.regionId, r.contentHash);
  }
  return selectWithinBudget(ok, opts.maxBytes);
}

/**
 * #397 (A8b, R1, R2): clears `llm_note = 'inapplicable'` of the regions whose newest accepted answer starts with a
 * caption line (not `| `) and now passes `overlayLinesOk` (kept hash equal to the content hash only: a mismatched
 * region would be marked again every boot), so a build that understands captions re-applies answers an
 * older build marked. Other notes and answers are untouched. One SELECT, one `overlayLinesOk` pass per row, no LLM;
 * a region marked for another reason is marked again by the apply pass that follows (bounded per-boot churn).
 * Returns the regions re-opened.
 */
export function reopenCaptionAnswers(db: Database.Database): number {
  const rows = db.prepare(
    `SELECT documentId, regionId, contentHash, markdown FROM (
       SELECT r.document_id AS documentId, r.id AS regionId, r.content_hash AS contentHash, ${NEWEST_ACCEPTED} AS markdown
         FROM document_picture_regions r
        WHERE r.llm_note = 'inapplicable' AND r.lines_json IS NOT NULL AND r.content_hash IS NOT NULL
          AND r.kept_hash = r.content_hash)
      WHERE markdown IS NOT NULL AND substr(markdown, 1, 2) <> '| '`,
  ).all() as Array<{ documentId: string; regionId: string; contentHash: string; markdown: string }>;
  const clear = db.prepare(
    "UPDATE document_picture_regions SET llm_note = NULL WHERE document_id = ? AND id = ? AND content_hash = ? AND llm_note = 'inapplicable'",
  );
  let n = 0;
  for (const r of rows) {
    if (overlayLinesOk(r.markdown.split('\n'))) n += clear.run(r.documentId, r.regionId, r.contentHash).changes;
  }
  return n;
}

function toEntries(rows: OverlayRow[]): ComposeOverlayEntry[] {
  return rows.map((r) => ({ regionId: r.regionId, contentHash: r.contentHash, lines: r.markdown.split('\n') }));
}

/** File mode: the overlay for a compose of the PDF `pdfSha` from its stored companions. */
export function overlayForPdf(db: Database.Database, pdfSha: string, opts: OverlayOptions = {}): ComposeOverlayEntry[] {
  return toEntries(selectOverlayRows(db, { pdfSha }, opts));
}

/** Import mode: the overlay for a compose of `regions` (the encoded regions the writer will store for `docId`). */
export function overlayForEncoded(
  db: Database.Database,
  src: { docId: string; regions: EncodedRegion[]; linesLimits?: { rowMax: number; docMax: number } },
  opts: OverlayOptions = {},
): ComposeOverlayEntry[] {
  return toEntries(selectOverlayRows(db, src, opts));
}
