import { useMemo } from 'react';
import { getCyberware } from '@shared/data/GameDataLoader';
import { makeHumanityLossLookup } from '@shared/rules/humanity';
import { useCatalogStore } from '@/state/catalogStore';
import type { InventoryRow, InventoryRowsStatus } from './useInventoryRows';
import { characterTrackers, type CharacterTrackers } from './trackers';

/** The trackers of `character` over its own `useInventoryRows` answer (#488). */
export function useCharacterTrackers(
  character: object,
  { rows, status }: { rows: InventoryRow[]; status: InventoryRowsStatus },
): CharacterTrackers {
  const catalogVersion = useCatalogStore((s) => s.snapshotVersion);
  const lookup = useMemo(() => makeHumanityLossLookup(getCyberware()), [catalogVersion]); // eslint-disable-line react-hooks/exhaustive-deps
  return useMemo(
    () => characterTrackers(character, status === 'ready' ? rows : null, lookup),
    [character, rows, status, lookup],
  );
}
