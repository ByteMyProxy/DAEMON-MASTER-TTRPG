/** #601: what of a character an EMP can put out of order, for the choice in the window. Pure; the server decides. */
import { classifyDeckRow } from '@/components/character/tabs/deckView';
import { isSide, sideSuffix } from '@shared/data/cyberwareMounts';
import { readShorted } from '@shared/data/cyberwareCondition';
import { readWornIn } from '@shared/data/cyberwareInstall';
import { parseJsonObject } from '@shared/utils/rawObject';
import type { InventoryRow } from '@/lib/useInventoryRows';

type Row = Pick<InventoryRow, 'id' | 'item_name' | 'item_category' | 'item_data' | 'equipped' | 'item_key'> & { slot?: string | null };

/** Pieces in the body first, then what is carried; which of it is electronic is the GM's word. */
export function empTargets(rows: readonly Row[], programOf: Parameters<typeof classifyDeckRow>[1]): { id: string; label: string }[] {
  const able = rows.filter((r) => readShorted(parseJsonObject(r.item_data)) === null && (r.item_category === 'cyberware' ? r.equipped === 1 || rows.some((h) => h.id === readWornIn(r.item_data)) // #609
    : ['gear', 'weapon', 'weapons'].includes(r.item_category) || (r.item_category === 'programs' && classifyDeckRow(r, programOf) === 'cyberdeck')));
  const label = (r: Row) => `${r.item_name.slice(0, 100)}${isSide(r.slot) ? sideSuffix(r.slot) : ''}`;
  return [...able.filter((r) => r.item_category === 'cyberware'), ...able.filter((r) => r.item_category !== 'cyberware')].map((r) => ({ id: r.id, label: label(r) }));
}
