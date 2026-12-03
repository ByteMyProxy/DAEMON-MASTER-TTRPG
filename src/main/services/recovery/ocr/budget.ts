// #335 (plan .omc/02_plans/resolved/issue-335.md Phase 2, C2, D1): the per-pass engine-run budget. Runs are charged
// on dispatch: `reserve(n)` grants `min(n, remaining)` and the grant travels to the child as `maxEngineRuns`;
// `settle` refunds what a valid reply shows was not used. A timeout, crash, rss or protocol failure refunds nothing,
// so a lying or crashing child can never exceed the per-book cap. Pure.

/** The part of a valid reply `settle` reads. */
export interface OcrSettleReply {
  engineRuns: number;
  results: ReadonlyArray<{ text?: unknown; confidence?: unknown }>;
}

export class OcrRunBudget {
  private left: number;

  constructor(readonly total: number) {
    this.left = Math.max(0, Math.floor(total));
  }

  get remaining(): number {
    return this.left;
  }

  /** Grants `min(n, remaining)` engine runs and takes them from the budget. */
  reserve(n: number): number {
    const granted = Math.max(0, Math.min(Math.floor(n), this.left));
    this.left -= granted;
    return granted;
  }

  /**
   * Charges `min(granted, max(reply.engineRuns, results carrying text or confidence))` and refunds the rest of the
   * grant; `reply` null (timeout, crash, rss, protocol failure) refunds nothing. Returns the charge.
   */
  settle(granted: number, reply: OcrSettleReply | null): number {
    if (reply === null) return granted;
    const ran = reply.results.filter((r) => r.text !== undefined || r.confidence !== undefined).length;
    const runs = Number.isInteger(reply.engineRuns) && reply.engineRuns >= 0 ? reply.engineRuns : granted;
    const charge = Math.min(granted, Math.max(runs, ran));
    this.left += granted - charge;
    return charge;
  }
}

/** A batch is sent only with a grant of at least one engine run. */
export function dispatchable(grant: number): boolean {
  return grant > 0;
}

/**
 * A batch that got no grant (D1 b): regions already known to be candidates (an existing mapping) are mapped
 * `capped`; regions never rendered stay unsent and unmapped (next pass).
 */
export function splitZeroGrant<T extends { id: string; knownCandidate: boolean }>(batch: readonly T[]): { capped: string[]; unsent: string[] } {
  const capped: string[] = [];
  const unsent: string[] = [];
  for (const item of batch) (item.knownCandidate ? capped : unsent).push(item.id);
  return { capped, unsent };
}
