import type { CharacterSkill, CharacterStats, CyberpunkCharacter } from '../../types/character.js';
import { CHARACTER_STATS } from '../catalogGuards.js';
import {
  BASIC_SKILLS, CREATION_MAX_SKILL_LEVEL, CREATION_ROLE_RANK, CREATION_STAT_MAX, CREATION_STAT_MIN,
  freeLanguageSkill, statPointBudget,
} from '../creationRules.js';
import type { StatRank } from '../creationRules.js';

/** Test fixtures: an [EXAMPLE] build that passes the creation limits (#480). */

/** [EXAMPLE] native language, so the free skill has a name (#489). */
export const LEGAL_ORIGIN = { region: '[EXAMPLE] Region', language: 'Examplese' };

/** The given STATs plus the rest filled in, one point each in turn, up to the point total. Throws when it cannot fit. */
export function legalStats(fixed: Partial<CharacterStats> = {}, rank?: StatRank): CharacterStats {
  const given = new Map<string, number | undefined>(Object.entries(fixed));
  const free = CHARACTER_STATS.filter((s) => !given.has(s));
  const stats = Object.fromEntries(CHARACTER_STATS.map((s) => [s, given.get(s) ?? CREATION_STAT_MIN])) as unknown as CharacterStats;
  let left = statPointBudget(rank) - CHARACTER_STATS.reduce((sum, s) => sum + stats[s], 0);
  while (left > 0) {
    const open = free.filter((s) => stats[s] < CREATION_STAT_MAX);
    if (open.length === 0) break;
    for (const s of open.slice(0, left)) stats[s] += 1;
    left -= Math.min(left, open.length);
  }
  if (left !== 0) throw new Error('legalStats: the given STATs leave no legal total');
  return stats;
}

/** 86 points without (x2) skills: every Basic Skill at 6 (78), Handgun 6, Shoulder Arms 2, the free language at 4. */
export function legalSkills(): CharacterSkill[] {
  return [
    ...BASIC_SKILLS.map((s) => ({ ...s, level: CREATION_MAX_SKILL_LEVEL })),
    { name: 'Handgun', level: 6, stat: 'REF' },
    { name: 'Shoulder Arms', level: 2, stat: 'REF' },
    freeLanguageSkill({ cultural_origin: LEGAL_ORIGIN }),
  ];
}

/** The parts the creation limits check; spread it into a test character and override the rest. */
export function legalBuild(fixed: Partial<CharacterStats> = {}): Pick<CyberpunkCharacter, 'stats' | 'skills' | 'role_ability_rank' | 'cultural_origin'> {
  return { stats: legalStats(fixed), skills: legalSkills(), role_ability_rank: CREATION_ROLE_RANK, cultural_origin: { ...LEGAL_ORIGIN } };
}
