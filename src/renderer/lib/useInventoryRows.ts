import { useEffect, useState } from 'react';
import { useCombatStore } from '@/state/combatStore';
import { useInventoryStore } from '@/state/inventoryStore';
import { apiClient } from '@/lib/api';

/** The inventory row fields the read-only consumers use (Overview and Status, Cyberdeck tab, jack-in deck list). */
export interface InventoryRow {
  id: string;
  item_key: string;
  item_name: string;
  item_category: string;
  item_data: string;
  equipped: number;
  quantity: number;
  slot: string | null;
  acquired_at?: string;
}

export type InventoryRowsStatus = 'idle' | 'loading' | 'ready' | 'failed';

const NO_ROWS: InventoryRow[] = [];

/** A `refreshKey` for a window that stays open: changes after a purchase, an install or time passing elsewhere. */
export function useInventoryVersion(): string {
  const [version, setVersion] = useState(0);
  useEffect(() => {
    const next = () => setVersion((v) => v + 1);
    const offs = [
      useInventoryStore.subscribe((s, p) => { if (s.items !== p.items || s.balance !== p.balance || s.changes !== p.changes) next(); }),
      useCombatStore.subscribe((s, p) => { if (s.status !== p.status) next(); }),
    ];
    return () => { offs.forEach((off) => off()); };
  }, []);
  return String(version);
}

/**
 * One character's own inventory rows (#653, #658), never the shared `inventoryStore` (it holds one character for the
 * whole app). Rows are tagged with their character id and never shown for another one: a new id reads as `loading`
 * with no rows until its answer arrives. A changed `refreshKey` asks again and keeps the current rows meanwhile.
 * `idle` = no character id; `failed` = no rows (one fixed log line).
 */
export function useInventoryRows(
  characterId: string | null | undefined,
  refreshKey?: string,
): { rows: InventoryRow[]; status: InventoryRowsStatus } {
  const [loaded, setLoaded] = useState<{ characterId: string; rows: InventoryRow[]; failed: boolean } | null>(null);
  useEffect(() => {
    if (!characterId) return;
    let cancelled = false;
    apiClient.get<{ items: InventoryRow[] }>(`/api/inventory/${encodeURIComponent(characterId)}/items`)
      .then(({ items }) => {
        if (!cancelled) setLoaded({ characterId, rows: items, failed: false });
      })
      .catch(() => {
        if (cancelled) return;
        console.error('[inventory] rows request failed');
        setLoaded({ characterId, rows: NO_ROWS, failed: true });
      });
    return () => { cancelled = true; };
  }, [characterId, refreshKey]);

  if (!characterId) return { rows: NO_ROWS, status: 'idle' };
  if (loaded === null || loaded.characterId !== characterId) return { rows: NO_ROWS, status: 'loading' };
  return { rows: loaded.rows, status: loaded.failed ? 'failed' : 'ready' };
}

/** One character's own money, read again after every change made in this app; null until it is read. */
export function useBalance(characterId: string | null | undefined): number | null {
  const version = useInventoryVersion();
  const [read, setRead] = useState<{ characterId: string; balance: number } | null>(null);
  useEffect(() => {
    if (!characterId) return;
    let cancelled = false;
    apiClient.get<{ balance: number }>(`/api/inventory/${encodeURIComponent(characterId)}/balance`)
      .then(({ balance }) => { if (!cancelled) setRead({ characterId, balance }); })
      .catch(() => { if (!cancelled) console.error('[inventory] balance request failed'); });
    return () => { cancelled = true; };
  }, [characterId, version]);
  return read !== null && read.characterId === characterId ? read.balance : null;
}
