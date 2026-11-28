/** Upper bound on slot boxes drawn by SlotBar: catalog cyberware is untrusted data, so its slot count never sizes an array unbounded. */
export const MAX_DISPLAY_SLOTS = 20;

/** Slot count safe to render: integers clamped to 0..MAX_DISPLAY_SLOTS; anything else (NaN, fractions, non-numbers) is 0. */
export function clampSlotCount(v: unknown): number {
  if (!Number.isInteger(v)) return 0;
  return Math.min(MAX_DISPLAY_SLOTS, Math.max(0, v as number));
}

/**
 * Deck slots a program uses in the wizard: its catalog `slot_cost`, else 0 for a cyberdeck and 1 for anything else
 * (the same default as wizardState's rehydrate path, so picking and reloading agree; epic #249 review S4/R2-1).
 */
export function programSlots(p: { slot_cost?: number; type?: string }): number {
  return p.slot_cost ?? (p.type === 'cyberdeck' ? 0 : 1);
}
