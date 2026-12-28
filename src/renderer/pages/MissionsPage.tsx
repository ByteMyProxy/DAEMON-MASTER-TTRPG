import { MissionPayout } from '@/components/missions/MissionPayout';
import { useCampaignStore } from '@/state/campaignStore';
import { PlaceholderPage } from './PlaceholderPage';

export function MissionsPage() {
  const campaignId = useCampaignStore((s) => s.activeCampaign?.id);
  const board = <PlaceholderPage title="Mission Board" issueNumber={24} />;
  return campaignId ? <MissionPayout key={campaignId} campaignId={campaignId}>{board}</MissionPayout> : board;
}
