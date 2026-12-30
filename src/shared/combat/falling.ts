/**
 * Falling (#538, Core Rulebook PDF p.182): one try to catch an edge, damage by the distance that body armor soaks, then a check against a
 * Broken Leg. Pure, shared by server and renderer; the numbers come from the catalog (`hazards`, kind `fall`). From which height nobody
 * survives is common sense in the book, not a number: the table says so (`fatal`). A fall is no Attack: no other Critical Injury, and
 * nothing more for somebody Mortally Wounded.
 */
import type { FallHazardRow } from '../types/gamedata.js';
import type { FallResult } from '../types/combat.js';
import { asObject, ownValue } from '../utils/rawObject.js';
import { injuryTitle } from './injuredParts.js';
import { STABILIZATION_LOST } from './rules.js';

/** m/yds; an invented cap. What is higher is deadly, or somebody else's story. */
export const FALL_MAX = 500;
export const FALL_SKILL = 'Athletics';

export const FALL_ERRORS = {
  /** 400 */
  INVALID: 'Invalid fall',
  /** 409s */
  NO_DATA: 'The rulebook data for falling is missing: import the Core Rulebook first',
  NO_INJURY: 'The Broken Leg injury is missing from the catalog: import the Core Rulebook first',
  STAT: 'A fall needs an Athletics check, and the DEX of the one who falls is not known',
  /** The window's own */
  FAILED: 'The fall could not be resolved',
  DISTANCE: `Enter the distance: 1 to ${FALL_MAX} m/yds`,
} as const;

/**
 * `who`: a combatant's id, a name the GM gives, or nobody: the character. `edge`: something to catch is in reach. `grapple`: whether a
 * line catches them; absent: what the character carries decides. `cyberlegs`: of somebody without an inventory.
 */
export interface FallRequest { who?: { id: string } | { name: string }; distance: number; edge?: true; grapple?: boolean; cyberlegs?: true; fatal?: true }

const [NAME_MAX, KEYS] = [200, ['campaign_id', 'combatant_id', 'name', 'distance', 'edge', 'grapple', 'cyberlegs', 'fatal']];
/** A request body, strict. A deadly fall needs no distance. */
export function readFallRequest(body: unknown, isId: (v: string) => boolean): FallRequest | null {
  const o = asObject(body);
  if (!o || !Object.keys(o).every((k) => KEYS.includes(k))) return null;
  const [id, name, distance, edge, grapple, cyberlegs, fatal] = KEYS.slice(1).map((k) => ownValue(o, k));
  if (id !== undefined && (name !== undefined || typeof id !== 'string' || !isId(id))) return null;
  if (name !== undefined && (typeof name !== 'string' || name.trim() === '' || name.length > NAME_MAX)) return null;
  if (![edge, grapple, cyberlegs, fatal].every((v) => v === undefined || typeof v === 'boolean')) return null;
  if (fatal === true ? distance !== undefined : !Number.isInteger(distance) || (distance as number) < 1 || (distance as number) > FALL_MAX) return null;
  return {
    ...(id !== undefined ? { who: { id: id as string } } : name !== undefined ? { who: { name: (name as string).trim() } } : {}),
    distance: fatal === true ? 0 : distance as number,
    ...(edge === true ? { edge } : {}), ...(typeof grapple === 'boolean' ? { grapple } : {}), ...(cyberlegs === true ? { cyberlegs } : {}), ...(fatal === true ? { fatal } : {}),
  };
}

/** How many times the dice of the row are rolled: once for every full stretch, 0 for a fall that is too short to hurt. */
export const fallTimes = (row: Pick<FallHazardRow, 'from' | 'per'>, distance: number): number => (distance < row.from ? 0 : Math.floor(distance / row.per));

const check = (c: { total: number; dv: number }): string => `Athletics ${c.total} vs DV ${c.dv}`;
/** What happened, for the card, the log and the GM. */
export function fallText(r: FallResult): string {
  const { name, edge } = r;
  const grabbed = !edge ? '' : edge.by === 'grapple' ? 'a grapple line holds' : edge.by === 'out' ? 'Unconscious, no try to catch the edge' : `${check(edge.check!)}: ${edge.caught ? 'catches the edge' : 'misses the edge'}`;
  if (edge?.caught) return `${name} falls: ${grabbed}. No damage.`;
  const start = `${name} falls${r.distance > 0 ? ` ${r.distance} m/yds` : ''}${grabbed && `: ${grabbed}`}`;
  if (r.landing === 'dead') return `${start}. Nobody survives that: ${name} is dead.`;
  if (r.landing === 'short') return `${start}. Too short to hurt.`;
  if (r.landing === 'cyberlegs') return `${start}. Two Cyberlegs take the landing: no damage.`;
  const legs = r.check?.passed ? `${check(r.check)}: lands well` : `${r.check ? `${check(r.check)}: ` : ''}${r.injury ? injuryTitle(r.injury) : 'no whole leg left to break'}`;
  return `${start}. ${r.damage!.raw_damage} damage, ${r.damage!.penetrating_damage} through armor. ${legs}. HP ${r.hp_after}${r.stabilization_lost ? `, ${STABILIZATION_LOST}` : ''}.${r.dropped_by_injury ? ` Dropped: ${r.dropped_by_injury.join(', ')}.` : ''}`;
}

/** World-state `falls_done`: the newest falls, each told to the GM once (whether an edge was caught shows nowhere else). */
export interface FallDone { text: string; /** ISO time of the request. */ at: string }
export const FALLS_MAX = 5;
export const FALL_TEXT_MAX = 600;

export function fallsForGM(raw: unknown, since: string | undefined): string[] | undefined {
  const list = (Array.isArray(raw) ? raw : []).slice(-FALLS_MAX).flatMap((entry) => {
    const [text, at] = ['text', 'at'].map((k) => ownValue(asObject(entry), k));
    if (typeof text !== 'string' || typeof at !== 'string' || (since !== undefined && !(Date.parse(at) > Date.parse(since)))) return [];
    return [text];
  });
  return list.length > 0 ? list : undefined;
}
