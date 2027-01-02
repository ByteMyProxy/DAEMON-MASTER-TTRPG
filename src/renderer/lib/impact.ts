import { useMemo } from 'react';
import { impactDvs, type ImpactAct, type ImpactOutcome, type ImpactRequest } from '@shared/rules/charismaticImpact';
import { getRoleAbilities } from '@shared/data/GameDataLoader';
import { useCatalogStore } from '@/state/catalogStore';
import { useNpcStore } from '@/state/npcStore';
import { isOtherCampaign } from '@/state/activeCampaign';
import type { NpcRow } from '@shared/types/npc';

/** #504: the DVs of Charismatic Impact by audience, as the imported rulebook has them; null without them. */
export function useImpactDvs(): ReturnType<typeof impactDvs> {
  const version = useCatalogStore((s) => s.snapshotVersion);
  return useMemo(() => impactDvs(getRoleAbilities()), [version]); // eslint-disable-line react-hooks/exhaustive-deps
}

/** Who can be picked: only fans do favors, so only they can be asked for one; nobody is won twice. */
export const impactPeople = (act: ImpactAct, npcs: readonly NpcRow[]): NpcRow[] => npcs.filter((n) => Boolean(n.fan) === (act === 'favor'));

/** The check as the picker shows it: somebody who is not on its list any more (won meanwhile, deleted, of another campaign) is not meant. */
export function shownImpact({ npc_id, ...rest }: ImpactRequest, npcs: readonly NpcRow[]): ImpactRequest {
  return npc_id && impactPeople(rest.act, npcs).some((n) => n.id === npc_id) ? { ...rest, npc_id } : rest;
}

/** The server marked whoever was won; the lists on screen follow. */
export function followImpact(campaignId: string, impact: ImpactOutcome | undefined): void {
  if (impact?.npc?.fan && !isOtherCampaign(campaignId)) useNpcStore.getState().updateNpc(impact.npc.id, { fan: true });
}
