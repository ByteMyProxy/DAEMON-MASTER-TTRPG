// #332 (plan .omc/02_plans/resolved/issue-332.md Phase 4; milestone S1-S3, L1, L3-L5, REQUIRED items 1 and 3): the
// background queue that asks the Claude CLI once per eligible region, caches the guarded answer, and applies cached
// accepted answers live (`applyAcceptedAnswers`). One FIFO with per-doc coalescing (like `scheduleMapPass`); nothing
// runs until startup Phase L opens the gate. Every timer is `.unref()`'d and tracked; `_resetRegionAssistForTests`
// clears them and aborts the controller passed to the detached classification. Logs are fixed lines only.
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
  LLM_ASSIST_MAX_ATTEMPTS,
  LLM_ASSIST_MIN_LINES,
  LLM_ASSIST_NOT_JSON_PAUSE,
  LLM_ASSIST_POLL_MS,
  LLM_ASSIST_PROMPT_MAX_BYTES,
  LLM_ASSIST_RETRY_MS,
} from '../caps.js';
import { tableLines } from '../format.js';
import type { Bbox, EncodedLine } from '../types.js';
import { assistCaps, takeAsk, utcDay } from './budget.js';
import { backfillContentHashes, sweepOrphanAnswers } from './cache.js';
import { ASK_OUTCOMES, applicableAnswerWhere, LLM_CLASSES } from './eligibility.js';
import { guardAnswer } from './guard.js';
import { patchRepairSet, replayPatchJournal } from './journal.js';
import { buildRegionPrompt, PROMPT_VERSION, promptLines } from './prompt.js';
import { applyAcceptedAnswers, docLive, type ApplyResult, type ReplaceDeps } from './replace.js';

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
/** Consecutive regions ending `failed/cli_error` that make the queue `cli_unavailable`. */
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
let held: Held[] = [];
let controller = new AbortController();
let timers = new Set<NodeJS.Timeout>();
let classifying = new Set<Promise<void>>();
/** Per region (`docId\0regionId`): CLI throws so far. */
let attempts = new Map<string, number>();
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

const IN = (n: number): string => Array.from({ length: n }, () => '?').join(', ');

/** A region the queue asks for (A11, S1): stored lines, LLM class, asked outcome, kept hash usable, no answer yet. */
const ASKABLE_WHERE =
  `r.lines_json IS NOT NULL AND r.content_hash IS NOT NULL
   AND r.class IN (${IN(LLM_CLASSES.length)}) AND r.outcome IN (${IN(ASK_OUTCOMES.length)})
   AND (r.kept_hash IS NULL OR r.kept_hash = r.content_hash)
   AND NOT EXISTS (SELECT 1 FROM region_llm_answers x WHERE x.content_hash = r.content_hash
                     AND ((x.prompt_version = ? AND x.model = ?) OR x.status = 'accepted'))`;
const askableParams = (): unknown[] => [...LLM_CLASSES, ...ASK_OUTCOMES, PROMPT_VERSION, CLI_MODEL];

