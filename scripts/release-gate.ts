#!/usr/bin/env node
// #311 release gate runner (plan .omc/02_plans/resolved/issue-311.md Phases 1-2; milestone
// .omc/03_milestones/2026-11-29_issue-311-ralplan-review.md TIER 1). Pure rules are exported and unit-tested
// (src/main/utils/releaseGate.test.ts); the I/O shell below them runs only from the guarded CLI entry, so importing
// this module does no I/O.
//
// Usage (host, Node 22, repo root):
//   npx tsx scripts/release-gate.ts check                          read-only: evaluate the live Core Rulebook
//   npx tsx scripts/release-gate.ts run                            one wiped-state Core import + evaluation
//   npx tsx scripts/release-gate.ts dump-corrections [--allow-shrink]
//   npx tsx scripts/release-gate.ts restore-corrections
// Exit codes: 0 pass (or the subcommand succeeded), 1 fail, 2 inconclusive, 3 refused or error.
// Do not approve or edit Core corrections while a run is active.
import { execFile, spawn, type ChildProcessWithoutNullStreams } from 'child_process';
import { createHash } from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { fileURLToPath } from 'url';
import { CATALOG_VALIDATORS, stripProtoKeys } from '../src/shared/data/catalogGuards.js';
import { normalizeCriticalInjuries } from '../src/shared/data/criticalInjuries.js';
import {
  CATALOG_CATEGORIES, CORE_SLUG, PRECEDENCE_CATEGORIES, precedenceKey, type CatalogCategory,
} from '../src/shared/types/gamedata.js';
import { isGameDataFinished, isImportActive } from '../src/shared/types/rag.js';
import { LLM_ASSIST_MIN_LINES } from '../src/main/services/recovery/caps.js';
import { parseAssistCap, utcDay, DEFAULT_MAX_ASKS_PER_DAY, DEFAULT_MAX_ASKS_PER_DOC } from '../src/main/services/recovery/llmAssist/budget.js';
import {
  applicableAnswerWhere, ASKABLE_WHERE, askableParams, isLlmClass, KEPT_MISMATCH_WHERE, keptMismatchParams, parseRegion,
} from '../src/main/services/recovery/llmAssist/eligibility.js';
import { askLineCount, PROMPT_VERSION, promptLines } from '../src/main/services/recovery/llmAssist/prompt.js';
import { CLI_MODEL } from '../src/main/services/llm/LLMClient.js';
import { confinedPath } from '../src/main/services/sourcebooks/dirs.js';
import { OUTAGE_ERROR, OUTAGE_KEPT_MESSAGE } from '../src/main/utils/expansionMetadata.js';

// =================================================================================================================
// Pure rules
// =================================================================================================================

type Rec = Record<string, unknown>;
const isRec = (v: unknown): v is Rec => typeof v === 'object' && v !== null && !Array.isArray(v);

export type Targets = Record<CatalogCategory, number>;
export interface AllowEntry { page: number; reason: string }

/** `targets.json` -> one count per catalog category; fixed-text throw on any other shape. */
export function parseTargets(json: unknown): Targets {
  const t = isRec(json) ? json.targets : undefined;
  if (!isRec(t)) throw new Error('targets.json: expected { targets: { <category>: <count> } }');
  const keys = Object.keys(t);
  if (keys.length !== CATALOG_CATEGORIES.length || !CATALOG_CATEGORIES.every((c) => Object.hasOwn(t, c))) {
    throw new Error('targets.json: targets must name exactly every catalog category');
  }
  const out = {} as Targets;
  for (const c of CATALOG_CATEGORIES) {
    const v = t[c];
    if (typeof v !== 'number' || !Number.isInteger(v) || v < 0) throw new Error('targets.json: every target must be a non-negative integer');
    out[c] = v;
  }
  return out;
}

/** `allowlist.json` -> `[{ page, reason }]` (owner entries only); fixed-text throw on any other shape. */
export function parseAllowlist(json: unknown): AllowEntry[] {
  if (!Array.isArray(json)) throw new Error('allowlist.json: expected an array');
  return json.map((e) => {
    if (!isRec(e) || Object.keys(e).some((k) => k !== 'page' && k !== 'reason')
      || typeof e.page !== 'number' || !Number.isInteger(e.page) || e.page < 1
      || typeof e.reason !== 'string' || e.reason.trim() === '') {
      throw new Error('allowlist.json: every entry must be { page: positive integer, reason: non-empty string }');
    }
    return { page: e.page, reason: e.reason };
  });
}

export interface AskableCandidate { id: string; page: number; lines_json: string | null; bbox_json: string }

/**
 * Rows that match `ASKABLE_WHERE` split into the ones the queue really asks (lines parse and give at least
 * `LLM_ASSIST_MIN_LINES` distinct encoded lines, `askLineCount`, #397) and the never-askable rest (the queue skips
 * them forever without an answer).
 */
export function classifyAskable(rows: AskableCandidate[]): { askable: number; neverAskable: { page: number }[] } {
  let askable = 0;
  const neverAskable: { page: number }[] = [];
  for (const r of rows) {
    const region = parseRegion(r);
    if (region && askLineCount(promptLines(region.lines, region.bbox)) >= LLM_ASSIST_MIN_LINES) askable++;
    else neverAskable.push({ page: r.page });
  }
  return { askable, neverAskable };
}

/**
 * Raw Core rows the loader keeps (plan Assumption 2, GameDataService.loadAll order): critical-injury normalisation,
 * non-object rows, the name rule (not lifepath), the category validator on the source-tagged row, then
 * Core-internal precedence collisions.
 */
export function droppedRows(cat: CatalogCategory, raw: unknown): { kept: number; dropped: number } {
  const rawLen = Array.isArray(raw) ? raw.length : 0;
  const entries: unknown[] = cat === 'critical-injuries' ? normalizeCriticalInjuries(raw) : Array.isArray(raw) ? raw : [];
  const named = entries.filter((item) => {
    if (typeof item !== 'object' || item === null) return false;
    if (cat === 'lifepath') return true;
    const name = (item as Rec).name;
    return typeof name === 'string' && name.length > 0 && name.length <= 200;
  });
  const valid = named
    .map((item) => ({ ...stripProtoKeys(item as Rec), source: CORE_SLUG }))
    .filter((item) => CATALOG_VALIDATORS[cat](item));
  let kept = valid.length;
  if ((PRECEDENCE_CATEGORIES as readonly CatalogCategory[]).includes(cat)) {
    const seen = new Set<string>();
    kept = valid.filter((item) => {
      const k = precedenceKey(cat, item);
      if (k === undefined) return true;
      if (seen.has(k)) return false;
      seen.add(k);
      return true;
    }).length;
  }
  return { kept, dropped: rawLen - kept };
}

/** The CLI probe prompt: fixed, no `@`, no leading `/`. */
export const CLI_PROBE_PROMPT = 'Reply with the single word OK.';
/** The env names the app passes to the CLI (`cliEnv()`, LLMClient.ts); a test asserts the two lists match. */
export const CLI_ENV_NAMES = ['PATH', 'HOME', 'USER', 'LANG', 'TZ', 'NODE_EXTRA_CA_CERTS'] as const;

/** `cliSettings()` restated for the container data dir (a test asserts it equals the app's for DATA_DIR=/app/data). */
export function probeSettings(dataDir: string): string {
  const d = path.posix.resolve(dataDir).replace(/^\/+/, '');
  return JSON.stringify({
    permissions: {
      deny: [
        'Read(~/.claude/**)', 'Read(~/.claude.json)', `Read(//${d}/**)`, 'Read(//proc/**)',
        'Read(~/**)', 'Read(//app/**)', 'Read(//etc/**)', 'Read(//dev/**)',
      ],
    },
  });
}

export interface Manifest { ts: string; ids: string[]; sha256: string }
const TS_RE = /^\d{8}T\d{6}Z$/;
const SHA_RE = /^[0-9a-f]{64}$/;

/** The backup manifest: exactly `{ ts, ids, sha256 }`; it never carries a path. */
export function parseManifest(json: unknown): Manifest {
  const bad = (): never => { throw new Error('backup manifest invalid'); };
  if (!isRec(json)) return bad();
  const keys = Object.keys(json).sort();
  if (keys.length !== 3 || keys[0] !== 'ids' || keys[1] !== 'sha256' || keys[2] !== 'ts') return bad();
  const { ts, ids, sha256 } = json;
  if (typeof ts !== 'string' || !TS_RE.test(ts)) return bad();
  if (typeof sha256 !== 'string' || !SHA_RE.test(sha256)) return bad();
  if (!Array.isArray(ids) || !ids.every((i) => typeof i === 'string' && i.length > 0) || new Set(ids).size !== ids.length) return bad();
  return { ts, ids: [...(ids as string[])], sha256 };
}

/** Every backup path, rebuilt from `ts` and code constants (container paths absolute, host dump repo-relative). */
export function backupPaths(ts: string): { db: string; expansions: string; corrections: string; hostDump: string } {
  if (!TS_RE.test(ts)) throw new Error('backup timestamp invalid');
  return {
    db: `/app/data/database.sqlite.bak-311-${ts}`,
    expansions: `/app/data/expansions.bak-311-${ts}.tgz`,
    corrections: `/app/data/corrections-cyberpunk-red.bak-311-${ts}.json`,
    hostDump: `.omc/state/batch-review/issue-311-corrections-${ts}.json`,
  };
}

/** One `PRAGMA table_info(gamedata_corrections)` row. */
export interface TableColumn { name: string; notnull: number; dflt_value: unknown; pk: number }

const sha256 = (b: Uint8Array | string): string => createHash('sha256').update(b).digest('hex');

/** The host corrections dump, checked against its manifest and the live table columns; returns its rows. */
export function validateCorrectionsDump(bytes: Uint8Array | string, manifest: Manifest, columns: TableColumn[]): Rec[] {
  if (sha256(bytes) !== manifest.sha256) throw new Error('corrections dump does not match the manifest hash');
  let parsed: unknown;
  try {
    parsed = JSON.parse(typeof bytes === 'string' ? bytes : Buffer.from(bytes).toString('utf-8'));
  } catch {
    throw new Error('corrections dump is not valid JSON');
  }
  if (!Array.isArray(parsed)) throw new Error('corrections dump is not an array');
  const names = new Set(columns.map((c) => c.name));
  const required = columns.filter((c) => c.notnull === 1 && c.dflt_value === null).map((c) => c.name);
  const ids = new Set<string>();
  for (const row of parsed) {
    if (!isRec(row)) throw new Error('corrections dump row is not an object');
    if (typeof row.id !== 'string' || row.id === '' || ids.has(row.id)) throw new Error('corrections dump id missing or repeated');
    ids.add(row.id);
    if (row.sourcebook_slug !== CORE_SLUG) throw new Error('corrections dump row is not a Core correction');
    for (const [k, v] of Object.entries(row)) {
      if (!names.has(k)) throw new Error('corrections dump row has an unknown column');
      if (!(v === null || typeof v === 'string' || (typeof v === 'number' && Number.isFinite(v)))) {
        throw new Error('corrections dump row has a non-scalar value');
      }
    }
    if (!required.every((c) => Object.hasOwn(row, c) && row[c] !== null)) throw new Error('corrections dump row misses a required column');
  }
  if (ids.size !== manifest.ids.length || !manifest.ids.every((i) => ids.has(i))) {
    throw new Error('corrections dump ids differ from the manifest');
  }
  return parsed as Rec[];
}

