import { useMemo } from 'react';
import { useCatalogStore } from '@/state/catalogStore';
import { readWizardCatalog } from './wizardCatalog';

/**
 * The wizard's catalog categories, re-read whenever a new catalog snapshot is applied
 * (import, toggle or delete of a sourcebook), so no rebuild or reload is needed.
 */
export function useWizardCatalog() {
  const snapshotVersion = useCatalogStore((s) => s.snapshotVersion);
  const status = useCatalogStore((s) => s.status);
  // snapshotVersion is the cache key: readWizardCatalog() reads the snapshot it identifies.
  const catalog = useMemo(() => readWizardCatalog(), [snapshotVersion]); // eslint-disable-line react-hooks/exhaustive-deps
  return { catalog, status, snapshotVersion };
}
