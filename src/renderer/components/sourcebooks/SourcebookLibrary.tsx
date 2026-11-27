import { useEffect, useState } from 'react';
import { AlertTriangle, BarChart2, BookOpen, Database, RefreshCw, Trash2 } from 'lucide-react';
import { useWindowManagerStore } from '@/state/windowManagerStore';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { useSourcebookStore, fetchSourcebookOverlap, type UploadedSourcebook, type SourcebookOverlapEntry, type SourcebookOverlap } from '@/state/sourcebookStore';
import { BatchSourcebookUpload } from './BatchSourcebookUpload';
import { ImportProgressCard } from './ImportProgressCard';
import { ImportProgressPanel } from './ImportProgressPanel';
import { ExtractionReviewCard } from './ExtractionReviewCard';
import { cardFlags } from './cardFlags';
import type { SourcebookRegistryEntry } from '@shared/types/sourcebook-registry';
import { isGameDataFinished } from '@shared/types/rag';
import registryData from '@shared/data/cyberpunk-red/sourcebook-registry.json';

const registry = registryData as SourcebookRegistryEntry[];

function isImportInProgress(s: UploadedSourcebook): boolean {
  if (s.status === 'error' || s.game_data_status === 'error') return false;
  if (s.status === 'ready' && isGameDataFinished(s.game_data_status)) return false;
  return true;
}

interface CardItem {
  key: string;
  entry: SourcebookRegistryEntry | null;
  uploaded: UploadedSourcebook | undefined;
}

