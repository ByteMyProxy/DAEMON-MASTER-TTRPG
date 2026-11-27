import { CheckCircle, XCircle, Loader2, Circle } from 'lucide-react';
import type { UploadedSourcebook } from '@/state/sourcebookStore';
import { EXTRACTION_ORDER, categoryLabel } from './extractionCategories';
import { getStages, type StageState } from './importStages';

interface ImportProgressCardProps {
  sourcebook: UploadedSourcebook;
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

const ORDERED_CATEGORIES = EXTRACTION_ORDER;
// Mirror server-side sliding window concurrency so in-progress indicators are accurate.
const CATEGORY_CONCURRENCY = 2;

function CategoryExtractionTable({ done, total }: { done: number; total: number }) {
  // A targeted run (e.g. a lifepath-only Re-extract) has fewer categories than the full order, and the server
  // reports counts only: labelling rows by position would name the wrong category (#260 A8). Show the count instead.
  if (total !== ORDERED_CATEGORIES.length) {
    return <p className="mt-1.5 ml-6 text-xs text-text-muted">{Math.min(done, total)} of {total} categories extracted</p>;
  }
  const visibleCats = ORDERED_CATEGORIES;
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
                  {categoryLabel(cat)}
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
