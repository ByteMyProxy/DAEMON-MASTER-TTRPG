/**
 * #473: inventory key of a creation purchase the catalog does not list. The prefix is not a purchasable category, so
 * `getItemByKey` never resolves it: the row stays free and never gains catalog stats after a later import (#252).
 */
export const UNPRICED_PREFIX = 'unpriced:';

export function unpricedKey(category: string, name: string): string {
  return `${UNPRICED_PREFIX}${category}:${name}`;
}

export function isUnpricedKey(key: unknown): boolean {
  return typeof key === 'string' && key.startsWith(UNPRICED_PREFIX);
}
