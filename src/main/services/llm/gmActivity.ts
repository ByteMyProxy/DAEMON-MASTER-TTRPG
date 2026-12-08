// #332 (plan .omc/02_plans/resolved/issue-332.md Phase 1): in-process GM chat activity tracker. The background
// region-assist queue asks the CLI only when no GM request is in flight and the last one ended `quietMs` ago, so the
// owner's CLI quota and rate are never taken from under a session.
// #436 item 5: only `POST /api/chat/:campaignId/message` marks activity (`gmActivityBegin`). Netrunning, missions, NPC,
// entity extraction and admin audit CLI calls intentionally do not pause the queue: they are owner-initiated and short,
// and the assist client has its own rate limit. The queue's other pause source is a claimed game-data extraction.

let inFlight = 0;
let lastEndAt = Number.NEGATIVE_INFINITY;

/** Marks a GM request as started; the returned `end` is idempotent and records the end time. */
export function gmActivityBegin(): () => void {
  inFlight += 1;
  let ended = false;
  return () => {
    if (ended) return;
    ended = true;
    inFlight = Math.max(0, inFlight - 1);
    lastEndAt = Date.now();
  };
}

/** True when no GM request is in flight and the last one ended at least `quietMs` before `now`. */
export function gmIdle(now: number, quietMs: number): boolean {
  return inFlight === 0 && now - lastEndAt >= quietMs;
}

/** Ms until `gmIdle(now, quietMs)` turns true (0 when idle); null while a GM request is in flight. */
export function gmQuietRemaining(now: number, quietMs: number): number | null {
  if (inFlight > 0) return null;
  return Math.max(0, lastEndAt + quietMs - now);
}

/** Tests only. */
export function _resetGmActivity(): void {
  inFlight = 0;
  lastEndAt = Number.NEGATIVE_INFINITY;
}
