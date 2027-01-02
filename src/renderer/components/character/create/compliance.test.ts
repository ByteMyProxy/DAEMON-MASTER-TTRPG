import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import {
  ARM_DECK_TEXT, getAffordabilityVariant, computeEquipmentBudget, EQUIPMENT_BUDGET, blockingErrors, fashionMoneyLeft, findCatalogByName, startingMoney,
} from './compliance';
import {
  SYNTHETIC_CORE, SYN_BODY_ARMOR, SYN_CYBER_FOUNDATION, SYN_FASHION, SYN_GEAR, SYN_GEAR_2, SYN_HEAD_ARMOR,
  SYN_PROGRAM_BOOSTER, SYN_SHIELD, SYN_VEHICLE, SYN_WEAPON_PISTOL,
} from '@shared/data/__fixtures__/syntheticCatalog';
import type { WizardState } from './wizardState';
import { buildWizardStateFromCharacter, initialWizardState } from './wizardState';
import { legalBuild, legalStats } from '@shared/data/__fixtures__/legalCharacter';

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

// ── computeEquipmentBudget — catalog pricing (#473) ───────────────────────

/** The wizard's start with STATs, skills and rank that pass the creation limits (#480). */
const NEW_CHARACTER = { ...initialWizardState.character, name: '[EXAMPLE] Vex', role: 'Solo' as const, ...legalBuild() };

function makeState(overrides: Partial<WizardState> = {}): WizardState {
  return { ...initialWizardState, character: NEW_CHARACTER, ...overrides };
}

// The shared synthetic catalog (invented rows only, writeSyntheticCore's SYNTHETIC_CORE), hydrated as the snapshot.
const SYN_SNAPSHOT = {
  gear: SYNTHETIC_CORE.gear, programs: SYNTHETIC_CORE.programs, fashion: SYNTHETIC_CORE.fashion,
  weapons: SYNTHETIC_CORE.weapons, armor: SYNTHETIC_CORE.armor, cyberware: SYNTHETIC_CORE.cyberware,
};
const withGear = (gear: WizardState['character']['gear']) => makeState({ character: { ...NEW_CHARACTER, gear } });

describe('computeEquipmentBudget — catalog pricing (#473)', () => {
  beforeEach(() => {
    setCatalogSnapshot(SYN_SNAPSHOT);
  });
  afterEach(() => {
    setCatalogSnapshot({});
  });

  it('a gear entry is priced from the catalog, never its client cost: Pocket Lamp cost 999 counts 20', () => {
    expect(computeEquipmentBudget(withGear([{ name: SYN_GEAR.name, cost: 999, category: 'Tools' }]))).toEqual({
      spent: SYN_GEAR.cost, fashionSpent: 0, unpriced: 0,
    });
    expect(SYN_GEAR.cost).toBe(20);
  });

  it('an unknown gear name counts unpriced 1 and spends 0', () => {
    expect(computeEquipmentBudget(withGear([{ name: '[EXAMPLE] Nowhere Widget', cost: 500, category: 'Tools' }]))).toEqual({
      spent: 0, fashionSpent: 0, unpriced: 1,
    });
  });

  it('a fashion item with cost 0 adds its catalog price to fashionSpent', () => {
    const state = makeState({ fashionItems: [{ name: SYN_FASHION.name, cost: 0 }] });
    expect(computeEquipmentBudget(state)).toEqual({ spent: 0, fashionSpent: SYN_FASHION.cost, unpriced: 0 });
  });

  it('programs are priced from the catalog; Program gear rows are skipped (counted via programSelections)', () => {
    const state = makeState({
      character: { ...NEW_CHARACTER, gear: [{ name: 'Glimmerscan', cost: 1, category: 'Program' }] },
      programSelections: [{ name: 'Glimmerscan', cost: 1, type: 'booster', slot_cost: 1 }],
    });
    expect(computeEquipmentBudget(state).spent).toBe(SYN_PROGRAM_BOOSTER.cost);
  });

  it('legacy string gear is skipped', () => {
    expect(computeEquipmentBudget(withGear(['OldStringItem', { name: SYN_GEAR_2.name, cost: 0, category: 'Tools' }])).spent)
      .toBe(SYN_GEAR_2.cost);
  });

  it('one mixed-case name per bucket is priced like the catalog row', () => {
    const state = makeState({
      character: {
        ...NEW_CHARACTER,
        gear: [{ name: 'pOCKET lAMP', cost: 0, category: 'Tools' }],
        weapons: [{ name: SYN_WEAPON_PISTOL.name.toUpperCase(), type: 'ranged', damage: '1d6', equipped: true }],
        cyberware: [{ name: SYN_CYBER_FOUNDATION.name.toLowerCase(), type: 'neuralware', humanity_cost: 0 }],
      },
      armorSelections: { head: SYN_HEAD_ARMOR.name.toUpperCase(), body: SYN_BODY_ARMOR.name.toLowerCase() },
      programSelections: [{ name: 'glimmerSCAN', cost: 0, type: 'booster', slot_cost: 1 }],
      fashionItems: [{ name: SYN_FASHION.name.toUpperCase(), cost: 0 }],
    });
    expect(computeEquipmentBudget(state)).toEqual({
      spent: SYN_GEAR.cost + SYN_WEAPON_PISTOL.cost + SYN_CYBER_FOUNDATION.cost + SYN_HEAD_ARMOR.cost + SYN_BODY_ARMOR.cost
        + SYN_PROGRAM_BOOSTER.cost,
      fashionSpent: SYN_FASHION.cost,
      unpriced: 0,
    });
  });

  it('findCatalogByName: case-insensitive exact name, first row wins', () => {
    const rows = [{ name: 'Dup', n: 1 }, { name: 'DUP', n: 2 }];
    expect(findCatalogByName(rows, 'dup')?.n).toBe(1);
    expect(findCatalogByName(rows, 'Du')).toBeUndefined();
  });

  it('findCatalogByName and the wizard price match the canonical name (NFKC, trim), like getItemByKey', () => {
    const fullwidth = SYN_CYBER_FOUNDATION.name.replace(/[!-~]/g, ch => String.fromCharCode(ch.charCodeAt(0) + 0xfee0));
    expect(findCatalogByName([{ name: 'Dup', n: 1 }], ' dup ')?.n).toBe(1);
    expect(findCatalogByName(SYNTHETIC_CORE.cyberware, fullwidth)?.name).toBe(SYN_CYBER_FOUNDATION.name);
    for (const name of [`${SYN_CYBER_FOUNDATION.name} `, fullwidth]) {
      const state = makeState({
        character: { ...NEW_CHARACTER, cyberware: [{ name, type: 'neuralware', humanity_cost: 0, active: true }] },
      });
      expect(computeEquipmentBudget(state)).toEqual({ spent: SYN_CYBER_FOUNDATION.cost, fashionSpent: 0, unpriced: 0 });
    }
  });

  it('armor: a non-set same-name pair is 2 charges, an is_set pair 1', () => {
    const SET = { name: '[EXAMPLE] Weave Suit', sp: 4, covers: ['head', 'body'], is_set: true, penalty: 0, cost: 70, availability: 'costly' };
    setCatalogSnapshot({ ...SYN_SNAPSHOT, armor: [...SYNTHETIC_CORE.armor, SET] });
    const pair = makeState({ armorSelections: { head: SYN_BODY_ARMOR.name, body: SYN_BODY_ARMOR.name } });
    expect(computeEquipmentBudget(pair).spent).toBe(2 * SYN_BODY_ARMOR.cost);
    const set = makeState({ armorSelections: { head: SET.name, body: SET.name } });
    expect(computeEquipmentBudget(set).spent).toBe(SET.cost);
  });
});

