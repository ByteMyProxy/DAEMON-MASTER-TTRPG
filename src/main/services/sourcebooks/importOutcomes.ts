// #273 P5 (appendix §D.7, B3): the outcome of a same-name upload whose row no longer exists (ADOPT, ABORT, the swap
// step-0 cleanup throw). Bounded in-memory map: at most `IMPORT_OUTCOMES_MAX` entries (the oldest evicted first)
// and a `IMPORT_OUTCOMES_TTL_MS` TTL. `GET /:id/status` answers `{ id, superseded_by, outcome }` for a live entry,
// with `outcome` mapped through `RECOVERY_WORDS` (unknown words -> 'unknown').
import { recoveryWord } from '../recovery/types.js';

export const IMPORT_OUTCOMES_MAX = 100;
export const IMPORT_OUTCOMES_TTL_MS = 60 * 60 * 1000;

interface Entry {
  outcome: string;
  kept_id: string;
  at: number;
}

const entries = new Map<string, Entry>();

export function recordOutcome(newId: string, entry: { outcome: string; kept_id: string }): void {
  entries.delete(newId);
  entries.set(newId, { outcome: entry.outcome, kept_id: entry.kept_id, at: Date.now() });
  while (entries.size > IMPORT_OUTCOMES_MAX) {
    const oldest = entries.keys().next().value;
    if (oldest === undefined) break;
    entries.delete(oldest);
  }
}

/** The status reply for an id absent as a row, or null (the route then keeps its not-found reply). */
export function supersededReply(id: string): { id: string; superseded_by: string; outcome: string } | null {
  const e = entries.get(id);
  if (!e) return null;
  if (Date.now() - e.at > IMPORT_OUTCOMES_TTL_MS) {
    entries.delete(id);
    return null;
  }
  return { id, superseded_by: e.kept_id, outcome: recoveryWord(e.outcome) };
}

/** Tests only. */
export function _resetImportOutcomes(): void {
  entries.clear();
}

/** Tests only. */
export function importOutcomesSize(): number {
  return entries.size;
}