/** A claimed `extracting` row anywhere (S3: a stranded one, no claim, never pauses). */
function liveExtraction(): boolean {
  const database = cfg!.db.getDatabase();
  const rows = database.prepare(
    "SELECT id, source_name AS name FROM documents WHERE scope = 'global' AND game_data_status = 'extracting'",
  ).all() as Array<{ id: string; name: string }>;
  return rows.some((r) => !strandedRowIdle(cfg!.db, r.id, r.name ?? '', 'extracting'));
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

function pause(reason: 'extracting' | 'gm', docId: string): void {
  pausedDocs.add(docId);
  const remaining = reason === 'gm' ? gmQuietRemaining(now(), LLM_ASSIST_GM_QUIET_MS) : null;
  // GM in flight: re-check after a full quiet period; ended: at the quiet end. Extraction: the 10-min re-poll.
  const ms = reason === 'gm' ? (remaining === null ? LLM_ASSIST_GM_QUIET_MS : Math.max(1, remaining)) : LLM_ASSIST_POLL_MS;
  disarm(pauseTimer);
  pauseReason = reason;
  pauseTimer = arm(ms, releasePaused);
}

function deferToNextUtcDay(docId: string): void {
  dayDocs.add(docId);
  if (dayTimer) return;
  const t = now();
  const d = new Date(t);
  const midnight = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() + 1);
  dayTimer = arm(Math.max(1, midnight - t), () => {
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

function parseRegion(json: { lines_json: string | null; bbox_json: string } | undefined): { lines: EncodedLine[]; bbox: Bbox } | null {
  if (!json || typeof json.lines_json !== 'string') return null;
  try {
    const lines = JSON.parse(json.lines_json) as unknown;
    const bbox = JSON.parse(json.bbox_json) as unknown;
    if (!Array.isArray(lines) || !lines.every((l) => Array.isArray(l))) return null;
    if (!Array.isArray(bbox) || bbox.length !== 4 || !bbox.every((v) => typeof v === 'number')) return null;
    return { lines: lines as EncodedLine[], bbox: bbox as Bbox };
  } catch {
    return null;
  }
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
  ).all(doc.id, ...askableParams()) as Array<{ id: string; contentHash: string }>;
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
  for (const r of rows) {
    if (myGen !== gen) return 'drop';
    if (cliUnavailable) return 'apply';
    if (answered.get(r.contentHash, PROMPT_VERSION, CLI_MODEL)) continue;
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
    if (lines.length < LLM_ASSIST_MIN_LINES) continue;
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
        cliUnavailable = true;
        held = [];
        log('[llm-assist] cli unavailable');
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
      held.push({ docId: doc.id, name: doc.name, contentHash: r.contentHash });
      if (held.length >= LLM_ASSIST_NOT_JSON_PAUSE) {
        cliUnavailable = true;
        held = [];
        log('[llm-assist] cli unavailable');
        return 'apply';
      }
      continue;
    }
    // A JSON answer: the held non-JSON answers before it are cached `failed/not_json`.
    const flush = held;
    held = [];
    for (const h of flush) if (docLive(database, h.docId, h.name)) insertAnswer(database, h.contentHash, 'failed', null, 'not_json');
    if (!docLive(database, doc.id, doc.name)) return 'drop';
    const g = guardAnswer(parsed, lines);
    const markdown = g.ok ? tableLines(g.header, g.rows).join('\n') : null;
    if (g.ok && markdown !== null && markdown.length <= LLM_ASSIST_ANSWER_MAX_CHARS) insertAnswer(database, r.contentHash, 'accepted', markdown, null);
    else insertAnswer(database, r.contentHash, 'rejected', null, g.ok ? 'too_large' : g.reason);
  }
  return 'apply';
}

function trackClassify(p: Promise<void>): void {
  classifying.add(p);
  void p.finally(() => classifying.delete(p));
}

function apply(docId: string): Promise<ApplyResult> {
  return applyAcceptedAnswers(cfg!.replaceDeps, docId, { signal: controller.signal, onClassify: trackClassify });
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
 * set; (5) the orphan-answer sweep; (6) cached answers applied one doc at a time (classification detached, never
 * awaited: REQUIRED item 1); (7) the gate opens, every doc with an askable region and per-doc budget left is
 * scheduled, and the fallback poll is armed (REQUIRED item 3). No-op unless configured; never throws.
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
    const { perDoc } = assistCaps();
    const asked = database.prepare('SELECT asks FROM llm_assist_doc_asks WHERE document_id = ?').pluck();
    const askable = perDoc === 0 ? [] : eligibleDocs(database, ASKABLE_WHERE, askableParams());
    for (const id of askable) {
      if (((asked.get(id) as number | undefined) ?? 0) >= perDoc) continue;
      void enqueue(id, 'trigger');
    }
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
}

/** Tests only: the detached classification promises still running. */
export function _pendingClassificationsForTests(): Promise<void>[] {
  return [...classifying];
}

/** Tests only: resolves once no drain is running. */
export async function _whenRegionAssistIdleForTests(): Promise<void> {
  while (draining) await draining;
}
