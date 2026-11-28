import type { WizardState } from './wizardState';
import type { CharacterStats, CharacterSkill } from '@shared/types/character';
import { STAT_NAMES, BASIC_SKILL_NAMES, CULTURAL_LANGUAGE, CREATION_MAX_SKILL_LEVEL, getSkillCostMultiplier } from './wizardState';
import { parseDiceExpression } from './diceUtils';
import { MAX_CHARACTER_MONEY } from '@shared/schemas/moneyLimits';
import { getWeapons, getArmor, getCyberware } from '@shared/data/GameDataLoader';

export interface ComplianceWarning {
  field: string;
  message: string;
  severity: 'warning' | 'info';
}

export interface DerivedValues {
  hp: number;
  seriouslyWoundedThreshold: number;
  deathSave: number;
  humanity: number;
}

export const STAT_POINTS_TOTAL = 62;
export const SKILL_POINTS_TOTAL = 86;
export const EQUIPMENT_BUDGET = 2550;
export const FASHION_BUDGET = 800;

/**
 * Creation skill points spent (Complete Package): every Level costs its multiplier, Basic Skills
 * included (no free baseline); the free cultural language costs nothing up to Level 4.
 */
export function skillCreationCost(skills: CharacterSkill[]): number {
  return skills.reduce((sum, s) => {
    if (s.name === CULTURAL_LANGUAGE.name) return sum + Math.max(0, s.level - CULTURAL_LANGUAGE.level);
    return sum + s.level * getSkillCostMultiplier(s.name);
  }, 0);
}

export interface EquipmentBudget {
  spent: number;
  fashionSpent: number;
  /** Selected weapons, armor and cyberware the current catalog does not list: their cost is not counted. */
  unpriced: number;
}

export function computeEquipmentBudget(state: WizardState): EquipmentBudget {
  const weaponsCatalog = getWeapons();
  const armorCatalog = getArmor();
  const cyberwareCatalog = getCyberware();

  let spent = 0;
  let fashionSpent = 0;
  let unpriced = 0;

  const chargeArmor = (name: string) => {
    const cat = armorCatalog.find((a) => a.name === name);
    if (cat) spent += cat.cost;
    else unpriced += 1;
  };

  // Weapons
  for (const w of state.character.weapons || []) {
    if (typeof w === 'string') continue;
    const cat = weaponsCatalog.find((cw) => cw.name === w.name);
    if (cat) spent += cat.cost;
    else unpriced += 1;
  }

  // Armor (using armorSelections for name lookup)
  // Full-body armor (same item in both slots) counts once — charge only one cost.
  const headName = state.armorSelections?.head;
  const bodyName = state.armorSelections?.body;
  if (headName && headName === bodyName) {
    chargeArmor(headName);
  } else {
    if (headName) chargeArmor(headName);
    if (bodyName) chargeArmor(bodyName);
  }
  // Shield (one at most, carried in addition to head/body armor)
  const shieldName = state.armorSelections?.shield;
  if (shieldName) chargeArmor(shieldName);

  // Cyberware (fashionware → fashion budget, rest → equipment budget)
  for (const c of state.character.cyberware || []) {
    if (typeof c === 'string') continue;
    const cat = cyberwareCatalog.find((cc) => cc.name === c.name);
    if (cat) {
      if (cat.type === 'fashionware') {
        fashionSpent += cat.cost;
      } else {
        spent += cat.cost;
      }
    } else {
      unpriced += 1;
    }
  }

  // Fashion items (freeform entries with user-entered costs)
  for (const f of state.fashionItems || []) {
    fashionSpent += f.cost;
  }

  // Programs & cyberdecks (catalog items with known costs)
  for (const p of state.programSelections || []) {
    spent += p.cost;
  }

  // Gear catalog items (GearItem shape, skip legacy strings AND programs)
  for (const g of state.character.gear || []) {
    if (typeof g !== 'string' && g.category !== 'Program') spent += g.cost;
  }

  return { spent, fashionSpent, unpriced };
}

/**
 * Money to save. Edit mode (#344, `spentAtLoad` and a saved money are finite numbers): the saved money moved by the
 * change in equipment spend since load (an added item costs its price, a removed one is refunded at the price it was
 * counted at load), clamped to [0, MAX_CHARACTER_MONEY]; unpriced items count 0 both times, so they never change it.
 * Create mode (or an edited character without saved money): `2550 - spent`; when some selections are unpriced (counted
 * as 0) it is capped at the money already in state, so an unpriced cost is never refunded (#251).
 */
export function startingMoney(state: WizardState, budget: EquipmentBudget): number {
  const saved = state.character.money;
  if (typeof state.spentAtLoad === 'number' && Number.isFinite(state.spentAtLoad)
    && typeof saved === 'number' && Number.isFinite(saved)) {
    return Math.min(MAX_CHARACTER_MONEY, Math.max(0, saved - (budget.spent - state.spentAtLoad)));
  }
  const remaining = Math.max(0, EQUIPMENT_BUDGET - budget.spent);
  if (budget.unpriced === 0) return remaining;
  const current = state.character.money;
  const held = typeof current === 'number' && Number.isFinite(current) ? Math.max(0, current) : EQUIPMENT_BUDGET;
  return Math.min(remaining, held);
}

