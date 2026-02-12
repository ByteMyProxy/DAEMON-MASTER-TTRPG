import { useEffect, useState } from 'react';
import { Plus } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { useCampaignStore } from '@/state/campaignStore';
import { CampaignCard } from '@/components/dashboard/CampaignCard';
import { CreateCampaignDialog } from '@/components/dashboard/CreateCampaignDialog';
import { DeleteConfirmDialog } from '@/components/dashboard/DeleteConfirmDialog';
import { EmptyState } from '@/components/dashboard/EmptyState';
import { ActiveCampaignHero } from '@/components/dashboard/ActiveCampaignHero';
import { SnapshotManager } from '@/components/dashboard/SnapshotManager';
import type { CampaignMetadata } from '@shared/types/campaign';

export function DashboardPage() {
  const { campaigns, activeCampaign, loading, error, fetchCampaigns, fetchActiveCampaign, activateCampaign } = useCampaignStore();
  const [createOpen, setCreateOpen] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<CampaignMetadata | null>(null);

  useEffect(() => {
    fetchCampaigns();
    fetchActiveCampaign();
  }, [fetchCampaigns, fetchActiveCampaign]);

  return (
    <div className="p-6 space-y-6 h-full overflow-y-auto">
      {/* Header section with title and create button */}
      <div className="flex items-center justify-between">
        <h2 className="text-2xl font-bold text-text">Campaigns</h2>
        {campaigns.length > 0 && (
          <Button onClick={() => setCreateOpen(true)} className="bg-neon-cyan text-void hover:bg-neon-cyan/80">
            <Plus className="w-4 h-4 mr-1" />
            New Campaign
          </Button>
        )}
      </div>

      {/* Error display */}
      {error && (
        <div className="rounded-md border border-danger/50 bg-danger/10 p-3">
          <p className="text-sm text-danger">{error}</p>
        </div>
      )}

      {/* Active campaign hero + snapshots */}
      {activeCampaign && (
        <div className="space-y-4">
          <ActiveCampaignHero />
          <SnapshotManager />
        </div>
      )}

      {/* Loading state */}
      {loading && campaigns.length === 0 && (
        <div className="flex items-center justify-center py-20">
          <p className="text-text-muted">Loading campaigns...</p>
        </div>
      )}

      {/* Empty state */}
      {!loading && campaigns.length === 0 && (
        <EmptyState onCreateClick={() => setCreateOpen(true)} />
      )}

      {/* Campaign grid */}
      {campaigns.length > 0 && (
        <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
          {campaigns.map((campaign) => (
            <CampaignCard
              key={campaign.id}
              campaign={campaign}
              isActive={activeCampaign?.id === campaign.id}
              onActivate={activateCampaign}
              onDelete={(id) => {
                const target = campaigns.find((c) => c.id === id);
                if (target) setDeleteTarget(target);
              }}
            />
          ))}
        </div>
      )}

      {/* Dialogs */}
      <CreateCampaignDialog open={createOpen} onOpenChange={setCreateOpen} />
      <DeleteConfirmDialog campaign={deleteTarget} open={!!deleteTarget} onOpenChange={(open) => { if (!open) setDeleteTarget(null); }} />
    </div>
  );
}
