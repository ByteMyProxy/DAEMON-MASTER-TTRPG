import { AlertTriangle, BarChart2, BookOpen, Database, RefreshCw, Trash2 } from 'lucide-react';
import { useWindowManagerStore } from '@/state/windowManagerStore';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { useSourcebookStore, type UploadedSourcebook } from '@/state/sourcebookStore';
import { SourcebookUpload } from './SourcebookUpload';
import { BatchSourcebookUpload } from './BatchSourcebookUpload';
import { ImportProgressCard } from './ImportProgressCard';
import { ImportProgressPanel } from './ImportProgressPanel';
import { ExtractionReviewCard } from './ExtractionReviewCard';
import type { SourcebookRegistryEntry } from '@shared/types/sourcebook-registry';
import registryData from '@shared/data/cyberpunk-red/sourcebook-registry.json';

const registry = registryData as SourcebookRegistryEntry[];

function isImportInProgress(s: UploadedSourcebook): boolean {
  if (s.status === 'error' || s.game_data_status === 'error') return false;
  if (s.status === 'ready' && (
    s.game_data_status === 'extraction_complete' ||
    s.game_data_status === 'extraction_failed'
  )) return false;
  return true;
}

export function SourcebookLibrary() {
  const { openWindow } = useWindowManagerStore();
  const { sourcebooks, error, loading, fetchSourcebooks } = useSourcebookStore();

  // Build set of enabled slugs for conflict detection
  const enabledSlugs = new Set(
    sourcebooks.filter(s => s.enabled).map(s => s.source_name).filter(Boolean) as string[]
  );

  return (
    <div className="space-y-4">
      {error && (
        <div className="rounded-md border border-danger/50 bg-danger/10 p-3">
          <p className="text-sm text-danger">{error}</p>
        </div>
      )}

      <div className="flex gap-4 items-start">
        <div className="flex-1 min-w-0">
          <BatchSourcebookUpload />
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        {registry.map(entry => {
          const uploaded = sourcebooks.find(s => s.source_name === entry.slug);

          // Conflict detection: DLC entry enabled alongside its parent Interface RED volume
          const hasConflictAsDlc =
            !!entry.consolidated_in &&
            enabledSlugs.has(entry.consolidated_in) &&
            enabledSlugs.has(entry.slug);

          // Interface RED entry: check if any enabled DLC consolidates into this volume
          const conflictingDlcs = registry.filter(
            e => e.consolidated_in === entry.slug && enabledSlugs.has(e.slug)
          );
          const hasConflictAsParent = conflictingDlcs.length > 0;
          const hasConflict = hasConflictAsDlc || hasConflictAsParent;

          // Tooltip text for conflict
          let conflictTooltip = '';
          if (hasConflictAsDlc && entry.consolidated_in) {
            const parent = registry.find(e => e.slug === entry.consolidated_in);
            conflictTooltip = `Duplicate items likely -- both ${entry.display_name} and ${parent?.display_name ?? entry.consolidated_in} are active. Consider disabling one.`;
          } else if (hasConflictAsParent) {
            const names = conflictingDlcs.map(e => e.display_name).join(', ');
            conflictTooltip = `Duplicate items likely -- both ${entry.display_name} and ${names} are active. Consider disabling one.`;
          }

          return (
            <SourcebookCard
              key={entry.slug}
              entry={entry}
              uploaded={uploaded}
              hasConflict={hasConflict}
              conflictTooltip={conflictTooltip}
            />
          );
        })}
          </div>
        </div>
        <div className="shrink-0 flex flex-col gap-2">
          <Button variant="outline" size="sm" className="w-full text-xs gap-1.5" onClick={() => fetchSourcebooks()} disabled={loading}>
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            Refresh
          </Button>
          <Button variant="outline" size="sm" className="w-full text-xs gap-1.5" onClick={() => openWindow('sourcebookCache')}>
            <Database className="w-3.5 h-3.5" />
            Manage Cache
          </Button>
          <Button variant="outline" size="sm" className="w-full text-xs gap-1.5" onClick={() => openWindow('sourcebookCatalog')}>
            <BarChart2 className="w-3.5 h-3.5" />
            Catalog Health
          </Button>
          <ImportProgressPanel sourcebooks={sourcebooks} />
        </div>
      </div>
    </div>
  );
}

interface SourcebookCardProps {
  entry: SourcebookRegistryEntry;
  uploaded: UploadedSourcebook | undefined;
  hasConflict: boolean;
  conflictTooltip: string;
}

