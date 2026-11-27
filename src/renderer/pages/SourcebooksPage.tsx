import { useEffect } from 'react';
import { useSourcebookStore } from '@/state/sourcebookStore';
import { SourcebookLibrary } from '@/components/sourcebooks/SourcebookLibrary';

export function SourcebooksPage() {
  const { fetchSourcebooks } = useSourcebookStore();

  // #254: no cleanup. Import polling is store-level and outlives this window, so the catalog unlocks on completion.
  useEffect(() => { void fetchSourcebooks(); }, [fetchSourcebooks]);

  return (
    <div className="p-6 space-y-6 h-full overflow-y-auto">
      <div className="flex items-center justify-between">
        <h2 className="text-2xl font-bold text-text">Sourcebooks</h2>
      </div>
      <SourcebookLibrary />
    </div>
  );
}
