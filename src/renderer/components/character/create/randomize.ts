import type { CharacterStats, CharacterSkill } from '@shared/types/character';
import { STAT_NAMES, BASIC_SKILL_NAMES, CULTURAL_LANGUAGE, CREATION_MAX_SKILL_LEVEL, getSkillCostMultiplier } from './wizardState';
import { skillCreationCost, SKILL_POINTS_TOTAL } from './compliance';
import { secureRandomInt } from './diceUtils';

/**
 * Randomize character stats with a 62-point budget.
 * Each stat ranges from 2-8.
 * Locked stats are preserved and subtracted from the budget.
 */
export function randomizeStats(
  current: Partial<CharacterStats>,
  locks: Record<string, boolean>
): Partial<CharacterStats> {
  const TOTAL_BUDGET = 62;
  const MIN_STAT = 2;
  const MAX_STAT = 8;

  const result = { ...current };

  let lockedPoints = 0;
  const unlockedStats: (keyof CharacterStats)[] = [];

  for (const statName of STAT_NAMES) {
    if (locks[statName]) {
      lockedPoints += result[statName] || MIN_STAT;
    } else {
      unlockedStats.push(statName);
    }
  }

  const remainingBudget = TOTAL_BUDGET - lockedPoints;

  // Initialize all unlocked stats to minimum
  for (const statName of unlockedStats) {
    result[statName] = MIN_STAT;
  }

  // Distribute extra points randomly
  let extraPoints = remainingBudget - unlockedStats.length * MIN_STAT;
  while (extraPoints > 0) {
    const availableStats = unlockedStats.filter(
      (statName) => (result[statName] || MIN_STAT) < MAX_STAT
    );
    if (availableStats.length === 0) break;

    const randomStat = availableStats[secureRandomInt(availableStats.length)];
    result[randomStat] = (result[randomStat] || MIN_STAT) + 1;
    extraPoints--;
  }

  return result;
}

/**
 * Randomize character skills with the 86-point Complete Package budget.
 * Every Level costs points (Basic Skills included); x2 skills cost 2 points per level.
 * Unlocked Basic Skills reset to 2, other unlocked skills to 0; the free cultural language
 * is never changed. Max level 6 at creation. Locked skills are preserved; if they already
 * exceed the budget nothing is distributed (compliance warns).
 */
export function randomizeSkills(
  current: CharacterSkill[],
  locks: Record<string, boolean>
): CharacterSkill[] {
  const result = current.map((skill) => ({ ...skill }));

  const unlockedSkills: CharacterSkill[] = [];
  for (const skill of result) {
    if (skill.name === CULTURAL_LANGUAGE.name || locks[skill.name]) continue;
    skill.level = BASIC_SKILL_NAMES.has(skill.name) ? 2 : 0;
    unlockedSkills.push(skill);
  }

  // Distribute the rest randomly (x2 skills cost 2 per level)
  let pointsToDistribute = SKILL_POINTS_TOTAL - skillCreationCost(result);
  while (pointsToDistribute > 0) {
    const availableSkills = unlockedSkills.filter(
      (skill) => skill.level < CREATION_MAX_SKILL_LEVEL && getSkillCostMultiplier(skill.name) <= pointsToDistribute
    );
    if (availableSkills.length === 0) break;

    const randomSkill = availableSkills[secureRandomInt(availableSkills.length)];
    randomSkill.level += 1;
    pointsToDistribute -= getSkillCostMultiplier(randomSkill.name);
  }

  return result;
}
