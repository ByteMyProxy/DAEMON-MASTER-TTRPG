/** Pure netrunning error helpers (#252). */
import { ApiError } from '@/lib/api';
import { BLACK_ICE_DATA_MISSING_ERROR, DEMON_DATA_MISSING_ERROR, NET_TABLES_MISSING_ERROR } from '@shared/data/iceStats';

/** The backend's refusal for want of rulebook data: the shared text a 409's message equals, else null. */
export function missingDataText(err: unknown): string | null {
  if (!(err instanceof ApiError) || err.status !== 409) return null;
  return [BLACK_ICE_DATA_MISSING_ERROR, DEMON_DATA_MISSING_ERROR, NET_TABLES_MISSING_ERROR].find((text) => text === err.message) ?? null;
}

/** Outcome of one generate/import request (decided per action, never from shared store state). */
export type ArchitectureOutcome = { ok: true } | { ok: false; dataMissing: boolean };

/** After a generate/import: select the architecture, show the missing-data notice, or do nothing. */
export function architectureFollowUp(o: ArchitectureOutcome): 'select' | 'data_notice' | 'none' {
  if (o.ok) return 'select';
  return o.dataMissing ? 'data_notice' : 'none';
}
