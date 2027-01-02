/**
 * Role Ability ranks (#501, Core Rulebook PDF p.143-144, FAQ p.2): a rank is a number of single gains, each with the
 * choice it brought. `characters.data.role_ranks` is the record, the current Role last; `role_ability_rank` is the rank
 * of `role` derived from it, for everybody who only needs the number. Pure, for server and UI.
 */
import { CYBERPUNK_ROLES, type CyberpunkRole } from '../types/character.js';
import { asObject, ownValue } from '../utils/rawObject.js';
import { capCodePoints, stripInvisible } from '../utils/displayText.js';

/** Every character starts here; the GM may allow a higher start, never a lower one (PDF p.143). */
export const START_RANK = 4;
export const MAX_RANK = 10;
/** Invented caps; a pick can be an item key. */
export const PICK_LIMITS = { perGain: 4, length: 256 } as const;

export const ROLE_RANK_ERRORS = Object.freeze({
  NOT_SET: 'The Role Ability rank is not set',
  LOW: 'A Role Ability rank cannot be below 4',
  INVALID: 'rank must be a whole number from 4 to 10',
  ALREADY_SET: 'The Role Ability rank is already set',
} as const);

/** What one rank gain brought: the choices the Role's ability asks for, as names. */
export interface RoleGain { picks?: string[] }
/** One Role of a character; its rank is the number of gains. */
export interface RoleRank { role: CyberpunkRole; gains: RoleGain[] }

const isRole = (v: unknown): v is CyberpunkRole => CYBERPUNK_ROLES.some((r) => r === v);
const isRank = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v) && v >= 1 && v <= MAX_RANK;
/** A rank that somebody may choose: at creation, in a library edit, or for a character without one. */
export const isOpenRank = (v: unknown): v is number => isRank(v) && v >= START_RANK;
const blank = (count: number): RoleGain[] => Array.from({ length: count }, () => ({}));

function readGain(raw: unknown): RoleGain {
  const picks = ownValue(asObject(raw), 'picks');
  if (!Array.isArray(picks)) return {};
  const clean = picks.slice(0, PICK_LIMITS.perGain)
    .map((p: unknown) => (typeof p === 'string' ? capCodePoints(stripInvisible(p.slice(0, 1000)).trim(), PICK_LIMITS.length) : ''))
    .filter((p) => p !== '');
  return clean.length > 0 ? { picks: clean } : {};
}

function readList(raw: unknown): RoleRank[] {
  if (!Array.isArray(raw)) return [];
  const ranks: RoleRank[] = [];
  for (const entry of raw.slice(0, CYBERPUNK_ROLES.length) as unknown[]) {
    const [role, gains] = [ownValue(asObject(entry), 'role'), ownValue(asObject(entry), 'gains')];
    if (!isRole(role) || !Array.isArray(gains) || !isRank(gains.length) || ranks.some((r) => r.role === role)) continue;
    ranks.push({ role, gains: gains.map(readGain) });
  }
  return ranks;
}

/**
 * The Roles of a stored character, the current one last. Untrusted. A list that does not end with the character's own Role
 * does not count; then, and for data from before #501, the Role and its bare rank do. [] when no rank is set (#252).
 */
export function readRoleRanks(record: object | null | undefined): RoleRank[] {
  const own = record ?? null;
  const role = ownValue(own, 'role');
  const list = readList(ownValue(own, 'role_ranks'));
  if (list.length > 0 && list[list.length - 1].role === role) return list;
  const rank = ownValue(own, 'role_ability_rank');
  return isRole(role) && isRank(rank) ? [{ role, gains: blank(rank) }] : [];
}

/** The rank in the current Role, or null while none is set. */
export function currentRank(record: object | null | undefined): number | null {
  return readRoleRanks(record).at(-1)?.gains.length ?? null;
}

/** Writes the record and the rank derived from it (`target` is changed); an empty list clears both. The only writer of either. */
export function storeRoleRanks(target: object, ranks: readonly RoleRank[]): void {
  const to = target as { role_ranks?: RoleRank[]; role_ability_rank?: number };
  const current = ranks.at(-1);
  if (current) {
    to.role_ranks = [...ranks];
    to.role_ability_rank = current.gains.length;
  } else {
    delete to.role_ranks;
    delete to.role_ability_rank;
  }
}

/** The ranks of one record of a character onto another one; without any both keys go there too. */
export function copyRoleRanks(from: object, to: object): void {
  storeRoleRanks(to, readRoleRanks(from));
}

/** This Role at this rank: a lower one drops the newest gains, a higher one adds gains without a choice. A Role that is not on the list joins it. */
export function withRank(ranks: readonly RoleRank[], role: CyberpunkRole, rank: number): RoleRank[] {
  const at = (gains: readonly RoleGain[]): RoleGain[] => [...gains.slice(0, rank), ...blank(Math.max(0, rank - gains.length))];
  return ranks.some((r) => r.role === role)
    ? ranks.map((r) => (r.role === role ? { role, gains: at(r.gains) } : r))
    : [...ranks, { role, gains: at([]) }];
}

/**
 * What a sheet save makes of the stored ranks: a fixed text when the rank is refused. `role` and `rank` are what was sent.
 * The same Role keeps its choices; another one takes the place of the current Role and starts its own gains.
 */
export function editedRanks(stored: object, role: CyberpunkRole, rank: unknown): RoleRank[] | string {
  const ranks = readRoleRanks(stored);
  const now = ranks.at(-1);
  const same = ownValue(stored, 'role') === role;
  if (rank === undefined || (same && rank === now?.gains.length)) {
    if (same || !now) return ranks;
    return withRank(ranks.slice(0, -1), role, Math.max(START_RANK, now.gains.length));
  }
  if (!isOpenRank(rank)) return ROLE_RANK_ERRORS.LOW;
  return withRank(same ? ranks : ranks.slice(0, -1), role, rank);
}
