/**
 * Pure catalog fallbacks for netrunning (#252). Nothing here invents a number: ICE stats come from the catalog row,
 * then (load mode only) from the node's stored in-range values; a field that resolves from neither is left out.
 */
import type { ActiveProgram, ICEType } from '../../../shared/types/netrun.js';
import type { NetrunnerProgram } from '../../../shared/types/gamedata.js';
import { iceStatInRange, iceRezMaxInRange } from '../../../shared/data/iceStats.js';

/** 'generate' = fresh LLM or template output (stored stats are ignored); 'load' = saved architecture or run state. */
export type IceStatsMode = 'generate' | 'load';

export interface ResolvedIceStats {
  per?: number;
  spd?: number;
  atk?: number;
  def?: number;
  rez?: { current: number; max: number };
}

type Rec = Record<string, unknown>;

function isRec(v: unknown): v is Rec {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

/** Resolve an ICE node's stats per field: catalog -> (load) stored -> absent. No numeric defaults. */
export function resolveIceStats(canonical: unknown, stored: Rec | undefined, mode: IceStatsMode): ResolvedIceStats {
  const cat: Rec = isRec(canonical) ? canonical : {};
  const st: Rec | undefined = mode === 'load' && isRec(stored) ? stored : undefined;
  const out: ResolvedIceStats = {};

  const pick = (field: 'per' | 'spd' | 'atk' | 'def'): void => {
    if (iceStatInRange(cat[field])) out[field] = cat[field];
    else if (st && iceStatInRange(st[field])) out[field] = st[field];
  };
  pick('per');
  pick('spd');
  pick('atk');
  pick('def');

  // Stored REZ: only a plain record counts (rez: null or rez: 5 fall through to legacy hp, then to absent)
  const storedRez: Rec | undefined = st
    ? (isRec(st.rez) ? st.rez : isRec(st.hp) ? st.hp : undefined)
    : undefined;

  let max: number | undefined;
  if (iceRezMaxInRange(cat.rez)) max = cat.rez;
  else if (storedRez && iceRezMaxInRange(storedRez.max)) max = storedRez.max;
  if (max === undefined) return out;

  if (mode === 'generate' || !st) {
    out.rez = { current: max, max };
    return out;
  }

  const rawCurrent = storedRez?.current;
  const current = typeof rawCurrent === 'number' && Number.isFinite(rawCurrent) ? rawCurrent : undefined;
  if (st.status === 'derezzed' || st.status === 'destroyed') {
    // A defeated ICE stays defeated: keep its stored REZ (0 when not a number)
    out.rez = { current: current === undefined ? 0 : Math.min(Math.max(current, 0), max), max };
  } else {
    // current <= 0 or non-finite is an LLM placeholder: start full; otherwise keep damage, clamped to max
    out.rez = { current: current === undefined || current <= 0 ? max : Math.min(current, max), max };
  }
  return out;
}

/** The preferred ICE type when usable, else the first usable type; undefined when none is usable. */
export function pickUsableIceType(preferred: ICEType, usable: readonly ICEType[]): ICEType | undefined {
  return usable.includes(preferred) ? preferred : usable[0];
}

const PROGRAM_TYPE_MAP: ReadonlyMap<string, ActiveProgram['type']> = new Map<string, ActiveProgram['type']>([
  ['booster', 'booster'],
  ['defender', 'defender'],
  ['attacker', 'attacker'],
  ['hardware', 'hardware'],
  ['black_ice', 'attacker'],
  ['demon', 'attacker'],
]);

/** Loadout names -> dive programs. Names the catalog lacks are counted (never loaded); cyberdecks are skipped. */
export function deriveActivePrograms(
  names: readonly string[],
  lookup: (n: string) => NetrunnerProgram | undefined,
): { programs: ActiveProgram[]; unknown: number } {
  const programs: ActiveProgram[] = [];
  let unknown = 0;
  for (const itemName of names) {
    const entry = lookup(itemName);
    // #258 example (template) programs carry placeholder numbers, not rulebook data: treat as unknown
    if (!entry || entry.source === 'template') { unknown++; continue; }
    // Skip cyberdecks — they're hardware, not loadout slots
    if (entry.type === 'cyberdeck') continue;
    // Map catalog type to ActiveProgram type (black_ice → attacker as fallback)
    const progType: ActiveProgram['type'] = PROGRAM_TYPE_MAP.get(entry.type) ?? 'attacker';
    const rezValue = entry.stats?.rez ?? 0;
    programs.push({
      id: `p${programs.length + 1}`,
      name: entry.name,
      type: progType,
      active: false,
      rez_cost: entry.stats?.atk ?? 0,
      rez: rezValue > 0 ? { current: rezValue, max: rezValue } : null,
      slots: entry.slot_cost ?? 1,
      status: 'ready',
    });
  }
  return { programs, unknown };
}
