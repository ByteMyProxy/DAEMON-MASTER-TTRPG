// #273 P5: the `<name>.regions.json` sidecar on the main thread (appendix §H.0, §J.4, hardening B). Reads are capped
// at `SIDECAR_MAX_READ`; writes go through `.tmp` + rename. The main thread never parses the textlayer gz (R1).
import fs from 'fs';
import { SIDECAR_MAX_READ } from '../recovery/caps.js';
import { isTransientPartialReason, type Sidecar } from '../recovery/types.js';

/**
 * The fields `rebuildDocument` carries from the previous sidecar when `pdf_sha256` is unchanged (R4, N4-2), plus the
 * #333 Phase D attempt record and give-up marker.
 */
export const PHASE_R_FIELDS = [
  'phase_r_skipped_version', 'phase_r_partial_retry_version', 'phase_r_attempts',
  'phase_d_attempts', 'phase_d_skipped_signature',
] as const;

/** Parses a sidecar file; null when absent, over the cap, not JSON or not an object. Never throws. */
export function readSidecar(p: string): (Sidecar & Record<string, unknown>) | null {
  try {
    const st = fs.statSync(p);
    if (!st.isFile() || st.size > SIDECAR_MAX_READ) return null;
    const parsed: unknown = JSON.parse(fs.readFileSync(p, 'utf8'));
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
    return parsed as Sidecar & Record<string, unknown>;
  } catch {
    return null;
  }
}

/** Writes the sidecar as `<p>.tmp` and renames it over `p`. */
export function writeSidecarSync(p: string, sc: object): void {
  fs.writeFileSync(`${p}.tmp`, JSON.stringify(sc));
  fs.renameSync(`${p}.tmp`, p);
}

/** `textlayer_status === 'partial'` with a transient reason (appendix §A): the sidecar is stale and Phase R retries. */
export function isTransientPartial(sc: Pick<Sidecar, 'textlayer_status' | 'partial_reasons'> | null): boolean {
  if (!sc || sc.textlayer_status !== 'partial' || !Array.isArray(sc.partial_reasons)) return false;
  return sc.partial_reasons.some(isTransientPartialReason);
}

/**
 * Rewrites an existing sidecar as a transient partial (`partial_reasons: ['crash']`, R2), carrying every other
 * field (including `phase_r_*`). No-op when the file is absent or unreadable.
 */
export function markSidecarCrashed(p: string): boolean {
  const sc = readSidecar(p);
  if (!sc) return false;
  writeSidecarSync(p, { ...sc, textlayer_status: 'partial', partial_reasons: ['crash'] });
  return true;
}

/** Copies the `phase_r_*` fields of `from` into `into` (both objects); absent fields are removed from `into`. */
export function carryPhaseRFields(into: Record<string, unknown>, from: Record<string, unknown> | null): void {
  for (const k of PHASE_R_FIELDS) {
    if (from && from[k] !== undefined) into[k] = from[k];
    else delete into[k];
  }
}
