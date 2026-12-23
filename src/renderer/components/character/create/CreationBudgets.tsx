import { BudgetTracker } from './BudgetTracker';
import { PATRON_CYBERWARE_BUDGET, wizardMoney, type EquipmentBudget } from './compliance';
import { activeGuidedMethod, type WizardState } from './wizardState';

/** The money left at creation: the two budgets, or a guided character's extra cash (#486), and a patron's money. */
export function CreationBudgets({ state, budget, equipmentOnly }: { state: WizardState; budget: EquipmentBudget; equipmentOnly?: boolean }) {
  const money = wizardMoney(state);
  const label = activeGuidedMethod(state) ? 'Extra Cash' : 'Equipment Budget';
  return (
    <div className={equipmentOnly || money.fashion === 0 ? 'space-y-2' : 'grid grid-cols-2 gap-2'}>
      <BudgetTracker label={label} budget={money.equipment} spent={budget.spent} />
      {!equipmentOnly && money.fashion > 0 && <BudgetTracker label="Fashion Budget" budget={money.fashion} spent={budget.fashionSpent} />}
      {!equipmentOnly && budget.patronSpent !== undefined && (
        <BudgetTracker label="Patron Budget (cyberware only)" budget={PATRON_CYBERWARE_BUDGET} spent={budget.patronSpent} />
      )}
    </div>
  );
}