export interface CorrectionsDiff { missingLive: string[]; extraLive: string[]; changed: string[] }
/** App-written columns: never compared. */
const APP_STATE_COLUMNS = new Set(['applied_at', 'stale', 'stale_reason']);

const idOf = (r: Rec): string => String(r.id);

/** Live vs dump by id; shared ids compare the union of both rows' keys, except the app-written state columns. */
export function correctionsDiffer(live: Rec[], dump: Rec[]): CorrectionsDiff {
  const liveById = new Map(live.map((r) => [idOf(r), r]));
  const dumpById = new Map(dump.map((r) => [idOf(r), r]));
  const missingLive = [...dumpById.keys()].filter((id) => !liveById.has(id)).sort();
  const extraLive = [...liveById.keys()].filter((id) => !dumpById.has(id)).sort();
  const changed: string[] = [];
  for (const [id, d] of dumpById) {
    const l = liveById.get(id);
    if (!l) continue;
    const keys = new Set([...Object.keys(l), ...Object.keys(d)]);
    for (const k of keys) {
      if (APP_STATE_COLUMNS.has(k)) continue;
      if (Object.hasOwn(l, k) !== Object.hasOwn(d, k) || l[k] !== d[k]) {
        changed.push(id);
        break;
      }
    }
  }
  return { missingLive, extraLive, changed: changed.sort() };
}

export const GUARD_RESTORE_TEXT = 'Core corrections missing; run `release-gate.ts restore-corrections`';
export const GUARD_DUMP_TEXT = 'Core corrections changed since the gate backup; run `release-gate.ts dump-corrections`, then retry';

/**
 * Non-Core books removed before the Core DELETE (#311 owner decision 2026-11-29: a wiped state is the whole
 * sourcebook library; the owner keeps those PDFs elsewhere). Ids only, validated; the Core slug is never listed.
 */
export function otherBookIds(list: unknown, coreSlug: string): string[] {
  const rows = Array.isArray(list) ? list : [];
  return rows.filter((r): r is Rec => isRec(r) && typeof r.id === 'string' && UUID_RE.test(r.id) && r.source_name !== coreSlug)
    .map((r) => r.id as string);
}

/** Fixed text for a corrections difference; missing ids never suggest a re-dump (it would shrink the backup). */
export function guardMessage(diff: CorrectionsDiff): string | null {
  if (diff.missingLive.length > 0) return GUARD_RESTORE_TEXT;
  if (diff.extraLive.length > 0 || diff.changed.length > 0) return GUARD_DUMP_TEXT;
  return null;
}

/** A new dump may not drop an id of the current manifest unless `allowShrink`. */
export function dumpAllowed(currentManifestIds: string[], liveIds: string[], allowShrink: boolean): boolean {
  if (allowShrink) return true;
  const live = new Set(liveIds);
  return currentManifestIds.every((id) => live.has(id));
}

/** Ids not stale in the dump and stale live (a reload marked them; they stay stale until restored). */
export function staleRegressions(dump: Rec[], live: Rec[]): string[] {
  const liveById = new Map(live.map((r) => [idOf(r), r]));
  return dump
    .filter((d) => Number(d.stale) === 0 && Number(liveById.get(idOf(d))?.stale) === 1)
    .map(idOf);
}

const FULL_FAIL_RE = /^LLM extraction failed for (\d+) of (\d+) chunks$/;
const CATEGORY_FAILED_TEXT = 'Category extraction failed';
const num = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) ? v : 0);

/**
 * The CLI outage signature (never an extractor bug): (a) at least one category's chunks all failed, every other
 * non-success category also failed whole, and every success category holds only table rows; or (b) every category
 * with failed chunks holds only table rows and carries no `error`, and no category reports a partial chunk failure. `count` is
 * post-validation and `table_only_count` pre-validation, hence `<=`.
 */
export function cliOutage(metadata: unknown): boolean {
  if (!isRec(metadata)) return false;
  const entries = CATALOG_CATEGORIES.map((c) => metadata[c]).filter(isRec);
  if (entries.length === 0) return false;
  const match = (e: Rec): RegExpExecArray | null => (typeof e.error === 'string' ? FULL_FAIL_RE.exec(e.error) : null);
  const fullFail = (e: Rec): boolean => {
    const m = match(e);
    return m !== null && Number(m[1]) === Number(m[2]) && num(e.failed_chunks) === Number(m[2]);
  };
  const partialErr = (e: Rec): boolean => {
    const m = match(e);
    return m !== null && Number(m[1]) < Number(m[2]);
  };
  const tableOnly = (e: Rec): boolean => num(e.count) <= num(e.table_only_count);
  const a = entries.some(fullFail)
    && entries.every((e) => (e.status === 'success' ? tableOnly(e) : fullFail(e) || e.error === CATEGORY_FAILED_TEXT));
  const failing = entries.filter((e) => num(e.failed_chunks) > 0);
  // (b) the extractor sets no `error` when table rows survive (valid.length > 0, GameDataExtractor.ts:3119)
  const b = failing.length > 0 && failing.every((e) => tableOnly(e) && e.error === undefined) && !entries.some(partialErr);
  return a || b;
}

export interface FileBytes { path: string; bytes: Uint8Array }

/** sha256 over the sorted relative paths, each fed as `path\0<len>\0<bytes>`. The container script restates it. */
export function distHash(files: FileBytes[]): string {
  const h = createHash('sha256');
  for (const f of [...files].sort((x, y) => (x.path < y.path ? -1 : x.path > y.path ? 1 : 0))) {
    h.update(f.path);
    h.update('\0');
    h.update(String(f.bytes.length));
    h.update('\0');
    h.update(f.bytes);
  }
  return h.digest('hex');
}

export interface RegionRow { page: number; class: string; outcome: string }
export interface RecoveryState { recovery: unknown; compose: unknown; current: unknown; partial_reasons: unknown }
export interface PendingState {
  askable: number;
  unapplied: number;
  neverAskable: { page: number }[];
  /** #397 (A8a): regions skipped for `kept_hash != content_hash` with no accepted answer (a note, never a failure). */
  hashMismatch: { page: number }[];
  capExhausted: boolean;
  timedOut: boolean;
  cliUnavailable: boolean;
}
export interface EvaluateInput {
  status: string;
  gameDataStatus: string | null;
  /** #415: the status response's `error_message`; an OUTAGE text means this run's extraction never reached the LLM. */
  errorMessage?: string | null;
  stageActive: boolean;
  metadata: Record<string, Rec> | null;
  rows: Partial<Record<CatalogCategory, unknown[]>>;
  regions: RegionRow[];
  recovery: RecoveryState;
  /** Core region total captured in run 1; null: not known yet (reported as a note). */
  regionBaseline: number | null;
  pending: PendingState;
  cliProbeAfter: boolean;
  targets: Targets;
  allowlist: AllowEntry[];
}
export interface Verdict { verdict: 'pass' | 'fail' | 'inconclusive'; reason?: string; failures: string[]; notes: string[] }

/** Outcomes an LLM-class region may end with (plan Assumption 3). */
const IMAGE_PASS_OUTCOMES = new Set(['table_high', 'table_llm', 'skipped_duplicate']);

const pageList = (pages: number[]): string => [...new Set(pages)].sort((a, b) => a - b).join(', ');

