/** Pure netrunning error helpers (#252). */
import { ApiError } from '@/lib/api';
import { BLACK_ICE_DATA_MISSING_ERROR } from '@shared/data/iceStats';

/** The backend's Black ICE refusal: a 409 whose message is the shared constant (matched by equality). */
export function isIceDataMissingError(err: unknown): boolean {
  return err instanceof ApiError && err.status === 409 && err.message === BLACK_ICE_DATA_MISSING_ERROR;
}

/** Outcome of one generate/import request (decided per action, never from shared store state). */
export type ArchitectureOutcome = { ok: true } | { ok: false; iceDataMissing: boolean };

/** After a generate/import: select the architecture, show the Black ICE notice, or do nothing. */
export function architectureFollowUp(o: ArchitectureOutcome): 'select' | 'ice_notice' | 'none' {
  if (o.ok) return 'select';
  return o.iceDataMissing ? 'ice_notice' : 'none';
}
