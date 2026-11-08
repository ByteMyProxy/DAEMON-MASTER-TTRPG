import { useMemo } from 'react';
import { getCyberware } from '@shared/data/GameDataLoader';
import { makeCyberwareLookup, type CyberwareLookup } from '@shared/data/cyberwareInstall';
import { useCatalogStore } from '@/state/catalogStore';

/**
 * Case-insensitive cyberware rule lookup over the current catalog snapshot (issue #288).
 * Rebuilt only when the catalog snapshot changes; shared by the Cyberware tab and the Market.
 */
export function useCyberwareLookup(): CyberwareLookup {
  const snapshotVersion = useCatalogStore((s) => s.snapshotVersion);
  // snapshotVersion is the cache key: getCyberware() reads the snapshot it identifies.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  return useMemo(() => makeCyberwareLookup(getCyberware()), [snapshotVersion]);
}