/** The gate verdict for one run. Failure and note texts are fixed templates with numbers and page refs only. */
export function evaluateRun(input: EvaluateInput): Verdict {
  const notes: string[] = [];
  // Every hard failure carries the category it belongs to (null: not a category; GDS: the game data status, which an
  // outage that failed categories also explains), so a CLI signal can only excuse the failures an outage can cause.
  const GDS = '#game-data-status';
  const hard: string[] = [];
  const hardCat: (string | null)[] = [];
  const push = (cat: string | null, msg: string): void => { hard.push(msg); hardCat.push(cat); };
  if (input.status !== 'ready') push(null, 'document status is not ready');
  if (input.gameDataStatus !== 'extraction_complete') push(GDS, 'game data status is not extraction_complete');
  if (input.stageActive) push(null, 'an ingest stage is still active');

  for (const cat of CATALOG_CATEGORIES) {
    const e = input.metadata?.[cat];
    const rows = input.rows[cat] ?? [];
    if (!isRec(e)) {
      push(cat, `${cat}: no extraction metadata`);
    } else {
      if (e.status !== 'success') push(cat, `${cat}: status is not success`);
      if (num(e.failed_chunks) > 0) push(cat, `${cat}: ${num(e.failed_chunks)} failed chunk(s)`);
      if (num(e.truncated_count) > 0) push(cat, `${cat}: ${num(e.truncated_count)} truncated chunk(s)`);
      if (e.suspicious_reason !== undefined) push(cat, `${cat}: has a suspicious_reason`);
      if (e.incomplete_reason !== undefined) push(cat, `${cat}: has an incomplete_reason`);
      if (e.error !== undefined) push(cat, `${cat}: has an error`);
      if (e.carried_from_snapshot !== undefined && e.carried_from_snapshot !== false) push(cat, `${cat}: carried from a snapshot`);
      if (e.count_corrected_from !== undefined) push(cat, `${cat}: count corrected from ${num(e.count_corrected_from)}`);
      if (e.count !== rows.length) push(cat, `${cat}: metadata count ${num(e.count)} != ${rows.length} rows`);
      if (num(e.low_confidence_count) > 0) notes.push(`${cat}: ${num(e.low_confidence_count)} low-confidence row(s)`);
      if (Array.isArray(e.validation_warnings) && e.validation_warnings.length > 0) {
        notes.push(`${cat}: ${e.validation_warnings.length} validation warning(s)`);
      }
    }
    const { kept, dropped } = droppedRows(cat, rows);
    if (dropped > 0) push(cat, `${cat}: ${dropped} row(s) dropped by the loader`);
    // Over target is never an outage (an outage cannot add rows): tagged null so a CLI signal cannot excuse it.
    if (kept !== input.targets[cat]) push(kept > input.targets[cat] ? null : cat, `${cat}: kept ${kept}, target ${input.targets[cat]}`);
  }

  const rec = input.recovery;
  if (rec.recovery !== 'ok') push(null, 'recovery did not run ok');
  if (rec.compose !== 'ok') push(null, 'compose did not run ok');
  if (rec.current !== true) push(null, 'recovery is not current');
  if (!Array.isArray(rec.partial_reasons) || rec.partial_reasons.length > 0) push(null, 'recovery has partial reasons');
  if (input.regionBaseline === null) notes.push('no region baseline recorded yet');
  else if (input.regions.length < input.regionBaseline) {
    push(null, `region total ${input.regions.length} below the baseline ${input.regionBaseline}`);
  }

  const allowed = new Set(input.allowlist.map((a) => a.page));
  // An `unknown` region with outcome `no_text` has no text-layer lines at all: the classifier could not call it a
  // table and there is nothing to rebuild from the PDF text layer (a picture). It is listed, never counted as an
  // unrecovered table; a missing item table would still fail the per-category counts above.
  const noTextPictures = input.regions.filter((r) => r.class === 'unknown' && r.outcome === 'no_text');
  if (noTextPictures.length > 0) {
    notes.push(`${noTextPictures.length} unknown region(s) with no text layer on page(s) ${pageList(noTextPictures.map((r) => r.page))}`);
  }
  // #335: OCR fills such a region's text (outcome `text_ocr`, never a table); it stays a picture for this rule.
  const ocrPictures = input.regions.filter((r) => r.class === 'unknown' && r.outcome === 'text_ocr');
  if (ocrPictures.length > 0) {
    notes.push(`${ocrPictures.length} unknown region(s) with OCR text on page(s) ${pageList(ocrPictures.map((r) => r.page))}`);
  }
  const image = input.regions.filter((r) => isLlmClass(r.class) && !IMAGE_PASS_OUTCOMES.has(r.outcome) && !allowed.has(r.page)
    && !(r.class === 'unknown' && (r.outcome === 'no_text' || r.outcome === 'text_ocr')));
  const imageFailures = image.length > 0
    ? [`image-table rule: ${image.length} region(s) not rebuilt on page(s) ${pageList(image.map((r) => r.page))}`]
    : [];
  if (input.pending.neverAskable.length > 0) {
    notes.push(`never-askable region(s) on page(s) ${pageList(input.pending.neverAskable.map((r) => r.page))}`);
  }
  // #397 (A8a): such a region already fails the image rule unless allowlisted, so it is only noted here.
  if (input.pending.hashMismatch.length > 0) {
    notes.push(`kept-hash mismatch region(s) on page(s) ${pageList(input.pending.hashMismatch.map((r) => r.page))} (never asked, #332 A11)`);
  }

  const failures = [...hard, ...imageFailures];
  // A CLI signal (outage signature, failed post-run probe, queue reporting the CLI unavailable) makes the run
  // inconclusive only when every hard failure lies in a category whose LLM calls failed (or is the game data status
  // they caused); any other failure is not the CLI's doing and fails the run (epic #249 audit run-2).
  // #415: an OUTAGE text (whatever the status) is a CLI signal for every category: no new metadata exists then, and an
  // extraction_complete + OUTAGE_KEPT_MESSAGE book carries the previous run's metadata, which must never pass.
  const outageText = input.errorMessage === OUTAGE_ERROR || input.errorMessage === OUTAGE_KEPT_MESSAGE;
  const cliSignal = outageText || cliOutage(input.metadata) || !input.cliProbeAfter || input.pending.cliUnavailable;
  if (cliSignal && failures.length > 0) {
    const outageCats = outageText ? new Set<string>(CATALOG_CATEGORIES) : new Set<string>(CATALOG_CATEGORIES.filter((c) => {
      const e = input.metadata?.[c];
      return isRec(e) && (num(e.failed_chunks) > 0 || e.error === CATEGORY_FAILED_TEXT
        || (typeof e.error === 'string' && FULL_FAIL_RE.test(e.error)));
    }));
    const explained = (cat: string | null): boolean => cat !== null && (cat === GDS ? outageCats.size > 0 : outageCats.has(cat));
    // Unrebuilt image tables are the CLI's doing only when the queue itself reports the CLI unavailable (a rejected
    // answer or a never-askable region is not).
    const imageExplained = imageFailures.length === 0 || input.pending.cliUnavailable;
    if (hardCat.every(explained) && imageExplained) return { verdict: 'inconclusive', reason: 'cli', failures, notes };
    notes.push('a CLI signal was present, but some failures lie outside the categories it explains');
    return { verdict: 'fail', failures, notes };
  }
  if (hard.length > 0) return { verdict: 'fail', failures, notes };
  // #415: with no failure left (old passing metadata kept), an OUTAGE text still never passes.
  if (outageText) return { verdict: 'inconclusive', reason: 'cli', failures, notes };

  const pending = input.pending.askable + input.pending.unapplied;
  if (pending > 0) {
    const msg = `${pending} region(s) still pending for the LLM queue`;
    if (input.pending.cliUnavailable || !input.cliProbeAfter) {
      return { verdict: 'inconclusive', reason: 'cli', failures: [msg, ...failures], notes };
    }
    if (input.pending.capExhausted || input.pending.timedOut) {
      return { verdict: 'inconclusive', reason: input.pending.capExhausted ? 'cap' : 'timeout', failures: [msg, ...failures], notes };
    }
    return { verdict: 'fail', failures: [msg, ...failures], notes };
  }
  if (imageFailures.length > 0) return { verdict: 'fail', failures, notes };
  return { verdict: 'pass', failures, notes };
}

// =================================================================================================================
// I/O shell (runs only from the CLI entry at the bottom)
// =================================================================================================================

const REPO = path.resolve(fileURLToPath(new URL('..', import.meta.url)));
const BASE_URL = 'http://localhost:3000';
const SERVICE = 'daemon-master';
const EVIDENCE_DIR = path.join(REPO, '.omc/state/batch-review');
const HOST_LOCK = path.join(EVIDENCE_DIR, 'issue-311.lock');
const MANIFEST_FILE = path.join(EVIDENCE_DIR, 'issue-311-backup.json');
const CONTAINER_LOCK = '/app/data/issue-311.lock';
const CORE_PDF_NAME = 'Cyberpunk Red Core Rulebook - Cody Pondsmith.pdf';
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const PROBE_DIR_RE = /^\/tmp\/tmp\.[A-Za-z0-9]+$/;
const HEALTHY_SERVICES = ['chromadb', 'docling', 'tei-embed', 'tei-rerank'];
const MIN_FREE_KB = 5 * 1024 * 1024;
const MIN_UPTIME_MS = 10 * 60 * 1000;
const STATUS_POLL_MS = 30_000;
const STATUS_BOUND_MS = 4 * 60 * 60 * 1000;
const PENDING_POLL_MS = 60_000;
const PENDING_BOUND_MS = 90 * 60 * 1000;
const SETTLE_POLL_MS = 30_000;
const SETTLE_BOUND_MS = 30 * 60 * 1000;
const PROBE_TIMEOUT_MS = 120_000;
const NOT_RESTORED_TEXT = 'Core import still active; corrections not restored. Run `release-gate.ts restore-corrections` after the import finishes.';

let aborted = false;
const checkAbort = (): void => { if (aborted) throw new Error('aborted by signal'); };

async function sleep(ms: number, honourAbort = true): Promise<void> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (honourAbort) checkAbort();
    await new Promise((r) => setTimeout(r, Math.min(1000, end - Date.now())));
  }
}

/** A correction id for terminal text: UUIDs only, anything else is replaced (no terminal escapes from DB content). */
const safeId = (id: unknown): string => (typeof id === 'string' && UUID_RE.test(id) ? id : '<non-uuid id>');
const log = (line: string): void => { console.log(`[release-gate] ${line}`); };

// ---- process helpers (fixed error text; stdout/stderr of a failed command is never echoed) ----

/** The local TypeScript compiler (never `npx`, which can fetch the unrelated registry package `tsc`). */
const TSC_BIN = path.join(REPO, 'node_modules/.bin/tsc');
type Program = 'docker' | 'git' | 'tsc';

/** Starts one of the three fixed programs; each branch names its program literally (no caller-supplied path). */
function startProgram(program: Program, args: string[], cwd: string): ChildProcessWithoutNullStreams {
  const options = { cwd, stdio: ['pipe', 'pipe', 'pipe'] as ['pipe', 'pipe', 'pipe'], detached: true };
  switch (program) {
    case 'docker': return spawn('docker', args, options);
    case 'git': return spawn('git', args, options);
    case 'tsc': return spawn(TSC_BIN, args, options);
  }
}

function run(program: Program, args: string[], label: string, opts: { stdin?: Uint8Array; cwd?: string } = {}): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const child = startProgram(program, args, opts.cwd ?? REPO);
    const out: Buffer[] = [];
    child.stdout.on('data', (d: Buffer) => out.push(d));
    child.stderr.on('data', () => { /* discarded: may quote content */ });
    child.on('error', () => reject(new Error(`command failed: ${label}`)));
    child.on('close', (code) => (code === 0 ? resolve(Buffer.concat(out)) : reject(new Error(`command failed: ${label}`))));
    child.stdin.on('error', () => { /* closed early: the exit code decides */ });
    if (opts.stdin) child.stdin.end(opts.stdin);
    else child.stdin.end();
  });
}

const compose = (args: string[], label: string, stdin?: Uint8Array): Promise<Buffer> => run('docker', ['compose', ...args], label, { stdin });

/** A fixed CJS script in the app container (`/app`, better-sqlite3). Args never start with `-`. */
function containerNode(label: string, script: string, args: string[] = [], stdin?: Uint8Array): Promise<Buffer> {
  if (args.some((a) => a.startsWith('-'))) throw new Error(`invalid container argument: ${label}`);
  return compose(['exec', '-T', '-w', '/app', SERVICE, 'node', '-e', script, ...args], label, stdin);
}

// ---- fixed in-container scripts ----

const READ_SQL_SCRIPT = String.raw`
const Database = require('better-sqlite3');
const db = new Database('/app/data/database.sqlite', { readonly: true, fileMustExist: true });
const rows = db.prepare(process.argv[1]).all(...JSON.parse(process.argv[2]));
db.close();
process.stdout.write(JSON.stringify(rows));
`;