describe('computeEquipmentBudget uses the server seed rules (#473)', () => {
  beforeEach(() => {
    setCatalogSnapshot(SYN_SNAPSHOT);
  });
  afterEach(() => {
    setCatalogSnapshot({});
  });

  it('a gear entry whose name exists only as a program is priced from the program row (server bucket order)', () => {
    expect(SYNTHETIC_CORE.gear.some(g => g.name === SYN_PROGRAM_BOOSTER.name)).toBe(false);
    expect(computeEquipmentBudget(withGear([{ name: SYN_PROGRAM_BOOSTER.name, cost: 0, category: 'Tools' }]))).toEqual({
      spent: SYN_PROGRAM_BOOSTER.cost, fashionSpent: 0, unpriced: 0,
    });
  });

  it('a catalog shield in the body or head slot is not charged (the seed skips it); as the shield it is', () => {
    expect(computeEquipmentBudget(makeState({ armorSelections: { body: SYN_SHIELD.name } }))).toEqual({
      spent: 0, fashionSpent: 0, unpriced: 0,
    });
    expect(computeEquipmentBudget(makeState({ armorSelections: { head: SYN_SHIELD.name } })).spent).toBe(0);
    expect(computeEquipmentBudget(makeState({ armorSelections: { shield: SYN_SHIELD.name } })).spent).toBe(SYN_SHIELD.cost);
  });

  it('a shield name the catalog lacks counts unpriced 1 (the server refuses that create)', () => {
    expect(computeEquipmentBudget(makeState({ armorSelections: { shield: '[EXAMPLE] Nowhere Board' } }))).toEqual({
      spent: 0, fashionSpent: 0, unpriced: 1,
    });
  });
});

describe('a vehicle name is priced like the server prices it (#669)', () => {
  const BIKE = { ...SYN_VEHICLE, name: '[EXAMPLE] Scrap Bike', cost: 900 };
  const YACHT = { ...SYN_VEHICLE, name: '[EXAMPLE] Yacht', cost: 90000 };
  const BARGE = { ...SYN_VEHICLE, name: '[EXAMPLE] Barge Cabin', cost: 100, per_room: true };
  const LODGE = { ...SYN_VEHICLE, name: '[EXAMPLE] Lodge Van', cost: 100, description: 'Priced per room.' };
  const DOUBLE = { ...SYN_VEHICLE, name: SYN_GEAR.name, cost: 700 };
  const vehicles = [BIKE, YACHT, BARGE, LODGE, DOUBLE];
  const entry = (name: string) => ({ name, cost: 1, category: 'Tools' });
  /** `getItemByKey` over the same rows, as the server resolves them. */
  const serverLookup: CreationLookup = (key) => {
    const [category, name] = [key.slice(0, key.indexOf(':')), key.slice(key.indexOf(':') + 1).toLowerCase()];
    const rows = ({ ...SYN_SNAPSHOT, vehicles } as Record<string, readonly { name: string }[]>)[category] ?? [];
    const item = rows.find(r => r.name.toLowerCase() === name);
    return item ? { item: item as unknown as Record<string, unknown>, catalogCategory: category } : undefined;
  };
  beforeEach(() => { setCatalogSnapshot({ ...SYN_SNAPSHOT, vehicles }); });
  afterEach(() => { setCatalogSnapshot({}); });

  it.each([BIKE.name, SYN_GEAR.name, '[EXAMPLE] Nothing'])('%s costs what the server charges', (name) => {
    const gear = [entry(name)];
    const server = creationTotals(resolveCreationPurchases({ gear } as unknown as CyberpunkCharacter, serverLookup)).equipment;
    expect(computeEquipmentBudget(withGear(gear)).spent).toBe(server);
  });

  it('the prices are 900 for the vehicle, the gear price for a name in both lists', () => {
    expect(computeEquipmentBudget(withGear([entry(BIKE.name)]))).toEqual({ spent: 900, fashionSpent: 0, unpriced: 0 });
    expect(computeEquipmentBudget(withGear([entry(SYN_GEAR.name)])).spent).toBe(SYN_GEAR.cost);
  });

  it('a vehicle over the budget blocks Finish', () => {
    expect(blockingErrors(checkCompliance(withGear([entry(YACHT.name)]))).map(w => w.field)).toEqual(['equipmentBudget']);
  });

  it.each([BARGE.name, LODGE.name])('%s never throws, is not counted and blocks Finish with the server text', (name) => {
    const state = withGear([entry(name)]);
    expect(computeEquipmentBudget(state)).toEqual({ spent: 0, fashionSpent: 0, unpriced: 0, perRoom: true });
    const warnings = checkCompliance(state);
    expect(blockingErrors(warnings)).toEqual([{ field: 'vehiclePurchase', message: VEHICLE_ERRORS.CREATION, severity: 'error' }]);
    expect(warnings.some(w => w.field === 'catalogPricing')).toBe(false);
  });

  it('a name nothing lists stays unpriced next to a per-room vehicle', () => {
    expect(computeEquipmentBudget(withGear([entry(BARGE.name), entry('[EXAMPLE] Nothing')])).unpriced).toBe(1);
  });

  it('edit mode has no vehicle warning', () => {
    expect(checkCompliance({ ...withGear([entry(BARGE.name)]), editing: true }).some(w => w.field === 'vehiclePurchase')).toBe(false);
  });
});

