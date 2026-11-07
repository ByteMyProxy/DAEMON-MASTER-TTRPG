import { BookOpen } from 'lucide-react';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import type { UploadedSourcebook } from '@/state/sourcebookStore';
import { ImportProgressCard } from './ImportProgressCard';
import registryData from '@shared/data/cyberpunk-red/sourcebook-registry.json';
import type { SourcebookRegistryEntry } from '@shared/types/sourcebook-registry';
import { isGameDataFinished } from '@shared/types/rag';

const registry = registryData as SourcebookRegistryEntry[];

interface ImportProgressPanelProps {
  sourcebooks: UploadedSourcebook[];
}

function isImportInProgress(s: UploadedSourcebook): boolean {
  if (s.status === 'error' || s.game_data_status === 'error') return false;
  if (s.status === 'ready' && isGameDataFinished(s.game_data_status)) return false;
  return true;
}

function displayName(s: UploadedSourcebook): string {
  if (!s.source_name) return 'Unknown Sourcebook';
  const entry = registry.find(e => e.slug === s.source_name);
  return entry?.display_name ?? s.source_name;
}

export function ImportProgressPanel({ sourcebooks }: ImportProgressPanelProps) {
  const active = sourcebooks.filter(isImportInProgress);

  return (
    <Card className="w-72 shrink-0 self-start sticky top-4">
      <CardHeader className="pb-2">
        <CardTitle className="text-sm flex items-center gap-2">
          <BookOpen className="w-4 h-4 text-neon-cyan shrink-0" />
          Import Progress
        </CardTitle>
      </CardHeader>
      <CardContent>
        {active.length === 0 ? (
          <p className="text-xs text-text-muted italic">No active imports.</p>
        ) : (
          <div className="space-y-4">
            {active.map(s => (
              <div key={s.id}>
                <p className="text-xs font-medium text-text mb-2 truncate" title={displayName(s)}>
                  {displayName(s)}
                </p>
                <ImportProgressCard sourcebook={s} />
              </div>
            ))}
          </div>
        )}
      </CardContent>
    </Card>
  );
}
