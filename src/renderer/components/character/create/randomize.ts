import type { CharacterStats, CharacterSkill } from '@shared/types/character';
import {
  CREATION_MAX_SKILL_LEVEL, CREATION_SKILL_POINTS, CREATION_STAT_MAX as MAX_STAT, CREATION_STAT_MIN as MIN_STAT,
  creationSkillFloor,
} from '@shared/data/creationRules';
import { STAT_NAMES, getSkillCostMultiplier } from './wizardState';
import { skillCreationCost } from './compliance';
import { isSpecialisationBase } from '@shared/rules/improvement';
import { secureRandomInt } from './diceUtils';

/**
 * Randomize character stats: spends `budget` STAT points (`statPointBudget` of the chosen rank).
 * Each stat ranges from 2-8.
 * Locked stats are preserved and subtracted from the budget.
 */
export function randomizeStats(
  current: Partial<CharacterStats>,
  locks: Record<string, boolean>,
  budget: number,
): Partial<CharacterStats> {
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

  const remainingBudget = budget - lockedPoints;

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
 * Unlocked skills reset to their creation floor (Basic Skills 2, the free cultural language 4, others 0). Max level 6
 * at creation. Locked skills are preserved; if they already exceed the budget nothing is distributed (compliance
 * reports it). `keepLanguage` leaves the cultural language alone (edit mode: it may have been raised with IP).
 * `freeLanguage` is the free skill's name. `minimum` is the lowest level of any skill (an Edgerunner's list, #485).
 */
export function randomizeSkills(
  current: CharacterSkill[],
  locks: Record<string, boolean>,
  freeLanguage: string,
  keepLanguage = false,
  minimum = 0,
): CharacterSkill[] {
  const result = current.map((skill) => ({ ...skill }));

  const unlockedSkills: CharacterSkill[] = [];
  for (const skill of result) {
    if ((keepLanguage && skill.name === freeLanguage) || locks[skill.name]) continue;
    if (minimum === 0 && isSpecialisationBase(skill.name)) continue; // #496: no levels without a specialty
    skill.level = Math.max(minimum, creationSkillFloor(skill.name, freeLanguage));
    unlockedSkills.push(skill);
  }

  // Distribute the rest randomly (x2 skills cost 2 per level)
  let pointsToDistribute = CREATION_SKILL_POINTS - skillCreationCost(result, freeLanguage);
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
