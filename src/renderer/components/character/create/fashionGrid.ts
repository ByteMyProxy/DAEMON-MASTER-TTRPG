import { FASHION_SLOTS, fashionSlotKey } from '@shared/data/fashion';

/**
 * #473: fashion grid columns. The 9 printed slots (Core Rulebook PDF p.103/p.357) in printed order, then every other
 * catalog slot (a supplement's, compared by `fashionSlotKey`) sorted by name, first spelling kept. A slot with no
 * letters is not a column.
 */
export function fashionColumns(rows: readonly { category: string }[]): string[] {
  const seen = new Set<string>(FASHION_SLOTS.map(fashionSlotKey));
  const extra: string[] = [];
  for (const row of rows) {
    if (typeof row.category !== 'string') continue;
    const key = fashionSlotKey(row.category);
    if (key === '' || seen.has(key)) continue;
    seen.add(key);
    extra.push(row.category);
  }
  extra.sort((a, b) => a.localeCompare(b));
  return [...FASHION_SLOTS, ...extra];
}

/** The column a catalog row's slot maps to (`Tops` -> `Top`, `Hat` -> `Hats`), or undefined. */
export function fashionColumnOf(category: string, columns: readonly string[]): string | undefined {
  if (typeof category !== 'string') return undefined;
  const key = fashionSlotKey(category);
  if (key === '') return undefined;
  return columns.find((c) => fashionSlotKey(c) === key);
}
