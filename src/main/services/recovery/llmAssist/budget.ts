// #332 (plan .omc/02_plans/resolved/issue-332.md Phase 1; S1, A14-A16, R3): the persisted spend caps. Every region
// ask takes `takeAsk` (per-doc and per-UTC-day counters), every classification batch `takeDayAsk` (per-day only).
// Either cap `0` is the off switch: nothing is taken, so no CLI call is made.
import type Database from 'better-sqlite3';

export const DEFAULT_MAX_ASKS_PER_DOC = 600;
export const DEFAULT_MAX_ASKS_PER_DAY = 400;
/** Upper clamp of a configured cap. */
export const MAX_ASSIST_CAP = 100_000;

const CAP_RE = /^\d{1,9}$/;

/**
 * An env cap: unset or empty -> `def` silently; not 1-9 digits -> `def` with one fixed log; `'0'` -> 0 (disabled);
 * otherwise the value clamped to `MAX_ASSIST_CAP`.
 */
export function parseAssistCap(raw: string | undefined, def: number): number {
  if (raw === undefined || raw === '') return def;
  if (!CAP_RE.test(raw)) {
    console.warn('[llm-assist] invalid cap, using default');
    return def;
  }
  return Math.min(Number(raw), MAX_ASSIST_CAP);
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
 * One region ask for `docId`: false (nothing written) when either counter is at its cap (a cap of 0 is always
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
