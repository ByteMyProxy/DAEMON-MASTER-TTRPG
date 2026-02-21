import { useEffect } from 'react';
import { useSourcebookStore } from '@/state/sourcebookStore';
import { SourcebookLibrary } from '@/components/sourcebooks/SourcebookLibrary';

export function SourcebooksPage() {
  const { fetchSourcebooks, stopAllPolling } = useSourcebookStore();

  useEffect(() => {
    fetchSourcebooks();
    return () => {
      stopAllPolling();
    };
  }, [fetchSourcebooks, stopAllPolling]);

  return (
    <div className="p-6 space-y-6 h-full overflow-y-auto">
      <div className="flex items-center justify-between">
        <h2 className="text-2xl font-bold text-text">Sourcebooks</h2>
      </div>
      <SourcebookLibrary />
    </div>
  );
}