export function SourcebookLibrary() {
  const { openWindow } = useWindowManagerStore();
  const { sourcebooks, error, importNotice, dismissImportNotice, loading, fetchSourcebooks } = useSourcebookStore();

  // Build set of enabled slugs for conflict detection
  const enabledSlugs = new Set(
    sourcebooks.filter(s => s.enabled).map(s => s.source_name).filter(Boolean) as string[]
  );

  // Core Rulebook always shown first, keyed by slug (is_baseline is intentionally false in registry)
  const CORE_SLUG = 'cyberpunk-red';
  const coreEntry = registry.find(e => e.slug === CORE_SLUG);
  const coreUploaded = sourcebooks.find(s => s.source_name === CORE_SLUG);

  // All other uploaded sourcebooks sorted by import date
  const otherCards: CardItem[] = sourcebooks
    .filter(s => s.source_name !== CORE_SLUG)
    .slice()
    .sort((a, b) => a.uploaded_at.localeCompare(b.uploaded_at))
    .map(s => ({
      key: s.source_name ?? s.id,
      entry: registry.find(e => e.slug === s.source_name) ?? null,
      uploaded: s,
    }));

  const cards: CardItem[] = [
    ...(coreEntry ? [{ key: CORE_SLUG, entry: coreEntry, uploaded: coreUploaded }] : []),
    ...otherCards,
  ];

  return (
    <div className="space-y-4">
      {error && (
        <div className="rounded-md border border-danger/50 bg-danger/10 p-3">
          <p className="text-sm text-danger">{error}</p>
        </div>
      )}
      {importNotice && (
        <div role="status" className="flex items-center justify-between gap-3 rounded-md border border-warning/50 bg-warning/10 p-3">
          <p className="text-sm text-warning">{importNotice}</p>
          <Button variant="ghost" size="sm" onClick={dismissImportNotice}>Dismiss</Button>
        </div>
      )}

      <div className="flex gap-4 items-start">
        <div className="flex-1 min-w-0">
          <BatchSourcebookUpload />
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            {cards.map(({ key, entry, uploaded }) => {
              const slug = entry?.slug ?? uploaded?.source_name ?? key;

              // Conflict detection (only meaningful for registry entries with consolidated_in)
              const hasConflictAsDlc =
                !!entry?.consolidated_in &&
                enabledSlugs.has(entry.consolidated_in) &&
                enabledSlugs.has(slug);

              const conflictingDlcs = entry
                ? registry.filter(e => e.consolidated_in === slug && enabledSlugs.has(e.slug))
                : [];
              const hasConflictAsParent = conflictingDlcs.length > 0;
              const hasConflict = hasConflictAsDlc || hasConflictAsParent;

              let conflictTooltip = '';
              if (hasConflictAsDlc && entry?.consolidated_in) {
                const parent = registry.find(e => e.slug === entry.consolidated_in);
                conflictTooltip = `Duplicate items likely -- both ${entry.display_name} and ${parent?.display_name ?? entry.consolidated_in} are active. Consider disabling one.`;
              } else if (hasConflictAsParent) {
                const names = conflictingDlcs.map(e => e.display_name).join(', ');
                conflictTooltip = `Duplicate items likely -- both ${entry!.display_name} and ${names} are active. Consider disabling one.`;
              }

              return (
                <SourcebookCard
                  key={key}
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
  entry: SourcebookRegistryEntry | null;
  uploaded: UploadedSourcebook | undefined;
  hasConflict: boolean;
  conflictTooltip: string;
}

const OVERLAP_WARN_PCT = 15;

function SourcebookCard({ entry, uploaded, hasConflict, conflictTooltip }: SourcebookCardProps) {
  const { toggleEnabled, deleteSourcebook } = useSourcebookStore();
  const [overlapEntries, setOverlapEntries] = useState<SourcebookOverlapEntry[]>([]);

  const isBaseline = entry?.slug === 'cyberpunk-red';
  const displayName = entry?.display_name ?? uploaded?.source_name ?? 'Unknown';
  // A text-only book (no_game_data) is ready too: its rules text is searchable, it just has no catalog items (#285)
  const isReady = uploaded?.status === 'ready'
    && (uploaded?.game_data_status === 'extraction_complete' || uploaded?.game_data_status === 'no_game_data');

  useEffect(() => {
    if (!uploaded || !isReady || isBaseline) return;
    let cancelled = false;
    fetchSourcebookOverlap(uploaded.id).then((data: SourcebookOverlap | null) => {
      if (!cancelled && data) {
        setOverlapEntries(data.overlaps.filter((o: SourcebookOverlapEntry) => o.overlap_pct >= OVERLAP_WARN_PCT));
      }
    });
    return () => { cancelled = true; };
  }, [uploaded?.id, isReady, isBaseline]);
  const isExtractionFailed = uploaded?.status === 'ready' && uploaded?.game_data_status === 'extraction_failed';
  // #254 (B1, B2, T1-A9): a disabled indexed Core Rulebook gets Enable; a ready/error book gets the review card.
  const { showReviewCard, showEnableDisable: showActions, showDelete, showImportError } = cardFlags(isBaseline, uploaded);

  function handleDelete() {
    const inProgress = uploaded && isImportInProgress(uploaded);
    const msg = inProgress
      ? `Remove "${displayName}"? The import is currently in progress — deleting now will remove all import data. Any in-progress jobs will be abandoned and wind down naturally.`
      : `Remove "${displayName}"? This will delete the import data and game catalog entries.`;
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
            <CardTitle className="text-sm leading-tight">{displayName}</CardTitle>
          </div>
          <div className="flex items-center gap-1 shrink-0">
            {isBaseline && (
              <Badge variant="inactive" className="text-xs">Core</Badge>
            )}
            {entry?.consolidated_in && (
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
        {entry?.publisher && <p className="text-xs text-text-muted">{entry.publisher}</p>}
      </CardHeader>
      <CardContent>
        {/* Hide registry category chips once extraction data is available — the table shows actual counts */}
        {!(isReady || isExtractionFailed) && entry?.categories && entry.categories.length > 0 && (
          <div className="flex flex-wrap gap-1 mb-3">
            {entry.categories.map((cat: string) => (
              <Badge key={cat} variant="outline" className="text-xs capitalize">{cat}</Badge>
            ))}
          </div>
        )}

        {!uploaded && isBaseline && (
          <p className="text-xs text-text-muted italic">Not yet imported — use the batch uploader above</p>
        )}

        {/* Import in progress */}
        {/* A9: a disabled indexed book waits for Enable (no extraction runs), so it shows no progress card */}
        {uploaded && isImportInProgress(uploaded) && !(uploaded.enabled === false && uploaded.status === 'ready') && (
          <ImportProgressCard sourcebook={uploaded} />
        )}

        {/* Extraction complete or failed */}
        {uploaded && showReviewCard && (
          <ExtractionReviewCard sourcebook={uploaded} />
        )}

        {/* Error state */}
        {uploaded && showImportError && (
          <div className="space-y-2">
            <Badge variant="gritty" className="text-xs">Import Error</Badge>
            {uploaded.error_message && (
              <p className="text-xs text-danger">{uploaded.error_message}</p>
            )}
          </div>
        )}

        {/* Chunk overlap detection — only shown for ready non-baseline with significant overlap */}
        {overlapEntries.length > 0 && (
          <div className="mt-2 space-y-1">
            <p className="text-xs text-text-muted font-medium">Content overlap detected:</p>
            {overlapEntries.map((o: SourcebookOverlapEntry) => (
              <div
                key={o.document_id}
                className={`flex items-center justify-between text-xs px-2 py-1 rounded border ${
                  o.overlap_pct >= 50
                    ? 'bg-amber-500/10 border-amber-500/40 text-amber-400'
                    : 'bg-amber-500/5 border-amber-500/20 text-amber-500/80'
                }`}
                title={`${o.shared_chunks} shared chunks with ${o.source_name}`}
              >
                <span className="truncate">{o.source_name}</span>
                <span className="shrink-0 ml-2 font-mono">{o.overlap_pct}%</span>
              </div>
            ))}
          </div>
        )}

        {/* Enable/Disable action for fully-imported non-baseline entries */}
        {uploaded && showActions && (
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
        {showDelete && (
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
