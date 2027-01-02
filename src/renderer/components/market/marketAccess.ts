import { hasRole, rankIn } from '@shared/rules/roleRanks';
import { createContext, useContext, useEffect, useMemo, useState } from 'react';
import { NIGHT_MARKET_ERRORS } from '@shared/rules/nightMarket';
import { getEconomy } from '@shared/data/GameDataLoader';
import { roleAbilityName, type CyberpunkCharacter } from '@shared/types/character';
import type { NpcRow } from '@shared/types/npc';
import { canBuy, marketAccess, type MarketAccess } from '@shared/rules/market';
import { useCatalogStore } from '@/state/catalogStore';
import { listNpcs } from '@/lib/api';
import type { CatalogEntry } from './marketCatalog';
import { useCampaignStore } from '@/state/campaignStore';
import { useNpcStore } from '@/state/npcStore';

const STREET = marketAccess({}, []);

/** Why this item cannot be bought right now; undefined when it can. */
export type CannotBuy = (item: { itemKey: string; cost?: unknown; availability?: unknown }) => string | undefined;

export const onTheStreet = (access: MarketAccess): CannotBuy => (item) => (canBuy(item, access) ? undefined : access.beyond);
/** #620: a Night Market has its shelves and nothing else. */
export const atNightMarket = (stock: ReadonlySet<string>): CannotBuy => (item) => (stock.has(item.itemKey) ? undefined : NIGHT_MARKET_ERRORS.NOT_ON_SHELVES);

/** #619: the rule of the market the window shows. */
export const MarketRuleContext = createContext<CannotBuy>(onTheStreet(STREET));
export const useCannotBuy = (): CannotBuy => useContext(MarketRuleContext);

/** #122: opens the trade for an item; null away from a Night Market. */
export const TradeContext = createContext<((entry: CatalogEntry) => void) | null>(null);

/** "Vex (Operator 5)" */
export function fixerText(npc: Pick<NpcRow, 'name' | 'role' | 'role_ability_rank'>): string {
  return `${npc.name} (${roleAbilityName('Fixer')} ${npc.role_ability_rank ?? 'rank not entered'})`;
}

/** The Fixers among the contacts of the campaign the character is in. */
export function useFixers(campaignId: string | undefined): NpcRow[] {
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
  return useMemo(() => npcs.filter((n) => n.campaign_id === campaignId && n.role === 'Fixer'), [npcs, campaignId]);
}

/** The buyer's choice of Fixer. */
export function useMarketAccess(character: Pick<CyberpunkCharacter, 'role' | 'role_ability_rank' | 'role_ranks'>, campaignId: string | undefined) {
  const fixers = useFixers(campaignId);
  const snapshotVersion = useCatalogStore((s) => s.snapshotVersion);
  const [chosen, setChosen] = useState('');
  const fixer = fixers.find((n) => n.id === chosen);
  useEffect(() => { setChosen(''); }, [campaignId]);
  // eslint-disable-next-line react-hooks/exhaustive-deps -- snapshotVersion is the snapshot's identity
  const access = useMemo(() => marketAccess(fixer ?? character, getEconomy()), [fixer, hasRole(character, 'Fixer'), rankIn(character, 'Fixer'), snapshotVersion]);
  return { fixers, fixer, access, choose: setChosen };
}