export function getDerivedValues(stats: Partial<CharacterStats>): DerivedValues {
  const body = stats.BODY ?? 2;
  const will = stats.WILL ?? 2;
  const emp = stats.EMP ?? 2;

  const hp = 10 + 5 * Math.ceil((body + will) / 2);
  const seriouslyWoundedThreshold = Math.ceil(hp / 2);
  const deathSave = body;
  const humanity = emp * 10;

  return { hp, seriouslyWoundedThreshold, deathSave, humanity };
}

export function checkCompliance(state: WizardState): ComplianceWarning[] {
  const warnings: ComplianceWarning[] = [];
  const { character } = state;
  const stats = character.stats;
  const skills = character.skills ?? [];

  // a) Stats total
  if (stats) {
    const statsTotal = STAT_NAMES.reduce((sum, name) => sum + (stats[name] ?? 0), 0);
    if (statsTotal !== STAT_POINTS_TOTAL) {
      const diff = Math.abs(statsTotal - STAT_POINTS_TOTAL);
      const direction = statsTotal > STAT_POINTS_TOTAL ? 'over' : 'under';
      warnings.push({
        field: 'stats',
        message: `Stats total is ${statsTotal}/${STAT_POINTS_TOTAL} (${direction} by ${diff})`,
        severity: 'warning',
      });
    }

    // b) Stats range
    for (const statName of STAT_NAMES) {
      const value = stats[statName] ?? 0;
      if (value < 2) {
        warnings.push({
          field: `stats.${statName}`,
          message: `${statName} is below minimum (2)`,
          severity: 'warning',
        });
      }
      if (value > 8) {
        warnings.push({
          field: `stats.${statName}`,
          message: `${statName} exceeds maximum (8)`,
          severity: 'warning',
        });
      }
    }
  }

  // c) Skills total (every Level paid, x2 skills cost 2 points per level)
  const skillPointsUsed = skillCreationCost(skills);

  if (skillPointsUsed !== SKILL_POINTS_TOTAL) {
    const diff = Math.abs(skillPointsUsed - SKILL_POINTS_TOTAL);
    const direction = skillPointsUsed > SKILL_POINTS_TOTAL ? 'over' : 'under';
    warnings.push({
      field: 'skills',
      message: `Skill points used: ${skillPointsUsed}/${SKILL_POINTS_TOTAL} (${direction} by ${diff})`,
      severity: 'warning',
    });
  }

  // d) Basic skills minimum (2) and creation maximum (6)
  for (const skill of skills) {
    if (BASIC_SKILL_NAMES.has(skill.name) && skill.level < 2) {
      warnings.push({
        field: `skills.${skill.name}`,
        message: `Basic skill ${skill.name} is below minimum (2)`,
        severity: 'warning',
      });
    }
    if (skill.level > CREATION_MAX_SKILL_LEVEL) {
      warnings.push({
        field: `skills.${skill.name}`,
        message: `${skill.name} exceeds the creation maximum (${CREATION_MAX_SKILL_LEVEL})`,
        severity: 'warning',
      });
    }
  }

  // e) HP override
  if (stats) {
    const derived = getDerivedValues(stats);
    if (character.hp?.max !== undefined && character.hp.max !== derived.hp) {
      warnings.push({
        field: 'hp',
        message: `HP manually set to ${character.hp.max} (calculated: ${derived.hp})`,
        severity: 'info',
      });
    }

    // f) Humanity
    const empHumanity = (stats.EMP ?? 2) * 10;
    let cyberwareCost = 0;
    const cyberwareList = character.cyberware ?? [];
    for (const entry of cyberwareList) {
      if (typeof entry !== 'string') {
        cyberwareCost += entry.humanity_cost ?? 0;
      }
    }
    const expectedHumanity = empHumanity - cyberwareCost;
    if (character.humanity !== undefined && character.humanity !== expectedHumanity) {
      warnings.push({
        field: 'humanity',
        message: `Humanity manually set to ${character.humanity} (calculated: ${Math.round(expectedHumanity)})`,
        severity: 'info',
      });
    }
  }

  // g) Equipment budget (computed from selected items)
  const budget = computeEquipmentBudget(state);
  if (budget.spent > EQUIPMENT_BUDGET) {
    const excess = budget.spent - EQUIPMENT_BUDGET;
    warnings.push({
      field: 'equipmentBudget',
      message: `Equipment budget exceeded by ${excess}eb`,
      severity: 'warning',
    });
  }

  // h) Fashion budget
  if (budget.fashionSpent > FASHION_BUDGET) {
    const excess = budget.fashionSpent - FASHION_BUDGET;
    warnings.push({
      field: 'fashionBudget',
      message: `Fashion budget exceeded by ${excess}eb (unspent fashion eb are lost)`,
      severity: 'warning',
    });
  }

  // i) Selections the current catalog does not list (count only: names are catalog/user text).
  // Info only, so an empty or partial catalog never blocks Finish.
  if (budget.unpriced > 0) {
    const n = budget.unpriced;
    warnings.push({
      field: 'catalogPricing',
      message: `${n} selected item${n === 1 ? ' is' : 's are'} not in the current catalog; ${n === 1 ? 'its cost is' : 'their costs are'} not counted in the budget`,
      severity: 'info',
    });
  }

  return warnings;
}

export function getAffordabilityVariant(cost: number, remaining: number): 'default' | 'warning' | 'danger' {
  if (cost > remaining) return 'danger';           // can't afford — always red
  if (cost >= remaining * 0.75) return 'warning';  // affordable but uses ≥75% of what's left
  return 'default';
}
