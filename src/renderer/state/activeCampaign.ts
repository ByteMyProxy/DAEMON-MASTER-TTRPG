import { useCampaignStore } from './campaignStore';

/**
 * True once the player has switched to a campaign other than the one a request was for: its answer or failure must then
 * change nothing on screen. False while no campaign is active.
 */
export function isOtherCampaign(campaignId: string): boolean {
  const active = useCampaignStore.getState().activeCampaign?.id;
  return active !== undefined && active !== campaignId;
}
