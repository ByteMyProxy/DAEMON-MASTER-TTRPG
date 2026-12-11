// #251 Phase 2: wizard logic on empty, partial and full catalogs.
// Expected values come from .omc/02_plans/resolved/issue-251.md (Testing Strategy), hand-derived.
import { afterEach } from 'vitest';
import { setCatalogSnapshot } from '@shared/data/GameDataLoader';
import type { CyberpunkCharacter } from '@shared/types/character';
import {
  buildWizardStateFromCharacter,
  initialWizardState,
  wizardReducer,
  BASIC_SKILL_NAMES,
  CULTURAL_LANGUAGE,
  type WizardState,
} from './wizardState';
import {
  checkCompliance,
  computeEquipmentBudget,
  skillCreationCost,
  STAT_POINTS_TOTAL,
  SKILL_POINTS_TOTAL,
  EQUIPMENT_BUDGET,
  FASHION_BUDGET,
} from './compliance';
import { buildCharacter } from './buildCharacter';
import { mergeSkills } from './mergeSkills';
import { randomizeSkills } from './randomize';

// Validator-passing fixtures (CATALOG_VALIDATORS drops anything else)
const GHOST = { name: 'Ghost Gun', type: 'ranged', damage: '2d6', rof: 2, cost: 100, availability: 'costly' };
const KEVLAR = { name: 'Kevlar', sp: 11, covers: ['body'], penalty: 0, cost: 50, availability: 'costly' };
const GHOST_SELECTION = { name: 'Ghost Gun', type: 'ranged', damage: '2d6', ammo: 8, equipped: true };

const ONE_UNPRICED = '1 selected item is not in the current catalog; its cost is not counted in the budget';
const TWO_UNPRICED = '2 selected items are not in the current catalog; their costs are not counted in the budget';

function withGhost(state: WizardState = initialWizardState): WizardState {
  return wizardReducer(state, { type: 'ADD_WEAPON', weapon: GHOST_SELECTION });
}

function withKevlarHeadAndBody(state: WizardState): WizardState {
  let s = wizardReducer(state, { type: 'SELECT_ARMOR', slot: 'head', armorName: 'Kevlar', sp: 11 });
  s = wizardReducer(s, { type: 'SELECT_ARMOR', slot: 'body', armorName: 'Kevlar', sp: 11 });
  return s;
}

function savedCharacter(extra: Partial<CyberpunkCharacter>): CyberpunkCharacter {
  return {
    name: 'Test',
    role: 'Solo',
    stats: initialWizardState.character.stats,
    ...extra,
  } as unknown as CyberpunkCharacter;
}

afterEach(() => {
  setCatalogSnapshot({});
});

describe('computeEquipmentBudget / checkCompliance with empty and partial catalogs', () => {
  it('empty catalog: a selected weapon is unpriced, info warning only', () => {
    setCatalogSnapshot({});
    const state = withGhost();
    expect(computeEquipmentBudget(state)).toEqual({ spent: 0, fashionSpent: 0, unpriced: 1 });
    const warnings = checkCompliance(state);
    const pricing = warnings.filter((w) => w.field === 'catalogPricing');
    expect(pricing).toEqual([{ field: 'catalogPricing', severity: 'info', message: ONE_UNPRICED }]);
    expect(warnings.some((w) => w.field === 'equipmentBudget')).toBe(false);
  });

  // #473: a non-set pair in head and body is two purchases (Core Rulebook PDF p.97, p.185): 2 x 50.
  it('partial catalog: priced armor counts, missing weapon is unpriced', () => {
    setCatalogSnapshot({ armor: [KEVLAR] });
    const state = withKevlarHeadAndBody(withGhost());
    const budget = computeEquipmentBudget(state);
    expect(budget.spent).toBe(100);
    expect(budget.unpriced).toBe(1);
    expect(checkCompliance(state).filter((w) => w.field === 'catalogPricing')).toHaveLength(1);
  });

  it('full catalog: everything priced, no catalogPricing warning', () => {
    setCatalogSnapshot({ weapons: [GHOST], armor: [KEVLAR] });
    const state = withKevlarHeadAndBody(withGhost());
    const budget = computeEquipmentBudget(state);
    expect(budget.spent).toBe(200);
    expect(budget.unpriced).toBe(0);
    expect(checkCompliance(state).some((w) => w.field === 'catalogPricing')).toBe(false);
  });

  it('two unpriced items: plural message', () => {
    setCatalogSnapshot({});
    const state = withGhost(withGhost());
    expect(computeEquipmentBudget(state).unpriced).toBe(2);
    const pricing = checkCompliance(state).find((w) => w.field === 'catalogPricing');
    expect(pricing?.message).toBe(TWO_UNPRICED);
  });

  it('re-prices the same state after a snapshot change', () => {
    const state = withGhost();
    setCatalogSnapshot({});
    expect(computeEquipmentBudget(state)).toMatchObject({ spent: 0, unpriced: 1 });
    setCatalogSnapshot({ weapons: [GHOST] });
    expect(computeEquipmentBudget(state)).toMatchObject({ spent: 100, unpriced: 0 });
  });
});

