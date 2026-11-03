// Critical-injury normalization (#250). No Node APIs: shared with the renderer.
import type { CriticalInjuryRecord } from '../types/gamedata.js';

type Rec = Record<string, unknown>;

function isRec(v: unknown): v is Rec {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

/** Copy only the known record fields. Returns null for non-objects and rolls that are not integers 1-6. */
function toRecord(raw: unknown, location: unknown, roll: unknown): CriticalInjuryRecord | null {
  if (!isRec(raw)) return null;
  if (typeof roll !== 'number' || !Number.isInteger(roll) || roll < 1 || roll > 6) return null;
  const rec = {
    name: raw.name,
    location,
    roll,
    effect: raw.effect,
    death_save_penalty: raw.death_save_penalty,
    treatment_dv: raw.treatment_dv,
  } as CriticalInjuryRecord;
  if (raw.source !== undefined) rec.source = raw.source as string;
  return rec;
}

/**
 * Normalize critical injuries to a flat array of named records.
 * Accepts the legacy `{ body: { "1": {...} }, head: {...} }` table or a flat array of records.
 * Skips non-objects and rolls outside integer 1-6; copies only known fields (including `source`).
 * Field types are not validated here; run CATALOG_VALIDATORS['critical-injuries'] for that.
 */
export function normalizeCriticalInjuries(raw: unknown): CriticalInjuryRecord[] {
  const out: CriticalInjuryRecord[] = [];
  if (Array.isArray(raw)) {
    for (const item of raw) {
      if (!isRec(item)) continue;
      const rec = toRecord(item, item.location, item.roll);
      if (rec) out.push(rec);
    }
    return out;
  }
  if (!isRec(raw)) return out;
  for (const location of ['body', 'head'] as const) {
    const table = Object.prototype.hasOwnProperty.call(raw, location) ? raw[location] : undefined;
    if (!isRec(table)) continue;
    for (const key of Object.keys(table)) {
      if (!/^[1-6]$/.test(key)) continue;
      const rec = toRecord(table[key], location, Number(key));
      if (rec) out.push(rec);
    }
  }
  return out;
}
