import { clampSlotCount, MAX_DISPLAY_SLOTS, programSlots } from './slotCount';

describe('clampSlotCount (epic #249 hardening: SlotBar renders one box per slot)', () => {
  it('keeps integers in 0..20', () => {
    expect(MAX_DISPLAY_SLOTS).toBe(20);
    expect(clampSlotCount(0)).toBe(0);
    expect(clampSlotCount(7)).toBe(7);
    expect(clampSlotCount(20)).toBe(20);
  });
  it('caps large values at 20', () => {
    expect(clampSlotCount(21)).toBe(20);
    expect(clampSlotCount(1e9)).toBe(20);
    expect(clampSlotCount(Number.MAX_SAFE_INTEGER)).toBe(20);
  });
  it('maps negative, non-integer, non-finite and non-number values to 0', () => {
    for (const v of [-1, 1.5, NaN, Infinity, -Infinity, undefined, null, '5', {}]) {
      expect(clampSlotCount(v)).toBe(0);
    }
  });
});

describe('programSlots (epic #249 review S4/R2-1: pick and reload agree)', () => {
  it('uses slot_cost when present, else 0 for a cyberdeck and 1 otherwise', () => {
    expect(programSlots({ slot_cost: 2, type: 'black_ice' })).toBe(2);
    expect(programSlots({ slot_cost: 0, type: 'hardware' })).toBe(0);
    expect(programSlots({ type: 'cyberdeck' })).toBe(0);
    expect(programSlots({ type: 'demon' })).toBe(1);
    expect(programSlots({})).toBe(1);
  });
});
