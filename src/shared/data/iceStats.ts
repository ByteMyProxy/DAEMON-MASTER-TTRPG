/**
 * Black ICE stat checks (#252). Bounds are the world-state schema's (`src/shared/schemas/world-state.ts`):
 * PER/SPD/ATK/DEF 0-20, REZ max 1-100, 0 <= REZ current <= REZ max. Reads named fields only.
 */

/** Fixed-text refusal for every path that would use an ICE without complete catalog stats (HTTP 409). */
export const BLACK_ICE_DATA_MISSING_ERROR =
  'Black ICE data is missing from the catalog. Import or re-extract the Core Rulebook in Sourcebooks to run this architecture.';

/** The same for a Demon without its printed stats (#576). */
export const DEMON_DATA_MISSING_ERROR =
  'Demon data is missing from the catalog. Import or re-extract the Core Rulebook in Sourcebooks to run this architecture.';

/** Fixed-text refusal to build an Architecture without the rulebook's own tables (HTTP 409, #575). */
export const NET_TABLES_MISSING_ERROR =
  'The NET Architecture tables are missing from the catalog. Import or re-extract the Core Rulebook in Sourcebooks to generate an architecture.';

type Rec = Record<string, unknown>;

function isRec(v: unknown): v is Rec {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

export function iceStatInRange(v: unknown): v is number {
  return typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= 20;
}

export function iceRezMaxInRange(v: unknown): v is number {
  return typeof v === 'number' && Number.isFinite(v) && v >= 1 && v <= 100;
}

/** A node (or resolved stats) is usable only when per/spd/atk/def are in range and 0 <= rez.current <= rez.max (1-100). */
export function iceStatsComplete(n: unknown): boolean {
  if (!isRec(n)) return false;
  if (!(iceStatInRange(n.per) && iceStatInRange(n.spd) && iceStatInRange(n.atk) && iceStatInRange(n.def))) return false;
  const rez = n.rez;
  if (!isRec(rez) || !iceRezMaxInRange(rez.max)) return false;
  const cur = rez.current;
  return typeof cur === 'number' && Number.isFinite(cur) && cur >= 0 && cur <= rez.max;
}

/** A catalog row's `stats` can stand alone (all five fields valid). */
export function catalogIceStatsComplete(stats: unknown): boolean {
  if (!isRec(stats)) return false;
  return iceStatInRange(stats.per) && iceStatInRange(stats.spd) && iceStatInRange(stats.atk) &&
    iceStatInRange(stats.def) && iceRezMaxInRange(stats.rez);
}
