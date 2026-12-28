import { createContext, useContext, useEffect, useMemo, useState } from 'react';
import { getEconomy } from '@shared/data/GameDataLoader';
import { roleAbilityName, type CyberpunkCharacter } from '@shared/types/character';
import type { NpcRow } from '@shared/types/npc';
import { canBuy, marketAccess, type MarketAccess } from '@shared/rules/market';
import { useCatalogStore } from '@/state/catalogStore';
import { listNpcs } from '@/lib/api';
import { useCampaignStore } from '@/state/campaignStore';
import { useNpcStore } from '@/state/npcStore';

const STREET = marketAccess({}, []);

/** #619: what can be bought right now; set by the market window. */
export const MarketAccessContext = createContext<MarketAccess>(STREET);

/** Why this item cannot be bought right now; undefined when it can. */
export function useCannotBuy(): (item: { cost?: unknown; availability?: unknown }) => string | undefined {
  const access = useContext(MarketAccessContext);
  return (item) => (canBuy(item, access) ? undefined : access.beyond);
}

/** "Vex (Operator 5)" */
export function fixerText(npc: Pick<NpcRow, 'name' | 'role' | 'role_ability_rank'>): string {
  return `${npc.name} (${roleAbilityName('Fixer')} ${npc.role_ability_rank ?? 'rank not entered'})`;
}

/** The buyer's choice of Fixer. Contacts are those of the campaign the character is in. */
export function useMarketAccess(character: Pick<CyberpunkCharacter, 'role' | 'role_ability_rank'>, campaignId: string | undefined) {
  const active = useNpcStore((s) => s.npcs);
  const activeId = useCampaignStore((s) => s.activeCampaign?.id);
  // The store holds the active campaign's NPCs only; a sheet can show a character of another one (#742)
  const [others, setOthers] = useState<NpcRow[]>([]);
  useEffect(() => {
    setOthers([]);
    if (campaignId === undefined || campaignId === activeId) return undefined;
    let gone = false;
    listNpcs(campaignId).then((rows) => { if (!gone) setOthers(rows); }, () => undefined);
    return () => { gone = true; };
  }, [campaignId, activeId]);
  const npcs = campaignId === activeId ? active : others;
  const snapshotVersion = useCatalogStore((s) => s.snapshotVersion);
  const [chosen, setChosen] = useState('');
  const fixers = useMemo(() => npcs.filter((n) => n.campaign_id === campaignId && n.role === 'Fixer'), [npcs, campaignId]);
  const fixer = fixers.find((n) => n.id === chosen);
  useEffect(() => { setChosen(''); }, [campaignId]);
  // eslint-disable-next-line react-hooks/exhaustive-deps -- snapshotVersion is the snapshot's identity
  const access = useMemo(() => marketAccess(fixer ?? character, getEconomy()), [fixer, character.role, character.role_ability_rank, snapshotVersion]);
  return { fixers, fixer, access, choose: setChosen };
}