const ENV_SCRIPT = String.raw`
const names = JSON.parse(process.argv[1]);
const out = {};
for (const n of names) if (/^[A-Z_][A-Z0-9_]*$/.test(n) && process.env[n] !== undefined) out[n] = process.env[n];
process.stdout.write(JSON.stringify(out));
`;

const EXISTS_SCRIPT = String.raw`
const fs = require('fs');
const paths = JSON.parse(process.argv[1]);
if (!paths.every((p) => /^\/app\/(data|pdfs)\/[A-Za-z0-9._-]+$/.test(p))) process.exit(2);
process.stdout.write(JSON.stringify(paths.map((p) => fs.existsSync(p))));
`;

const DIST_HASH_SCRIPT = String.raw`
const fs = require('fs'); const path = require('path'); const crypto = require('crypto');
const chunks = []; process.stdin.on('data', (c) => chunks.push(c));
process.stdin.on('end', () => {
  const paths = JSON.parse(Buffer.concat(chunks).toString('utf-8'));
  const RE = /^(main|shared)\/[A-Za-z0-9_.\/-]+\.js$/;
  if (!Array.isArray(paths) || !paths.every((p) => typeof p === 'string' && RE.test(p) && !p.split('/').includes('..'))) process.exit(2);
  const h = crypto.createHash('sha256');
  for (const p of [...paths].sort((x, y) => (x < y ? -1 : x > y ? 1 : 0))) {
    let b = null;
    try { b = fs.readFileSync(path.join('/app/dist', p)); } catch { b = null; }
    h.update(p); h.update('\0'); h.update(b ? String(b.length) : '-1'); h.update('\0'); if (b) h.update(b);
  }
  const listed = new Set(paths); const extra = [];
  for (const top of ['main', 'shared']) {
    let all = [];
    try { all = fs.readdirSync(path.join('/app/dist', top), { recursive: true }); } catch { all = []; }
    for (const f of all) {
      const rel = top + '/' + String(f).split(path.sep).join('/');
      if (rel.endsWith('.js') && !listed.has(rel)) extra.push(rel);
    }
  }
  process.stdout.write(JSON.stringify({ hash: h.digest('hex'), extra: extra.sort() }));
});
`;

const LOCK_ACQUIRE_SCRIPT = String.raw`
const fs = require('fs');
const content = process.argv[1];
if (!/^\d+ \d{8}T\d{6}Z$/.test(content)) process.exit(2);
try {
  const fd = fs.openSync('/app/data/issue-311.lock', 'wx'); fs.writeSync(fd, content); fs.closeSync(fd);
  process.stdout.write('ok');
} catch (e) {
  if (e && e.code === 'EEXIST') process.stdout.write('exists'); else process.exit(3);
}
`;

const LOCK_RELEASE_SCRIPT = String.raw`
const fs = require('fs');
const content = process.argv[1];
let cur = null;
try { cur = fs.readFileSync('/app/data/issue-311.lock', 'utf-8'); } catch { cur = null; }
if (cur === content) { fs.unlinkSync('/app/data/issue-311.lock'); process.stdout.write('released'); }
else process.stdout.write('kept');
`;

const BACKUP_PATHS_CHECK = String.raw`
const [ts, dbPath, expPath, corrPath] = process.argv.slice(1);
if (!/^\d{8}T\d{6}Z$/.test(ts) || dbPath !== '/app/data/database.sqlite.bak-311-' + ts
  || expPath !== '/app/data/expansions.bak-311-' + ts + '.tgz'
  || corrPath !== '/app/data/corrections-cyberpunk-red.bak-311-' + ts + '.json') process.exit(2);
`;

const BACKUP_SCRIPT = BACKUP_PATHS_CHECK + String.raw`
const fs = require('fs'); const { execFileSync } = require('child_process'); const Database = require('better-sqlite3');
if ([dbPath, expPath, corrPath].some((p) => fs.existsSync(p))) process.exit(4);
(async () => {
  const db = new Database('/app/data/database.sqlite', { readonly: true, fileMustExist: true });
  if (fs.existsSync(dbPath)) process.exit(4);
  await db.backup(dbPath);
  const b = new Database(dbPath, { fileMustExist: true }); b.pragma('journal_mode = DELETE'); b.close();
  if (fs.existsSync(expPath)) process.exit(4);
  execFileSync('tar', ['czf', expPath, '-C', '/app/data', 'expansions'], { stdio: 'ignore' });
  const rows = db.prepare('SELECT * FROM gamedata_corrections WHERE sourcebook_slug = ?').all('cyberpunk-red');
  db.close();
  const out = JSON.stringify(rows);
  const fd = fs.openSync(corrPath, 'wx'); fs.writeSync(fd, out); fs.closeSync(fd);
  process.stdout.write(out);
})().catch(() => process.exit(3));
`;

const BACKUP_VERIFY_SCRIPT = BACKUP_PATHS_CHECK + String.raw`
const fs = require('fs'); const crypto = require('crypto'); const { execFileSync } = require('child_process');
const Database = require('better-sqlite3');
const exists = [dbPath, expPath, corrPath].map((p) => fs.existsSync(p));
let integrity = null;
if (exists[0]) { const b = new Database(dbPath, { readonly: true, fileMustExist: true }); integrity = b.pragma('integrity_check', { simple: true }); b.close(); }
let tarOk = false;
if (exists[1]) { try { execFileSync('tar', ['tzf', expPath], { stdio: 'ignore' }); tarOk = true; } catch { tarOk = false; } }
const correctionsSha = exists[2] ? crypto.createHash('sha256').update(fs.readFileSync(corrPath)).digest('hex') : null;
process.stdout.write(JSON.stringify({ exists, integrity, tarOk, correctionsSha }));
`;

const RESTORE_SCRIPT = String.raw`
const crypto = require('crypto'); const Database = require('better-sqlite3');
const want = process.argv[1];
if (!/^[0-9a-f]{64}$/.test(want)) process.exit(2);
const chunks = []; process.stdin.on('data', (c) => chunks.push(c));
process.stdin.on('end', () => {
  const buf = Buffer.concat(chunks);
  if (crypto.createHash('sha256').update(buf).digest('hex') !== want) process.exit(5);
  const rows = JSON.parse(buf.toString('utf-8'));
  const db = new Database('/app/data/database.sqlite', { fileMustExist: true, timeout: 10000 });
  const cols = new Set(db.prepare('PRAGMA table_info(gamedata_corrections)').all().map((c) => c.name));
  const ok = Array.isArray(rows) && rows.every((r) => r && typeof r === 'object' && !Array.isArray(r)
    && r.sourcebook_slug === 'cyberpunk-red' && Object.keys(r).every((k) => cols.has(k)));
  if (!ok) { db.close(); process.exit(6); }
  const q = (k) => '"' + k.replace(/"/g, '""') + '"';
  db.transaction(() => {
    for (const r of rows) {
      const keys = Object.keys(r);
      db.prepare('INSERT INTO gamedata_corrections (' + keys.map(q).join(', ') + ') VALUES (' + keys.map(() => '?').join(', ')
        + ') ON CONFLICT(id) DO UPDATE SET stale = excluded.stale, stale_reason = excluded.stale_reason, applied_at = excluded.applied_at')
        .run(...keys.map((k) => r[k]));
    }
  })();
  db.close();
  process.stdout.write(JSON.stringify({ written: rows.length }));
});
`;

// ---- container reads ----

async function sql<T>(label: string, text: string, params: unknown[]): Promise<T[]> {
  const out = await containerNode(label, READ_SQL_SCRIPT, [text, JSON.stringify(params)]);
  return parseOut<T[]>(out, label);
}

async function containerEnv(names: readonly string[]): Promise<Record<string, string>> {
  const out = await containerNode('env read', ENV_SCRIPT, [JSON.stringify(names)]);
  let parsed: unknown;
  try { parsed = JSON.parse(out.toString('utf-8')); } catch { throw new Error('container env read invalid'); }
  if (!isRec(parsed)) throw new Error('container env read invalid');
  const res: Record<string, string> = {};
  for (const [k, v] of Object.entries(parsed)) {
    if (!names.includes(k) || typeof v !== 'string') throw new Error('container env read invalid');
    res[k] = v;
  }
  return res;
}

async function containerExists(paths: string[]): Promise<boolean[]> {
  const out = await containerNode('exists check', EXISTS_SCRIPT, [JSON.stringify(paths)]);
  return parseOut<boolean[]>(out, 'exists check');
}

async function readColumns(): Promise<TableColumn[]> {
  return sql<TableColumn>('corrections columns', 'PRAGMA table_info(gamedata_corrections)', []);
}

async function readCorrections(): Promise<Rec[]> {
  return sql<Rec>('corrections read', 'SELECT * FROM gamedata_corrections WHERE sourcebook_slug = ?', [CORE_SLUG]);
}

/** Ids of other books' corrections that are active (stale = 0). Read only: the gate never writes other books' rows. */
async function otherActiveCorrectionIds(): Promise<string[]> {
  const rows = await sql<{ id: unknown }>('other corrections read', 'SELECT id FROM gamedata_corrections WHERE sourcebook_slug <> ? AND stale = 0', [CORE_SLUG]);
  return rows.map((r) => (typeof r.id === 'string' ? r.id : '')).filter((id) => id !== '');
}

/** Other books' corrections active before the DELETE and stale now (a Core-absent reload can stale them; #249 audit run-2). */
async function otherBookStaleRegressions(before: readonly string[]): Promise<string[]> {
  if (before.length === 0) return [];
  const active = new Set(await otherActiveCorrectionIds());
  return before.filter((id) => !active.has(id));
}

// ---- HTTP ----

interface ApiResult { status: number; json: unknown }

async function api(method: string, route: string, opts: { token?: string; body?: FormData } = {}): Promise<ApiResult> {
  const headers: Record<string, string> = {};
  if (opts.token) headers.Authorization = `Bearer ${opts.token}`;
  let res: Response;
  try {
    res = await fetch(`${BASE_URL}${route}`, { method, headers, body: opts.body });
  } catch {
    throw new Error(`app request failed: ${method} ${route.split('?')[0]}`);
  }
  let json: unknown = null;
  try { json = await res.json(); } catch { json = null; }
  return { status: res.status, json };
}

/** Transient request failures tolerated inside a poll loop (the server can stall under whole-book work). */
const POLL_MAX_FAILURES = 10;
const POLL_RETRY_MS = 30_000;

