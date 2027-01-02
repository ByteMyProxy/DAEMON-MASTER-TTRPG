import { useMemo } from 'react';
import { apiClient } from '@/lib/api';
import { characterChanged } from '@/lib/campaignCharacter';
import { useCatalogStore } from '@/state/catalogStore';
import { useCombatStore } from '@/state/combatStore';
import { getRoleAbilities } from '@shared/data/GameDataLoader';
import { awarenessCosts, awarenessView, type AwarenessCosts, type AwarenessView, type Split } from '@shared/rules/combatAwareness';
import type { RoleAbilityRow } from '@shared/types/gamedata';
import type { CyberpunkCharacter } from '@shared/types/character';

/** #505: the Combat Awareness of a character as it counts now, by the imported rulebook; `view` null: no Solo. */
export function useAwareness(character: CyberpunkCharacter | null | undefined): { view: AwarenessView | null; costs: AwarenessCosts | null; rows: readonly RoleAbilityRow[] } {
  const version = useCatalogStore((s) => s.snapshotVersion);
  return useMemo(() => {
    const rows = getRoleAbilities();
    return { view: awarenessView(character, rows), costs: awarenessCosts(rows), rows };
  }, [character, version]); // eslint-disable-line react-hooks/exhaustive-deps
}

/** Splits the points anew; the server says whether that takes an Action. Everything on screen that goes by it is read again. */
export async function saveSplit(characterId: string, campaignId: string | undefined, split: Split): Promise<void> {
  await apiClient.put(`/api/inventory/${encodeURIComponent(characterId)}/combat-awareness`, { split });
  if (campaignId === undefined) return;
  await Promise.all([characterChanged(campaignId), useCombatStore.getState().refreshFight(campaignId)]);
}
