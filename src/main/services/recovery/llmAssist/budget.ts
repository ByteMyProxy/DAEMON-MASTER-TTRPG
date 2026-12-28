// #332 (plan .omc/02_plans/resolved/issue-332.md Phase 1; S1, A14-A16, R3): the persisted spend caps. Every region
// ask takes `takeAsk` (per-doc and per-UTC-day counters), every live-patch classification batch (#332) `takeDayAsk`
// (per-day only). Either cap `0` is the off switch: nothing is taken, so no CLI call is made.
// #340: whole-document chunk classification (`vectorizeDocument`) has its own controls below: the same off switch,
// a per-run call ceiling and a per-day call budget reserved all or nothing before any call.
import type Database from 'better-sqlite3';

/** Counts every ask, so a guard-rejected region can use up to 1 + `LLM_ASSIST_GUARD_REASKS` of them (#673). */
export const DEFAULT_MAX_ASKS_PER_DOC = 600;
export const DEFAULT_MAX_ASKS_PER_DAY = 400;
/** Upper clamp of a configured cap. */
export const MAX_ASSIST_CAP = 100_000;

const CAP_RE = /^\d{1,9}$/;

/**
 * An env cap: unset or empty -> `def` silently; not 1-9 digits -> **0** (off, fail closed; #340 owner rule) with one
 * fixed log (`opts.invalidLog`); `'0'` -> 0 (disabled); otherwise the value clamped to `opts.max` (`MAX_ASSIST_CAP`).
 */
export function parseAssistCap(raw: string | undefined, def: number, opts: { max?: number; invalidLog?: string } = {}): number {
  if (raw === undefined || raw === '') return def;
  if (!CAP_RE.test(raw)) {
    console.warn(opts.invalidLog ?? '[llm-assist] invalid cap, assist disabled');
    return 0;
  }
  return Math.min(Number(raw), opts.max ?? MAX_ASSIST_CAP);
}

let memo: { doc: string | undefined; day: string | undefined; caps: { perDoc: number; perDay: number } } | null = null;

/** The caps from `LLM_ASSIST_MAX_ASKS_PER_DOC` / `LLM_ASSIST_MAX_ASKS_PER_DAY`, re-parsed (and logged) only when they change. */
export function assistCaps(): { perDoc: number; perDay: number } {
  const doc = process.env.LLM_ASSIST_MAX_ASKS_PER_DOC;
  const day = process.env.LLM_ASSIST_MAX_ASKS_PER_DAY;
  if (!memo || memo.doc !== doc || memo.day !== day) {
    memo = {
      doc,
      day,
      caps: { perDoc: parseAssistCap(doc, DEFAULT_MAX_ASKS_PER_DOC), perDay: parseAssistCap(day, DEFAULT_MAX_ASKS_PER_DAY) },
    };
  }
  return memo.caps;
}

/** `YYYY-MM-DD` of `now` (ms since the epoch) in UTC. */
export function utcDay(now: number): string {
  return new Date(now).toISOString().slice(0, 10);
}

function dayAsks(db: Database.Database, day: string): number {
  const row = db.prepare('SELECT asks FROM llm_assist_day_asks WHERE day = ?').get(day) as { asks: number } | undefined;
  return row?.asks ?? 0;
}

function bumpDay(db: Database.Database, day: string): void {
  db.prepare('INSERT INTO llm_assist_day_asks (day, asks) VALUES (?, 1) ON CONFLICT(day) DO UPDATE SET asks = asks + 1').run(day);
}

/**
 * One region ask for `docId`. The per-doc counter is keyed by document id, so a re-import or an edition swap (a new id)
 * starts it again; the per-day cap still bounds total spend (owner note on #340, from #431).
 * Returns false (nothing written) when either counter is at its cap (a cap of 0 is always
 * reached), else both counters +1, in one transaction.
 */
export function takeAsk(db: Database.Database, docId: string, now: number): boolean {
  const { perDoc, perDay } = assistCaps();
  if (perDoc === 0 || perDay === 0) return false;
  const day = utcDay(now);
  return db.transaction((): boolean => {
    const docRow = db.prepare('SELECT asks FROM llm_assist_doc_asks WHERE document_id = ?').get(docId) as { asks: number } | undefined;
    if ((docRow?.asks ?? 0) >= perDoc || dayAsks(db, day) >= perDay) return false;
    db.prepare(
      'INSERT INTO llm_assist_doc_asks (document_id, asks) VALUES (?, 1) ON CONFLICT(document_id) DO UPDATE SET asks = asks + 1',
    ).run(docId);
    bumpDay(db, day);
    return true;
  })();
}

/**
 * One classification batch (A16): false when EITHER cap is 0 (R3 off switch) or the per-day counter is at its cap,
 * else the per-day counter +1 (no per-doc charge).
 */
export function takeDayAsk(db: Database.Database, now: number): boolean {
  const { perDoc, perDay } = assistCaps();
  if (perDoc === 0 || perDay === 0) return false;
  const day = utcDay(now);
  return db.transaction((): boolean => {
    if (dayAsks(db, day) >= perDay) return false;
    bumpDay(db, day);
    return true;
  })();
}

