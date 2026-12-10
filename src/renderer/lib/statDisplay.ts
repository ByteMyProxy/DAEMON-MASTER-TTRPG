/**
 * STAT display and linked-STAT lookup (#471). Display goes through `effectiveStat` (the server's rule), so a lowered
 * EMP (`loweredEmp`, Core PDF p.81, p.118) shows as `4 (base 8)`. `linkedStat` is the skill's linked STAT (Core PDF
 * p.82): the catalog row first, then the sheet entry; each is accepted only as a CPR_STATS key (S3).
 */
import { effectiveStat } from '@shared/combat/derivedStats';
import type { EffectiveStatContext } from '@shared/combat/derivedStats';
import { CPR_STATS } from '@shared/combat/combatants';
import type { CprStat } from '@shared/combat/combatants';
import { resolveCatalogSkill } from '@shared/rules/improvement';
import type { SkillCatalogMap } from '@shared/rules/improvement';

export interface StatDisplay {
  /** The effective value; null when the base is unknown. */
  value: number | null;
  /** The base, only when it differs from the effective value. */
  base?: number;
}

export function statDisplay(name: string, base: number | undefined, ctx: EffectiveStatContext): StatDisplay {
  if (typeof base !== 'number' || !Number.isFinite(base)) return { value: null };
  const value = effectiveStat(name, base, ctx);
  return value === base ? { value } : { value, base };
}

/** `'4 (base 8)'`, `'8'`, or `'—'` when unknown. */
export function statDisplayText(d: StatDisplay): string {
  if (d.value === null) return '—';
  return d.base !== undefined ? `${d.value} (base ${d.base})` : String(d.value);
}

function asCprStat(v: unknown): CprStat | undefined {
  if (typeof v !== 'string') return undefined;
  const upper = v.trim().toUpperCase();
  return CPR_STATS.find((s) => s === upper);
}

/** The catalog row's STAT, else the sheet entry's STAT; only a CPR_STATS key, else undefined. */
export function linkedStat(entry: { name: string; stat?: unknown }, catalogMap: SkillCatalogMap): CprStat | undefined {
  return asCprStat(resolveCatalogSkill(catalogMap, entry.name)?.stat) ?? asCprStat(entry.stat);
}
