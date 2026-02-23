import { SourcebookCacheCard } from '@/components/sourcebooks/SourcebookCacheCard';

export function SourcebookCachePage() {
  return (
    <div className="p-6 space-y-6 h-full overflow-y-auto">
      <h2 className="text-2xl font-bold text-text">Sourcebook Cache</h2>
      <SourcebookCacheCard />
    </div>
  );
}
