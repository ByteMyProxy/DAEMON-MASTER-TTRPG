// #273 P5 (O22, O24): the ids of jobs waiting on `doclingSlot` or `indexingSlot`, refcounted so two overlapping
// waits for one id never clear each other. `GET /api/sourcebooks` rows and `GET /:id/status` report
// `stage: 'queued'` while the id is here, else `'active'` while its ingest claim is live (plan §5.5b).
import { isIngesting } from '../../utils/extractionGuard.js';
import type { SlotRunResult } from '../../utils/isolatedChild.js';

const counts = new Map<string, number>();

/** Increments before a wait; returns the matching decrement for the `finally`. */
export function enqueueId(id: string): () => void {
  counts.set(id, (counts.get(id) ?? 0) + 1);
  let done = false;
  return () => {
    if (done) return;
    done = true;
    const n = (counts.get(id) ?? 1) - 1;
    if (n <= 0) counts.delete(id);
    else counts.set(id, n);
  };
}

/** Runs `wait` with the id queued; the id leaves the map when the wait settles (granted or timed out). */
export async function whileQueued<T>(id: string, wait: () => Promise<T>): Promise<T> {
  const dequeue = enqueueId(id);
  try {
    return await wait();
  } finally {
    dequeue();
  }
}

/** `slot.run(fn)` with the id queued only while it waits: dequeued on the grant (then `stage` is 'active'). */
export function runQueued<T>(
  id: string,
  slot: { run<R>(fn: () => Promise<R> | R, opts?: { waitMs?: number; onGranted?: () => void }): Promise<SlotRunResult<R>> },
  fn: () => Promise<T> | T,
  opts: { waitMs?: number } = {},
): Promise<SlotRunResult<T>> {
  const dequeue = enqueueId(id);
  return slot.run(fn, { waitMs: opts.waitMs, onGranted: dequeue }).finally(dequeue);
}

export function isQueued(id: string): boolean {
  return counts.has(id);
}

/** Tests only. */
export function queuedCount(id: string): number {
  return counts.get(id) ?? 0;
}

/** The fixed-word `stage` of a row, or undefined (the field is then absent from the reply). */
export function stageOf(id: string): 'queued' | 'active' | undefined {
  if (counts.has(id)) return 'queued';
  if (isIngesting(id)) return 'active';
  return undefined;
}

/** Tests only. */
export function _resetQueuedIds(): void {
  counts.clear();
}
