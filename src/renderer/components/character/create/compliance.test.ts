import { describe, it, expect } from 'vitest';
import { getAffordabilityVariant, computeEquipmentBudget, EQUIPMENT_BUDGET } from './compliance';
import type { WizardState } from './wizardState';
import { initialWizardState } from './wizardState';

// ── getAffordabilityVariant ─────────────────────────────────────────────────

describe('getAffordabilityVariant', () => {
  it('returns default when cost is affordable and uses less than 75% of remaining', () => {
    expect(getAffordabilityVariant(100, 500)).toBe('default');   // 20% of remaining
    expect(getAffordabilityVariant(374, 500)).toBe('default');   // just under 75%
  });

  it('returns warning when cost is affordable but uses ≥75% of remaining', () => {
    // 500 * 0.75 = 375 → costs 375–500 with remaining=500 are warning
    expect(getAffordabilityVariant(375, 500)).toBe('warning');
    expect(getAffordabilityVariant(500, 500)).toBe('warning');
  });

  it('returns danger when cost exceeds remaining (cannot afford)', () => {
    expect(getAffordabilityVariant(501, 500)).toBe('danger');
    expect(getAffordabilityVariant(100, 80)).toBe('danger');   // Urban Flash Hat case
    expect(getAffordabilityVariant(9999, 500)).toBe('danger');
  });
});

// ── computeEquipmentBudget — GearItem cost accounting ──────────────────────

function makeState(overrides: Partial<WizardState> = {}): WizardState {
  return { ...initialWizardState, ...overrides };
}

describe('computeEquipmentBudget — GearItem handling', () => {
  it('sums GearItem costs into equipment budget', () => {
    const state = makeState({
      character: {
        ...initialWizardState.character,
        gear: [
          { name: 'Rope', cost: 10, category: 'gear' },
          { name: 'Flashlight', cost: 25, category: 'gear' },
        ],
      },
    });
    const { spent } = computeEquipmentBudget(state);
    expect(spent).toBe(35);
  });

  it('excludes GearItems with category Program from equipment budget (counted via programSelections)', () => {
    const state = makeState({
      character: {
        ...initialWizardState.character,
        gear: [
          { name: 'Sword & Shield', cost: 500, category: 'Program' },
          { name: 'Rope', cost: 15, category: 'gear' },
        ],
      },
    });
    const { spent } = computeEquipmentBudget(state);
    // Only 'Rope' should count — Program is excluded
    expect(spent).toBe(15);
  });

  it('skips legacy string gear entries (no cost)', () => {
    const state = makeState({
      character: {
        ...initialWizardState.character,
        gear: ['OldStringItem', { name: 'Medkit', cost: 50, category: 'gear' }],
      },
    });
    const { spent } = computeEquipmentBudget(state);
    expect(spent).toBe(50);
  });

  it('does not double-count programs already in programSelections', () => {
    const state = makeState({
      character: {
        ...initialWizardState.character,
        gear: [
          { name: 'Sword & Shield', cost: 500, category: 'Program' },
        ],
      },
      programSelections: [{ name: 'Sword & Shield', cost: 500, type: 'attacker', slot_cost: 1 }],
    });
    const { spent } = computeEquipmentBudget(state);
    // Program counted once via programSelections, GearItem with category='Program' skipped
    expect(spent).toBe(500);
  });
});

// ── buildCharacter — gear serialisation ────────────────────────────────────

import { buildCharacter } from './buildCharacter';

describe('buildCharacter — gear and fashion', () => {
  it('serialises GearItem entries into gear array', () => {
    const state = makeState({
      character: {
        ...initialWizardState.character,
        gear: [{ name: 'Grappling Hook', cost: 80, category: 'gear' }],
      },
    });
    const char = buildCharacter(state);
    expect(char.gear).toContainEqual({ name: 'Grappling Hook', cost: 80, category: 'gear' });
  });

  it('appends programSelections as GearItems with category Program', () => {
    const state = makeState({
      programSelections: [{ name: 'Sword & Shield', cost: 500, type: 'attacker', slot_cost: 1 }],
    });
    const char = buildCharacter(state);
    expect(char.gear).toContainEqual({ name: 'Sword & Shield', cost: 500, category: 'Program' });
  });

  it('excludes Program GearItems from gear when programSelections handles them', () => {
    const state = makeState({
      character: {
        ...initialWizardState.character,
        gear: [{ name: 'Sword & Shield', cost: 500, category: 'Program' }],
      },
      programSelections: [{ name: 'Sword & Shield', cost: 500, type: 'attacker', slot_cost: 1 }],
    });
    const char = buildCharacter(state);
    // Should appear exactly once (from programSelections, not duplicated from gear)
    const count = (char.gear ?? []).filter(
      (g) => typeof g !== 'string' && g.name === 'Sword & Shield'
    ).length;
    expect(count).toBe(1);
  });

  it('serialises fashionItems into fashion property', () => {
    const state = makeState({
      fashionItems: [{ name: 'Mirrorshades', cost: 50 }],
    });
    const char = buildCharacter(state);
    expect(char.fashion).toEqual([{ name: 'Mirrorshades', cost: 50 }]);
  });

  it('omits fashion property when fashionItems is empty', () => {
    const state = makeState({ fashionItems: [] });
    const char = buildCharacter(state);
    expect(char.fashion).toBeUndefined();
  });

  it('calculates starting money as EQUIPMENT_BUDGET minus spent', () => {
    const state = makeState({
      character: {
        ...initialWizardState.character,
        gear: [{ name: 'Rope', cost: 50, category: 'gear' }],
      },
    });
    const char = buildCharacter(state);
    expect(char.money).toBe(EQUIPMENT_BUDGET - 50);
  });
});
