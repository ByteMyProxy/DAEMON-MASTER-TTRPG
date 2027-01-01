/**
 * #519: the DV of a ranged attack (Core Rulebook PDF p.173-174, table read from the player's own book). Pure, shared by the
 * server and the Attack form. Nothing here knows a DV: without the table, or for a weapon type it does not list, the answer is
 * a fixed refusal (#252).
 */
import { meaningNameKey, type RangeBand, type RangeMode, type RangeTableRow, type Weapon } from '../types/gamedata.js';

export const RANGE_ERRORS = {
  /** 409s */
  NO_TABLE: 'The range table is not in the catalog. Import the Core Rulebook first',
  TYPE_UNKNOWN: 'The range table does not say which weapon type this is. Choose one',
  OUT_OF_RANGE: 'The target is out of range for this weapon',
  /** 400s */
  DISTANCE_REQUIRED: 'A ranged attack needs the distance in m/yds',
  TYPE_INVALID: 'Unknown weapon type',
  DV_FROM_TABLE: 'The DV of an attack comes from the range table',
} as const;

export const wordsOf = (name: string): string[] => meaningNameKey(name.replace(/\([^)]{0,60}\)/g, ' ')).split(' ').filter((w) => w !== '');

export function rangeRowByLabel(rows: readonly RangeTableRow[], label: string, mode: RangeMode = 'single'): RangeTableRow | undefined {
  const key = meaningNameKey(label);
  return rows.find((r) => r.mode === mode && meaningNameKey(r.weapon) === key);
}

/**
 * The entry of a weapon type whose words all stand in the first of these names that any entry fits. The one with the most words wins; two
 * that fit equally well are no answer.
 */
export function mostWords<T extends { weapon: string }>(entries: readonly T[], names: readonly (string | null | undefined)[]): T | undefined {
  const known = entries.map((entry) => ({ entry, words: wordsOf(entry.weapon) })).filter(({ words }) => words.length > 0);
  for (const name of names) {
    if (typeof name !== 'string' || name === '') continue;
    const have = new Set(wordsOf(name.slice(0, 200)));
    const fits = known.filter(({ words }) => words.every((w) => have.has(w)));
    if (fits.length === 0) continue;
    const most = Math.max(...fits.map((f) => f.words.length));
    const best = fits.filter((f) => f.words.length === most);
    return best.length === 1 ? best[0].entry : undefined;
  }
  return undefined;
}

/**
 * The row of a weapon: the one whose words all stand in the first of these names that any row fits (an exotic's
 * counterpart, then its own name). The row with the most words wins; two that fit equally well are no answer.
 */
export function rangeRowFor(rows: readonly RangeTableRow[], names: readonly (string | null | undefined)[], mode: RangeMode = 'single'): RangeTableRow | undefined {
  return mostWords(rows.filter((r) => r.mode === mode), names);
}

/** Nothing is thrown farther (#497, Core PDF p.177), in m/yds. */
const THROW_MAX_RANGE = 25;
const THROW_ROW = 'Grenade Launcher';

/** The entry a throw is made on: that of the weapon the book names for it, as far as somebody can throw. */
export function throwRow(rows: readonly RangeTableRow[]): RangeTableRow | undefined {
  const row = rangeRowByLabel(rows, THROW_ROW);
  return row && { ...row, bands: row.bands.filter((b) => b.from <= THROW_MAX_RANGE).map((b) => ({ ...b, to: Math.min(b.to, THROW_MAX_RANGE) })) };
}

/** Where to look a weapon up: an exotic goes by the weapon it is like. */
export function rangeNamesOf(weapon: Pick<Weapon, 'name'> & { counterpart?: unknown }): string[] {
  return [...(typeof weapon.counterpart === 'string' ? [weapon.counterpart] : []), weapon.name];
}

/** The band a distance lies in; beyond the last one there is none. */
export function bandAt(row: Pick<RangeTableRow, 'bands'>, distance: number): RangeBand | undefined {
  return row.bands.find((b) => distance >= b.from && distance <= b.to);
}