describe('starting money never refunds unpriced costs', () => {
  it('edit mode, empty catalog: keeps the saved money', () => {
    setCatalogSnapshot({});
    const state = buildWizardStateFromCharacter(savedCharacter({ money: 300, weapons: [GHOST_SELECTION] }));
    expect(buildCharacter(state).money).toBe(300);
  });

  it('edit mode, full catalog: keeps the saved money when nothing changed (#344)', () => {
    setCatalogSnapshot({ weapons: [GHOST] });
    const state = buildWizardStateFromCharacter(savedCharacter({ money: 300, weapons: [GHOST_SELECTION] }));
    expect(buildCharacter(state).money).toBe(300);
  });

  it('edit mode, partial catalog', () => {
    setCatalogSnapshot({ armor: [KEVLAR] });
    const state = buildWizardStateFromCharacter(savedCharacter({
      money: 300,
      weapons: [GHOST_SELECTION],
      armor: {
        head_sp: { current: 11, max: 11 }, body_sp: { current: 11, max: 11 },
        head_name: 'Kevlar', body_name: 'Kevlar',
      },
    } as Partial<CyberpunkCharacter>));
    expect(computeEquipmentBudget(state)).toMatchObject({ spent: 100, unpriced: 1 }); // #473: two purchases
    expect(buildCharacter(state).money).toBe(300);
  });

  it('create mode, empty catalog', () => {
    setCatalogSnapshot({});
    expect(buildCharacter(withGhost()).money).toBe(2550);
  });
});

