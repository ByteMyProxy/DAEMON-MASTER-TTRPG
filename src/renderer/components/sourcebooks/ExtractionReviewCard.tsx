import { useState } from 'react';
import { AlertTriangle, Trash2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { useSourcebookStore, type UploadedSourcebook } from '@/state/sourcebookStore';

interface ExtractionReviewCardProps {
  sourcebook: UploadedSourcebook;
}

export function ExtractionReviewCard({ sourcebook }: ExtractionReviewCardProps) {
  const { deleteSourcebook } = useSourcebookStore();
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [deleting, setDeleting] = useState(false);

  async function handleDelete() {
    if (!confirmDelete) {
      setConfirmDelete(true);
      return;
    }
    setDeleting(true);
    try {
      await deleteSourcebook(sourcebook.id);
    } catch {
      // Error shown via store
    } finally {
      setDeleting(false);
      setConfirmDelete(false);
    }
  }

  return (
    <div className="space-y-3">
      <div className="flex items-center gap-2">
        <Badge variant="heroic" className="text-xs">Extraction Complete</Badge>
        <span className="text-xs text-text-muted">Pipeline auto-committed catalog data</span>
      </div>

      {sourcebook.error_message && (
        <div className="flex items-start gap-1.5 rounded-md border border-warning/50 bg-warning/10 p-2">
          <AlertTriangle className="w-3 h-3 text-warning shrink-0 mt-0.5" />
          <p className="text-xs text-warning">{sourcebook.error_message}</p>
        </div>
      )}

      <div className="flex items-center gap-2">
        {confirmDelete ? (
          <>
            <span className="text-xs text-danger">Confirm delete?</span>
            <Button
              variant="destructive"
              size="sm"
              disabled={deleting}
              onClick={handleDelete}
              className="text-xs h-7"
            >
              {deleting ? 'Deleting...' : 'Yes, Delete'}
            </Button>
            <Button
              variant="outline"
              size="sm"
              disabled={deleting}
              onClick={() => setConfirmDelete(false)}
              className="text-xs h-7"
            >
              Cancel
            </Button>
          </>
        ) : (
          <Button
            variant="outline"
            size="sm"
            onClick={handleDelete}
            className="text-xs h-7 text-danger hover:text-danger gap-1"
          >
            <Trash2 className="w-3 h-3" />
            Delete
          </Button>
        )}
      </div>
    </div>
  );
}