function SourcebookCard({ entry, uploaded, hasConflict, conflictTooltip }: SourcebookCardProps) {
  const { toggleEnabled, deleteSourcebook } = useSourcebookStore();

  const isReady = uploaded?.status === 'ready' && uploaded?.game_data_status === 'extraction_complete';
  const isExtractionFailed = uploaded?.status === 'ready' && uploaded?.game_data_status === 'extraction_failed';
  const showActions = uploaded && !entry.is_baseline && isReady;
  const showDelete = !!uploaded && !entry.is_baseline;

  function handleDelete() {
    const inProgress = uploaded && isImportInProgress(uploaded);
    const msg = inProgress
      ? `Remove "${entry.display_name}"? The import is currently in progress — deleting now will remove all import data. Any in-progress jobs will be abandoned and wind down naturally.`
      : `Remove "${entry.display_name}"? This will delete the import data and game catalog entries.`;
    if (window.confirm(msg)) {
      deleteSourcebook(uploaded!.id);
    }
  }

  return (
    <Card>
      <CardHeader className="pb-2">
        <div className="flex items-start justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0">
            <BookOpen className="w-4 h-4 text-neon-cyan shrink-0" />
            <CardTitle className="text-sm leading-tight">{entry.display_name}</CardTitle>
          </div>
          <div className="flex items-center gap-1 shrink-0">
            {entry.is_baseline && (
              <Badge variant="inactive" className="text-xs">Core</Badge>
            )}
            {entry.consolidated_in && (
              <Badge variant="outline" className="text-xs">DLC</Badge>
            )}
            {hasConflict && (
              <span title={conflictTooltip}>
                <Badge className="text-xs bg-amber-500/20 text-amber-400 border-amber-500/50 gap-1">
                  <AlertTriangle className="w-3 h-3" />
                  Conflict
                </Badge>
              </span>
            )}
            {uploaded && isReady && uploaded.enabled && (
              <Badge className="text-xs bg-neon-green/20 text-neon-green border-neon-green/50">Active</Badge>
            )}
            {uploaded && isReady && !uploaded.enabled && (
              <Badge variant="inactive" className="text-xs">Disabled</Badge>
            )}
          </div>
        </div>
        <p className="text-xs text-text-muted">{entry.publisher}</p>
      </CardHeader>
      <CardContent>
        {/* Hide registry category chips once extraction data is available — the table shows actual counts */}
        {!(isReady || isExtractionFailed) && (
          <div className="flex flex-wrap gap-1 mb-3">
            {entry.categories.map(cat => (
              <Badge key={cat} variant="outline" className="text-xs capitalize">{cat}</Badge>
            ))}
          </div>
        )}

        {/* Not yet imported */}
        {!uploaded && !entry.is_baseline && (
          <SourcebookUpload slug={entry.slug} displayName={entry.display_name} />
        )}

        {!uploaded && entry.is_baseline && (
          <p className="text-xs text-text-muted italic">Bundled with application</p>
        )}

        {/* Import in progress */}
        {uploaded && isImportInProgress(uploaded) && (
          <ImportProgressCard sourcebook={uploaded} />
        )}

        {/* Extraction complete or failed */}
        {uploaded && (isReady || isExtractionFailed) && (
          <ExtractionReviewCard sourcebook={uploaded} />
        )}

        {/* Error state */}
        {uploaded && (uploaded.status === 'error' || uploaded.game_data_status === 'error') && !isReady && (
          <div className="space-y-2">
            <Badge variant="gritty" className="text-xs">Import Error</Badge>
            {uploaded.error_message && (
              <p className="text-xs text-danger">{uploaded.error_message}</p>
            )}
          </div>
        )}

        {/* Enable/Disable action for fully-imported non-baseline entries */}
        {showActions && (
          <div className="mt-3 pt-3 border-t border-border flex gap-2">
            <Button
              variant="outline"
              size="sm"
              className="text-xs h-7"
              onClick={() => toggleEnabled(uploaded.id, !uploaded.enabled)}
            >
              {uploaded.enabled ? 'Disable' : 'Enable'}
            </Button>
          </div>
        )}

        {/* Delete for errored or stuck imports (showActions covers ready state; ExtractionReviewCard covers extraction_failed) */}
        {showDelete && !showActions && !isExtractionFailed && (
          <div className="mt-3 pt-3 border-t border-border">
            <Button
              variant="outline"
              size="sm"
              className="text-xs h-7 text-danger border-danger/50 hover:bg-danger/10"
              onClick={handleDelete}
            >
              <Trash2 className="w-3 h-3 mr-1" />
              Delete
            </Button>
          </div>
        )}
      </CardContent>
    </Card>
  );
}
