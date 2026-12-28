// #332 (plan .omc/02_plans/resolved/issue-332.md Phase 4; milestone S1-S3, L1, L3-L5, REQUIRED items 1 and 3): the
// background queue that asks the Claude CLI for each eligible region (at most twice more after a guard rejection, #673),
// caches the guarded answer, and applies cached
// accepted answers live (`applyAcceptedAnswers`). One FIFO with per-doc coalescing (like `scheduleMapPass`); nothing
// runs until startup Phase L opens the gate. Every timer is `.unref()`'d and tracked; `_resetRegionAssistForTests`
// clears them and aborts the controller passed to the detached classification. Logs are fixed lines only.
// #416 (plan .omc/02_plans/resolved/issue-416.md): a `cli_unavailable` pause arms a probe (one fixed CLI call paid by
// `takeDayAsk`); a `{"ok":true}` answer resumes the queue and re-opens `failed/cli_error` rows once per process.
import type Database from 'better-sqlite3';
import { CLI_MODEL, type LLMClient } from '../../llm/LLMClient.js';
import { gmIdle, gmQuietRemaining } from '../../llm/gmActivity.js';
import { swapPaths } from '../../sourcebooks/editionSwap.js';
import { readSidecar } from '../../sourcebooks/sidecar.js';
import { runForceRebuilds, strandedRowIdle, type StartupDeps } from '../../sourcebooks/startupRecovery.js';
import {
  LLM_ASSIST_ANSWER_MAX_CHARS,
  LLM_ASSIST_BACKOFF_MS,
  LLM_ASSIST_BUSY_RETRIES,
  LLM_ASSIST_GM_QUIET_MS,
  LLM_ASSIST_GUARD_REASKS,
  LLM_ASSIST_MAX_ATTEMPTS,
  LLM_ASSIST_MIN_LINES,
  LLM_ASSIST_NOT_JSON_PAUSE,
  LLM_ASSIST_POLL_MS,
  LLM_ASSIST_PROBE_MAX_MS,
  LLM_ASSIST_PROBE_MS,
  LLM_ASSIST_PROMPT_MAX_BYTES,
  LLM_ASSIST_RETRY_MS,
} from '../caps.js';
import { safeCell, tableLines } from '../format.js';
import { assistCaps, takeAsk, takeDayAsk, utcDay } from './budget.js';
import { backfillContentHashes, sweepOrphanAnswers } from './cache.js';
import { sweepOrphanOcr } from '../ocr/ocrStore.js';
import { applicableAnswerWhere, ASKABLE_WHERE, askableParams, parseRegion } from './eligibility.js';
import { guardAnswer } from './guard.js';
import { patchRepairSet, replayPatchJournal } from './journal.js';
import { askLineCount, buildRegionPrompt, PROBE_PROMPT, PROMPT_VERSION, promptLines } from './prompt.js';
import { reopenCaptionAnswers } from './overlay.js';
import { applyAcceptedAnswers, docLive, type ApplyResult, type ReplaceDeps } from './replace.js';

export { reopenCaptionAnswers } from './overlay.js';

export type RegionAssistStatus = 'idle' | 'running' | 'paused' | 'budget' | 'cli_unavailable';

export interface RegionAssistConfig {
  db: { getDatabase(): Database.Database };
  llm: Pick<LLMClient, 'complete' | 'parseJSON'>;
  replaceDeps: ReplaceDeps;
  startupDeps: StartupDeps;
  now?: () => number;
  /** Fixed log lines only; default `console.warn`. */
  log?: (line: string) => void;
}

interface Entry {
  docId: string;
  fromPoll: boolean;
  promise: Promise<ApplyResult | null>;
  resolve: (r: ApplyResult | null | Promise<ApplyResult | null>) => void;
}

interface Held {
  docId: string;
  name: string;
  contentHash: string;
}

/** Docs whose no-progress counter reaches this many consecutive poll cycles are dropped from the poll. */
const POLL_NO_PROGRESS_MAX = 3;
/** Consecutive regions ending `failed/cli_error` that make the queue `cli_unavailable` (a probe then checks the CLI, #416). */
const CLI_ERROR_PAUSE = 2;

