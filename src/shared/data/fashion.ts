/**
 * Fashion slot and style names (names only, no book text). Shared by the extractor (`extractorRules.ts` re-exports
 * them) and the wizard fashion grid (#473).
 */

/** #362: the 9 clothing slots of the Core Rulebook fashion price table (PDF p.103, repeated p.357), in printed order. */
export const FASHION_SLOTS = ['Bottoms', 'Top', 'Jacket', 'Footwear', 'Jewelry', 'Mirrorshades', 'Glasses', 'Contact Lenses', 'Hats'] as const;

/**
 * #362: the 10 Core Rulebook clothing styles (PDF p.329 Fashion Trend table, p.103/p.357 price table, Lifepath p.47).
 * The words after each style in the price table describe it; they are not styles (#476: the descriptor words are read
 * from the p.329 trend table into `style_descriptors`).
 */
export const CORE_FASHION_STYLES = [
  'Bag Lady Chic', 'Gang Colors', 'Generic Chic', 'Bohemian', 'Leisurewear',
  'Nomad Leathers', 'Asia Pop', 'Urban Flash', 'Businesswear', 'High Fashion',
] as const;

/**
 * #473: comparison key of a fashion slot name: letters only, lowercased, one trailing `s` dropped, so `Tops`/`Top`
 * and `Hat`/`Hats` meet. Bounded linear work (no regex backtracking).
 */
export function fashionSlotKey(slot: string): string {
  const folded = slot.toLowerCase().replace(/[^a-z]/g, '');
  return folded.endsWith('s') ? folded.slice(0, -1) : folded;
}
