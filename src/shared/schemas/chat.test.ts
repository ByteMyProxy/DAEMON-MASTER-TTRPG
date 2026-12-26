// #472: `damage.armor_remaining` is optional in the MECHANICS schema (the server applies armor itself).
import { describe, it, expect } from 'vitest';
import { validateMechanicsBlock } from './chat';

describe('mechanicsBlockSchema damage (#472)', () => {
  it('accepts a damage block without armor_remaining', () => {
    expect(validateMechanicsBlock({ damage: { amount: 8, location: 'body' } })).toBe(true);
  });

  it('accepts a numeric armor_remaining', () => {
    expect(validateMechanicsBlock({ damage: { amount: 8, location: 'body', armor_remaining: 4 } })).toBe(true);
  });

  it("rejects armor_remaining: 'x'", () => {
    expect(validateMechanicsBlock({ damage: { amount: 8, location: 'body', armor_remaining: 'x' } })).toBe(false);
  });

  it('still requires amount and location', () => {
    expect(validateMechanicsBlock({ damage: { location: 'body' } })).toBe(false);
    expect(validateMechanicsBlock({ damage: { amount: 8 } })).toBe(false);
  });

  it('(epic #478) accepts an optional attack_kind from ATTACK_KINDS only (exact strings)', () => {
    for (const k of ['ranged', 'thrown', 'melee', 'martial_arts', 'brawling']) {
      expect(validateMechanicsBlock({ damage: { amount: 8, location: 'body', attack_kind: k } })).toBe(true);
    }
    expect(validateMechanicsBlock({ damage: { amount: 8, location: 'body', attack_kind: 'Melee' } })).toBe(false);
    expect(validateMechanicsBlock({ damage: { amount: 8, location: 'body', attack_kind: 1 } })).toBe(false);
  });
});
