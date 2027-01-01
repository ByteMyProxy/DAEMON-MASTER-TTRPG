/** #610: Linear Frames for the windows. The rule is in `@shared/data/linearFrame`; the server decides. */
import { useMemo } from 'react';
import { useCatalogStore } from '@/state/catalogStore';
import { useCombatStore } from '@/state/combatStore';
import { complianceCyberwareLookup, findCatalogByName } from '@/components/character/create/compliance';
import { getGear } from '@shared/data/GameDataLoader';
import type { CyberwareRowInput } from '@shared/data/cyberwareInstall';
import { wornFrames, type FrameView } from '@shared/data/linearFrame';
import { isUnpricedKey } from '@shared/data/unpricedKey';

const textOf = (row: CyberwareRowInput): unknown => (row.item_key && isUnpricedKey(row.item_key) ? undefined : findCatalogByName(getGear(), row.item_name)?.description);

type Row = Omit<CyberwareRowInput, 'slot'> & { slot?: string | null };

/** What these rows say, as it is outside a run. */
const framesIn = (rows: readonly Row[]): FrameView[] => wornFrames(rows.map((r) => ({ ...r, slot: r.slot ?? null })), complianceCyberwareLookup(), textOf, 0);

/** The worn frames of a character, the one that counts first. The combat status knows of a run; it is asked only when it is about this character. */
export function useFrames(characterId: string | null | undefined, rows: readonly Row[]): FrameView[] {
  const catalogVersion = useCatalogStore((s) => s.snapshotVersion);
  const known = useCombatStore((s) => (characterId && s.status?.inventory_character_id === characterId ? s.status.frame : undefined));
  return useMemo(() => {
    if (known === null) return []; // none is worn; the rows can be older
    const read = framesIn(rows);
    return known === undefined ? read : [known, ...read.filter((f) => f.id !== known.id)];
    // eslint-disable-next-line react-hooks/exhaustive-deps -- catalogVersion invalidates the catalog read
  }, [rows, known, catalogVersion]);
}
