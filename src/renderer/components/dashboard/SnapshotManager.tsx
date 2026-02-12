import { useEffect, useState } from 'react';
import { Save, RotateCcw } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription, DialogFooter } from '@/components/ui/dialog';
import { useCampaignStore } from '@/state/campaignStore';
import { useSessionStore } from '@/state/sessionStore';

function validateSnapshotName(value: string): string | null {
  const trimmed = value.trim();
  if (!trimmed) return 'Snapshot name is required';
  if (trimmed.length > 100) return 'Name must be 100 characters or fewer';
  if (/[/\\]/.test(trimmed) || trimmed.includes('..') || trimmed.includes('\0')) {
    return 'Name contains invalid characters';
  }
  return null;
}

export function SnapshotManager() {
  const activeCampaign = useCampaignStore((s) => s.activeCampaign);
  const { snapshots, fetchSnapshots, saveSnapshot, restoreSnapshot } = useSessionStore();
  const [snapshotName, setSnapshotName] = useState('');
  const [nameError, setNameError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [restoreTarget, setRestoreTarget] = useState<{ id: string; name: string } | null>(null);
  const [restoring, setRestoring] = useState(false);

  useEffect(() => {
    if (activeCampaign?.id) {
      fetchSnapshots(activeCampaign.id);
    }
  }, [activeCampaign?.id, fetchSnapshots]);

  if (!activeCampaign) return null;

  async function handleSave() {
    const err = validateSnapshotName(snapshotName);
    setNameError(err);
    if (err) return;

    setSaving(true);
    try {
      await saveSnapshot(activeCampaign!.id, snapshotName.trim());
      setSnapshotName('');
    } catch {
      // Error handled in store
    } finally {
      setSaving(false);
    }
  }

  async function handleRestore() {
    if (!restoreTarget) return;
    setRestoring(true);
    try {
      await restoreSnapshot(restoreTarget.id);
      setRestoreTarget(null);
    } catch {
      // Error handled in store
    } finally {
      setRestoring(false);
    }
  }

  return (
    <div className="space-y-3">
      <h3 className="text-sm font-semibold text-text-muted uppercase tracking-wider">Snapshots</h3>

      {/* Save snapshot */}
      <div className="flex gap-2">
        <div className="flex-1">
          <Input
            value={snapshotName}
            onChange={(e) => { setSnapshotName(e.target.value); setNameError(null); }}
            placeholder="Snapshot name"
            maxLength={100}
          />
          {nameError && <p className="text-xs text-danger mt-1">{nameError}</p>}
        </div>
        <Button
          onClick={handleSave}
          disabled={saving || !snapshotName.trim()}
          size="sm"
          variant="outline"
          className="border-neon-cyan/50 text-neon-cyan hover:bg-neon-cyan/10"
        >
          <Save className="w-3 h-3 mr-1" />
          {saving ? 'Saving...' : 'Save'}
        </Button>
      </div>

      {/* Snapshot list */}
      {snapshots.length === 0 ? (
        <p className="text-xs text-text-muted py-2">No saves yet</p>
      ) : (
        <div className="space-y-1">
          {snapshots.map((snap) => (
            <div
              key={snap.id}
              className="flex items-center justify-between rounded-md border border-border bg-void/50 px-3 py-2"
            >
              <div>
                <p className="text-sm text-text">{snap.name}</p>
                <p className="text-xs text-text-muted">
                  {new Date(snap.created_at).toLocaleString()}
                </p>
              </div>
              <Button
                variant="ghost"
                size="sm"
                onClick={() => setRestoreTarget({ id: snap.id, name: snap.name })}
                className="text-text-muted hover:text-neon-cyan"
              >
                <RotateCcw className="w-3 h-3 mr-1" />
                Restore
              </Button>
            </div>
          ))}
        </div>
      )}

      {/* Restore confirmation dialog */}
      <Dialog open={!!restoreTarget} onOpenChange={(open) => { if (!open) setRestoreTarget(null); }}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Restore Snapshot</DialogTitle>
            <DialogDescription>
              Restore world state from <strong className="text-text">{restoreTarget?.name}</strong>? Current world state will be overwritten.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="ghost" onClick={() => setRestoreTarget(null)}>Cancel</Button>
            <Button
              onClick={handleRestore}
              disabled={restoring}
              className="bg-neon-cyan text-void hover:bg-neon-cyan/80"
            >
              {restoring ? 'Restoring...' : 'Restore'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
