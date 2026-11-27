import type { CatalogStatus } from '@/state/catalogStore';

/** What a catalog section can show. */
export type CatalogAvailability = 'loading' | 'error' | 'empty' | 'examples' | 'ready';

/**
 * Classify one catalog section. A store that has never applied a snapshot is loading (or failed);
 * otherwise the section is empty, holds only #258 example templates, or has real items.
 */
export function catalogAvailability(
  status: CatalogStatus,
  snapshotVersion: string | null,
  items: readonly { source?: unknown }[],
): CatalogAvailability {
  if (snapshotVersion === null) return status === 'error' ? 'error' : 'loading';
  if (items.length === 0) return 'empty';
  return items.every((i) => i.source === 'template') ? 'examples' : 'ready';
}

/** Drop #258 example (template) rows: placeholders, never used as game data. */
export function withoutTemplates<T extends { source?: unknown }>(rows: readonly T[]): T[] {
  return rows.filter((r) => r.source !== 'template');
}
