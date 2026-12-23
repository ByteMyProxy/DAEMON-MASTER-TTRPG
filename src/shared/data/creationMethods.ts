/**
 * The three ways to create a character (Core Rulebook PDF p.41-42): Streetrat and Edgerunner roll the STATs on the
 * role's template (p.74-78), the Complete Package buys them with points (p.79). Pure and Ajv-free, shared by the wizard
 * and the server. The templates come from the player's imported rulebook.
 */
import { CHARACTER_STATS } from './catalogGuards.js';
import { ROLE_STAT_ROLLS, type RoleTemplate } from '../types/gamedata.js';
import type { CharacterStats } from '../types/character.js';

export const CREATION_METHODS = [
  { id: 'streetrat', label: 'Streetrat', summary: 'Fastest: one roll on your role\'s template sets every STAT.', pages: '41, 74' },
  { id: 'edgerunner', label: 'Edgerunner', summary: 'Quick with some variety: one roll per STAT on your role\'s template.', pages: '41, 78' },
  { id: 'complete-package', label: 'Complete Package', summary: 'Full control: buy every STAT with points.', pages: '41, 79' },
] as const satisfies readonly { id: string; label: string; summary: string; pages: string }[];

export type CreationMethod = (typeof CREATION_METHODS)[number]['id'];
export type GuidedMethod = Exclude<CreationMethod, 'complete-package'>;

/** Characters saved before the choice existed have no method: they were built with this one. */
export const DEFAULT_CREATION_METHOD: CreationMethod = 'complete-package';

export function guidedMethod(method: unknown): GuidedMethod | undefined {
  return method === 'streetrat' || method === 'edgerunner' ? method : undefined;
}

/** The ten STAT rows of a role's template; undefined when the catalog has none. */
export function roleStatTable(rows: readonly RoleTemplate[], role: unknown): readonly CharacterStats[] | undefined {
  return rows.find((r) => r.kind === 'stats' && r.role === role)?.rows;
}

/** d10s a method rolls for STATs: one for the whole row, or one per STAT. */
export function statRollCount(method: GuidedMethod): number {
  return method === 'streetrat' ? 1 : CHARACTER_STATS.length;
}

/** The STATs the rolls (each 1-10) give on a template; undefined for a wrong number of rolls or a roll out of range. */
export function statsFromRolls(
  table: readonly CharacterStats[], method: GuidedMethod, rolls: readonly number[],
): CharacterStats | undefined {
  if (rolls.length !== statRollCount(method)) return undefined;
  if (!rolls.every((r) => Number.isInteger(r) && r >= 1 && r <= ROLE_STAT_ROLLS && r <= table.length)) return undefined;
  return Object.fromEntries(
    CHARACTER_STATS.map((s, i) => [s, table[rolls[method === 'streetrat' ? 0 : i] - 1][s]]),
  ) as unknown as CharacterStats;
}

/** Whether the STATs could have been rolled: one whole row (Streetrat), or each STAT from its own column (Edgerunner). */
export function statsOnTemplate(table: readonly CharacterStats[], method: GuidedMethod, stats: unknown): boolean {
  if (stats === null || typeof stats !== 'object') return false;
  const own = new Map<string, unknown>(Object.entries(stats));
  return method === 'streetrat'
    ? table.some((row) => CHARACTER_STATS.every((s) => own.get(s) === row[s]))
    : CHARACTER_STATS.every((s) => table.some((row) => own.get(s) === row[s]));
}
