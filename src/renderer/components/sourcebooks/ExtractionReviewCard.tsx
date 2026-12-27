import { useEffect, useState } from 'react';
import { AlertTriangle, RefreshCw, Trash2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { useSourcebookStore, type UploadedSourcebook } from '@/state/sourcebookStore';
import { apiClient } from '@/lib/api';
import type { ExtractionMetadata, ExtractionCategoryMetadata } from '@shared/types/rag';
import { EXTRACTION_ORDER, categoryBadges, categoryLabel, failedChunksNote, hasExtractionLoss } from './extractionCategories';
import { canReExtract } from './cardFlags';

interface ExtractionReviewCardProps {
  sourcebook: UploadedSourcebook;
}

interface StatusResponse {
  extraction_metadata: ExtractionMetadata | null;
}

function CategoryNotesCell({ meta }: { meta: ExtractionCategoryMetadata }) {
  const parts: string[] = [];
  if (meta.low_confidence_count) parts.push(`${meta.low_confidence_count} low-conf`);
  if (meta.dropped_count) parts.push(`${meta.dropped_count} dropped`);
  if (meta.suspicious_reason) parts.push(meta.suspicious_reason);
  const failedChunks = failedChunksNote(meta);
  if (failedChunks) parts.push(failedChunks);
  if (meta.auto_retried) parts.push('auto-retried');
  // Short extractions and code-derived fields (dropped_count is already listed above)
  const notes = categoryBadges(meta).filter(b => b.kind !== 'dropped');
  const warningCount = meta.validation_warnings?.length ?? 0;
  if (!parts.length && !notes.length && warningCount === 0) return <span className="text-text-muted">—</span>;
  return (
    <span>
      {parts.length > 0 && <span className="text-text-muted">{parts.join(' · ')}</span>}
      {notes.map((n, i) => (
        <span key={n.text}>
          {(parts.length > 0 || i > 0) && <span className="text-text-muted"> · </span>}
          <span className={n.kind === 'incomplete' ? 'text-amber-400' : 'text-text-muted'}>{n.text}</span>
        </span>
      ))}
      {(parts.length > 0 || notes.length > 0) && warningCount > 0 && <span className="text-text-muted"> · </span>}
      {warningCount > 0 && (
        <span className="text-amber-400" title="Validation warnings: potential rule text discrepancies vs sourcebook">
          {warningCount} {warningCount === 1 ? 'warning' : 'warnings'}
        </span>
      )}
    </span>
  );
}

function ExtractionTable({
  metadata,
  expectedCategories,
}: {
  metadata: ExtractionMetadata | null;
  expectedCategories?: string[];
}) {
  return (
    <table className="w-full text-xs border-collapse mt-2">
      <thead>
        <tr className="border-b border-border">
          <th className="text-left py-1 pr-2 font-medium text-text-muted">Category</th>
          <th className="text-right py-1 pr-2 font-medium text-text-muted">Count</th>
          <th className="text-left py-1 pr-2 font-medium text-text-muted">Status</th>
          <th className="text-left py-1 font-medium text-text-muted">Notes</th>
        </tr>
      </thead>
      <tbody>
        {EXTRACTION_ORDER.map(cat => {
          const meta = metadata?.[cat];
          const count = meta?.count ?? 0;
          const isExpected = expectedCategories?.includes(cat) ?? false;
          const zeroButExpected = count === 0 && isExpected;

          return (
            <tr key={cat} className="border-b border-border/50 last:border-0">
              <td className="py-1 pr-2 text-text-secondary">{categoryLabel(cat)}</td>
              <td className="py-1 pr-2 text-right">
                {count > 0 ? (
                  <span className="text-neon-green font-mono">{count}</span>
                ) : zeroButExpected ? (
                  <span
                    className="text-amber-400 font-mono"
                    title="RAG detected content in this category, but nothing was extracted"
                  >
                    ⚠ 0
                  </span>
                ) : (
                  <span className="text-danger font-mono">0</span>
                )}
              </td>
              <td className="py-1 pr-2">
                {meta && count > 0 ? (
                  <span
                    className={
                      meta.status === 'success'
                        ? 'text-neon-green'
                        : meta.status === 'suspicious'
                          ? 'text-amber-400'
                          : 'text-danger'
                    }
                  >
                    {meta.status}
                  </span>
                ) : (
                  <span className="text-text-muted">—</span>
                )}
              </td>
              <td className="py-1">
                {meta ? <CategoryNotesCell meta={meta} /> : <span className="text-text-muted">—</span>}
              </td>
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}

export function ExtractionReviewCard({ sourcebook }: ExtractionReviewCardProps) {
  const { deleteSourcebook, fetchSourcebooks, startPolling } = useSourcebookStore();
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [metadata, setMetadata] = useState<ExtractionMetadata | null>(null);
  const [metaLoading, setMetaLoading] = useState(true);
  const [reExtracting, setReExtracting] = useState(false);
  const [reIndexing, setReIndexing] = useState(false);

  const isFailed = sourcebook.game_data_status === 'extraction_failed';
  // A text-only book ended cleanly with no catalog items: neutral, not a failure (#285)
  const isNoGameData = sourcebook.game_data_status === 'no_game_data';
  // #254 (B2): a catalog-extraction error on an indexed book can be re-extracted too.
  const isGameDataError = sourcebook.game_data_status === 'error';
  const reExtractable = canReExtract(sourcebook.game_data_status);
  const canReIndex = sourcebook.status === 'ready';

  useEffect(() => {
    let cancelled = false;
    setMetaLoading(true);
    apiClient
      .get<StatusResponse>(`/api/sourcebooks/${encodeURIComponent(sourcebook.id)}/status`)
      .then(res => {
        if (!cancelled) setMetadata(res.extraction_metadata ?? null);
      })
      .catch(err => {
        console.error('[ExtractionReviewCard] status fetch:', err);
      })
      .finally(() => {
        if (!cancelled) setMetaLoading(false);
      });
    return () => { cancelled = true; };
  }, [sourcebook.id]);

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

  async function handleReExtract() {
    setReExtracting(true);
    try {
      await apiClient.post(`/api/sourcebooks/${encodeURIComponent(sourcebook.id)}/re-extract`);
      await fetchSourcebooks();
      startPolling(sourcebook.id);
    } catch (err) {
      console.error('[ExtractionReviewCard] re-extract:', err);
      setReExtracting(false);
    }
  }

  async function handleReIndex() {
    setReIndexing(true);
    try {
      await apiClient.post(`/api/sourcebooks/${encodeURIComponent(sourcebook.id)}/re-index`);
      await fetchSourcebooks();
      startPolling(sourcebook.id);
    } catch (err) {
      console.error('[ExtractionReviewCard] re-index:', err);
      setReIndexing(false);
    }
  }

  return (
    <div className="space-y-3">
      {/* Header badge row */}
      <div className="flex items-center gap-2">
        {isFailed ? (
          <>
            <Badge variant="gritty" className="text-xs gap-1">
              <AlertTriangle className="w-3 h-3" />
              Extraction Failed — 0 items extracted
            </Badge>
          </>
        ) : isGameDataError ? (
          <>
            <Badge variant="gritty" className="text-xs gap-1">
              <AlertTriangle className="w-3 h-3" />
              Extraction Error
            </Badge>
            <span className="text-xs text-text-muted">Catalog extraction stopped. Use Re-extract to try again.</span>
          </>
        ) : isNoGameData ? (
          <>
            <Badge variant="outline" className="text-xs">No item data</Badge>
            <span className="text-xs text-text-muted">
              Reference only: this book has no items for the catalog, its rules text is still searchable.
            </span>
          </>
        ) : (
          <>
            <Badge variant="heroic" className="text-xs">Extraction Complete</Badge>
            <span className="text-xs text-text-muted">Pipeline auto-committed catalog data</span>
          </>
        )}
      </div>

      {/* Per-category table */}
      {isNoGameData && (metaLoading || !hasExtractionLoss(metadata)) ? null : metaLoading ? (
        <p className="text-xs text-text-muted">Loading extraction details…</p>
      ) : (
        <ExtractionTable
          metadata={metadata}
          expectedCategories={metadata?.expected_categories}
        />
      )}

      {sourcebook.error_message && (
        <div className="flex items-start gap-1.5 rounded-md border border-warning/50 bg-warning/10 p-2">
          <AlertTriangle className="w-3 h-3 text-warning shrink-0 mt-0.5" />
          <p className="text-xs text-warning">{sourcebook.error_message}</p>
        </div>
      )}

      {/* Action row */}
      <div className="flex items-center gap-2 flex-wrap">
        {canReIndex && (
          <Button
            variant="outline"
            size="sm"
            disabled={reIndexing}
            onClick={handleReIndex}
            title="Re-run chunking and vectorization from cached markdown (skips PDF conversion)"
            className="text-xs h-7 gap-1"
          >
            <RefreshCw className={`w-3 h-3 ${reIndexing ? 'animate-spin' : ''}`} />
            {reIndexing ? 'Re-indexing…' : 'Re-index'}
          </Button>
        )}

        {reExtractable && (
          <Button
            variant="outline"
            size="sm"
            disabled={reExtracting}
            onClick={handleReExtract}
            className="text-xs h-7 gap-1"
          >
            <RefreshCw className={`w-3 h-3 ${reExtracting ? 'animate-spin' : ''}`} />
            {reExtracting ? 'Re-extracting…' : 'Re-extract'}
          </Button>
        )}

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
            className="text-xs h-7 text-danger hover:bg-danger/10 hover:text-danger gap-1"
          >
            <Trash2 className="w-3 h-3" />
            Delete
          </Button>
        )}
      </div>
    </div>
  );
}