/** Runs one poll step, retrying a failed request up to POLL_MAX_FAILURES times in a row before giving up. */
async function polled<T>(step: () => Promise<T>): Promise<T> {
  for (let failures = 0; ; failures++) {
    try {
      return await step();
    } catch (e) {
      if (failures + 1 >= POLL_MAX_FAILURES) throw e;
      checkAbort();
      await sleep(POLL_RETRY_MS);
    }
  }
}

async function getJson(route: string): Promise<Rec> {
  const r = await api('GET', route);
  if (r.status !== 200 || !isRec(r.json)) throw new Error(`unexpected answer ${r.status}: GET ${route.split('?')[0]}`);
  return r.json;
}

/** ADMIN_TOKEN: one dedicated execFile, memory only, Bearer only; any failure is fixed text. */
function adminToken(): Promise<string> {
  return new Promise((resolve, reject) => {
    try {
      execFile('docker', ['compose', 'exec', '-T', SERVICE, 'printenv', 'ADMIN_TOKEN'], { cwd: REPO }, (err, stdout) => {
        const t = typeof stdout === 'string' ? stdout.trim() : '';
        if (err || t === '') reject(new Error('admin token unavailable'));
        else resolve(t);
      });
    } catch {
      reject(new Error('admin token unavailable'));
    }
  });
}

// ---- sourcebook state ----

interface BookRow { id: string; source_name: string; status: string; game_data_status: string | null; enabled?: boolean; uploaded_at?: string; stage?: unknown }

async function coreRows(): Promise<BookRow[]> {
  const body = await getJson('/api/sourcebooks');
  const list = Array.isArray(body.sourcebooks) ? body.sourcebooks : [];
  const rows = list.filter((r): r is BookRow => isRec(r) && r.source_name === CORE_SLUG && typeof r.id === 'string' && UUID_RE.test(r.id));
  // The list route is capped (LIMIT 200); the DB count is exact, so an older same-name row can never hide.
  const exact = await sql<{ n: number }>('core row count', "SELECT COUNT(*) AS n FROM documents WHERE scope = 'global' AND source_name = ?", [CORE_SLUG]);
  if (exact[0]?.n !== rows.length) throw new Error('Core row count differs between the list route and the database');
  return rows;
}

async function coreId(): Promise<string> {
  const rows = await coreRows();
  if (rows.length !== 1) throw new Error(`expected exactly one Core Rulebook row, found ${rows.length}`);
  return rows[0].id;
}

/** No Core row importing or extracting, and the newest one finished with no stage. */
async function importSettled(): Promise<boolean> {
  const rows = await coreRows();
  if (rows.some((r) => isImportActive({ ...r, enabled: r.enabled !== false && (r.enabled as unknown) !== 0 }) || r.game_data_status === 'extracting')) return false;
  if (rows.length === 0) return true;
  const newest = [...rows].sort((a, b) => String(b.uploaded_at ?? '').localeCompare(String(a.uploaded_at ?? '')))[0];
  const st = await getJson(`/api/sourcebooks/${newest.id}/status`);
  const gds = typeof st.game_data_status === 'string' ? st.game_data_status : null;
  // An import that ended in error is settled too (nothing more will run for it).
  return st.stage === undefined && (isGameDataFinished(gds) || gds === 'error' || st.status === 'error');
}

async function pendingCounts(docId: string): Promise<{
  askable: number; unapplied: number; neverAskable: { page: number }[]; hashMismatch: { page: number }[]; capExhausted: boolean; dayAsks: number;
}> {
  const candidates = await sql<AskableCandidate>(
    'askable regions',
    `SELECT r.id, r.page, r.lines_json, r.bbox_json FROM document_picture_regions r WHERE ${ASKABLE_WHERE} AND r.document_id = ?`,
    [...askableParams(PROMPT_VERSION, CLI_MODEL), docId],
  );
  const { askable, neverAskable } = classifyAskable(candidates);
  const hashMismatch = await sql<{ page: number }>(
    'kept-hash mismatch regions',
    `SELECT r.page FROM document_picture_regions r WHERE ${KEPT_MISMATCH_WHERE} AND r.document_id = ?`,
    [...keptMismatchParams(), docId],
  );
  const [{ n: unapplied }] = await sql<{ n: number }>(
    'unapplied regions',
    `SELECT COUNT(*) AS n FROM document_picture_regions r WHERE ${applicableAnswerWhere('r', { unapplied: true })} AND r.document_id = ?`,
    [docId],
  );
  const day = await sql<{ asks: number }>('day asks', 'SELECT asks FROM llm_assist_day_asks WHERE day = ?', [utcDay(Date.now())]);
  const doc = await sql<{ asks: number }>('doc asks', 'SELECT asks FROM llm_assist_doc_asks WHERE document_id = ?', [docId]);
  const env = await containerEnv(['LLM_ASSIST_MAX_ASKS_PER_DOC', 'LLM_ASSIST_MAX_ASKS_PER_DAY']);
  const perDoc = parseAssistCap(env.LLM_ASSIST_MAX_ASKS_PER_DOC, DEFAULT_MAX_ASKS_PER_DOC);
  const perDay = parseAssistCap(env.LLM_ASSIST_MAX_ASKS_PER_DAY, DEFAULT_MAX_ASKS_PER_DAY);
  const dayAsks = day[0]?.asks ?? 0;
  const docAsks = doc[0]?.asks ?? 0;
  const capExhausted = perDoc === 0 || perDay === 0 || docAsks >= perDoc || dayAsks >= perDay;
  return { askable, unapplied, neverAskable, hashMismatch, capExhausted, dayAsks };
}

async function mapCounts(docId: string): Promise<string> {
  const rows = await sql<{ image_status: string; n: number }>(
    'map counts', 'SELECT image_status, COUNT(*) AS n FROM document_maps WHERE document_id = ? GROUP BY image_status ORDER BY image_status', [docId],
  );
  return JSON.stringify(rows);
}

async function mapsStable(docId: string): Promise<boolean> {
  const a = await mapCounts(docId);
  await sleep(PENDING_POLL_MS);
  return a === (await mapCounts(docId));
}

// ---- container facts ----

async function containerInfo(): Promise<{ imageId: string; startedAt: string }> {
  const id = (await compose(['ps', '-q', SERVICE], 'container id')).toString('utf-8').trim();
  if (!/^[0-9a-f]{12,64}$/.test(id)) throw new Error('app container not running');
  const out = (await run('docker', ['inspect', '-f', '{{.Image}}|{{.State.StartedAt}}', id], 'container inspect')).toString('utf-8').trim();
  const [imageId, startedAt] = out.split('|');
  return { imageId, startedAt };
}

async function servicesHealthy(): Promise<boolean> {
  const out = (await compose(['ps', '--format', 'json'], 'service health')).toString('utf-8');
  const entries: Rec[] = [];
  for (const line of out.split('\n').map((l) => l.trim()).filter(Boolean)) {
    try {
      const v = JSON.parse(line) as unknown;
      if (Array.isArray(v)) entries.push(...v.filter(isRec)); else if (isRec(v)) entries.push(v);
    } catch { /* not JSON: ignored */ }
  }
  return HEALTHY_SERVICES.every((s) => entries.some((e) => e.Service === s && e.Health === 'healthy'));
}

async function freeKb(): Promise<number> {
  const out = (await compose(['exec', '-T', SERVICE, 'df', '-Pk', '/app/data'], 'free space')).toString('utf-8').trim().split('\n');
  const cols = (out[out.length - 1] ?? '').split(/\s+/);
  const kb = Number(cols[3]);
  if (!Number.isFinite(kb)) throw new Error('free space unreadable');
  return kb;
}

/** The app's CLI spawn, mirrored: same flags, `env -i` allowlist, deny settings for /app/data, empty temp cwd. */
async function cliProbe(): Promise<boolean> {
  const env = await containerEnv(CLI_ENV_NAMES);
  const dir = (await compose(['exec', '-T', SERVICE, 'mktemp', '-d'], 'probe dir')).toString('utf-8').trim();
  if (!PROBE_DIR_RE.test(dir)) throw new Error('probe dir invalid');
  try {
    const pairs = CLI_ENV_NAMES.filter((n) => env[n] !== undefined).map((n) => `${n}=${env[n]}`);
    const args = ['compose', 'exec', '-T', '-w', dir, SERVICE, 'env', '-i', ...pairs, 'claude', '--print', '--model', CLI_MODEL,
      '--tools', '', '--strict-mcp-config', '--disable-slash-commands', '--no-session-persistence',
      '--settings', probeSettings('/app/data'), '--setting-sources', '', '--dangerously-skip-permissions'];
    return await new Promise<boolean>((resolve) => {
      const child = spawn('docker', args, { cwd: REPO, stdio: ['pipe', 'pipe', 'ignore'], detached: true });
      let bytes = 0;
      let done = false;
      const finish = (ok: boolean): void => { if (!done) { done = true; clearTimeout(timer); resolve(ok); } };
      const timer = setTimeout(() => { child.kill('SIGKILL'); finish(false); }, PROBE_TIMEOUT_MS);
      child.stdout.on('data', (d: Buffer) => { bytes += d.length; });
      child.on('error', () => finish(false));
      child.on('close', (code) => finish(code === 0 && bytes > 0));
      child.stdin.on('error', () => { /* exit code decides */ });
      child.stdin.write(CLI_PROBE_PROMPT);
      child.stdin.end();
    });
  } finally {
    await compose(['exec', '-T', SERVICE, 'rm', '-rf', '--', dir], 'probe dir cleanup').catch(() => log('probe dir cleanup failed'));
  }
}

