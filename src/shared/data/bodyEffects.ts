/**
 * BODY-raising cyberware read from inventory rows and wizard selections (#487), shared by server and renderer. The
 * effect itself is `rules.body_effect`, derived from the catalog text (`readBodyEffect`).
 */
import { effectiveBody, NO_BODY_EFFECTS, type BodyEffect, type BodyEffects } from '../rules/derived.js';
import { ownValue, parseJsonObject } from '../utils/rawObject.js';
import { CYBERWARE_DESTROYED_KEY, SHORTED_KEY } from './cyberwareCondition.js';
import { readCyberware, type CyberwareLookup, type CyberwareRowInput } from './cyberwareInstall.js';

const workingEffects = (rows: readonly CyberwareRowInput[], lookup: CyberwareLookup): BodyEffect[] =>
  readCyberware(rows, lookup).flatMap((s) => (s.working && s.rules.body_effect ? [s.rules.body_effect] : []));

type Row = CyberwareRowInput & { item_category?: string };

/** The row without these condition flags. */
function without(row: Row, keys: readonly string[]): Row {
  const data = parseJsonObject(row.item_data);
  if (!data || !keys.some((k) => Object.hasOwn(data, k))) return row;
  return { ...row, item_data: JSON.stringify(Object.fromEntries(Object.entries(data).filter(([k]) => !keys.includes(k)))) };
}

/** The rows as they are once every outage is over (#555). */
export const unshorted = (rows: readonly Row[]): Row[] => rows.map((r) => without(r, [SHORTED_KEY]));

/** The BODY effects of a character's installed cyberware rows (rows of other categories are ignored). */
export function inventoryBodyEffects(
  rows: readonly Row[], lookup: CyberwareLookup,
): BodyEffects {
  const cyberware = rows.filter((r) => r.item_category === undefined || r.item_category === 'cyberware');
  if (cyberware.length === 0) return NO_BODY_EFFECTS;
  return { working: workingEffects(cyberware, lookup), hp: workingEffects(cyberware.map((r) => without(r, [CYBERWARE_DESTROYED_KEY, SHORTED_KEY])), lookup) };
}

/** The STATs an install check reads: BODY raised by the working implants, the rest as stored. */
export function raisedStats<T extends { BODY?: number }>(stats: T, effects: BodyEffects): T {
  const body = stats.BODY;
  return typeof body === 'number' && Number.isInteger(body) && body >= 1 ? { ...stats, BODY: effectiveBody(body, effects.working) } : stats;
}

/**
 * For each named piece, whether its STAT minimums can be met by installing the pieces one after another: a piece whose
 * own minimum is not met yet adds nothing, so two frames never vouch for each other. A STAT that is not an own integer
 * 1-20 meets no minimum (#252); a name without rules has none.
 */
export function statMinimumsMet(names: readonly string[], stats: unknown, lookup: CyberwareLookup): boolean[] {
  const own = stats !== null && typeof stats === 'object' && !Array.isArray(stats) ? stats : null;
  const base = (stat: string): number | null => {
    const v = ownValue(own, stat);
    return typeof v === 'number' && Number.isInteger(v) && v >= 1 && v <= 20 ? v : null;
  };
  const rules = names.map((n) => lookup(n));
  const met = names.map(() => false);
  const effects: BodyEffect[] = [];
  for (let changed = true; changed;) {
    changed = false;
    for (const [i, r] of rules.entries()) {
      if (met[i]) continue;
      const ok = (r?.stat_min ?? []).every(({ stat, min }) => {
        const v = base(stat);
        return v !== null && (stat === 'BODY' ? effectiveBody(v, effects) : v) >= min;
      });
      if (!ok) continue;
      met[i] = true;
      if (r?.body_effect) {
        effects.push(r.body_effect);
        changed = true;
      }
    }
  }
  return met;
}
