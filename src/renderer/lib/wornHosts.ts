/** #609: gloves and glasses that hold cyberware options, for the windows. The rules are in `@shared/data/wornHosts`; the server decides. */
import { useMemo } from 'react';
import { useCatalogStore } from '@/state/catalogStore';
import { useInventoryStore, type InventoryItem } from '@/state/inventoryStore';
import { findCatalogByName } from '@/components/character/create/compliance';
import { getCyberware, getGear, getMedicalServices, getWeapons } from '@shared/data/GameDataLoader';
import { cachedCyberwareLookup, readCyberware, wornInstallError, type CyberwareState } from '@shared/data/cyberwareInstall';
import { hostOf, hostProblem, type WornHost } from '@shared/data/wornHosts';
import { raisedStats, inventoryBodyEffects } from '@shared/data/bodyEffects';
import { isUnpricedKey } from '@shared/data/unpricedKey';
import { SURGERY_ERRORS, installRow, paidBefore, venueOf } from '@shared/rules/surgery';
import { requirementInstallTitle } from '@/components/character/tabs/cyberwareConditionView';
import type { CyberpunkCharacter } from '@shared/types/character';

type Row = Pick<InventoryItem, 'item_category' | 'item_name' | 'item_key'>;

/** What a row can hold while it is worn, by its live catalog row. */
export function wornHost(row: Row): WornHost | null {
  if (isUnpricedKey(row.item_key)) return null;
  const weapon = row.item_category === 'weapons' || row.item_category === 'weapon';
  return weapon || row.item_category === 'gear' ? hostOf(row.item_category, findCatalogByName<{ name: string }>(weapon ? getWeapons() : getGear(), row.item_name)) : null;
}

export const ownsGlasses = (rows: readonly Row[]): boolean => rows.some((r) => wornHost(r)?.kind === 'eye');

/** An owned option that could go in, or why not, and what it costs. */
export interface WornChoice { id: string; name: string; fee: number; problem: string | null }
export interface WornContent { host: WornHost | null; inside: CyberwareState[]; choices: WornChoice[] }

/** What is in this item, and the owned pieces of its kind. */
export function wornContent(host: InventoryItem, rows: readonly InventoryItem[], stats: CyberpunkCharacter['stats'] | undefined): WornContent {
  const holds = wornHost(host);
  const lookup = cachedCyberwareLookup(getCyberware());
  const input = rows.map((r) => ({ ...r, slot: r.slot ?? null }));
  const states = readCyberware(input, lookup);
  const inside = states.filter((s) => s.wornIn === host.id);
  if (!holds) return { host: null, inside, choices: [] };
  const raised = stats && raisedStats(stats, inventoryBodyEffects(input, lookup));
  const empty: WornHost = { ...holds, slots: Infinity };
  const choices = states.filter((s) => !s.installed && s.wornIn === undefined && hostProblem(empty, { ...s, destroyed: false }, [], lookup) === null).map((s): WornChoice => {
    const row = rows.find((r) => r.id === s.id)!;
    const venue = paidBefore(row.item_data) ? venueOf(findCatalogByName(getCyberware(), s.name), row.item_data) : undefined;
    const price = venue ? installRow(getMedicalServices(), venue)?.cost : undefined;
    const asked = wornInstallError(states, s, raised as Record<string, number> | undefined);
    const problem = hostProblem(holds, s, inside, lookup) ?? (asked ? requirementInstallTitle(asked) : null)
      ?? (venue === null ? SURGERY_ERRORS.NO_VENUE : venue !== undefined && price === undefined ? SURGERY_ERRORS.NO_TABLE : null);
    return { id: s.id, name: s.name, fee: price ?? 0, problem };
  });
  return { host: holds, inside, choices };
}

export function useWornContent(host: InventoryItem, stats: CyberpunkCharacter['stats'] | undefined): WornContent {
  const rows = useInventoryStore((s) => s.items);
  const catalogVersion = useCatalogStore((s) => s.snapshotVersion);
  // eslint-disable-next-line react-hooks/exhaustive-deps -- catalogVersion invalidates the catalog read
  return useMemo(() => wornContent(host, rows, stats), [host, rows, stats, catalogVersion]);
}
