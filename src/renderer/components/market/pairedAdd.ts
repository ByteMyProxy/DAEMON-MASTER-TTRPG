/** A paired add puts two copies in the cart: allowed only when both fit under max_per_character (none = no limit). */
export function canAddPair(ownedCount: number, maxPerCharacter: number | undefined): boolean {
  return maxPerCharacter === undefined || ownedCount + 2 <= maxPerCharacter;
}
