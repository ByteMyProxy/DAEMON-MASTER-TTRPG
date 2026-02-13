import type { CharacterStats, CharacterSkill } from '@shared/types/character';
import { STAT_NAMES, BASIC_SKILL_NAMES, getSkillCostMultiplier } from './wizardState';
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
 * Randomize character skills with an 86-point budget above baseline.
 * Basic skills have baseline 2, others have baseline 0.
 * x2 skills cost double points per level. Max level 6 at creation.
 * Locked skills are preserved.
 */
export function randomizeSkills(
  current: CharacterSkill[],
  locks: Record<string, boolean>
): CharacterSkill[] {
  const TOTAL_BUDGET = 86;
  const MAX_SKILL_LEVEL = 6; // Complete Package: no skill above 6 at creation

  const result = current.map((skill) => ({ ...skill }));

  let lockedPointsAboveBaseline = 0;
  const unlockedSkills: CharacterSkill[] = [];

  for (const skill of result) {
    const baseline = BASIC_SKILL_NAMES.has(skill.name) ? 2 : 0;
    if (locks[skill.name]) {
      const aboveBaseline = Math.max(0, skill.level - baseline);
      lockedPointsAboveBaseline += aboveBaseline * getSkillCostMultiplier(skill.name);
    } else {
      unlockedSkills.push(skill);
    }
  }

  const remainingBudget = TOTAL_BUDGET - lockedPointsAboveBaseline;

  // Reset unlocked skills to baseline
  for (const skill of unlockedSkills) {
    skill.level = BASIC_SKILL_NAMES.has(skill.name) ? 2 : 0;
  }

  // Distribute remaining points randomly (x2 skills cost 2 per level)
  let pointsToDistribute = remainingBudget;
  while (pointsToDistribute > 0) {
    const availableSkills = unlockedSkills.filter(
      (skill) => skill.level < MAX_SKILL_LEVEL && getSkillCostMultiplier(skill.name) <= pointsToDistribute
    );
    if (availableSkills.length === 0) break;

    const randomSkill = availableSkills[secureRandomInt(availableSkills.length)];
    randomSkill.level += 1;
    pointsToDistribute -= getSkillCostMultiplier(randomSkill.name);
  }

  return result;
}