let cfg: RegionAssistConfig | null = null;
let gen = 0;
let gateOpen = false;
let queue: Entry[] = [];
let pending = new Map<string, Entry>();
let draining: Promise<void> | null = null;
let lastStatus: RegionAssistStatus = 'idle';
let cliUnavailable = false;
let consecutiveCliErrors = 0;
/**
 * Non-JSON answers waiting for proof the CLI works (a later JSON answer or a good probe), then cached `failed/not_json`.
 * In memory on purpose (#416, #436 A4): prose during an outage may be CLI text, so it is never persisted at hold time.
 * A held (docId, hash) is not re-asked in this process and never pushed twice. Consequence: 1-2 persistently-prose
 * regions never reach the `LLM_ASSIST_NOT_JSON_PAUSE` pause; they stay held until another region's JSON answer, and
 * are re-asked once per boot (paid by `takeAsk`) until the per-doc cap.
 */
let held: Held[] = [];
let controller = new AbortController();
let timers = new Set<NodeJS.Timeout>();
let classifying = new Set<Promise<void>>();
/** Per region (`docId\0regionId`): CLI throws so far. */
let attempts = new Map<string, number>();
/**
 * #673: per content hash, answers the guard rejected so far; `rejected` is cached once it passes `LLM_ASSIST_GUARD_REASKS`.
 * In memory: a restart forgets it. A CLI error or prose neither adds to it nor resets it (#436: recovery keeps attempts).
 */
let guardRejections = new Map<string, number>();
/** Per doc: no asks before this time (a backoff timer re-schedules it). */
let backoffUntil = new Map<string, number>();
let backoffTimers = new Map<string, NodeJS.Timeout>();
/** Docs at their per-doc cap: no asks for this process. */
let capSkipped = new Set<string>();
let pausedDocs = new Set<string>();
let pauseReason: 'extracting' | 'gm' | null = null;
let pauseTimer: NodeJS.Timeout | null = null;
let dayDocs = new Set<string>();
let dayTimer: NodeJS.Timeout | null = null;
let pollTimer: NodeJS.Timeout | null = null;
let noProgress = new Map<string, number>();
let dropped = new Set<string>();
/** #416: the armed `cli_unavailable` probe; exists only while the queue is paused `cli_unavailable`. */
let probeTimer: NodeJS.Timeout | null = null;
/** #416: the next probe cooldown; doubled per probe that reaches the CLI, reset only by a region JSON answer. */
let probeDelay = LLM_ASSIST_PROBE_MS;
let probing = false;
/** #416: content hashes whose `failed/cli_error` row was re-opened in this process (each at most once). */
let reopened = new Set<string>();

const now = (): number => (cfg?.now ?? Date.now)();
const log = (line: string): void => (cfg?.log ?? ((l: string) => console.warn(l)))(line);

function arm(ms: number, fn: () => void): NodeJS.Timeout {
  const t: NodeJS.Timeout = setTimeout(() => {
    timers.delete(t);
    fn();
  }, ms);
  t.unref?.();
  timers.add(t);
  return t;
}

function disarm(t: NodeJS.Timeout | null | undefined): void {
  if (!t) return;
  clearTimeout(t);
  timers.delete(t);
}

