// Issue #286 (plan: .omc/02_plans/resolved/issue-286.md, Phase 5). Rules: Core Rulebook p.725.
import { afterAll, beforeAll } from 'vitest';
import { shieldArmors, slotArmors } from './armorSlots';
import {
  buildWizardStateFromCharacter,
  initialWizardState,
  wizardReducer,
  type WizardState,
} from './wizardState';
import { computeEquipmentBudget, EQUIPMENT_BUDGET } from './compliance';
import { setCatalogSnapshot } from '@shared/data/GameDataLoader';
import type { CyberpunkCharacter } from '@shared/types/character';

// p.725 Bulletproof Shield: 10 HP, 100eb
const SHIELD = { name: 'Bulletproof Shield', hp: 10, covers: ['body'], penalty: 0, cost: 100, availability: 'premium' };
const KEVLAR = { name: 'Kevlar', sp: 11, covers: ['body'], penalty: 0, cost: 50, availability: 'costly' };

describe('shieldArmors', () => {
  it('returns shields only, never head/body armor', () => {
    const items = [SHIELD, KEVLAR];
    expect(shieldArmors(items)).toEqual([SHIELD]);
    expect(slotArmors(items, 'body')).toEqual([KEVLAR]);
  });
});

describe('wizard SELECT_SHIELD', () => {
  it('stores one shield selection and armor.shield_name', () => {
    const s1 = wizardReducer(initialWizardState, { type: 'SELECT_SHIELD', shieldName: 'Bulletproof Shield' });
    expect(s1.armorSelections.shield).toBe('Bulletproof Shield');
    expect(s1.character.armor?.shield_name).toBe('Bulletproof Shield');
    expect(s1.character.armor?.head_sp).toEqual({ current: 0, max: 0 });
    expect(s1.character.armor?.body_sp).toEqual({ current: 0, max: 0 });

    const s2 = wizardReducer(s1, { type: 'SELECT_SHIELD', shieldName: 'Other Shield' });
    expect(s2.armorSelections.shield).toBe('Other Shield');
    expect(s2.character.armor?.shield_name).toBe('Other Shield');
  });

  it('keeps the shield when head/body armor changes and clears it with null', () => {
    let s = wizardReducer(initialWizardState, { type: 'SELECT_SHIELD', shieldName: 'Bulletproof Shield' });
    s = wizardReducer(s, { type: 'SELECT_ARMOR', slot: 'body', armorName: 'Kevlar', sp: 11 });
    expect(s.character.armor?.shield_name).toBe('Bulletproof Shield');
    expect(s.character.armor?.body_name).toBe('Kevlar');
    s = wizardReducer(s, { type: 'SELECT_ARMOR', slot: 'body', armorName: null, sp: 0 });
    expect(s.character.armor?.shield_name).toBe('Bulletproof Shield');
    expect(s.armorSelections.shield).toBe('Bulletproof Shield');

    s = wizardReducer(s, { type: 'SELECT_SHIELD', shieldName: null });
    expect(s.armorSelections.shield).toBeUndefined();
    expect(s.character.armor).toBeUndefined();
  });

  it('keeps a shield-only selection when StepArmor clears head and body', () => {
    // StepArmor clears head/body with two SELECT_ARMOR null dispatches
    let s = wizardReducer(initialWizardState, { type: 'SELECT_SHIELD', shieldName: 'Bulletproof Shield' });
    s = wizardReducer(s, { type: 'SELECT_ARMOR', slot: 'head', armorName: null, sp: 0 });
    s = wizardReducer(s, { type: 'SELECT_ARMOR', slot: 'body', armorName: null, sp: 0 });
    expect(s.armorSelections.shield).toBe('Bulletproof Shield');
    expect(s.character.armor?.shield_name).toBe('Bulletproof Shield');
  });

  it('keeps head/body armor when the shield is cleared', () => {
    let s = wizardReducer(initialWizardState, { type: 'SELECT_ARMOR', slot: 'body', armorName: 'Kevlar', sp: 11 });
    s = wizardReducer(s, { type: 'SELECT_SHIELD', shieldName: 'Bulletproof Shield' });
    s = wizardReducer(s, { type: 'SELECT_SHIELD', shieldName: null });
    expect(s.character.armor?.body_name).toBe('Kevlar');
    expect(s.character.armor?.body_sp).toEqual({ current: 11, max: 11 });
    expect(s.character.armor?.shield_name).toBeUndefined();
  });

  it('restores the shield when loading an existing character', () => {
    const character = {
      name: 'Test',
      role: 'Solo',
      stats: initialWizardState.character.stats,
      armor: { head_sp: { current: 0, max: 0 }, body_sp: { current: 0, max: 0 }, shield_name: 'Bulletproof Shield' },
    } as unknown as CyberpunkCharacter;
    const state = buildWizardStateFromCharacter(character);
    expect(state.armorSelections.shield).toBe('Bulletproof Shield');
  });
});

describe('equipment budget with a shield', () => {
  beforeAll(() => {
    setCatalogSnapshot({ armor: [SHIELD, KEVLAR] });
  });
  afterAll(() => {
    setCatalogSnapshot({});
  });

  it('charges the shield cost against the 2550eb equipment budget', () => {
    const state: WizardState = wizardReducer(initialWizardState, { type: 'SELECT_SHIELD', shieldName: 'Bulletproof Shield' });
    const { spent } = computeEquipmentBudget(state);
    expect(spent).toBe(100);
    expect(EQUIPMENT_BUDGET - spent).toBe(2450);
  });

  it('counts the shield once next to body armor', () => {
    let state = wizardReducer(initialWizardState, { type: 'SELECT_SHIELD', shieldName: 'Bulletproof Shield' });
    state = wizardReducer(state, { type: 'SELECT_ARMOR', slot: 'body', armorName: 'Kevlar', sp: 11 });
    expect(computeEquipmentBudget(state).spent).toBe(150);
  });
});