/** Compiles HEAD into a scratch dir and compares its backend `*.js` hash with `/app/dist`. */
async function imageCurrency(): Promise<{ current: boolean; distHash: string; containerOnly: string[] }> {
  const dirty = (await run('git', ['status', '--porcelain'], 'git status')).toString('utf-8').trim();
  if (dirty !== '') throw new Error('working tree not clean');
  if (!fs.existsSync(TSC_BIN)) throw new Error('local TypeScript compiler missing (node_modules/.bin/tsc)');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'release-gate-311-'));
  try {
    try {
      await run('tsc', ['-p', 'tsconfig.json', '--outDir', tmp, '--incremental', 'false'], 'tsc');
    } catch {
      throw new Error('HEAD does not compile');
    }
    const files: FileBytes[] = [];
    for (const top of ['main', 'shared']) {
      const root = path.join(tmp, top);
      if (!fs.existsSync(root)) continue;
      for (const f of fs.readdirSync(root, { recursive: true }) as string[]) {
        const rel = `${top}/${String(f).split(path.sep).join('/')}`;
        if (rel.endsWith('.js')) files.push({ path: rel, bytes: fs.readFileSync(path.join(root, String(f))) });
      }
    }
    const host = distHash(files);
    const out = await containerNode('dist hash', DIST_HASH_SCRIPT, [], Buffer.from(JSON.stringify(files.map((f) => f.path))));
    const c = parseOut<{ hash: string; extra: string[] }>(out, 'dist hash');
    return { current: c.hash === host, distHash: host, containerOnly: c.extra };
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

// ---- locks ----

function acquireHostLock(): void {
  fs.mkdirSync(EVIDENCE_DIR, { recursive: true });
  try {
    const fd = fs.openSync(HOST_LOCK, 'wx');
    fs.writeSync(fd, String(process.pid));
    fs.closeSync(fd);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw new Error('host lock unavailable');
    const pid = Number(fs.readFileSync(HOST_LOCK, 'utf-8').trim());
    let alive = false;
    if (Number.isInteger(pid) && pid > 0) {
      try { process.kill(pid, 0); alive = true; } catch (err) { alive = (err as NodeJS.ErrnoException).code === 'EPERM'; }
    }
    throw new Error(`another release-gate holds the lock (pid ${Number.isInteger(pid) ? pid : 'unknown'}, ${alive ? 'alive' : 'not running'}); if not running, remove .omc/state/batch-review/issue-311.lock`);
  }
}

function releaseHostLock(): void {
  try {
    if (fs.readFileSync(HOST_LOCK, 'utf-8').trim() === String(process.pid)) fs.unlinkSync(HOST_LOCK);
  } catch { /* already gone */ }
}

function utcTs(d = new Date()): string {
  return d.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');
}

async function acquireContainerLock(content: string): Promise<void> {
  const out = (await containerNode('container lock', LOCK_ACQUIRE_SCRIPT, [content])).toString('utf-8');
  if (out === 'exists') {
    throw new Error(`container lock ${CONTAINER_LOCK} exists; if no run is active, remove it with: docker compose exec ${SERVICE} rm ${CONTAINER_LOCK}`);
  }
  if (out !== 'ok') throw new Error('container lock unavailable');
}

async function releaseContainerLock(content: string): Promise<void> {
  const out = (await containerNode('container unlock', LOCK_RELEASE_SCRIPT, [content])).toString('utf-8');
  if (out !== 'released') log('container lock not released (content differs); left in place');
}

/** Host lock, then container lock; released in reverse order in `finally`. Locks are never auto-removed. */
async function withLocks<T>(body: () => Promise<T>): Promise<T> {
  acquireHostLock();
  const content = `${process.pid} ${utcTs()}`;
  let containerLocked = false;
  try {
    await acquireContainerLock(content);
    containerLocked = true;
    return await body();
  } finally {
    if (containerLocked) await releaseContainerLock(content).catch(() => log('container lock release failed'));
    releaseHostLock();
  }
}

// ---- backups and corrections ----

function readManifest(): Manifest | null {
  if (!fs.existsSync(MANIFEST_FILE)) return null;
  let json: unknown;
  try { json = JSON.parse(fs.readFileSync(MANIFEST_FILE, 'utf-8')); } catch { throw new Error('backup manifest invalid'); }
  return parseManifest(json);
}

function readHostDump(manifest: Manifest): Buffer {
  const p = confinedPath(EVIDENCE_DIR, path.basename(backupPaths(manifest.ts).hostDump));
  if (!fs.existsSync(p)) throw new Error(`host corrections dump for backup ${manifest.ts} missing`);
  return fs.readFileSync(p);
}

/** Every file of the set exists, the DB copy passes integrity_check, the tgz lists, the host dump validates. */
async function verifyBackup(manifest: Manifest): Promise<Rec[]> {
  const p = backupPaths(manifest.ts);
  const out = await containerNode('backup verify', BACKUP_VERIFY_SCRIPT, [manifest.ts, p.db, p.expansions, p.corrections]);
  const v = parseOut<{ exists: boolean[]; integrity: unknown; tarOk: boolean; correctionsSha: string | null }>(out, 'backup verify');
  if (!v.exists.every(Boolean)) throw new Error(`backup ${manifest.ts} incomplete in the container`);
  if (v.integrity !== 'ok') throw new Error(`backup ${manifest.ts} database failed integrity_check`);
  if (!v.tarOk) throw new Error(`backup ${manifest.ts} expansions archive unreadable`);
  const bytes = readHostDump(manifest);
  const rows = validateCorrectionsDump(bytes, manifest, await readColumns());
  if (v.correctionsSha !== sha256(bytes)) throw new Error(`backup ${manifest.ts} container corrections copy differs from the host dump`);
  return rows;
}

/** A new backup set (DB, expansions, Core corrections) and manifest; never overwrites an existing set. */
async function backupSet(allowShrink: boolean): Promise<{ manifest: Manifest; rows: Rec[] }> {
  if (!(await importSettled())) throw new Error('a Core import is active; backup refused');
  const current = readManifest();
  if (current) {
    const liveIds = (await readCorrections()).map(idOf);
    if (!dumpAllowed(current.ids, liveIds, allowShrink)) {
      throw new Error('Core corrections missing live; run restore-corrections, or pass --allow-shrink to back up fewer corrections');
    }
  }
  const ts = utcTs();
  const p = backupPaths(ts);
  const hostDump = confinedPath(EVIDENCE_DIR, path.basename(p.hostDump));
  if (fs.existsSync(hostDump) || (await containerExists([p.db, p.expansions, p.corrections])).some(Boolean)) {
    throw new Error(`backup ${ts} already exists`);
  }
  let bytes: Buffer;
  try {
    bytes = await containerNode('backup', BACKUP_SCRIPT, [ts, p.db, p.expansions, p.corrections]);
  } catch {
    throw new Error(`backup ${ts} failed (or already exists)`);
  }
  fs.mkdirSync(EVIDENCE_DIR, { recursive: true });
  fs.writeFileSync(hostDump, bytes, { flag: 'wx', mode: 0o600 });
  const parsed = parseOut<unknown>(bytes, 'corrections dump');
  const ids = Array.isArray(parsed) ? parsed.filter(isRec).map(idOf) : [];
  const manifest = parseManifest({ ts, ids, sha256: sha256(bytes) });
  const rows = await verifyBackup(manifest);
  const tmp = `${MANIFEST_FILE}.tmp-${process.pid}`;
  fs.writeFileSync(tmp, JSON.stringify(manifest), { flag: 'wx', mode: 0o600 });
  fs.renameSync(tmp, MANIFEST_FILE);
  log(`backup ${ts}: ${rows.length} Core correction(s)`);
  return { manifest, rows };
}

/** Upsert the dump (resets only stale/stale_reason/applied_at of an existing id), reload, verify, report regressions. */
async function restoreFromDump(token: string, manifest: Manifest, dumpRows: Rec[]): Promise<{ id: string; stale_reason: unknown }[]> {
  const bytes = readHostDump(manifest);
  validateCorrectionsDump(bytes, manifest, await readColumns());
  try {
    await containerNode('corrections restore', RESTORE_SCRIPT, [manifest.sha256], bytes);
  } catch {
    throw new Error('corrections restore refused or failed (no rows written on a refusal)');
  }
  const reload = await api('POST', '/api/admin/reload-game-data', { token });
  if (reload.status !== 200) throw new Error(`game data reload answered ${reload.status}`);
  const live = await readCorrections();
  const liveIds = new Set(live.map(idOf));
  const missing = dumpRows.filter((r) => !liveIds.has(idOf(r))).length;
  if (missing > 0) throw new Error(`${missing} Core correction(s) missing after the restore`);
  const liveById = new Map(live.map((r) => [idOf(r), r]));
  const regressions = staleRegressions(dumpRows, live).map((id) => ({ id, stale_reason: liveById.get(id)?.stale_reason ?? null }));
  for (const r of regressions) log(`WARNING stale regression on correction ${safeId(r.id)}: run restore-corrections, then reload, to reset`);
  log(`restored ${dumpRows.length} Core correction(s)`);
  return regressions;
}

// ---- gather + evaluate ----

interface Gathered {
  input: EvaluateInput;
  extra: Rec;
}

function loadTargets(): Targets {
  return parseTargets(JSON.parse(fs.readFileSync(path.join(REPO, 'scripts/release-gate/targets.json'), 'utf-8')));
}

function loadAllowlist(): AllowEntry[] {
  return parseAllowlist(JSON.parse(fs.readFileSync(path.join(REPO, 'scripts/release-gate/allowlist.json'), 'utf-8')));
}

function evidencePath(k: number): string {
  if (!Number.isSafeInteger(k) || k < 1) throw new Error('run number invalid');
  return confinedPath(EVIDENCE_DIR, `issue-311-run-${k}.json`);
}

/** Evidence of a run refused before its DELETE: kept apart from the run numbering, so a refusal never blocks later runs. */
function refusedPath(): string {
  return confinedPath(EVIDENCE_DIR, `issue-311-refused-${new Date().toISOString().replace(/[-:.]/g, '')}.json`);
}

/** The region baseline, written before the first DELETE (so a hard kill mid-run cannot lose it). */
const BASELINE_FILE = path.join(EVIDENCE_DIR, 'issue-311-baseline.json');

/**
 * The region baseline: the baseline file, else the first numbered run that recorded one. Fails closed: when numbered
 * run evidence exists but no baseline can be read, the run refuses (a baseline taken now would come from a gate
 * import, not the original book).
 */
function runOneBaseline(): number | null {
  if (fs.existsSync(BASELINE_FILE)) {
    let v: unknown;
    try { v = (JSON.parse(fs.readFileSync(BASELINE_FILE, 'utf-8')) as Rec).baseline; } catch { v = undefined; }
    if (typeof v === 'number' && Number.isSafeInteger(v) && v >= 0) return v;
    throw new Error('region baseline file invalid; refusing');
  }
  let anyRun = false;
  for (let k = 1; fs.existsSync(evidencePath(k)); k++) {
    anyRun = true;
    try {
      const ev = JSON.parse(fs.readFileSync(evidencePath(k), 'utf-8')) as Rec;
      if (typeof ev.region_baseline === 'number') return ev.region_baseline;
    } catch {
      // unreadable evidence: keep looking, then fail closed below
    }
  }
  if (anyRun) throw new Error('run evidence exists but holds no region baseline; refusing');
  return null;
}

/** Parse container output; a parse error never echoes the output (fixed text only). */
function parseOut<T>(out: Buffer, what: string): T {
  try { return JSON.parse(out.toString('utf-8')) as T; } catch { throw new Error(`${what}: container output invalid`); }
}

async function gather(docId: string, opts: { regionBaseline: number | null; pending?: PendingState; cliProbeAfter: boolean }): Promise<Gathered> {
  const status = await getJson(`/api/sourcebooks/${docId}/status`);
  const items = await getJson(`/api/sourcebooks/${docId}/items`);
  const recovery = await getJson(`/api/sourcebooks/${docId}/recovery`);
  const regions = await sql<RegionRow>('regions', 'SELECT page, class, outcome FROM document_picture_regions WHERE document_id = ?', [docId]);
  const counts = await pendingCounts(docId);
  const pending: PendingState = opts.pending ?? {
    askable: counts.askable, unapplied: counts.unapplied, neverAskable: counts.neverAskable, hashMismatch: counts.hashMismatch,
    capExhausted: counts.capExhausted, timedOut: false, cliUnavailable: recovery.llm_queue === 'cli_unavailable',
  };
  const metadata = isRec(status.extraction_metadata) ? (status.extraction_metadata as Record<string, Rec>) : null;
  const rows: Partial<Record<CatalogCategory, unknown[]>> = {};
  for (const c of CATALOG_CATEGORIES) rows[c] = Array.isArray(items[c]) ? (items[c] as unknown[]) : [];
  const input: EvaluateInput = {
    status: String(status.status),
    gameDataStatus: typeof status.game_data_status === 'string' ? status.game_data_status : null,
    errorMessage: typeof status.error_message === 'string' ? status.error_message : null,
    stageActive: status.stage !== undefined,
    metadata,
    rows,
    regions,
    recovery: { recovery: recovery.recovery, compose: recovery.compose, current: recovery.current, partial_reasons: recovery.partial_reasons },
    regionBaseline: opts.regionBaseline,
    pending,
    cliProbeAfter: opts.cliProbeAfter,
    targets: loadTargets(),
    allowlist: loadAllowlist(),
  };
  const perCat = (f: (c: CatalogCategory) => number): Record<string, number> => Object.fromEntries(CATALOG_CATEGORIES.map((c) => [c, f(c)]));
  const pdf = await sql<{ pdf_source_hash: string | null }>('pdf sha', 'SELECT pdf_source_hash FROM documents WHERE id = ?', [docId]);
  const extra: Rec = {
    counts: perCat((c) => num(metadata?.[c]?.count)),
    kept_counts: perCat((c) => droppedRows(c, rows[c]).kept),
    dropped_counts: perCat((c) => droppedRows(c, rows[c]).dropped),
    extraction_dropped_counts: perCat((c) => num(metadata?.[c]?.dropped_count)),
    low_confidence_counts: perCat((c) => num(metadata?.[c]?.low_confidence_count)),
    validation_warning_counts: perCat((c) => (Array.isArray(metadata?.[c]?.validation_warnings) ? (metadata![c].validation_warnings as unknown[]).length : 0)),
    recovery: input.recovery,
    region_total: regions.length,
    region_baseline: opts.regionBaseline,
    never_askable_pages: [...new Set(pending.neverAskable.map((r) => r.page))].sort((a, b) => a - b),
    hash_mismatch_pages: [...new Set(pending.hashMismatch.map((r) => r.page))].sort((a, b) => a - b),
    llm_queue: typeof recovery.llm_queue === 'string' ? recovery.llm_queue : null,
    day_asks: counts.dayAsks,
    self_test: recovery.self_test ?? null,
    document_id: docId,
    pdf_sha: pdf[0]?.pdf_source_hash ?? null,
    stage_timings: status.stage_timings ?? null,
  };
  return { input, extra };
}

function exitFor(v: Verdict['verdict']): number {
  return v === 'pass' ? 0 : v === 'fail' ? 1 : 2;
}

function printVerdict(v: Verdict): void {
  log(`verdict: ${v.verdict}${v.reason ? ` (${v.reason})` : ''}`);
  for (const f of v.failures) log(`FAIL ${f}`);
  for (const n of v.notes) log(`note ${n}`);
}

async function gitHead(): Promise<string> {
  return (await run('git', ['rev-parse', 'HEAD'], 'git head')).toString('utf-8').trim();
}

// ---- subcommands ----

/** Read-only: evaluates the live Core Rulebook, runs its own CLI probe, writes host evidence only. */
async function cmdCheck(): Promise<number> {
  const startedAt = new Date().toISOString();
  const docId = await coreId();
  const warnings: string[] = [];
  let image: Rec = { image_current: null };
  try {
    const ic = await imageCurrency();
    image = { image_current: ic.current, dist_hash: ic.distHash, container_only_js: ic.containerOnly };
    if (!ic.current) warnings.push('image not built from HEAD; run task docker:build from HEAD');
  } catch (e) {
    warnings.push(`image currency not checked: ${(e as Error).message}`);
  }
  const cliProbeAfter = await cliProbe();
  const g = await gather(docId, { regionBaseline: runOneBaseline(), cliProbeAfter });
  const v = evaluateRun(g.input);
  const info = await containerInfo();
  fs.mkdirSync(EVIDENCE_DIR, { recursive: true });
  const file = confinedPath(EVIDENCE_DIR, `issue-311-check-${utcTs()}.json`);
  fs.writeFileSync(file, JSON.stringify({
    kind: 'check', ...v, warnings, ...g.extra, ...image, cli_probe_after: cliProbeAfter, corrections_restored: null,
    stale_regressions: [], backup_ts: readManifest()?.ts ?? null, git_head: await gitHead(), image_id: info.imageId,
    started_at: startedAt, finished_at: new Date().toISOString(),
  }, null, 2), { flag: 'wx', mode: 0o600 });
  for (const w of warnings) log(`WARNING ${w}`);
  printVerdict(v);
  log(`evidence: ${path.relative(REPO, file)}`);
  return exitFor(v.verdict);
}

async function cmdDump(allowShrink: boolean): Promise<number> {
  return withLocks(async () => {
    const { manifest } = await backupSet(allowShrink);
    log(`manifest written for backup ${manifest.ts}`);
    return 0;
  });
}

async function cmdRestore(): Promise<number> {
  return withLocks(async () => {
    const manifest = readManifest();
    if (!manifest) throw new Error('no gate backup manifest; nothing to restore');
    const dumpRows = validateCorrectionsDump(readHostDump(manifest), manifest, await readColumns());
    if (!(await importSettled())) throw new Error('a Core import is active; restore refused');
    const diff = correctionsDiffer(await readCorrections(), dumpRows);
    if (diff.changed.length > 0) {
      throw new Error(`Core correction ${safeId(diff.changed[0])} edited since the gate backup; run dump-corrections to keep the edit`);
    }
    const token = await adminToken();
    await restoreFromDump(token, manifest, dumpRows);
    return 0;
  });
}

/** One wiped-state Core import (plan Phase 2 `run` order). */
async function cmdRun(): Promise<number> {
  return withLocks(async () => {
    const startedAt = new Date().toISOString();
    const timings: Rec = {};
    const warnings: string[] = [];
    let k = 1;
    while (fs.existsSync(evidencePath(k))) k++;
    const state = {
      deleteSent: false, verdict: null as Verdict | null, extra: {} as Rec, correctionsRestored: null as boolean | null,
      staleRegressions: [] as { id: string; stale_reason: unknown }[], backupTs: null as string | null,
      distHash: null as string | null, imageId: null as string | null, gitHead: null as string | null,
      cliProbeAfter: null as boolean | null, regionBaseline: null as number | null, error: null as string | null,
      newId: null as string | null, otherBefore: [] as string[], otherBookStale: [] as string[],
    };
    let token: string | null = null;
    let manifest: Manifest | null = null;
    let dumpRows: Rec[] = [];
    try {
      // 1. Preflight (any failure aborts before DELETE)
      const rows = await coreRows();
      if (rows.length !== 1) throw new Error(`expected exactly one Core Rulebook row, found ${rows.length}`);
      const row = rows[0];
      const en = (row as { enabled?: unknown }).enabled;
      if (en === false || en === 0) throw new Error('the Core Rulebook is disabled; enable it before a gate run');
      if (row.source_name !== CORE_SLUG) throw new Error('Core row source_name mismatch');
      if (rows.some((r) => isImportActive(r))) throw new Error('a Core import is active');
      checkAbort();
      const pdf = fs.readFileSync(confinedPath(path.join(REPO, 'pdfs'), CORE_PDF_NAME));
      const pdfSha = sha256(pdf);
      const dbRow = await sql<{ pdf_source_hash: string | null }>('pdf sha', 'SELECT pdf_source_hash FROM documents WHERE id = ?', [row.id]);
      if (dbRow[0]?.pdf_source_hash !== pdfSha) throw new Error('host Core PDF does not match the imported PDF hash');
      if (!(await containerExists([`/app/pdfs/${pdfSha}.pdf`]))[0]) throw new Error('kept Core PDF missing in the container');
      const health = await api('GET', '/health');
      if (health.status !== 200 || !isRec(health.json) || health.json.status !== 'ok') throw new Error('app health check failed');
      const rag = await getJson('/api/rag/health');
      if (rag.healthy !== true) throw new Error('ChromaDB is not healthy');
      if (!(await servicesHealthy())) throw new Error('a backing service (chromadb, docling, tei) is not healthy');
      if (!(await cliProbe())) throw new Error('Claude CLI in the container did not answer; log in to the CLI and retry');
      const rec0 = await getJson(`/api/sourcebooks/${row.id}/recovery`);
      if (rec0.llm_queue === 'cli_unavailable') throw new Error('LLM queue reports the CLI unavailable');
      if ((await freeKb()) < MIN_FREE_KB) throw new Error('less than 5 GB free on /app/data');
      const info = await containerInfo();
      state.imageId = info.imageId;
      if (!(Date.now() - Date.parse(info.startedAt) >= MIN_UPTIME_MS)) throw new Error('container started less than 10 minutes ago');
      if (rec0.current !== true) throw new Error('Core recovery is not current');
      checkAbort();
      const ic = await imageCurrency();
      if (!ic.current) throw new Error('image not built from HEAD; run task docker:build from HEAD');
      state.distHash = ic.distHash;
      state.gitHead = await gitHead();
      if (ic.containerOnly.length > 0) warnings.push(`${ic.containerOnly.length} container-only dist file(s), not hashed`);
      const priorBaseline = runOneBaseline();
      if (priorBaseline === null) {
        state.regionBaseline = (await sql<{ n: number }>('region total', 'SELECT COUNT(*) AS n FROM document_picture_regions WHERE document_id = ?', [row.id]))[0].n;
        fs.mkdirSync(EVIDENCE_DIR, { recursive: true });
        fs.writeFileSync(BASELINE_FILE, JSON.stringify({ baseline: state.regionBaseline, document_id: row.id }), { flag: 'wx', mode: 0o600 });
      } else {
        state.regionBaseline = priorBaseline;
        const p = await pendingCounts(row.id);
        if (p.askable + p.unapplied > 0) throw new Error('previous run not settled (LLM regions pending)');
        if (!(await mapsStable(row.id))) throw new Error('previous run not settled (maps still changing)');
      }
      checkAbort();

      // 2. Backup set (run 1, no manifest) or backup verify
      manifest = readManifest();
      if (!manifest) {
        if (priorBaseline !== null) throw new Error('no gate backup manifest although an earlier run sent its DELETE');
        ({ manifest, rows: dumpRows } = await backupSet(false));
      } else {
        dumpRows = await verifyBackup(manifest);
      }
      state.backupTs = manifest.ts;

      // 3. Corrections guard
      const msg = guardMessage(correctionsDiffer(await readCorrections(), dumpRows));
      if (msg) throw new Error(msg);
      token = await adminToken();
      checkAbort();

      // 3b. Full-library wipe: every non-Core book first (owner decision 2026-11-29)
      const listed = otherBookIds((await getJson('/api/sourcebooks')).sourcebooks, CORE_SLUG);
      const others = await sql<{ n: number }>('other book count', "SELECT COUNT(*) AS n FROM documents WHERE scope = 'global' AND source_name <> ?", [CORE_SLUG]);
      if (others[0]?.n !== listed.length) throw new Error('other book count differs between the list route and the database');
      const otherCorr = await sql<{ n: number }>('other corrections count', 'SELECT COUNT(*) AS n FROM gamedata_corrections WHERE sourcebook_slug <> ?', [CORE_SLUG]);
      if ((otherCorr[0]?.n ?? 0) > 0) throw new Error('other books have corrections; a full wipe would delete them (not backed up for restore)');
      checkAbort();
      if (listed.length > 0) state.deleteSent = true;
      for (const id of listed) {
        const r = await fetch(`${BASE_URL}/api/sourcebooks/${id}`, { method: 'DELETE', headers: { Authorization: `Bearer ${token}` } }).catch(() => null);
        if (!r || r.status !== 204) throw new Error(`other book DELETE answered ${r ? r.status : 'no response'}`);
      }
      timings.other_books_deleted = listed.length;
      checkAbort();
      // 4. Final re-read, synchronous compare, deleteSent and DELETE in one tick
      state.otherBefore = await otherActiveCorrectionIds();
      const liveFinal = await readCorrections();
      const finalMsg = guardMessage(correctionsDiffer(liveFinal, dumpRows));
      if (finalMsg) throw new Error(finalMsg);
      checkAbort();
      state.deleteSent = true;
      const del = fetch(`${BASE_URL}/api/sourcebooks/${row.id}`, { method: 'DELETE', headers: { Authorization: `Bearer ${token}` } });
      const delRes = await del.catch(() => null);
      if (!delRes || delRes.status !== 204) throw new Error(`DELETE answered ${delRes ? delRes.status : 'no response'}`);
      timings.deleted_at = new Date().toISOString();

      // 5. Import the verified Buffer
      const form = new FormData();
      form.append('source_name', CORE_SLUG);
      form.append('file', new Blob([pdf], { type: 'application/pdf' }), CORE_PDF_NAME);
      const imp = await api('POST', '/api/sourcebooks/import', { token, body: form });
      if (imp.status === 200 && isRec(imp.json) && imp.json.cached === true) throw new Error('import answered cached; aborted');
      if (imp.status !== 202 || !isRec(imp.json) || typeof imp.json.id !== 'string' || !UUID_RE.test(imp.json.id)) {
        throw new Error(`import answered ${imp.status}`);
      }
      const newId = imp.json.id;
      state.newId = newId;
      timings.import_accepted_at = new Date().toISOString();

      // 6. Poll status until finished with no stage
      const statusEnd = Date.now() + STATUS_BOUND_MS;
      for (;;) {
        checkAbort();
        const st = await polled(() => getJson(`/api/sourcebooks/${newId}/status`));
        const gds = typeof st.game_data_status === 'string' ? st.game_data_status : null;
        if ((isGameDataFinished(gds) || gds === 'error' || st.status === 'error') && st.stage === undefined) break;
        if (Date.now() > statusEnd) throw new Error('import did not finish within 4 hours');
        await sleep(STATUS_POLL_MS);
      }
      timings.import_finished_at = new Date().toISOString();

      // 7. Recovery ran (a miss fails the run without the pending wait)
      const rec1 = await polled(() => getJson(`/api/sourcebooks/${newId}/recovery`));
      const regionTotal = (await sql<{ n: number }>('region total', 'SELECT COUNT(*) AS n FROM document_picture_regions WHERE document_id = ?', [newId]))[0].n;
      const recoveryRan = rec1.recovery === 'ok' && rec1.compose === 'ok' && rec1.current === true
        && Array.isArray(rec1.partial_reasons) && rec1.partial_reasons.length === 0 && regionTotal >= (state.regionBaseline ?? 0);

      // 8. Pending poll (askable + unapplied zero on 2 consecutive polls)
      let pending: PendingState | undefined;
      if (recoveryRan) {
        const pendEnd = Date.now() + PENDING_BOUND_MS;
        let zeroPolls = 0;
        for (;;) {
          checkAbort();
          const rec = await polled(() => getJson(`/api/sourcebooks/${newId}/recovery`));
          const p = await polled(() => pendingCounts(newId));
          pending = {
            askable: p.askable, unapplied: p.unapplied, neverAskable: p.neverAskable, hashMismatch: p.hashMismatch,
            capExhausted: p.capExhausted, timedOut: false, cliUnavailable: false,
          };
          if (rec.llm_queue === 'cli_unavailable') { pending.cliUnavailable = true; break; }
          const n = p.askable + p.unapplied;
          zeroPolls = n === 0 ? zeroPolls + 1 : 0;
          if (zeroPolls >= 2) break;
          if (n > 0 && p.capExhausted) break;
          if (Date.now() > pendEnd) { pending.timedOut = true; break; }
          await sleep(PENDING_POLL_MS);
        }
        timings.pending_settled_at = new Date().toISOString();
        if (!pending.cliUnavailable && !(await mapsStable(newId))) warnings.push('maps still changing after the pending wait');
      }

      // 9. Post-run probe, then evaluate
      const probeAfter = await cliProbe();
      state.cliProbeAfter = probeAfter;
      const g = await polled(() => gather(newId, { regionBaseline: state.regionBaseline, pending, cliProbeAfter: probeAfter }));
      state.verdict = evaluateRun(g.input);
      state.extra = g.extra;
    } catch (e) {
      state.error = (e as Error).message;
    } finally {
      if (state.deleteSent) {
        // Settle wait, then restore only when settled (M1a)
        const end = Date.now() + SETTLE_BOUND_MS;
        let settled = false;
        for (;;) {
          try { settled = await importSettled(); } catch { settled = false; }
          if (settled || aborted || Date.now() > end) break;
          await sleep(SETTLE_POLL_MS, false);
        }
        if (settled && manifest) {
          try {
            token ??= await adminToken();
            state.staleRegressions = await restoreFromDump(token, manifest, dumpRows);
            state.correctionsRestored = true;
          } catch (e) {
            state.correctionsRestored = false;
            warnings.push(`corrections restore failed: ${(e as Error).message}`);
          }
        } else {
          state.correctionsRestored = false;
          log(NOT_RESTORED_TEXT);
          warnings.push(NOT_RESTORED_TEXT);
        }
        try {
          state.otherBookStale = await otherBookStaleRegressions(state.otherBefore);
        } catch {
          warnings.push('other books\' corrections could not be re-read');
        }
        for (const id of state.otherBookStale) {
          warnings.push(`another book's correction ${safeId(id)} became stale during the run (Core-absent reload); review it in Admin`);
        }
      }
      fs.mkdirSync(EVIDENCE_DIR, { recursive: true });
      const v = state.verdict;
      const outPath = state.deleteSent ? evidencePath(k) : refusedPath();
      fs.writeFileSync(outPath, JSON.stringify({
        kind: state.deleteSent ? 'run' : 'refused', run: state.deleteSent ? k : null,
        verdict: v ? v.verdict : 'error', reason: v?.reason ?? state.error, failures: v?.failures ?? [], notes: v?.notes ?? [],
        warnings, ...state.extra, region_baseline: state.regionBaseline, cli_probe_after: state.cliProbeAfter,
        corrections_restored: state.correctionsRestored, other_book_stale_regressions: state.otherBookStale,
        stale_regressions: state.staleRegressions, backup_ts: state.backupTs, git_head: state.gitHead, dist_hash: state.distHash,
        image_id: state.imageId, document_id: state.newId ?? state.extra.document_id ?? null, delete_sent: state.deleteSent,
        started_at: startedAt, finished_at: new Date().toISOString(), run_timings: timings,
      }, null, 2), { flag: 'wx', mode: 0o600 });
      for (const w of warnings) log(`WARNING ${w}`);
      log(`evidence: ${path.relative(REPO, outPath)}`);
    }
    if (!state.verdict) throw new Error(state.error ?? 'run did not finish');
    printVerdict(state.verdict);
    return exitFor(state.verdict.verdict);
  });
}

async function main(argv: string[]): Promise<number> {
  const [cmd, ...rest] = argv;
  if (cmd === 'check' && rest.length === 0) return cmdCheck();
  if (cmd === 'run' && rest.length === 0) return cmdRun();
  if (cmd === 'restore-corrections' && rest.length === 0) return cmdRestore();
  if (cmd === 'dump-corrections' && (rest.length === 0 || (rest.length === 1 && rest[0] === '--allow-shrink'))) {
    return cmdDump(rest[0] === '--allow-shrink');
  }
  console.error('usage: release-gate.ts check | run | restore-corrections | dump-corrections [--allow-shrink]');
  return 3;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const onSignal = (): void => { aborted = true; };
  process.on('SIGINT', onSignal);
  process.on('SIGTERM', onSignal);
  process.on('SIGHUP', onSignal); // a closed terminal must unwind through the restore like Ctrl-C
  main(process.argv.slice(2)).then(
    (code) => { process.exitCode = code; },
    (err: unknown) => {
      console.error(`release-gate: ${err instanceof Error ? err.message : 'failed'}`);
      process.exitCode = 3;
    },
  );
}
