// Critical-injury normalization (#250, #259). No Node APIs: shared with the renderer.
import type { CriticalInjuryRecord } from '../types/gamedata.js';

type Rec = Record<string, unknown>;

function isRec(v: unknown): v is Rec {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

/** Copy only the known record fields. Returns null for non-objects and rolls that are not integers 2-12 (2d6). */
function toRecord(raw: unknown): CriticalInjuryRecord | null {
  if (!isRec(raw)) return null;
  const roll = raw.roll;
  if (typeof roll !== 'number' || !Number.isInteger(roll) || roll < 2 || roll > 12) return null;
  const rec = {
    name: raw.name,
    location: raw.location,
    roll,
    effect: raw.effect,
    quick_fix: raw.quick_fix,
    treatment: raw.treatment,
    death_save_penalty: raw.death_save_penalty,
  } as CriticalInjuryRecord;
  if (raw.source !== undefined) rec.source = raw.source as string;
  return rec;
}

/**
 * Normalize critical injuries to a flat array of named records (Core Rulebook 2d6 tables, rolls 2-12).
 * Non-array input (including the legacy d6 `{ body, head }` table) yields [].
 * Skips non-objects and rolls outside integer 2-12; copies only known fields (including `source`).
 * Field types are not validated here; run CATALOG_VALIDATORS['critical-injuries'] for that.
 */
export function normalizeCriticalInjuries(raw: unknown): CriticalInjuryRecord[] {
  if (!Array.isArray(raw)) return [];
  const out: CriticalInjuryRecord[] = [];
  for (const item of raw) {
    const rec = toRecord(item);
    if (rec) out.push(rec);
  }
  return out;
}
