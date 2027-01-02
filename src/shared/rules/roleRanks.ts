/**
 * Role Ability ranks (#501, Core Rulebook PDF p.143-144, FAQ p.2): a rank is a number of single gains, each with the
 * choice it brought. `characters.data.role_ranks` is the record, the current Role last; `role_ability_rank` is the rank
 * of `role` derived from it, for everybody who only needs the number. Pure, for server and UI.
 * A later Role is bought with Improvement Points (#503, PDF p.144) and the older ones keep everything, so a mechanic asks
 * `hasRole`/`rankIn`, never `role`; that one is who the Street sees.
 */
import { CYBERPUNK_ROLES, hasRoleCheck, roleAbilityName, type CyberpunkRole } from '../types/character.js';
import { asObject, ownValue } from '../utils/rawObject.js';
import { capCodePoints, stripInvisible } from '../utils/displayText.js';

/** Every character starts here; the GM may allow a higher start, never a lower one (PDF p.143). */
export const START_RANK = 4;
export const MAX_RANK = 10;
/** The newest Role has to be at this rank before another one can be bought (PDF p.144). */
export const NEXT_ROLE_RANK = 4;
/** Invented caps; a pick can be an item key. */
export const PICK_LIMITS = { perGain: 4, length: 256 } as const;

export const ROLE_RANK_ERRORS = Object.freeze({
  NOT_SET: 'The Role Ability rank is not set',
  LOW: 'A Role Ability rank cannot be below 4',
  INVALID: 'rank must be a whole number from 4 to 10',
  ALREADY_SET: 'The Role Ability rank is already set',
  NEXT_ROLE: 'The newest Role must be at least Rank 4 before a new one',
  HAS_ROLE: 'The character already has this Role',
  NO_CHECK: 'This Role Ability is not rolled as a check of its own',
  NOT_OWNED: 'The character does not have this Role',
  SEVERAL: 'A character with several Roles gets a new one with Improvement Points only',
} as const);

/** What one rank gain brought: the choices the Role's ability asks for, as names. */
export interface RoleGain { picks?: string[] }
/** One Role of a character; its rank is the number of gains. */
export interface RoleRank { role: CyberpunkRole; gains: RoleGain[] }

export const isRole = (v: unknown): v is CyberpunkRole => CYBERPUNK_ROLES.some((r) => r === v);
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

/** Whether this is or was a Role of the character, or the Role of an NPC. Untrusted. */
export function hasRole(record: object | null | undefined, role: CyberpunkRole): boolean {
  return ownValue(record ?? null, 'role') === role || readRoleRanks(record).some((r) => r.role === role);
}

/** The rank in this Role; null without the Role, or while no rank is set. An NPC has no list, only the bare rank. */
export function rankIn(record: object | null | undefined, role: CyberpunkRole): number | null {
  return readRoleRanks(record).find((r) => r.role === role)?.gains.length ?? null;
}

/** Why this Role cannot be bought now, or null. */
export function newRoleProblem(ranks: readonly RoleRank[], role: CyberpunkRole): string | null {
  const newest = ranks.at(-1);
  if (!newest) return ROLE_RANK_ERRORS.NOT_SET;
  if (ranks.some((r) => r.role === role)) return ROLE_RANK_ERRORS.HAS_ROLE;
  return newest.gains.length < NEXT_ROLE_RANK ? ROLE_RANK_ERRORS.NEXT_ROLE : null;
}

/** Whether the rank can still be set by hand: none yet, or the only Role below the start. A bought Role begins at 1 and is raised with I.P. */
export function needsStartRank(ranks: readonly RoleRank[]): boolean {
  return ranks.length === 0 || (ranks.length === 1 && ranks[0].gains.length < START_RANK);
}

/** Writes the record, the current Role and its rank (`target` is changed); an empty list clears record and rank. The only writer of them. */
export function storeRoleRanks(target: object, ranks: readonly RoleRank[]): void {
  const to = target as { role?: CyberpunkRole; role_ranks?: RoleRank[]; role_ability_rank?: number };
  const current = ranks.at(-1);
  if (current) {
    to.role = current.role;
    to.role_ranks = [...ranks];
    to.role_ability_rank = current.gains.length;
  } else {
    delete to.role_ranks;
    delete to.role_ability_rank;
  }
}

/** The Roles and ranks of one record of a character onto another one; without any the record and the rank go there too. */
export function copyRoleRanks(from: object, to: object): void {
  const ranks = readRoleRanks(from);
  storeRoleRanks(to, ranks);
  const role = ownValue(from, 'role');
  if (ranks.length === 0 && isRole(role)) (to as { role?: CyberpunkRole }).role = role; // no rank is set: still this Role, not the one that stood there
}

/** For the GM: the abilities that are rolled as a check of their own, and, with several Roles, all of them, the newest last. Absent keys: none. */
export function rolesForGM(record: object): { role_ability_check?: string[]; roles?: { role: CyberpunkRole; ability: string; rank: number; current?: true }[] } {
  const ranks = readRoleRanks(record);
  const own = ownValue(record, 'role');
  const checks = (ranks.length > 0 ? ranks.map((r) => r.role) : [own]).filter(hasRoleCheck).map((r) => roleAbilityName(r)!);
  return {
    role_ability_check: checks.length > 0 ? checks : undefined,
    roles: ranks.length > 1 ? ranks.map((r, i) => ({
      role: r.role, ability: roleAbilityName(r.role)!, rank: r.gains.length, ...(i === ranks.length - 1 ? { current: true as const } : {}),
    })) : undefined,
  };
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
 * The same Role keeps its choices; another one takes the place of the only Role and starts its own gains. With several Roles the
 * current one stays (#503), and it began at 1.
 */
export function editedRanks(stored: object, role: CyberpunkRole, rank: unknown): RoleRank[] | string {
  const ranks = readRoleRanks(stored);
  const now = ranks.at(-1);
  const same = ownValue(stored, 'role') === role;
  const several = ranks.length > 1;
  if (several && !same) return ROLE_RANK_ERRORS.SEVERAL;
  if (rank === undefined || (same && rank === now?.gains.length)) {
    if (same || !now) return ranks;
    return withRank(ranks.slice(0, -1), role, Math.max(START_RANK, now.gains.length));
  }
  if (!(several ? isRank(rank) : isOpenRank(rank))) return ROLE_RANK_ERRORS.LOW;
  return withRank(same ? ranks : ranks.slice(0, -1), role, rank as number);
}