/** A tracked, unref'd sleep; false when the controller is aborted first. */
function wait(ms: number, signal: AbortSignal): Promise<boolean> {
  return new Promise((resolve) => {
    if (signal.aborted) return resolve(false);
    const onAbort = (): void => {
      disarm(t);
      resolve(false);
    };
    const t = arm(ms, () => {
      signal.removeEventListener('abort', onAbort);
      resolve(true);
    });
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

/** Wires the queue (server start, outside tests). Scheduling stays closed until `runPhaseL()` opens the gate. */
export function configureRegionAssist(config: RegionAssistConfig): void {
  cfg = config;
}

/** The queue's state for the Audit page (fixed words). */
export function regionAssistStatus(): RegionAssistStatus {
  if (cliUnavailable) return 'cli_unavailable';
  return draining ? 'running' : lastStatus;
}

/**
 * Queues `docId` (a trigger: import, rebuild, swap, enable, Phase L). No-op unless configured. A doc already waiting
 * shares its run. A trigger resets the doc's poll no-progress counter. Resolves when the doc's run (asks, then the
 * apply with its busy retries) has finished, or immediately when unconfigured; never rejects.
 */
export function scheduleRegionAssist(docId: string): Promise<void> {
  if (!cfg) return Promise.resolve();
  try {
    // R5: a queue paused for a claimed extraction resumes as soon as no claimed extraction is left.
    if (pauseReason === 'extracting' && gateOpen && !liveExtraction()) releasePaused();
    return enqueue(docId, 'trigger').then(() => undefined, () => undefined);
  } catch {
    log('[llm-assist] schedule failed');
    return Promise.resolve();
  }
}

function enqueue(docId: string, kind: 'trigger' | 'internal' | 'poll'): Promise<ApplyResult | null> {
  if (kind === 'trigger') {
    noProgress.delete(docId);
    dropped.delete(docId);
  }
  const waiting = pending.get(docId);
  if (waiting) {
    if (kind !== 'poll') waiting.fromPoll = false;
    return waiting.promise;
  }
  let resolve!: Entry['resolve'];
  const promise = new Promise<ApplyResult | null>((r) => {
    resolve = r;
  });
  const entry: Entry = { docId, fromPoll: kind === 'poll', promise, resolve };
  pending.set(docId, entry);
  queue.push(entry);
  kick();
  return promise;
}

function kick(): void {
  if (!cfg || !gateOpen || draining || queue.length === 0) return;
  const myGen = gen;
  draining = drain(myGen).finally(() => {
    if (myGen !== gen) return;
    draining = null;
    if (queue.length > 0) kick();
  });
}

async function drain(myGen: number): Promise<void> {
  const flags = { paused: false, budget: false };
  while (queue.length > 0 && myGen === gen) {
    const e = queue.shift() as Entry;
    // Cleared when the run starts, so a trigger arriving mid-run queues one more run.
    if (pending.get(e.docId) === e) pending.delete(e.docId);
    let result: Promise<ApplyResult | null>;
    try {
      result = (await processDoc(e.docId, flags, myGen)).final;
    } catch {
      log('[llm-assist] queue step failed');
      result = Promise.resolve(null);
    }
    // The busy retries run detached: the drain moves on, the entry settles when they end.
    e.resolve(result.catch(() => null));
  }
  if (myGen !== gen) return;
  lastStatus = pausedDocs.size > 0 || flags.paused ? 'paused' : dayDocs.size > 0 || flags.budget ? 'budget' : 'idle';
  ensurePoll();
}

// ---------------------------------------------------------------------------------------------------------------
// Eligibility queries
// ---------------------------------------------------------------------------------------------------------------

function isFallback(name: string): boolean {
  try {
    return readSidecar(swapPaths(cfg!.replaceDeps.dirs, name).sidecar.final)?.compose === 'fallback';
  } catch {
    return false;
  }
}

/**
 * `eligibleDoc` (F5): global, `ready` (`enabled` any), sidecar `compose !== 'fallback'`, and a region matching
 * `regionWhere` (alias `r`, a code-built predicate). Ordered by upload time.
 */
function eligibleDocs(database: Database.Database, regionWhere: string, params: unknown[] = []): string[] {
  const rows = database.prepare(
    `SELECT d.id, d.source_name AS name FROM documents d
      WHERE d.scope = 'global' AND d.status = 'ready' AND d.source_name IS NOT NULL
        AND EXISTS (SELECT 1 FROM document_picture_regions r WHERE r.document_id = d.id AND ${regionWhere})
      ORDER BY d.uploaded_at, d.id`,
  ).all(...params) as Array<{ id: string; name: string }>;
  return rows.filter((d) => !isFallback(d.name)).map((d) => d.id);
}

/** Docs with a region whose cached accepted answer is not applied yet (F1: the one predicate). */
function applicableDocs(database: Database.Database): string[] {
  return eligibleDocs(database, applicableAnswerWhere('r', { unapplied: true }));
}

/** A claimed `extracting` row anywhere (S3: a stranded one, no claim, never pauses). */
export function liveExtraction(db: RegionAssistConfig['db'] = cfg!.db): boolean {
  const database = db.getDatabase();
  const rows = database.prepare(
    "SELECT id, source_name AS name FROM documents WHERE scope = 'global' AND game_data_status = 'extracting'",
  ).all() as Array<{ id: string; name: string }>;
  return rows.some((r) => !strandedRowIdle(db, r.id, r.name ?? '', 'extracting'));
}

// ---------------------------------------------------------------------------------------------------------------
// Pauses, budget, backoff
// ---------------------------------------------------------------------------------------------------------------

function releasePaused(): void {
  disarm(pauseTimer);
  pauseTimer = null;
  pauseReason = null;
  const docs = [...pausedDocs];
  pausedDocs.clear();
  for (const id of docs) void enqueue(id, 'internal');
}

/**
 * #436 item 5: the queue pauses only for GM chat (`gmActivityBegin` in the chat message route, then
 * `LLM_ASSIST_GM_QUIET_MS` quiet) and a claimed game-data extraction. Netrunning, missions, NPC, entity extraction and
 * admin audit CLI calls intentionally do not pause it (owner-initiated, short; the assist client has its own rate limit).
 */
function pause(reason: 'extracting' | 'gm', docId: string): void {
  pausedDocs.add(docId);
  const remaining = reason === 'gm' ? gmQuietRemaining(now(), LLM_ASSIST_GM_QUIET_MS) : null;
  // GM in flight: re-check after a full quiet period; ended: at the quiet end. Extraction: the 10-min re-poll.
  const ms = reason === 'gm' ? (remaining === null ? LLM_ASSIST_GM_QUIET_MS : Math.max(1, remaining)) : LLM_ASSIST_POLL_MS;
  disarm(pauseTimer);
  pauseReason = reason;
  pauseTimer = arm(ms, releasePaused);
}

/** Milliseconds from `t` to the next UTC midnight (at least 1). */
function msToNextUtcDay(t: number): number {
  const d = new Date(t);
  return Math.max(1, Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() + 1) - t);
}

function deferToNextUtcDay(docId: string): void {
  dayDocs.add(docId);
  if (dayTimer) return;
  dayTimer = arm(msToNextUtcDay(now()), () => {
    dayTimer = null;
    const docs = [...dayDocs];
    dayDocs.clear();
    for (const id of docs) void enqueue(id, 'internal');
  });
}

function backoff(docId: string, ms: number): void {
  backoffUntil.set(docId, now() + ms);
  disarm(backoffTimers.get(docId));
  backoffTimers.set(docId, arm(ms, () => {
    backoffTimers.delete(docId);
    backoffUntil.delete(docId);
    void enqueue(docId, 'internal');
  }));
}

// ---------------------------------------------------------------------------------------------------------------
// One document
// ---------------------------------------------------------------------------------------------------------------

function insertAnswer(
  database: Database.Database, contentHash: string, status: 'accepted' | 'rejected' | 'failed', markdown: string | null, reason: string | null,
): void {
  database.prepare(
    `INSERT OR IGNORE INTO region_llm_answers (content_hash, prompt_version, model, status, markdown, reason, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
  ).run(contentHash, PROMPT_VERSION, CLI_MODEL, status, markdown, reason, new Date(now()).toISOString());
}

/**
 * The asks for one doc. 'apply' -> go on to the apply step; 'drop' -> the doc is gone, being deleted or swapped
 * (S2): the rest of it is dropped, nothing more is written.
 */
async function askRegions(doc: { id: string; name: string }, flags: { paused: boolean; budget: boolean }, myGen: number): Promise<'apply' | 'drop'> {
  const database = cfg!.db.getDatabase();
  if (cliUnavailable) return 'apply';
  if ((backoffUntil.get(doc.id) ?? 0) > now()) return 'apply';
  const rows = database.prepare(
    `SELECT r.id, r.content_hash AS contentHash FROM document_picture_regions r
      WHERE r.document_id = ? AND ${ASKABLE_WHERE} ORDER BY r.page, r.ordinal`,
  ).all(doc.id, ...askableParams(PROMPT_VERSION, CLI_MODEL)) as Array<{ id: string; contentHash: string }>;
  if (rows.length === 0) return 'apply';
  if (capSkipped.has(doc.id)) {
    flags.budget = true;
    return 'apply';
  }
  const answered = database.prepare(
    `SELECT 1 FROM region_llm_answers WHERE content_hash = ? AND ((prompt_version = ? AND model = ?) OR status = 'accepted')`,
  );
  // B4: the only lines_json read of an ask, one row at a time.
  const readRegion = database.prepare('SELECT lines_json, bbox_json FROM document_picture_regions WHERE document_id = ? AND id = ?');
  // #673: a region the guard rejected goes to the end, so every region gets its first ask before any gets another one.
  const rejections = (hash: string): number => guardRejections.get(hash) ?? 0;
  const work = [...rows].sort((a, b) => rejections(a.contentHash) - rejections(b.contentHash));
  // Indexed: `work` grows by the re-asks. Each goes through the whole body again (pauses, `docLive`, caps).
  for (let i = 0; i < work.length; i++) {
    const r = work[i];
    if (myGen !== gen) return 'drop';
    if (cliUnavailable) return 'apply';
    if (answered.get(r.contentHash, PROMPT_VERSION, CLI_MODEL)) continue;
    // #436 item 3: a held answer of this doc's region is not re-asked (another doc with the same text still is).
    if (isHeld(doc.id, r.contentHash)) continue;
    // Pauses first, so a paused queue reads no region lines.
    if (liveExtraction()) {
      pause('extracting', doc.id);
      flags.paused = true;
      return 'apply';
    }
    if (!gmIdle(now(), LLM_ASSIST_GM_QUIET_MS)) {
      pause('gm', doc.id);
      flags.paused = true;
      return 'apply';
    }
    const region = parseRegion(readRegion.get(doc.id, r.id) as { lines_json: string | null; bbox_json: string } | undefined);
    if (!region) continue;
    const lines = promptLines(region.lines, region.bbox);
    if (askLineCount(lines) < LLM_ASSIST_MIN_LINES) continue;
    const prompt = buildRegionPrompt(lines);
    if (!docLive(database, doc.id, doc.name)) return 'drop';
    if (Buffer.byteLength(prompt.system) + Buffer.byteLength(prompt.user) > LLM_ASSIST_PROMPT_MAX_BYTES) {
      insertAnswer(database, r.contentHash, 'rejected', null, 'too_large');
      continue;
    }
    if (!takeAsk(database, doc.id, now())) {
      const { perDay } = assistCaps();
      const dayRow = database.prepare('SELECT asks FROM llm_assist_day_asks WHERE day = ?').get(utcDay(now())) as { asks: number } | undefined;
      if (perDay === 0 || (dayRow?.asks ?? 0) >= perDay) deferToNextUtcDay(doc.id);
      else capSkipped.add(doc.id);
      flags.budget = true;
      log('[llm-assist] budget reached');
      return 'apply';
    }

    const key = `${doc.id}\0${r.id}`;
    let text: string;
    try {
      text = (await cfg!.llm.complete(prompt.system, prompt.user)).text;
    } catch {
      if (myGen !== gen) return 'drop';
      const n = (attempts.get(key) ?? 0) + 1;
      if (n < LLM_ASSIST_MAX_ATTEMPTS) {
        attempts.set(key, n);
        log('[llm-assist] cli error, backing off');
        backoff(doc.id, LLM_ASSIST_BACKOFF_MS[n - 1]);
        return 'apply';
      }
      attempts.delete(key);
      if (!docLive(database, doc.id, doc.name)) return 'drop';
      insertAnswer(database, r.contentHash, 'failed', null, 'cli_error');
      consecutiveCliErrors++;
      if (consecutiveCliErrors >= CLI_ERROR_PAUSE) {
        markCliUnavailable('cli_error');
        return 'apply';
      }
      continue;
    }
    if (myGen !== gen) return 'drop';
    attempts.delete(key);
    consecutiveCliErrors = 0;
    let parsed: unknown;
    try {
      parsed = cfg!.llm.parseJSON(text);
    } catch {
      if (!isHeld(doc.id, r.contentHash)) held.push({ docId: doc.id, name: doc.name, contentHash: r.contentHash });
      if (held.length >= LLM_ASSIST_NOT_JSON_PAUSE) {
        markCliUnavailable('not_json');
        return 'apply';
      }
      continue;
    }
    // A JSON answer: the CLI works (#416: the probe cooldown starts again from the base), and the held non-JSON
    // answers before it are cached `failed/not_json`.
    probeDelay = LLM_ASSIST_PROBE_MS;
    // #436 (advisory 2): the cache is keyed by content hash and written INSERT OR IGNORE, so a held prose entry of the
    // same hash (another doc) is dropped first; otherwise its `failed/not_json` row would shadow this JSON answer.
    held = held.filter((h) => h.contentHash !== r.contentHash);
    flushHeld(database);
    if (!docLive(database, doc.id, doc.name)) return 'drop';
    const g = guardAnswer(parsed, lines);
    if (!g.ok) {
      const n = rejections(r.contentHash) + 1;
      if (n <= LLM_ASSIST_GUARD_REASKS) {
        guardRejections.set(r.contentHash, n);
        work.push(r);
        continue;
      }
    }
    // #397: the captions (whole original lines, `safeCell`) go above the table.
    const markdown = g.ok ? [...g.captions.map(safeCell), ...tableLines(g.header, g.rows)].join('\n') : null;
    if (g.ok && markdown !== null && markdown.length <= LLM_ASSIST_ANSWER_MAX_CHARS) insertAnswer(database, r.contentHash, 'accepted', markdown, null);
    else insertAnswer(database, r.contentHash, 'rejected', null, g.ok ? 'too_large' : g.reason);
    guardRejections.delete(r.contentHash); // after the insert: a failed write never renews the tries
  }
  return 'apply';
}

function trackClassify(p: Promise<void>): void {
  classifying.add(p);
  void p.finally(() => classifying.delete(p));
}

function apply(docId: string): Promise<ApplyResult> {
  return applyAcceptedAnswers(cfg!.replaceDeps, docId, { signal: controller.signal, onClassify: trackClassify, cliUnavailable: () => cliUnavailable });
}

/** B1: a `'busy'` apply is re-run after `LLM_ASSIST_RETRY_MS`, at most `LLM_ASSIST_BUSY_RETRIES` times. */
async function busyRetries(docId: string, myGen: number): Promise<ApplyResult> {
  const signal = controller.signal;
  let result: ApplyResult = 'busy';
  for (let i = 0; i < LLM_ASSIST_BUSY_RETRIES && result === 'busy'; i++) {
    if (!(await wait(LLM_ASSIST_RETRY_MS, signal)) || myGen !== gen) return 'busy';
    result = await apply(docId);
  }
  return result;
}

/** Asks, then the first apply; `final` is the apply's final result (after any busy retries, not awaited here). */
async function processDoc(
  docId: string, flags: { paused: boolean; budget: boolean }, myGen: number,
): Promise<{ final: Promise<ApplyResult | null> }> {
  const database = cfg!.db.getDatabase();
  const doc = database.prepare(
    "SELECT id, source_name AS name FROM documents WHERE id = ? AND scope = 'global' AND status = 'ready' AND source_name IS NOT NULL",
  ).get(docId) as { id: string; name: string } | undefined;
  const none = { final: Promise.resolve(null) };
  if (!doc) return none;
  // A9: a fallback-composed book is never asked; the apply marks its targets so the poll leaves it (R1).
  if (!isFallback(doc.name)) {
    if (!docLive(database, doc.id, doc.name)) return none;
    backfillContentHashes(database, doc.id);
    if ((await askRegions(doc, flags, myGen)) === 'drop') return none;
  }
  if (myGen !== gen) return none;
  const first = await apply(docId);
  return { final: first === 'busy' ? busyRetries(docId, myGen) : Promise.resolve(first) };
}

// ---------------------------------------------------------------------------------------------------------------
// CLI outage and recovery (#416)
// ---------------------------------------------------------------------------------------------------------------

/** Whether a non-JSON answer of `docId`'s region with `contentHash` is held (`held` is < 3 entries). */
function isHeld(docId: string, contentHash: string): boolean {
  return held.some((h) => h.docId === docId && h.contentHash === contentHash);
}

/** Caches every held non-JSON answer `failed/not_json` (its doc still live) and empties `held`. */
function flushHeld(database: Database.Database): void {
  const flush = held;
  held = [];
  for (const h of flush) if (docLive(database, h.docId, h.name)) insertAnswer(database, h.contentHash, 'failed', null, 'not_json');
}

/**
 * Pauses the queue `cli_unavailable` and arms the probe. A cli_error pause drops `held` (prose just before the CLI
 * started throwing may be outage text: those regions stay askable); a not_json pause keeps it for the probe to flush.
 */
function markCliUnavailable(reason: 'cli_error' | 'not_json'): void {
  cliUnavailable = true;
  if (reason === 'cli_error') held = [];
  log('[llm-assist] cli unavailable');
  armProbe(probeDelay);
}

function armProbe(ms: number): void {
  if (probeTimer || probing) return;
  const myGen = gen;
  probeTimer = arm(ms, () => {
    probeTimer = null;
    void probe(myGen);
  });
}

function probeAnswerOk(text: string): boolean {
  try {
    const parsed = cfg!.llm.parseJSON(text);
    return typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed) && (parsed as { ok?: unknown }).ok === true;
  } catch {
    return false;
  }
}

/**
 * One `cli_unavailable` probe; never rejects. Gate (synchronous, no `await` before `takeDayAsk`): a claimed extraction
 * or GM activity re-arms with the same delay; a refused day ask (cap reached or off switch) re-arms at the next UTC
 * midnight. A probe that reaches the CLI doubles the delay (capped); `{"ok":true}` recovers, anything else re-arms.
 */
async function probe(myGen: number): Promise<void> {
  let rearm: number | null = null;
  try {
    if (myGen !== gen || !cfg || !cliUnavailable) return;
    const c = cfg;
    if (liveExtraction() || !gmIdle(now(), LLM_ASSIST_GM_QUIET_MS)) {
      rearm = probeDelay;
      return;
    }
    if (!takeDayAsk(c.db.getDatabase(), now())) {
      rearm = msToNextUtcDay(now());
      return;
    }
    probing = true;
    probeDelay = Math.min(2 * probeDelay, LLM_ASSIST_PROBE_MAX_MS);
    let ok = false;
    try {
      ok = probeAnswerOk((await c.llm.complete(PROBE_PROMPT.system, PROBE_PROMPT.user)).text);
    } catch {
      ok = false;
    }
    if (myGen !== gen) return;
    if (ok) recoverFromOutage();
    else {
      log('[llm-assist] cli probe failed');
      rearm = probeDelay;
    }
  } catch {
    log('[llm-assist] cli probe failed');
    rearm = probeDelay;
  } finally {
    if (myGen === gen) {
      probing = false;
      if (cliUnavailable && !probeTimer) armProbe(rearm ?? probeDelay);
    }
  }
}

/** A good probe: resume, flush held prose, re-open `failed/cli_error` rows, schedule every askable doc. */
function recoverFromOutage(): void {
  cliUnavailable = false;
  consecutiveCliErrors = 0;
  const database = cfg!.db.getDatabase();
  const steps: Array<() => unknown> = [() => flushHeld(database), () => reopenOutageFailures(database), () => scheduleAskable(database)];
  for (const step of steps) {
    try {
      step();
    } catch {
      log('[llm-assist] cli recovery step failed');
    }
  }
  // #436 note (b): per-region attempts are kept (not cleared): a recovery must not renew a region's three attempts.
  // `reopenOutageFailures` re-opens a `failed/cli_error` row at most once per process.
  ensurePoll();
  kick();
  log('[llm-assist] cli available again');
}

/**
 * Deletes the `failed/cli_error` rows at the current `PROMPT_VERSION`/`CLI_MODEL` whose content hash was not re-opened
 * in this process yet (one transaction, full row key), so their regions are askable again. Never touches `accepted`,
 * `rejected` or `failed/not_json` rows. Returns the rows re-opened.
 */
export function reopenOutageFailures(database: Database.Database): number {
  const hashes = database.prepare(
    "SELECT content_hash FROM region_llm_answers WHERE prompt_version = ? AND model = ? AND status = 'failed' AND reason = 'cli_error'",
  ).pluck().all(PROMPT_VERSION, CLI_MODEL) as string[];
  const fresh = hashes.filter((h) => !reopened.has(h));
  if (fresh.length === 0) return 0;
  const del = database.prepare(
    "DELETE FROM region_llm_answers WHERE content_hash = ? AND prompt_version = ? AND model = ? AND status = 'failed' AND reason = 'cli_error'",
  );
  database.transaction(() => {
    for (const h of fresh) del.run(h, PROMPT_VERSION, CLI_MODEL);
  })();
  for (const h of fresh) reopened.add(h);
  return fresh.length;
}

/** Schedules every doc with an askable region and per-doc budget left (Phase L step 7, recovery). */
function scheduleAskable(database: Database.Database): void {
  const { perDoc } = assistCaps();
  const asked = database.prepare('SELECT asks FROM llm_assist_doc_asks WHERE document_id = ?').pluck();
  const askable = perDoc === 0 ? [] : eligibleDocs(database, ASKABLE_WHERE, askableParams(PROMPT_VERSION, CLI_MODEL));
  for (const id of askable) {
    if (((asked.get(id) as number | undefined) ?? 0) >= perDoc) continue;
    void enqueue(id, 'trigger');
  }
}

// ---------------------------------------------------------------------------------------------------------------
// Fallback poll (R1, F1, F5)
// ---------------------------------------------------------------------------------------------------------------

function pollDocs(): string[] {
  return applicableDocs(cfg!.db.getDatabase()).filter((id) => !dropped.has(id));
}

/** Arms the poll timer when some doc still has an unapplied answer; clears it when none has. */
function ensurePoll(): void {
  if (!cfg || !gateOpen) return;
  let docs: string[];
  try {
    docs = pollDocs();
  } catch {
    log('[llm-assist] poll query failed');
    return;
  }
  if (docs.length === 0) {
    disarm(pollTimer);
    pollTimer = null;
  } else if (!pollTimer) {
    pollTimer = arm(LLM_ASSIST_POLL_MS, () => {
      pollTimer = null;
      void pollCycle(gen);
    });
  }
}

async function pollCycle(myGen: number): Promise<void> {
  let docs: string[];
  try {
    docs = pollDocs();
  } catch {
    log('[llm-assist] poll query failed');
    return;
  }
  const results = await Promise.all(docs.map((id) => enqueue(id, 'poll')));
  if (myGen !== gen) return;
  docs.forEach((id, i) => {
    const r = results[i];
    if (r === 'ok' || r === 'skipped') noProgress.set(id, 0);
    else if (r === 'error' || r === 'nothing') {
      const n = (noProgress.get(id) ?? 0) + 1;
      noProgress.set(id, n);
      if (n >= POLL_NO_PROGRESS_MAX) dropped.add(id);
    }
  });
  ensurePoll();
}

// ---------------------------------------------------------------------------------------------------------------
// Startup Phase L
// ---------------------------------------------------------------------------------------------------------------

/**
 * Startup Phase L (after Phase M), in the F8 order: (1) content-hash backfill for every global doc; (2) the repair
 * set, computed before any replay; (3) the journal replay (Chroma healthy only, R7); (4) force rebuilds of the repair
 * set; (5) the orphan-answer sweep, then (#397) caption answers re-opened (`reopenCaptionAnswers`); (6) cached
 * answers applied one doc at a time (classification detached, never awaited: REQUIRED item 1); (7) the gate opens, `failed/cli_error` rows are re-opened (#416, once per process),
 * every doc with an askable region and per-doc budget left is scheduled, and the fallback poll is armed (REQUIRED item 3). No-op unless configured; never throws.
 */
export async function runPhaseL(): Promise<void> {
  if (!cfg) return;
  const c = cfg;
  const myGen = gen;
  const database = c.db.getDatabase();
  try {
    const ids = database.prepare("SELECT id FROM documents WHERE scope = 'global' ORDER BY id").pluck().all() as string[];
    for (const id of ids) backfillContentHashes(database, id);
    const repair = patchRepairSet({ db: c.db, dirs: c.replaceDeps.dirs });
    let healthy = false;
    try {
      healthy = (await c.replaceDeps.vectorService.healthCheck()).healthy;
    } catch {
      healthy = false;
    }
    if (healthy) await replayPatchJournal({ db: c.db, vectorService: c.replaceDeps.vectorService, log: c.log });
    await runForceRebuilds(c.startupDeps, repair, new Map());
    sweepOrphanAnswers(database);
    sweepOrphanOcr(database, c.startupDeps.pdfStore);
    // #397 (R1): before the apply loop, so a re-opened caption answer is applied in this pass.
    reopenCaptionAnswers(database);
    for (const id of applicableDocs(database)) {
      if (myGen !== gen) return;
      await apply(id);
    }
  } catch {
    log('[llm-assist] phase L failed');
  }
  if (myGen !== gen) return;
  gateOpen = true;
  try {
    reopenOutageFailures(database);
    scheduleAskable(database);
  } catch {
    log('[llm-assist] phase L schedule failed');
  }
  ensurePoll();
  kick();
}

/** Tests only: clears every timer, aborts the classification controller, forgets all in-memory state. */
export function _resetRegionAssistForTests(): void {
  gen++;
  for (const t of timers) clearTimeout(t);
  controller.abort();
  controller = new AbortController();
  for (const e of queue) e.resolve(null);
  cfg = null;
  gateOpen = false;
  queue = [];
  pending = new Map();
  draining = null;
  lastStatus = 'idle';
  cliUnavailable = false;
  consecutiveCliErrors = 0;
  held = [];
  timers = new Set();
  classifying = new Set();
  attempts = new Map();
  guardRejections = new Map();
  backoffUntil = new Map();
  backoffTimers = new Map();
  capSkipped = new Set();
  pausedDocs = new Set();
  pauseReason = null;
  pauseTimer = null;
  dayDocs = new Set();
  dayTimer = null;
  pollTimer = null;
  noProgress = new Map();
  dropped = new Set();
  probeTimer = null;
  probeDelay = LLM_ASSIST_PROBE_MS;
  probing = false;
  reopened = new Set();
}

/** Tests only: the detached classification promises still running. */
export function _pendingClassificationsForTests(): Promise<void>[] {
  return [...classifying];
}

/** Tests only: resolves once no drain is running. */
export async function _whenRegionAssistIdleForTests(): Promise<void> {
  while (draining) await draining;
}