describe('a shield the catalog lacks blocks Finish in create mode only (#473)', () => {
  beforeEach(() => {
    setCatalogSnapshot(SYN_SNAPSHOT);
  });
  afterEach(() => {
    setCatalogSnapshot({});
  });
  const shieldWarnings = (o: Partial<WizardState>) => checkCompliance(makeState(o)).filter(w => w.field === 'shield');

  it('create mode: an unknown shield is an error that blockingErrors returns, with the server text', () => {
    const warnings = checkCompliance(makeState({ armorSelections: { shield: '[EXAMPLE] Nowhere Board' } }));
    const blocking = blockingErrors(warnings);
    expect(blocking).toEqual([{ field: 'shield', message: UNKNOWN_SHIELD_ERROR, severity: 'error' }]);
  });

  it('edit mode: the same shield raises nothing (#658)', () => {
    const warnings = checkCompliance(makeState({ armorSelections: { shield: '[EXAMPLE] Nowhere Board' }, editing: true }));
    expect(warnings.filter(w => w.field === 'shield' || w.field === 'catalogPricing')).toEqual([]);
  });

  it('a catalog shield (any case) or no shield raises nothing', () => {
    expect(shieldWarnings({ armorSelections: { shield: SYN_SHIELD.name.toUpperCase() } })).toEqual([]);
    expect(shieldWarnings({})).toEqual([]);
  });
});

describe('budget overruns block Finish in create mode only (#473)', () => {
  const PRICEY = { name: '[EXAMPLE] Gold Lamp', category: 'Tools', cost: 2560, availability: 'luxury', description: 'Invented.' };
  const COAT = { name: '[EXAMPLE] Gold Coat', category: 'Jacket', style: '[EXAMPLE] Gilt', cost: 810, availability: 'luxury' };
  beforeEach(() => {
    setCatalogSnapshot({ ...SYN_SNAPSHOT, gear: [...SYNTHETIC_CORE.gear, PRICEY], fashion: [...SYNTHETIC_CORE.fashion, COAT] });
  });
  afterEach(() => {
    setCatalogSnapshot({});
  });
  const over = (o: Partial<WizardState> = {}) => makeState({
    character: { ...NEW_CHARACTER, gear: [{ name: PRICEY.name, cost: 0, category: 'Tools' }] },
    ...o,
  });
  const budgetWarnings = (state: WizardState) => checkCompliance(state).filter(w => w.field.endsWith('Budget'));

  it('create mode at 2560 spent: one equipmentBudget error, one blocking error', () => {
    const state = over();
    expect(computeEquipmentBudget(state).spent).toBe(2560);
    const w = budgetWarnings(state);
    expect(w).toEqual([{ field: 'equipmentBudget', message: 'Equipment budget exceeded by 10eb', severity: 'error' }]);
    expect(blockingErrors(checkCompliance(state))).toHaveLength(1);
  });

  it('the same state in edit mode: no budget warning (#658)', () => {
    expect(budgetWarnings(over({ editing: true, fashionItems: [{ name: COAT.name, cost: 0 }] }))).toEqual([]);
  });

  it('#481: fashion 810 costs 10 of the equipment budget: a note, nothing blocks', () => {
    const state = makeState({ fashionItems: [{ name: COAT.name, cost: 0 }] });
    const budget = computeEquipmentBudget(state);
    expect(budget).toEqual({ spent: 10, fashionSpent: 800, spill: 10, unpriced: 0 });
    expect(startingMoney(state, budget)).toBe(2540);
    expect(fashionMoneyLeft(state, budget)).toBe(2540);
    expect(blockingErrors(checkCompliance(state))).toEqual([]);
    expect(checkCompliance(state)).toEqual([
      { field: 'fashionSpill', message: '10eb of fashion is over the fashion budget and paid from the equipment budget', severity: 'info' },
    ]);
  });

  it('#481: fashion the two budgets cannot pay is one blocking equipmentBudget error', () => {
    const state = makeState({ fashionItems: Array.from({ length: 5 }, () => ({ name: COAT.name, cost: 0 })) });
    expect(blockingErrors(checkCompliance(state))).toEqual([
      { field: 'equipmentBudget', message: 'Equipment budget exceeded by 700eb', severity: 'error' },
    ]);
  });
});

