import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription, DialogFooter } from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { useCampaignStore } from '@/state/campaignStore';
import { useState } from 'react';
import type { CampaignMetadata } from '@shared/types/campaign';

interface DeleteConfirmDialogProps {
  campaign: CampaignMetadata | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

export function DeleteConfirmDialog({ campaign, open, onOpenChange }: DeleteConfirmDialogProps) {
  const [deleting, setDeleting] = useState(false);
  const deleteCampaign = useCampaignStore((s) => s.deleteCampaign);

  async function handleDelete() {
    if (!campaign) return;
    setDeleting(true);
    try {
      await deleteCampaign(campaign.id);
      onOpenChange(false);
    } catch {
      // Error is set in the store
    } finally {
      setDeleting(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Delete Campaign</DialogTitle>
          <DialogDescription>
            This will permanently delete <strong className="text-text">{campaign?.name}</strong> and all associated data including sessions, snapshots, and world state. This action cannot be undone.
          </DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <Button type="button" variant="ghost" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button
            onClick={handleDelete}
            disabled={deleting}
            className="bg-danger text-white hover:bg-danger/80"
          >
            {deleting ? 'Deleting...' : 'Delete'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
