import { findCatalogByName } from './compliance';

/**
 * #473: the slots a deselect clears. A set (`is_set`, Core Rulebook PDF p.350) is one item covering both slots, so both
 * clear; a same-name pair the catalog lacks is treated as one item too (like the server seed). Any other same-name pair
 * is two purchases (p.97, p.185): only the clicked slot clears.
 */
export function armorSlotsToClear(
  slot: 'head' | 'body',
  head: string | undefined,
  body: string | undefined,
  catalog: readonly { name: string; is_set?: boolean }[],
): Array<'head' | 'body'> {
  const current = slot === 'head' ? head : body;
  if (!current) return [slot];
  const row = findCatalogByName(catalog, current);
  if (row?.is_set === true) return ['head', 'body'];
  if (!row && head !== undefined && head === body) return ['head', 'body'];
  return [slot];
}