/** #25: the share of the day the world reader may use up; the rest is left to the region assist. */
const READER_SHARE = 0.75;

/** One call of the world reader (#25): `takeDayAsk`, refused once three quarters of the day's calls are taken. */
export function takeReaderAsk(db: Database.Database, now: number): boolean {
  if (dayAsks(db, utcDay(now)) >= assistCaps().perDay * READER_SHARE) return false;
  return takeDayAsk(db, now);
}

/** Whether the shared off switch is set (either region-assist cap is 0). */
export function assistOff(): boolean {
  const { perDoc, perDay } = assistCaps();
  return perDoc === 0 || perDay === 0;
}

// ---- #340: whole-document chunk classification (vectorizeDocument) ----

/** Chunks per classification CLI call. */
export const CLASSIFY_BATCH_SIZE = 50;
/** #436: prompt cap of the whole-document classification client (`server.ts`). */
export const CLASSIFY_PROMPT_MAX_BYTES = 200 * 1024;
/**
 * #436 (A1): UTF-8 bytes of one serialized classification item (`{"id":N,"content":"..."}`), so a full batch of
 * `CLASSIFY_BATCH_SIZE` worst-case items fits `CLASSIFY_PROMPT_MAX_BYTES` (2 brackets + 50 items + 49 commas): 4094.
 * Whole-document call counts therefore stay ceil(pending / 50).
 */
export const CLASSIFY_ITEM_MAX_BYTES = Math.floor((CLASSIFY_PROMPT_MAX_BYTES - 2) / CLASSIFY_BATCH_SIZE) - 1;
/** Calls per run (one vectorizeDocument); about 10,000 chunks. The Core Rulebook needs 46. */
export const DEFAULT_CLASSIFY_MAX_CALLS = 200;
export const MAX_CLASSIFY_CALLS_CAP = 5_000;
/** Calls per UTC day across every run; about 43 Core Rulebooks. */
export const DEFAULT_CLASSIFY_MAX_CALLS_PER_DAY = 2_000;
export const CLASSIFY_INVALID_LOG = '[llm-assist] invalid classification cap, classification disabled';

let classifyMemo: { run: string | undefined; day: string | undefined; caps: { perRun: number; perDay: number } } | null = null;

/** `LLM_CLASSIFY_MAX_CALLS_PER_IMPORT` / `LLM_CLASSIFY_MAX_CALLS_PER_DAY`, re-parsed (and logged) only when they change. */
export function classifyCaps(): { perRun: number; perDay: number } {
  const run = process.env.LLM_CLASSIFY_MAX_CALLS_PER_IMPORT;
  const day = process.env.LLM_CLASSIFY_MAX_CALLS_PER_DAY;
  if (!classifyMemo || classifyMemo.run !== run || classifyMemo.day !== day) {
    classifyMemo = {
      run,
      day,
      caps: {
        perRun: parseAssistCap(run, DEFAULT_CLASSIFY_MAX_CALLS, { max: MAX_CLASSIFY_CALLS_CAP, invalidLog: CLASSIFY_INVALID_LOG }),
        perDay: parseAssistCap(day, DEFAULT_CLASSIFY_MAX_CALLS_PER_DAY, { invalidLog: CLASSIFY_INVALID_LOG }),
      },
    };
  }
  return classifyMemo.caps;
}

/**
 * Whether a run of `calls` classification calls may start: `off` when either region-assist cap is 0 (the existing off
 * switch) or either classification cap is 0; `ceiling` when `calls` passes the per-run cap. Pure (env only).
 */
export function classificationGate(calls: number): { ok: true } | { ok: false; reason: 'off' | 'ceiling' } {
  const assist = assistCaps();
  const cls = classifyCaps();
  if (assist.perDoc === 0 || assist.perDay === 0 || cls.perRun === 0 || cls.perDay === 0) return { ok: false, reason: 'off' };
  if (calls > cls.perRun) return { ok: false, reason: 'ceiling' };
  return { ok: true };
}

/**
 * Reserves `calls` classification calls from today's (UTC) budget in one transaction: false (nothing written) when
 * `used + calls` would pass `LLM_CLASSIFY_MAX_CALLS_PER_DAY`, else today's row +calls. All or nothing, never refunded.
 */
export function reserveClassifyCalls(db: Database.Database, calls: number, now: number): boolean {
  const { perDay } = classifyCaps();
  if (perDay === 0) return false;
  const day = utcDay(now);
  return db.transaction((): boolean => {
    const row = db.prepare('SELECT calls FROM llm_classify_day_calls WHERE day = ?').get(day) as { calls: number } | undefined;
    if ((row?.calls ?? 0) + calls > perDay) return false;
    db.prepare(
      'INSERT INTO llm_classify_day_calls (day, calls) VALUES (?, ?) ON CONFLICT(day) DO UPDATE SET calls = calls + excluded.calls',
    ).run(day, calls);
    return true;
  })();
}
