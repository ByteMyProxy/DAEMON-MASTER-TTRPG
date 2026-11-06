import { describe, it, expect, beforeEach } from 'vitest';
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

// ── Character-creation skill points (Complete Package, Core Rulebook) ──────

import { checkCompliance, skillCreationCost, SKILL_POINTS_TOTAL } from './compliance';
import { nextSkillLevel, CULTURAL_LANGUAGE, BASIC_SKILLS } from './wizardState';
import { setCatalogSnapshot } from '@shared/data/GameDataLoader';
import type { CharacterSkill } from '@shared/types/character';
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

// PDF Solo worked example (Complete Package): Total Cost 86. Catalog name "Melee Weapon".
const SOLO_EXAMPLE: CharacterSkill[] = [
  sk('Athletics', 4), sk('Brawling', 6), sk('Concentration', 2), sk('Conversation', 2),
  sk('Education', 4), sk('Evasion', 6), sk('First Aid', 4), sk('Human Perception', 4),
  sk('Language (Streetslang)', 4), sk('Local Expert (Your Home)', 4), sk('Perception', 6),
  sk('Persuasion', 4), sk('Stealth', 6), sk('Autofire', 2), sk('Handgun', 4),
  sk('Interrogation', 4), sk('Melee Weapon', 6), sk('Resist Torture/Drugs', 4),
  sk('Shoulder Arms', 4), sk('Tactics', 4), sk('Language (Based on Cultural Origin)', 4),
];

function stateWithSkills(skills: CharacterSkill[]): WizardState {
  return { ...initialWizardState, character: { ...initialWizardState.character, skills } };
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
    expect(skillCreationCost(SOLO_EXAMPLE)).toBe(86);
    expect(skillWarnings(SOLO_EXAMPLE)).toEqual([]);
  });

  it('Basic Skills are paid in full: Concentration 2 costs 2', () => {
    expect(skillCreationCost([sk('Concentration', 2)])).toBe(2);
  });

  it('(x2) skills cost two points per level at every level', () => {
    expect(skillCreationCost([sk('Autofire', 1)])).toBe(2);
    expect(skillCreationCost([sk('Autofire', 2)])).toBe(4);
    expect(skillCreationCost([sk('Autofire', 3)])).toBe(6);
    expect(skillCreationCost([sk('Martial Arts', 4)])).toBe(8);
  });

  it('falls back to multiplier 1 with an empty catalog', () => {
    setCatalogSnapshot({ skills: [] });
    expect(skillCreationCost([sk('Martial Arts', 4)])).toBe(4);
  });

  it('the Cultural Origin language at Level 4 is free', () => {
    expect(skillCreationCost([{ ...CULTURAL_LANGUAGE }])).toBe(0);
  });

  it('13 basics at 2 and nothing else => 26, under by 60', () => {
    const skills = BASIC_SKILLS.map(s => ({ ...s }));
    expect(skillCreationCost(skills)).toBe(26);
    const w = skillWarnings(skills);
    expect(w).toHaveLength(1);
    expect(w[0].message).toContain('under by 60');
    expect(w[0].severity).toBe('warning');
  });

  it('a total over 86 warns "over by N" (legacy characters edited under the new math)', () => {
    const w = skillWarnings([...SOLO_EXAMPLE, sk('Martial Arts', 1)]);
    expect(w.map(x => x.message).join('\n')).toContain('over by 2');
  });

  it('basic skill at 1 => minimum warning', () => {
    const skills = SOLO_EXAMPLE.map(s => (s.name === 'Concentration' ? sk('Concentration', 1) : s));
    expect(skillWarnings(skills).some(w => w.field === 'skills.Concentration' && w.message.includes('below minimum (2)'))).toBe(true);
  });

  it('skill at 7 => creation-maximum warning, at 6 => none', () => {
    const at7 = SOLO_EXAMPLE.map(s => (s.name === 'Brawling' ? sk('Brawling', 7) : s));
    expect(skillWarnings(at7).some(w => w.field === 'skills.Brawling' && w.message.includes('exceeds the creation maximum (6)'))).toBe(true);
    expect(skillWarnings(SOLO_EXAMPLE).some(w => w.message.includes('creation maximum'))).toBe(false);
  });
});

describe('nextSkillLevel (StepSkills +/- clamp)', () => {
  it('one "-" on a saved Level 8 skill lowers it by one', () => {
    expect(nextSkillLevel(8, -1, false)).toBe(7);
  });
  it('increments stop at the creation maximum', () => {
    expect(nextSkillLevel(6, 1)).toBe(6);
    expect(nextSkillLevel(5, 1)).toBe(6);
  });
  it('an increment never lowers a saved Level 8', () => {
    expect(nextSkillLevel(8, 1)).toBe(8);
  });
  it('basic skills never go below 2', () => {
    expect(nextSkillLevel(2, -1, true)).toBe(2);
    expect(nextSkillLevel(1, -1, false)).toBe(0);
    expect(nextSkillLevel(0, -1, false)).toBe(0);
  });
});

describe('buildCharacter — cultural language', () => {
  it('keeps the free Cultural Origin language', () => {
    const char = buildCharacter(makeState());
    expect(char.skills).toContainEqual({ name: 'Language (Based on Cultural Origin)', level: 4, stat: 'INT' });
  });
});
