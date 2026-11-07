// Issue #286 (plan: .omc/02_plans/resolved/issue-286.md, Phase 1).
import { describe, it, expect } from 'vitest';
import { validateCharacterData } from './character-library.js';
import { validateEquip } from './inventory.js';

function libraryCharacter(shieldName: string) {
  return {
    name: 'Shield Test',
    role: 'Solo',
    armor: {
      head_sp: { current: 0, max: 0 },
      body_sp: { current: 0, max: 0 },
      shield_name: shieldName,
    },
  };
}

describe('character armorSchema shield_name', () => {
  it('accepts armor.shield_name', () => {
    expect(validateCharacterData(libraryCharacter('Bulletproof Shield'))).toBe(true);
  });

  it('rejects a shield_name longer than 100 characters', () => {
    expect(validateCharacterData(libraryCharacter('x'.repeat(101)))).toBe(false);
  });
});

describe('EquipSchema shield slot', () => {
  it("accepts slot 'shield'", () => {
    expect(validateEquip({ equipped: true, slot: 'shield' })).toBe(true);
  });

  it('still rejects unknown slots', () => {
    expect(validateEquip({ equipped: true, slot: 'hand' })).toBe(false);
  });
});
