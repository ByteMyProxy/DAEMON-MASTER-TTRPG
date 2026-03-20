import type { WizardState } from './wizardState';
import type { CyberpunkCharacter, GearItem } from '@shared/types/character';
import { getDerivedValues, computeEquipmentBudget, EQUIPMENT_BUDGET } from './compliance';

/** Trim whitespace and enforce max length on freeform text before API submission. */
function sanitizeText(value: string | undefined, maxLength: number): string | undefined {
  if (!value) return value;
  return value.trim().slice(0, maxLength);
}

/**
 * Build a complete CyberpunkCharacter from wizard state for API submission.
 * Fills in derived values (HP, death save, humanity) unless manually overridden,
 * calculates remaining money, and filters out zero-level skills.
 */
export function buildCharacter(state: WizardState): CyberpunkCharacter {
  const { character } = state;
  const stats = character.stats ?? {};
  const derived = getDerivedValues(stats);

  // Calculate remaining equipment budget (fashion budget is use-it-or-lose-it)
  const budget = computeEquipmentBudget(state);
  const moneyRemaining = Math.max(0, EQUIPMENT_BUDGET - budget.spent);

  // Calculate humanity: EMP × 10 minus total cyberware humanity cost
  let cyberwareCost = 0;
  for (const c of character.cyberware ?? []) {
    if (typeof c !== 'string') {
      cyberwareCost += c.humanity_cost ?? 0;
    }
  }
  const baseEmp = stats.EMP ?? 2;
  const calculatedHumanity = baseEmp * 10 - cyberwareCost;

  // CPR rule: effective EMP = floor(currentHumanity / 10)
  const effectiveEmp = Math.max(0, Math.floor(calculatedHumanity / 10));

  return {
    name: sanitizeText(character.name, 100) ?? '',
    role: character.role ?? 'Solo',
    handle: sanitizeText(character.handle, 100) || undefined,
    stats: effectiveEmp !== baseEmp
      ? { ...character.stats, EMP: effectiveEmp }
      : character.stats,
    hp: character.hp ?? { current: derived.hp, max: derived.hp },
    humanity: character.humanity ?? calculatedHumanity,
    death_save: character.death_save ?? derived.deathSave,
    skills: (character.skills ?? []).filter((s) => s.level > 0),
    cyberware: character.cyberware,
    gear: [
      ...(character.gear ?? [])
        .filter(g => typeof g === 'string' || g.category !== 'Program')
        .map(g => typeof g === 'string'
          ? g.trim().slice(0, 200)
          : ({ name: g.name.trim().slice(0, 200), cost: g.cost, category: g.category.trim().slice(0, 100) } satisfies GearItem)),
      ...state.programSelections.map(p => ({ name: p.name.trim().slice(0, 200), cost: p.cost, category: 'Program' }) satisfies GearItem),
    ],
    fashion: state.fashionItems.length > 0
      ? state.fashionItems.map(f => ({ name: f.name.trim().slice(0, 200), cost: f.cost }))
      : undefined,
    weapons: character.weapons,
    armor: character.armor,
    money: moneyRemaining,
    lifepath: sanitizeText(character.lifepath, 5000) || undefined,
    role_ability_rank: character.role_ability_rank,
  };
}
