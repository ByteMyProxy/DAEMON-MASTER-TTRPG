import { useMemo } from 'react';
import { useInventoryStore, type InventoryItem } from '@/state/inventoryStore';
import { useCatalogStore } from '@/state/catalogStore';
import { findCatalogByName } from '@/components/character/create/compliance';
import { fittedOn } from '@shared/data/attachments';
import { getWeaponAttachments } from '@shared/data/GameDataLoader';
import { isUnpricedKey } from '@shared/data/unpricedKey';

/** #604: an owned attachment with its live catalog row. */
export interface OwnedAttachment { row: InventoryItem; entry: Record<string, unknown> | undefined }

export const attachmentEntry = (row: Pick<InventoryItem, 'item_key' | 'item_name'>): Record<string, unknown> | undefined =>
  (isUnpricedKey(row.item_key) ? undefined : findCatalogByName(getWeaponAttachments(), row.item_name) as unknown as Record<string, unknown> | undefined);

/** What is on this weapon. */
export function useFitted(weapon: InventoryItem): OwnedAttachment[] {
  const rows = useInventoryStore((s) => s.items);
  const catalogVersion = useCatalogStore((s) => s.snapshotVersion);
  return useMemo(() => rows.filter((r) => fittedOn(r, [weapon])).map((row) => ({ row, entry: attachmentEntry(row) })),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- catalogVersion invalidates the catalog read
    [rows, weapon, catalogVersion]);
}

/** The attachments that are on no weapon. */
export function useLooseAttachments(): OwnedAttachment[] {
  const rows = useInventoryStore((s) => s.items);
  const catalogVersion = useCatalogStore((s) => s.snapshotVersion);
  return useMemo(() => rows.filter((r) => r.item_category === 'weapon-attachments' && !fittedOn(r, rows)).map((row) => ({ row, entry: attachmentEntry(row) })),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- catalogVersion invalidates the catalog read
    [rows, catalogVersion]);
}