describe('rank of character (#482)', () => {
  it('sends a chosen rank, not the starting one, and keeps it through edit mode', () => {
    const build = (stat_rank?: 'starting' | 'major_hero') =>
      buildCharacter(makeState({ character: { ...initialWizardState.character, stat_rank } }));
    expect(build().stat_rank).toBeUndefined();
    expect(build('starting').stat_rank).toBeUndefined();
    expect(build('major_hero').stat_rank).toBe('major_hero');
    expect(buildCharacter(buildWizardStateFromCharacter(build('major_hero'))).stat_rank).toBe('major_hero');
  });
});

// ── buildCharacter — gear serialisation ────────────────────────────────────

import { buildCharacter } from './buildCharacter';

describe('buildCharacter — gear and fashion', () => {
  it('serialises GearItem entries into gear array', () => {
    const state = makeState({
      character: {
        ...NEW_CHARACTER,
        gear: [{ name: 'Grappling Hook', cost: 80, category: 'gear' }],
      },
    });
    const char = buildCharacter(state);
    expect(char.gear).toContainEqual({ name: 'Grappling Hook', cost: 80, category: 'gear', quantity: 1 });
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
        ...NEW_CHARACTER,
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

  it('calculates starting money as EQUIPMENT_BUDGET minus the catalog spend', () => {
    setCatalogSnapshot({ gear: SYNTHETIC_CORE.gear });
    const state = makeState({
      character: {
        ...NEW_CHARACTER,
        gear: [{ name: SYN_GEAR_2.name, cost: 1, category: 'Tools' }],
      },
    });
    const char = buildCharacter(state);
    expect(char.money).toBe(EQUIPMENT_BUDGET - SYN_GEAR_2.cost);
    setCatalogSnapshot({});
  });
});

// ── Character-creation skill points (Complete Package, Core Rulebook) ──────

import { checkCompliance, skillCreationCost, SKILL_POINTS_TOTAL } from './compliance';
import { nextSkillLevel, CULTURAL_LANGUAGE, BASIC_SKILLS } from './wizardState';
import { setCatalogSnapshot } from '@shared/data/GameDataLoader';
import type { CharacterSkill, CyberpunkCharacter } from '@shared/types/character';
import type { Skill } from '@shared/types/gamedata';

// Synthetic catalog (names/stats/multipliers only); Autofire and Martial Arts are (x2).
function catalogRow(name: string, stat: string, category: Skill['category'], cost_multiplier?: number): Skill {
  return { name, stat, category, description: 'x', ...(cost_multiplier ? { cost_multiplier } : {}) };
}
const SKILL_CATALOG: Skill[] = [
  catalogRow('Athletics', 'DEX', 'body'), catalogRow('Brawling', 'DEX', 'fighting'),
  catalogRow('Concentration', 'WILL', 'awareness'), catalogRow('Conversation', 'EMP', 'social'),
  catalogRow('Education', 'INT', 'education'), catalogRow('Evasion', 'DEX', 'fighting'),
  catalogRow('First Aid', 'TECH', 'technique'), catalogRow('Human Perception', 'EMP', 'social'),
  catalogRow('Language', 'INT', 'education'), catalogRow('Local Expert', 'INT', 'education'),
  catalogRow('Perception', 'INT', 'awareness'), catalogRow('Persuasion', 'COOL', 'social'),
  catalogRow('Stealth', 'DEX', 'body'), catalogRow('Autofire', 'REF', 'ranged_weapon', 2),
  catalogRow('Handgun', 'REF', 'ranged_weapon'), catalogRow('Interrogation', 'COOL', 'social'),
  catalogRow('Melee Weapon', 'DEX', 'fighting'), catalogRow('Resist Torture/Drugs', 'WILL', 'body'),
  catalogRow('Shoulder Arms', 'REF', 'ranged_weapon'), catalogRow('Tactics', 'INT', 'education'),
  catalogRow('Martial Arts', 'DEX', 'fighting', 2),
];

function sk(name: string, level: number, stat = 'INT'): CharacterSkill {
  return { name, level, stat };
}

/** The free language of `legalBuild` (#489). */
const LANGUAGE = 'Language (Examplese)';

// PDF Solo worked example (Complete Package): Total Cost 86. Catalog name "Melee Weapon".
const SOLO_EXAMPLE: CharacterSkill[] = [
  sk('Athletics', 4), sk('Brawling', 6), sk('Concentration', 2), sk('Conversation', 2),
  sk('Education', 4), sk('Evasion', 6), sk('First Aid', 4), sk('Human Perception', 4),
  sk('Language (Streetslang)', 4), sk('Local Expert (Your Home)', 4), sk('Perception', 6),
  sk('Persuasion', 4), sk('Stealth', 6), sk('Autofire', 2), sk('Handgun', 4),
  sk('Interrogation', 4), sk('Melee Weapon', 6), sk('Resist Torture/Drugs', 4),
  sk('Shoulder Arms', 4), sk('Tactics', 4), sk(LANGUAGE, 4),
];

function stateWithSkills(skills: CharacterSkill[]): WizardState {
  return { ...initialWizardState, character: { ...NEW_CHARACTER, skills } };
}
function skillWarnings(skills: CharacterSkill[]) {
  return checkCompliance(stateWithSkills(skills)).filter(w => w.field === 'skills' || w.field.startsWith('skills.'));
}

describe('skillCreationCost (Complete Package)', () => {
  beforeEach(() => {
    setCatalogSnapshot({ skills: SKILL_CATALOG });
  });

  it('PDF Solo example totals 86 with no skills warning', () => {
    expect(SKILL_POINTS_TOTAL).toBe(86);
    expect(skillCreationCost(SOLO_EXAMPLE, LANGUAGE)).toBe(86);
    expect(skillWarnings(SOLO_EXAMPLE)).toEqual([]);
  });

  it('Basic Skills are paid in full: Concentration 2 costs 2', () => {
    expect(skillCreationCost([sk('Concentration', 2)], LANGUAGE)).toBe(2);
  });

  it('(x2) skills cost two points per level at every level', () => {
    expect(skillCreationCost([sk('Autofire', 1)], LANGUAGE)).toBe(2);
    expect(skillCreationCost([sk('Autofire', 2)], LANGUAGE)).toBe(4);
    expect(skillCreationCost([sk('Autofire', 3)], LANGUAGE)).toBe(6);
    expect(skillCreationCost([sk('Martial Arts', 4)], LANGUAGE)).toBe(8);
  });

  it('falls back to multiplier 1 with an empty catalog', () => {
    setCatalogSnapshot({ skills: [] });
    expect(skillCreationCost([sk('Martial Arts', 4)], LANGUAGE)).toBe(4);
  });

  it('the Cultural Origin language at Level 4 is free', () => {
    expect(skillCreationCost([{ ...CULTURAL_LANGUAGE, name: LANGUAGE }], LANGUAGE)).toBe(0);
  });

  it('13 basics at 2 and nothing else => 26, under by 60', () => {
    const skills = [...BASIC_SKILLS.map(s => ({ ...s })), { ...CULTURAL_LANGUAGE, name: LANGUAGE }];
    expect(skillCreationCost(skills, LANGUAGE)).toBe(26);
    const w = skillWarnings(skills);
    expect(w).toHaveLength(1);
    expect(w[0].message).toContain('under by 60');
    expect(w[0].severity).toBe('error');
  });

  it('a total over 86 is "over by N"', () => {
    const w = skillWarnings([...SOLO_EXAMPLE, sk('Martial Arts', 1)]);
    expect(w.map(x => x.message).join('\n')).toContain('over by 2');
  });

  it('basic skill at 1 => minimum error', () => {
    const skills = SOLO_EXAMPLE.map(s => (s.name === 'Concentration' ? sk('Concentration', 1) : s));
    expect(skillWarnings(skills).some(w => w.field === 'skills.Concentration' && w.message.includes('below minimum (2)'))).toBe(true);
  });

  it('skill at 7 => creation-maximum error, at 6 => none', () => {
    const at7 = SOLO_EXAMPLE.map(s => (s.name === 'Brawling' ? sk('Brawling', 7) : s));
    expect(skillWarnings(at7).some(w => w.field === 'skills.Brawling' && w.message.includes('exceeds the creation maximum (6)'))).toBe(true);
    expect(skillWarnings(SOLO_EXAMPLE).some(w => w.message.includes('creation maximum'))).toBe(false);
  });
});

describe('creation limits block Finish for a new character only (#480)', () => {
  const broken = {
    character: { ...NEW_CHARACTER, stats: { ...legalStats(), REF: 9 }, skills: [sk('Handgun', 8)], role_ability_rank: 3 },
  };

  it('a legal new character has nothing to fix', () => {
    expect(blockingErrors(checkCompliance(makeState()))).toEqual([]);
  });

  it('a missing name or role blocks Finish (it would be refused, or saved as Solo)', () => {
    const fields = (over: object) => blockingErrors(checkCompliance(makeState({ character: { ...NEW_CHARACTER, ...over } }))).map((w) => w.field);
    expect(fields({ name: undefined, role: undefined })).toEqual(['name', 'role']);
    expect(fields({ name: '  ' })).toEqual(['name']);
  });

  it('a missing native language blocks Finish (#489)', () => {
    const { cultural_origin: _origin, ...unnamed } = NEW_CHARACTER;
    const skills = unnamed.skills.map((s) => (s.name === LANGUAGE ? { ...CULTURAL_LANGUAGE } : s));
    const problems = (over: object) => blockingErrors(checkCompliance(makeState({ character: { ...unnamed, skills, ...over } })));
    expect(problems({}).map((w) => w.field)).toEqual(['cultural_origin']);
    expect(problems({ cultural_origin: { region: '[EXAMPLE] Region', language: '' } }).map((w) => w.field)).toEqual(['cultural_origin']);
  });

  it('STATs, skills and rank are all errors in create mode, and nothing in edit mode', () => {
    const fields = blockingErrors(checkCompliance(makeState(broken))).map((w) => w.field);
    expect(fields).toEqual(expect.arrayContaining(['stats', 'stats.REF', 'skills', 'skills.Handgun', 'skills.Stealth', 'role_ability_rank']));
    expect(blockingErrors(checkCompliance(makeState({ ...broken, editing: true })))).toEqual([]);
  });
});

describe('nextSkillLevel (StepSkills +/- clamp)', () => {
  it('one "-" on a saved Level 8 skill lowers it by one', () => {
    expect(nextSkillLevel(8, -1)).toBe(7);
  });
  it('increments stop at the creation maximum', () => {
    expect(nextSkillLevel(6, 1)).toBe(6);
    expect(nextSkillLevel(5, 1)).toBe(6);
  });
  it('an increment never lowers a saved Level 8', () => {
    expect(nextSkillLevel(8, 1)).toBe(8);
  });
  it('basic skills never go below 2', () => {
    expect(nextSkillLevel(2, -1, 2)).toBe(2);
    expect(nextSkillLevel(1, -1)).toBe(0);
    expect(nextSkillLevel(0, -1)).toBe(0);
  });
});

describe('buildCharacter — cultural language', () => {
  it('keeps the free Cultural Origin language', () => {
    const char = buildCharacter(makeState());
    expect(char.skills).toContainEqual({ name: LANGUAGE, level: 4, stat: 'INT' });
    expect(char.cultural_origin).toEqual({ region: '[EXAMPLE] Region', language: 'Examplese' });
  });
});

// ── buildCharacter -> CharacterManager.create (#473 Phase 6) ────────────────
// The wizard's payload seeded by the real server code (SQLite + GameDataService over the synthetic catalog in this
// file's DATA_DIR); the same rows hydrate the renderer snapshot, so the wizard and the server price alike.

import fs from 'fs';
import path from 'path';
import { DatabaseService } from '../../../../main/services/database/sqlite';
import { GameDataService } from '../../../../main/services/GameDataService';
import { InventoryService } from '../../../../main/services/inventory/InventoryService';
import { CharacterManager } from '../../../../main/services/character/CharacterManager';
import { getDataDir } from '../../../../main/utils/dataDir';
import {
  SYN_FASHION_2, SYN_PROGRAM_CYBERDECK, SYN_PROGRAM_DEFENDER, writeSyntheticCore, SYN_AMMO, SYN_AMMO_MIXED,
  SYN_AMMO_OVERRIDE, SYN_ATTACHMENT,
} from '@shared/data/__fixtures__/syntheticCatalog';
import { resolveCreationPurchases, creationTotals, UNKNOWN_SHIELD_ERROR, type CreationLookup } from '@shared/data/creationPurchases';
import { VEHICLE_ERRORS } from '@shared/data/vehicles';
import { wizardReducer } from './wizardState';

describe('buildCharacter -> CharacterManager.create', () => {
  let root: string;
  let db: DatabaseService;
  let inv: InventoryService;
  let cm: CharacterManager;

  beforeEach(() => {
    root = fs.mkdtempSync(path.join(getDataDir(), 'wizard-create-'));
    const expansionsDir = path.join(root, 'expansions');
    writeSyntheticCore(expansionsDir);
    db = new DatabaseService(path.join(root, 'test.sqlite'));
    const gds = new GameDataService(undefined, { expansionsDir });
    gds.init();
    inv = new InventoryService(db, gds);
    cm = new CharacterManager(db, inv);
    setCatalogSnapshot(SYNTHETIC_CORE);
  });
  afterEach(() => {
    setCatalogSnapshot({});
    db.close();
    fs.rmSync(root, { recursive: true, force: true });
  });

  it('every purchase is one inventory row; balance = built money = stored money = 2550 - equipment spend', async () => {
    let s = makeState({ character: { ...NEW_CHARACTER, name: '[EXAMPLE] Vex', role: 'Netrunner' } });
    s = wizardReducer(s, { type: 'ADD_WEAPON', weapon: { name: SYN_WEAPON_PISTOL.name, type: 'ranged', damage: '2d6', equipped: true } });
    s = wizardReducer(s, { type: 'SELECT_ARMOR', slot: 'body', armorName: SYN_BODY_ARMOR.name, sp: SYN_BODY_ARMOR.sp });
    s = wizardReducer(s, { type: 'ADD_GEAR', item: { name: SYN_GEAR.name, cost: SYN_GEAR.cost, category: SYN_GEAR.category } });
    for (const p of [SYN_PROGRAM_CYBERDECK, SYN_PROGRAM_BOOSTER, SYN_PROGRAM_DEFENDER]) {
      s = wizardReducer(s, { type: 'ADD_PROGRAM', program: { name: p.name, cost: p.cost, type: p.type, slot_cost: p.slot_cost } });
    }
    for (const f of [SYN_FASHION, SYN_FASHION_2]) s = wizardReducer(s, { type: 'ADD_FASHION', item: { name: f.name, cost: f.cost } });

    const built = buildCharacter(s);
    const created = await cm.create({ data: built });

    const rows = inv.getInventory(created.id);
    expect(rows).toHaveLength(8);
    expect(rows.map(r => r.item_key).sort()).toEqual([
      `armor:${SYN_BODY_ARMOR.name}`, `fashion:${SYN_FASHION.name}`, `fashion:${SYN_FASHION_2.name}`, `gear:${SYN_GEAR.name}`,
      `programs:${SYN_PROGRAM_BOOSTER.name}`, `programs:${SYN_PROGRAM_DEFENDER.name}`, `programs:${SYN_PROGRAM_CYBERDECK.name}`,
      `weapons:${SYN_WEAPON_PISTOL.name}`,
    ].sort());
    const equipment = SYN_WEAPON_PISTOL.cost + SYN_BODY_ARMOR.cost + SYN_GEAR.cost + SYN_PROGRAM_CYBERDECK.cost
      + SYN_PROGRAM_BOOSTER.cost + SYN_PROGRAM_DEFENDER.cost;
    expect(inv.getBalance(created.id)).toBe(EQUIPMENT_BUDGET - equipment);
    expect(built.money).toBe(EQUIPMENT_BUDGET - equipment);
    expect(created.data.money).toBe(EQUIPMENT_BUDGET - equipment);
    // The deck and both programs are loaded (they fit its slots).
    expect(rows.filter(r => r.item_category === 'programs').every(r => r.equipped === 1)).toBe(true);
  });
  it('parity: a mixed build (cross-bucket gear, shield in the body slot, real shield) is priced alike by wizard and seed', async () => {
    let s = makeState({ character: { ...NEW_CHARACTER, name: '[EXAMPLE] Kade', role: 'Solo' } });
    s = wizardReducer(s, { type: 'ADD_WEAPON', weapon: { name: SYN_WEAPON_PISTOL.name, type: 'ranged', damage: '2d6', equipped: true } });
    s = wizardReducer(s, { type: 'SELECT_ARMOR', slot: 'head', armorName: SYN_HEAD_ARMOR.name, sp: SYN_HEAD_ARMOR.sp });
    s = wizardReducer(s, { type: 'SELECT_ARMOR', slot: 'body', armorName: SYN_SHIELD.name, sp: 0 });
    s = wizardReducer(s, { type: 'SELECT_SHIELD', shieldName: SYN_SHIELD.name });
    s = wizardReducer(s, { type: 'ADD_CYBERWARE', cyberware: { name: SYN_CYBER_FOUNDATION.name, type: 'neuralware', humanity_cost: 0, active: true } });
    // A gear entry naming a program only: the seed's GEAR_ORDER resolves it in programs.
    s = wizardReducer(s, { type: 'ADD_GEAR', item: { name: SYN_PROGRAM_BOOSTER.name, cost: 0, category: 'Tools' } });
    for (let i = 0; i < 3; i++) s = wizardReducer(s, { type: 'ADD_GEAR', item: { name: SYN_GEAR.name, cost: 0, category: SYN_GEAR.category } });
    s = wizardReducer(s, { type: 'ADD_GEAR', item: { name: '[EXAMPLE] Nowhere Widget', cost: 500, category: 'Tools' } });
    s = wizardReducer(s, { type: 'ADD_FASHION', item: { name: SYN_FASHION.name, cost: 0 } });

    const budget = computeEquipmentBudget(s);
    const built = buildCharacter(s);
    // The pure server steps over GameDataService.getItemByKey give the same totals.
    const gds = new GameDataService(undefined, { expansionsDir: path.join(root, 'expansions') });
    gds.init();
    const serverTotals = creationTotals(resolveCreationPurchases(built, (k) => gds.getItemByKey(k)));
    expect({ spent: budget.spent, fashionSpent: budget.fashionSpent }).toEqual({
      spent: serverTotals.equipment, fashionSpent: serverTotals.fashion,
    });
    const equipment = SYN_WEAPON_PISTOL.cost + SYN_HEAD_ARMOR.cost + SYN_SHIELD.cost + SYN_CYBER_FOUNDATION.cost
      + SYN_PROGRAM_BOOSTER.cost + 3 * SYN_GEAR.cost;
    expect(budget).toEqual({ spent: equipment, fashionSpent: SYN_FASHION.cost, unpriced: 1 });

    // The real seed: one unpriced row keeps the built money at most the held money, so compare the seeded balance
    // with 2550 - spend and with the money the wizard shows.
    const created = await cm.create({ data: built });
    expect(inv.getBalance(created.id)).toBe(EQUIPMENT_BUDGET - equipment);
    expect(built.money).toBe(EQUIPMENT_BUDGET - equipment);
    expect(inv.getInventory(created.id).some(r => r.item_key === `programs:${SYN_PROGRAM_BOOSTER.name}`)).toBe(true);
  });

  it('#607 parity: weapons in another quality cost the same in the wizard and in the seed; without a price Finish is blocked', async () => {
    const dir = path.join(root, 'expansions-quality');
    writeSyntheticCore(dir);
    const gds = new GameDataService(undefined, { expansionsDir: dir });
    gds.init();
    const inv2 = new InventoryService(db, gds);
    setCatalogSnapshot(SYNTHETIC_CORE as never);
    let s = makeState();
    const add = (name: string, quality?: 'poor' | 'excellent') => { s = wizardReducer(s, { type: 'ADD_WEAPON', weapon: { name, type: 'melee', damage: '1d6', equipped: true, ...(quality ? { quality } : {}) } } as never); };
    add('Practice Baton', 'excellent'); add('Training Sidearm', 'poor'); add('Practice Baton');
    expect(computeEquipmentBudget(s).spent).toBe(90 + 25 + 40);
    const created = await new CharacterManager(db, inv2).create({ data: buildCharacter(s) });
    expect(EQUIPMENT_BUDGET - inv2.getBalance(created.id)).toBe(155);
    setCatalogSnapshot(SYN_SNAPSHOT); // no economy rows
    expect(checkCompliance(s)).toContainEqual({ field: 'equipmentBudget', message: CREATION_ERRORS.QUALITY, severity: 'error' });
  });

  it('#474 parity: ammunition lots and an attachment cost 230 in the wizard and in the seed', async () => {
    // Own catalog with the ammunition override (mixed and per-unit rows), on the server and in the snapshot.
    const dir = path.join(root, 'expansions-ammo');
    writeSyntheticCore(dir, { ammunition: SYN_AMMO_OVERRIDE });
    const gds = new GameDataService(undefined, { expansionsDir: dir });
    gds.init();
    const inv2 = new InventoryService(db, gds);
    const cm2 = new CharacterManager(db, inv2);
    setCatalogSnapshot({ ...SYNTHETIC_CORE, ammunition: SYN_AMMO_OVERRIDE });

    let s = makeState({ character: { ...NEW_CHARACTER, name: '[EXAMPLE] Rook', role: 'Solo' } });
    const add = (item: Parameters<typeof wizardReducer>[1] & { type: 'ADD_GEAR' }) => { s = wizardReducer(s, item); };
    // Client costs are 0: only the catalog prices count.
    for (let i = 0; i < 3; i++) add({ type: 'ADD_GEAR', item: { name: SYN_AMMO.name, cost: 0, category: 'Ammunition', ammo_type: 'rifle', quantity: 1 } });
    add({ type: 'ADD_GEAR', item: { name: SYN_AMMO_MIXED.name, cost: 0, category: 'Ammunition', ammo_type: 'grenade', quantity: 1 } });
    s = wizardReducer(s, { type: 'SET_GEAR_QUANTITY', index: 1, quantity: 2 });
    add({ type: 'ADD_GEAR', item: { name: SYN_ATTACHMENT.name, cost: 0, category: 'Weapon Attachment', quantity: 1 } });

    const budget = computeEquipmentBudget(s);
    expect(budget).toEqual({ spent: 230, fashionSpent: 0, unpriced: 0 });
    const built = buildCharacter(s);
    expect(creationTotals(resolveCreationPurchases(built, (k) => gds.getItemByKey(k))).equipment).toBe(230);

    const created = await cm2.create({ data: built });
    expect(EQUIPMENT_BUDGET - inv2.getBalance(created.id)).toBe(230);
    const rows = inv2.getInventory(created.id);
    expect(rows).toHaveLength(3);
    const byKey = (k: string) => rows.find(r => r.item_key === k)!;
    expect(byKey(`ammunition:${SYN_AMMO.name}`)).toMatchObject({ quantity: 3, purchase_price: 10 });
    expect(byKey(`ammunition:${SYN_AMMO_MIXED.name}`)).toMatchObject({ quantity: 2, purchase_price: 50 });
    expect(byKey(`weapon-attachments:${SYN_ATTACHMENT.name}`)).toMatchObject({ quantity: 1, purchase_price: 100 });
    expect(JSON.parse(byKey(`ammunition:${SYN_AMMO.name}`).item_data!)).toMatchObject({ ammo_type: 'rifle', rounds_per_unit: 10 });
  });
});

// ── #477: cyberware prerequisites and placement (the compliance lookup is memoised on the hydrated snapshot) ──
import { CYBERWARE_PREREQ_ERROR } from './compliance';
import { CREATION_ERRORS } from '@shared/schemas/moneyLimits';

describe('checkCompliance — cyberware prerequisites (#477)', () => {
  const cyber = (r: Record<string, unknown>) => ({ humanity_loss: '0', cost: 10, install: 'clinic', type: 'cyberlimbs', ...r });
  const ARM = cyber({ name: 'Cyberarm', foundational: true, slots_provided: 4, limb_type: 'arm' });
  const KIT = cyber({ name: '[EXAMPLE] Muscle Graft Kit', type: 'borgware', description: 'Multiple installations stack.' });
  const FRAME = cyber({ name: '[EXAMPLE] Frame Omega', type: 'borgware', requires: 'BODY 8 and 2 [EXAMPLE] Muscle Graft Kits' });
  const SPURS = cyber({ name: '[EXAMPLE] Knuckle Spurs', meat_limb: true, limb_type: 'arm', slot_cost: 2 });
  const CLAW = cyber({ name: '[EXAMPLE] Claw Kit', meat_limb: true, limb_type: 'arm', slot_cost: 3 });
  const ROWS = [ARM, KIT, FRAME, SPURS, CLAW];
  const cw = (name: string, extra: Record<string, unknown> = {}) =>
    ({ name, type: 'cyberlimbs', humanity_cost: 0, active: true, ...extra });
  const build = (cyberware: ReturnType<typeof cw>[], stats: Record<string, number> = {}, extra: Partial<WizardState> = {}) =>
    makeState({
      ...extra,
      character: { ...NEW_CHARACTER, stats: legalStats(stats), cyberware },
    });
  const prereq = (ws: ReturnType<typeof checkCompliance>) => ws.filter((w) => w.message === CYBERWARE_PREREQ_ERROR);

  beforeEach(() => { setCatalogSnapshot({ cyberware: ROWS }); });
  afterEach(() => { setCatalogSnapshot({}); });

  it('a frame with BODY 7 is one blocking error in create mode and nothing in edit mode', () => {
    const cyberware = [cw(KIT.name), cw(KIT.name), cw(FRAME.name)];
    const created = checkCompliance(build(cyberware, { BODY: 7 }));
    expect(prereq(created)).toEqual([{ field: 'cyberware', message: CYBERWARE_PREREQ_ERROR, severity: 'error' }]);
    expect(blockingErrors(created)).toHaveLength(1);
    expect(prereq(checkCompliance(build(cyberware, { BODY: 7 }, { editing: true })))).toHaveLength(0);
    expect(prereq(checkCompliance(build(cyberware, { BODY: 8 })))).toHaveLength(0);
  });

  it('a Cyberdeck option without a cyberdeck to go in it blocks Finish (#567)', () => {
    const OPTION = cyber({ name: 'Cyberdeck', requires: 'Cyberarm', limb_type: 'arm', slot_cost: 3 });
    const DECK = { name: '[EXAMPLE] Deck', type: 'cyberdeck' as const, cost: 100, availability: 'premium', slots: 5 };
    setCatalogSnapshot({ cyberware: [ARM, OPTION], programs: [DECK] });
    const cyberware = [cw('Cyberarm', { location: 'left' }), cw('Cyberdeck', { installed_in: 'Cyberarm:left' })];
    const messages = (programs: string[]) =>
      checkCompliance(build(cyberware, {}, { programSelections: programs.map((name) => ({ name, cost: 100, category: 'Program' })) } as unknown as Partial<WizardState>)).filter((w) => w.message === ARM_DECK_TEXT).map((w) => w.severity);
    expect(messages([])).toEqual(['error']);
    expect(messages([DECK.name])).toEqual([]);
  });

  it('two non-standard pieces in the left natural arm are an error', () => {
    const two = [cw(SPURS.name, { installed_in: 'natural-arm:left' }), cw(CLAW.name, { installed_in: 'natural-arm:left' })];
    expect(prereq(checkCompliance(build(two))).map((w) => w.severity)).toEqual(['error']);
    const split = [cw(SPURS.name, { installed_in: 'natural-arm:left' }), cw(CLAW.name, { installed_in: 'natural-arm:right' })];
    expect(prereq(checkCompliance(build(split)))).toHaveLength(0);
  });

  it('re-keyed options costing 5 in a Cyberarm: error in create mode, nothing in edit mode; the memo follows a new snapshot', () => {
    const cyberware = [
      cw('Cyberarm', { location: 'left' }),
      cw(SPURS.name, { installed_in: 'Cyberarm:left' }),
      cw(CLAW.name, { installed_in: 'Cyberarm:left' }),
    ];
    expect(prereq(checkCompliance(build(cyberware))).map((w) => w.severity)).toEqual(['error']);
    expect(prereq(checkCompliance(build(cyberware, {}, { editing: true })))).toHaveLength(0);
    // A second hydrate where the claw costs 2 (total 4): the lookup is rebuilt and the overflow is gone.
    setCatalogSnapshot({ cyberware: [ARM, KIT, FRAME, SPURS, { ...CLAW, slot_cost: 2 }] });
    expect(prereq(checkCompliance(build(cyberware)))).toHaveLength(0);
  });
});