// #344: edit mode keeps money earned or spent in play and only applies the change in spend since load.
describe('edit mode money follows the change in spend (#344)', () => {
  const editState = (money: number | undefined, weapons = [GHOST_SELECTION]) =>
    buildWizardStateFromCharacter(savedCharacter({ ...(money === undefined ? {} : { money }), weapons }));

  it('no change: saved 5000 with 100eb of gear stays 5000 (was 2450)', () => {
    setCatalogSnapshot({ weapons: [GHOST], armor: [KEVLAR] });
    expect(buildCharacter(editState(5000)).money).toBe(5000);
  });

  it('adding a 50eb item: 5000 -> 4950', () => {
    setCatalogSnapshot({ weapons: [GHOST], armor: [KEVLAR] });
    const s = wizardReducer(editState(5000), { type: 'SELECT_ARMOR', slot: 'body', armorName: 'Kevlar', sp: 11 });
    expect(buildCharacter(s).money).toBe(4950);
  });

  it('removing the 100eb item: 5000 -> 5100', () => {
    setCatalogSnapshot({ weapons: [GHOST] });
    const s = wizardReducer(editState(5000), { type: 'REMOVE_WEAPON', index: 0 });
    expect(buildCharacter(s).money).toBe(5100);
  });

  it('never below 0: saved 30, adding a 50eb item', () => {
    setCatalogSnapshot({ weapons: [GHOST], armor: [KEVLAR] });
    const s = wizardReducer(editState(30), { type: 'SELECT_ARMOR', slot: 'body', armorName: 'Kevlar', sp: 11 });
    expect(buildCharacter(s).money).toBe(0);
  });

  it('an edited character without saved money keeps the creation rule (2550 - spent)', () => {
    setCatalogSnapshot({ weapons: [GHOST] });
    expect(buildCharacter(editState(undefined)).money).toBe(2450);
  });

  it('adding then removing the same item nets to the saved money', () => {
    setCatalogSnapshot({ weapons: [GHOST], armor: [KEVLAR] });
    let s = wizardReducer(editState(5000), { type: 'SELECT_ARMOR', slot: 'body', armorName: 'Kevlar', sp: 11 });
    s = wizardReducer(s, { type: 'SELECT_ARMOR', slot: 'body', armorName: null, sp: 0 });
    expect(buildCharacter(s).money).toBe(5000);
  });

  it('a non-finite saved money falls back to the creation rule', () => {
    setCatalogSnapshot({ weapons: [GHOST] });
    expect(buildCharacter(editState(Number.NaN)).money).toBe(2450);
  });

  it('a refund never exceeds the server cap (MAX_CHARACTER_MONEY = 100000000)', () => {
    setCatalogSnapshot({ weapons: [GHOST] });
    const s = wizardReducer(editState(100_000_000), { type: 'REMOVE_WEAPON', index: 0 });
    expect(buildCharacter(s).money).toBe(100_000_000);
  });

  it('spentAtLoad survives reducer actions and is never part of the saved character', () => {
    setCatalogSnapshot({ weapons: [GHOST], armor: [KEVLAR] });
    let s = editState(5000);
    expect(s.spentAtLoad).toBe(100);
    s = wizardReducer(s, { type: 'SET_CHARACTER', character: { ...s.character, name: 'Renamed' } });
    s = wizardReducer(s, { type: 'SELECT_ARMOR', slot: 'body', armorName: 'Kevlar', sp: 11 });
    s = wizardReducer(s, { type: 'REMOVE_WEAPON', index: 0 });
    expect(s.spentAtLoad).toBe(100);
    expect(buildCharacter(s)).not.toHaveProperty('spentAtLoad');
  });

  it('documented limitation: an item priced only after load is charged at its new price', () => {
    setCatalogSnapshot({});
    const s = editState(5000);
    expect(s.spentAtLoad).toBe(0);
    setCatalogSnapshot({ weapons: [GHOST] });
    expect(buildCharacter(s).money).toBe(4900);
  });

  it('create mode is unchanged (2550 - spent)', () => {
    setCatalogSnapshot({ weapons: [GHOST] });
    expect(buildCharacter(withGhost()).money).toBe(2450);
  });
});

describe('edit-mode program round trip with an empty program catalog', () => {
  it('keeps a saved program that the catalog does not list', () => {
    setCatalogSnapshot({});
    const state = buildWizardStateFromCharacter(savedCharacter({
      gear: [{ name: 'Sword', cost: 100, category: 'Program' }],
    }));
    expect(state.programSelections).toEqual([{ name: 'Sword', cost: 100, type: 'unknown', slot_cost: 1 }]);
    expect((state.character.gear ?? []).some((g) => typeof g !== 'string' && g.category === 'Program')).toBe(false);
    // #473: programs are priced from the catalog (the saved cost is never read): unlisted -> unpriced, spends 0.
    expect(computeEquipmentBudget(state)).toMatchObject({ spent: 0, unpriced: 1 });
    const programRows = (buildCharacter(state).gear ?? []).filter(
      (g) => typeof g !== 'string' && g.category === 'Program',
    );
    expect(programRows).toEqual([{ name: 'Sword', cost: 100, category: 'Program' }]);
  });
});

describe('randomizeSkills with an empty skill catalog', () => {
  it('raises all 13 basics to 6 and leaves the cultural language at 4', () => {
    setCatalogSnapshot({});
    const merged = mergeSkills([], initialWizardState.character.skills ?? []);
    const result = randomizeSkills(merged, {});
    expect(result).toHaveLength(14);
    for (const skill of result) {
      if (BASIC_SKILL_NAMES.has(skill.name)) expect(skill.level).toBe(6);
    }
    expect(result.find((s) => s.name === CULTURAL_LANGUAGE.name)?.level).toBe(4);
    expect(skillCreationCost(result)).toBe(78);
  });
});

describe('creation budgets are unchanged', () => {
  it('62 stat points, 86 skill points, 2550eb equipment, 800eb fashion', () => {
    expect(STAT_POINTS_TOTAL).toBe(62);
    expect(SKILL_POINTS_TOTAL).toBe(86);
    expect(EQUIPMENT_BUDGET).toBe(2550);
    expect(FASHION_BUDGET).toBe(800);
  });
});
