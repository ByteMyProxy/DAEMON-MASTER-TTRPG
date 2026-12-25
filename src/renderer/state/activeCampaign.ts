import { useCampaignStore } from './campaignStore';

/**
 * True once the player has switched to a campaign other than the one a request was for: its answer or failure must then
 * change nothing on screen. False while no campaign is active.
 */
export function isOtherCampaign(campaignId: string): boolean {
  const active = useCampaignStore.getState().activeCampaign?.id;
  return active !== undefined && active !== campaignId;
}

/**
 * Runs `fn` right after every change of the active campaign, with the new id (undefined when none is active). A store
 * that holds one campaign's data empties itself here before it reads the new campaign's (#742): a read that fails must
 * not leave the old campaign's data on screen or in what the GM is told.
 */
export function onCampaignChange(fn: (campaignId: string | undefined) => void): void {
  useCampaignStore.subscribe((s, prev) => {
    if (s.activeCampaign?.id !== prev.activeCampaign?.id) fn(s.activeCampaign?.id);
  });
}
