/**
 * The three ways to create a character (Core Rulebook PDF p.41-42): Streetrat and Edgerunner roll the STATs on the
 * role's template (p.74-78) and use the role's skill list, at its levels or with points (p.87-90). The Complete Package
 * buys both with points (p.79, p.91). Pure and Ajv-free, shared by the wizard and the server. The templates come from the
 * player's imported rulebook.
 */
import { CHARACTER_STATS } from './catalogGuards.js';
import { ROLE_STAT_ROLLS, type RoleTemplate, type TemplateSkill } from '../types/gamedata.js';
import type { CharacterStats } from '../types/character.js';

export const CREATION_METHODS = [
  { id: 'streetrat', label: 'Streetrat', summary: 'Fastest: one roll sets every STAT, and your role sets every skill.', pages: '41, 74, 87' },
  { id: 'edgerunner', label: 'Edgerunner', summary: 'Quick with some variety: one roll per STAT, and points for your role\'s skills.', pages: '41, 78, 89' },
  { id: 'complete-package', label: 'Complete Package', summary: 'Full control: buy every STAT and any skill with points.', pages: '41, 79, 91' },
] as const satisfies readonly { id: string; label: string; summary: string; pages: string }[];

export type CreationMethod = (typeof CREATION_METHODS)[number]['id'];
export type GuidedMethod = Exclude<CreationMethod, 'complete-package'>;

/** Characters saved before the choice existed have no method: they were built with this one. */
export const DEFAULT_CREATION_METHOD: CreationMethod = 'complete-package';

export function guidedMethod(method: unknown): GuidedMethod | undefined {
  return method === 'streetrat' || method === 'edgerunner' ? method : undefined;
}

/** What the catalog has for a role: the ten STAT rows, and the skill list with the Streetrat's levels. */
export interface GuidedTemplates {
  stats?: readonly CharacterStats[];
  skills?: readonly TemplateSkill[];
}

export function guidedTemplates(rows: readonly RoleTemplate[], role: unknown): GuidedTemplates {
  const found: GuidedTemplates = {};
  for (const r of rows) {
    if (r.role !== role) continue;
    if (r.kind === 'stats') found.stats ??= r.rows;
    else if (r.kind === 'skills') found.skills ??= r.skills;
  }
  return found;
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
