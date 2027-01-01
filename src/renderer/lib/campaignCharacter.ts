import { useEffect, useState } from 'react';
import { apiClient } from '@/lib/api';
import { nightMarketChanged } from '@/lib/nightMarket';
import { streetEncounterChanged } from '@/lib/streetEncounterChanges';
import { signalCharacterChange, useCharacterChanges, useCharacterStore } from '@/state/characterStore';
import { useCombatStore } from '@/state/combatStore';
import { refreshInventoryOf } from '@/state/inventoryStore';
import { useSessionStore } from '@/state/sessionStore';
import type { AttackBonusView } from '@shared/data/attackBonus';
import type { SkillBonusView } from '@shared/data/skillBonus';
import type { SkillChipView } from '@shared/data/skillChip';
import type { StreetDrugView } from '@shared/rules/streetDrugs';
import type { CyberpunkCharacter } from '@shared/types/character';

/** One campaign's own character. `characterId` is the row its inventory hangs on; only `campaignCharacterId` can pay. */
export interface CampaignCharacter {
  character: CyberpunkCharacter | null;
  campaignCharacterId: string | null;
  characterId: string | null;
  /** What the working cyberware adds to Skills (#549). */
  skillBonuses: SkillBonusView[];
  /** The Skills on their working Skill Chips (#550). */
  skillChips: SkillChipView[];
  /** What their working cyberoptics add to attacks (#551). */
  attackBonuses: AttackBonusView[];
  /** #611: the street drugs in them. */
  streetDrugs: StreetDrugView[];
  /** The in-game day of the campaign (#618), `YYYY-MM-DD`. */
  gameDate: string | null;
}

/** After a change of the campaign's character that did not go through its open sheet; an open sheet of it is read again too. */
export async function characterChanged(campaignId: string): Promise<void> {
  signalCharacterChange();
  await useCharacterStore.getState().refreshShown(campaignId);
}

/** After hours passed (a rest, an hour, a repair): reads the combat status and the encounter, then the inventory of the character it names. */
export async function timePassed(campaignId: string): Promise<void> {
  nightMarketChanged(); // it packs up after some hours (#121)
  streetEncounterChanged(campaignId); // #638
  await useCombatStore.getState().refreshFight(campaignId);
  await refreshInventoryOf(useCombatStore.getState().status?.inventory_character_id);
}

const asked = new Map<string, Promise<CampaignCharacter>>();

/**
 * Reads the character of one campaign; nothing on screen changes. Every form of the board asks after every change, all in
 * the same moment: they share one request. A later call never joins an earlier request, which may be older than the change.
 */
export function readCampaignCharacter(campaignId: string): Promise<CampaignCharacter> {
  const shared = asked.get(campaignId);
  if (shared) return shared;
  const answer = readNow(campaignId);
  asked.set(campaignId, answer);
  queueMicrotask(() => { asked.delete(campaignId); });
  return answer;
}

async function readNow(campaignId: string): Promise<CampaignCharacter> {
  const a = await apiClient.get<{ character?: CyberpunkCharacter | null; campaign_character_id?: string | null; source_character_id?: string | null; skill_bonuses?: SkillBonusView[]; skill_chips?: SkillChipView[]; attack_bonuses?: AttackBonusView[]; game_date?: string; street_drugs?: StreetDrugView[] } | undefined>(
    `/api/game/character/${encodeURIComponent(campaignId)}`,
  );
  const campaignCharacterId = a?.campaign_character_id ?? null;
  return {
    character: a?.character ?? null, campaignCharacterId, characterId: campaignCharacterId ?? a?.source_character_id ?? null,
    skillBonuses: a?.skill_bonuses ?? [], skillChips: a?.skill_chips ?? [], attackBonuses: a?.attack_bonuses ?? [], gameDate: a?.game_date ?? null, streetDrugs: a?.street_drugs ?? [],
  };
}

/**
 * The character of a campaign (#742), for everything that acts or shows something for the active campaign: rolls, combat,
 * netrunning, IP. Its own request, never the shared `characterStore`: that one belongs to the open sheet, which can be of
 * another campaign. Null until the first answer for this campaign; `failed` = the last read failed and older data is shown.
 */
export function useCampaignCharacter(campaignId: string | null | undefined): (CampaignCharacter & { failed: boolean }) | null {
  const version = useCharacterChanges((s) => s.version);
  const session = useSessionStore((s) => s.currentSession?.id);
  const sheet = useCharacterStore((s) => s.activeCharacter); // a change on the open sheet can be this character's
  const combat = useCombatStore((s) => s.status); // new after every hit, rest, repair and item gift
  const [state, setState] = useState<{ campaignId: string; answer: CampaignCharacter & { failed: boolean } } | null>(null);

  useEffect(() => {
    if (!campaignId) return;
    let cancelled = false; // also for the same campaign: an answer from before a change must not land last
    readCampaignCharacter(campaignId).then(
      (a) => { if (!cancelled) setState({ campaignId, answer: { ...a, failed: false } }); },
      () => {
        if (!cancelled) setState((s) => (s?.campaignId === campaignId ? { campaignId, answer: { ...s.answer, failed: true } } : s));
      },
    );
    return () => { cancelled = true; };
  }, [campaignId, version, session, sheet, combat]);

  return state !== null && state.campaignId === campaignId ? state.answer : null;
}
