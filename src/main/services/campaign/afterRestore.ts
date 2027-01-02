import type { CombatService } from '../combat/CombatService.js';
import type { EncounterService } from '../combat/EncounterService.js';
import type { InventoryService } from '../inventory/InventoryService.js';
import type { CampaignManager } from './CampaignManager.js';

interface Services { campaignManager: CampaignManager; combatService: CombatService; encounterService: EncounterService; inventoryService: InventoryService }

/** #812: fits a restored campaign to the fight that is on, by the route and after a restore that the next start finished. Again does no harm. */
export async function afterRestore(campaignId: string, svc: Services): Promise<void> {
  svc.encounterService.findFears(campaignId); // #626
  await svc.combatService.settleDyingNow(campaignId); // #531: a snapshot from before version 7 leaves the fight as it is now
  const characterId = svc.campaignManager.getCampaignCharacterId(campaignId);
  if (characterId === null) return;
  await svc.campaignManager.mirrorCharacterSheet(campaignId); // #503: what the restore left as it was (Roles of another character's file) is true for the world state too
  svc.inventoryService.supplyShields(characterId); // #553: one from before the shield came with its option
  if (!svc.encounterService.getActive(campaignId)) svc.inventoryService.gatherArrows(characterId); // #522
  svc.combatService.settleVehicles(campaignId); // #590: an older snapshot leaves the fight on
  await svc.combatService.settleShortedNow(campaignId); // #555: an outage of a fight that is not on now is over
}
