import { CheckCircle, XCircle, Loader2, Circle } from 'lucide-react';
import type { UploadedSourcebook } from '@/state/sourcebookStore';

interface ImportProgressCardProps {
  sourcebook: UploadedSourcebook;
}

type StageState = 'pending' | 'in_progress' | 'complete' | 'error';

interface StageRow {
  label: string;
  state: StageState;
  errorMessage?: string;
}

function getStages(sourcebook: UploadedSourcebook): StageRow[] {
  const { status, game_data_status, error_message } = sourcebook;

  // PDF Conversion: done as soon as we're past 'uploaded'
  const pdfState: StageState =
    status === 'uploaded' ? 'in_progress'
    : status === 'error' ? 'error'
    : 'complete';

  // RAG Vectorization
  const ragState: StageState =
    status === 'uploaded' ? 'pending'
    : status === 'extracting' || status === 'chunking' || status === 'vectorizing' ? 'in_progress'
    : status === 'ready' ? 'complete'
    : 'error';

  // Catalog Extraction
  const gameDataState: StageState =
    game_data_status === 'pending' || game_data_status === 'staged' ? 'pending'
    : game_data_status === 'extracting' ? 'in_progress'
    : game_data_status === 'extraction_complete' ? 'complete'
    : 'error';  // covers extraction_failed and error

  return [
    { label: 'PDF Conversion', state: pdfState, errorMessage: pdfState === 'error' ? (error_message ?? 'Conversion failed') : undefined },
    { label: 'RAG Vectorization', state: ragState, errorMessage: ragState === 'error' ? (error_message ?? 'Vectorization failed') : undefined },
    { label: 'Catalog Extraction', state: gameDataState, errorMessage: gameDataState === 'error' ? (error_message ?? (game_data_status === 'extraction_failed' ? 'Catalog Extraction Failed (0 items — check timeout)' : 'Extraction failed')) : undefined },
  ];
}

function StageIcon({ state }: { state: StageState }) {
  switch (state) {
    case 'complete':
      return <CheckCircle className="w-4 h-4 text-neon-green shrink-0" />;
    case 'error':
      return <XCircle className="w-4 h-4 text-danger shrink-0" />;
    case 'in_progress':
      return <Loader2 className="w-4 h-4 text-neon-cyan shrink-0 animate-spin" />;
    default:
      return <div className="w-4 h-4 rounded-full border border-border shrink-0" />;
  }
}

const ORDERED_CATEGORIES = ['weapons', 'cyberware', 'gear', 'armor', 'fashion', 'programs', 'vehicles'] as const;
const CATEGORY_LABELS: Record<string, string> = {
  weapons: 'Weapons', cyberware: 'Cyberware', gear: 'Gear', armor: 'Armor',
  fashion: 'Fashion', programs: 'Programs', vehicles: 'Vehicles',
};
// Mirror server-side sliding window concurrency so in-progress indicators are accurate.
const CATEGORY_CONCURRENCY = 2;

function CategoryExtractionTable({ done, total }: { done: number; total: number }) {
  const visibleCats = ORDERED_CATEGORIES.slice(0, Math.max(total, ORDERED_CATEGORIES.length));
  return (
    <div className="mt-1.5 ml-6">
      <table className="w-full text-xs border-collapse">
        <tbody>
          {visibleCats.map((cat, i) => {
            const isDone = i < done;
            const isActive = !isDone && i < done + CATEGORY_CONCURRENCY;
            return (
              <tr key={cat} className="border-b border-border/30 last:border-0">
                <td className="py-0.5 pr-2 w-4 align-middle">
                  {isDone
                    ? <CheckCircle className="w-3 h-3 text-neon-green" />
                    : isActive
                      ? <Loader2 className="w-3 h-3 text-neon-cyan animate-spin" />
                      : <Circle className="w-3 h-3 text-border" />}
                </td>
                <td className={`py-0.5 pr-3 whitespace-nowrap align-middle ${isDone ? 'text-text-muted' : isActive ? 'text-text' : 'text-text-muted/40'}`}>
                  {CATEGORY_LABELS[cat]}
                </td>
                <td className="py-0.5 w-full align-middle">
                  {isActive && (
                    <div className="h-1 bg-border rounded-full overflow-hidden">
                      <div className="h-full w-1/2 bg-neon-cyan rounded-full animate-pulse" />
                    </div>
                  )}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

export function ImportProgressCard({ sourcebook }: ImportProgressCardProps) {
  const stages = getStages(sourcebook);
  const { game_data_status, extraction_categories_done, extraction_categories_total } = sourcebook;
  const showCategoryProgress =
    game_data_status === 'extracting' &&
    extraction_categories_total != null &&
    extraction_categories_total > 0;

  return (
    <div className="space-y-2">
      {stages.map(stage => (
        <div key={stage.label}>
          <div className="flex items-center gap-2">
            <StageIcon state={stage.state} />
            <span className={`text-xs ${stage.state === 'error' ? 'text-danger' : stage.state === 'complete' ? 'text-text-muted' : 'text-text'}`}>
              {stage.label}
            </span>
            {stage.errorMessage && (
              <span className="text-xs text-danger ml-auto truncate max-w-[140px]" title={stage.errorMessage}>
                {stage.errorMessage}
              </span>
            )}
          </div>
          {stage.label === 'Catalog Extraction' && showCategoryProgress && (
            <CategoryExtractionTable
              done={extraction_categories_done ?? 0}
              total={extraction_categories_total}
            />
          )}
        </div>
      ))}
    </div>
  );
}
