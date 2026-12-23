import type { WizardState } from './wizardState';
import type { CyberpunkCharacter } from '@shared/types/character';
import { DEFAULT_CREATION_METHOD, guidedMethod } from '@shared/data/creationMethods';
import { DEFAULT_STAT_RANK } from '@shared/data/creationRules';
import { nativeLanguageSkill } from '@shared/data/culturalOrigin';
import { readLifepath } from '@shared/data/lifepath';
import { withKit } from './kitState';
import { computeEquipmentBudget, startingMoney, creationPurchasePayload } from './compliance';

/** Trim whitespace and enforce max length on freeform text before API submission. */
function sanitizeText(value: string | undefined, maxLength: number): string | undefined {
  if (!value) return value;
  return value.trim().slice(0, maxLength);
}

/**
 * Build a complete CyberpunkCharacter from wizard state for API submission.
 * Fills in Humanity unless manually overridden; the maximum HP and the Death Save are the server's (#487), so neither is sent;
 * calculates remaining money, and filters out zero-level skills.
 */
export function buildCharacter(state: WizardState): CyberpunkCharacter {
  const { character } = withKit(state);
  const stats = character.stats ?? {};

  // Calculate remaining equipment budget (fashion budget is use-it-or-lose-it)
  const budget = computeEquipmentBudget(state);
  const moneyRemaining = startingMoney(state, budget);
  // The gear/fashion lists compliance priced (one shape, so the wizard money matches the server seed).
  const purchases = creationPurchasePayload(state);

  // Calculate humanity: EMP × 10 minus total cyberware humanity cost
  let cyberwareCost = 0;
  for (const c of character.cyberware ?? []) {
    if (typeof c !== 'string') {
      cyberwareCost += c.humanity_cost ?? 0;
    }
  }
  const baseEmp = stats.EMP ?? 2;
  const calculatedHumanity = baseEmp * 10 - cyberwareCost;

  return {
    name: sanitizeText(character.name, 100) ?? '',
    role: character.role ?? 'Solo',
    handle: sanitizeText(character.handle, 100) || undefined,
    // stats.EMP is always the BASE value (never mutated by cyberware).
    // Effective EMP is derived at render time: floor(currentHumanity / 10).
    stats: character.stats,
    creation_method: character.creation_method === DEFAULT_CREATION_METHOD ? undefined : character.creation_method,
    stat_rank: character.stat_rank === DEFAULT_STAT_RANK ? undefined : character.stat_rank,
    kit_choices: guidedMethod(character.creation_method) ? character.kit_choices : undefined,
    // A region alone (no language yet, edit mode) is not saved.
    cultural_origin: nativeLanguageSkill(character.cultural_origin?.language) ? character.cultural_origin : undefined,
    patron: purchases.patron,
    humanity: character.humanity ?? calculatedHumanity,
    skills: (character.skills ?? []).filter((s) => s.level > 0),
    cyberware: purchases.cyberware,
    // #473: `cost` (and `money` below) stay in the payload because the Ajv schema requires them, but the server
    // ignores them at creation: it prices every purchase from the catalog and sets the cash itself.
    gear: purchases.gear,
    fashion: purchases.fashion,
    weapons: character.weapons,
    armor: character.armor,
    money: moneyRemaining,
    lifepath: sanitizeText(character.lifepath, 5000) || undefined,
    lifepath_record: readLifepath(character.lifepath_record),
    role_ability_rank: character.role_ability_rank,
  };
}
