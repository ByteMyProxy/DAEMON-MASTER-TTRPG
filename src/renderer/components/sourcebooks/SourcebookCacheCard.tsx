import { useState, useEffect } from 'react';
import { Trash2, Search } from 'lucide-react';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { apiClient } from '@/lib/api';
import registryData from '@shared/data/cyberpunk-red/sourcebook-registry.json';
import type { SourcebookRegistryEntry } from '@shared/types/sourcebook-registry';

const registry = registryData as SourcebookRegistryEntry[];

interface CacheEntry {
  id: string;
  source_name: string;
  cache_size_bytes: number;
  cached_at: string;
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function displayName(sourceName: string): string {
  return registry.find(e => e.slug === sourceName)?.display_name ?? sourceName;
}

export function SourcebookCacheCard() {
  const [entries, setEntries] = useState<CacheEntry[]>([]);
  const [filter, setFilter] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [deleting, setDeleting] = useState<Set<string>>(new Set());

  const fetchCache = async () => {
    try {
      setLoading(true);
      const data = await apiClient.get<{ cache: CacheEntry[] }>('/api/sourcebooks/cache');
      setEntries(data.cache);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Failed to load cache');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => { fetchCache(); }, []);

  const handleDelete = async (id: string) => {
    setDeleting(prev => new Set(prev).add(id));
    try {
      await apiClient.delete(`/api/sourcebooks/${id}/cache`);
      setEntries(prev => prev.filter(e => e.id !== id));
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Delete failed');
    } finally {
      setDeleting(prev => { const s = new Set(prev); s.delete(id); return s; });
    }
  };

  const filtered = entries.filter(e =>
    displayName(e.source_name).toLowerCase().includes(filter.toLowerCase()) ||
    e.source_name.toLowerCase().includes(filter.toLowerCase())
  );

  const totalSize = entries.reduce((sum, e) => sum + e.cache_size_bytes, 0);

  return (
    <Card>
      <CardHeader className="pb-3">
        <div className="flex items-center justify-between">
          <CardTitle className="text-base">
            Cached Files
            {entries.length > 0 && (
              <span className="ml-2 text-xs text-text-muted font-normal">
                {entries.length} file{entries.length !== 1 ? 's' : ''} · {formatBytes(totalSize)} total
              </span>
            )}
          </CardTitle>
        </div>
        <div className="relative mt-2">
          <Search className="absolute left-2.5 top-2.5 h-3.5 w-3.5 text-text-muted" />
          <Input
            placeholder="Filter by sourcebook..."
            value={filter}
            onChange={e => setFilter(e.target.value)}
            className="pl-8 h-8 text-sm"
          />
        </div>
      </CardHeader>
      <CardContent>
        {error && <p className="text-sm text-danger mb-3">{error}</p>}
        {loading ? (
          <p className="text-sm text-text-muted italic">Loading...</p>
        ) : filtered.length === 0 ? (
          <p className="text-sm text-text-muted italic">
            {entries.length === 0 ? 'No cached files.' : 'No results match your filter.'}
          </p>
        ) : (
          <div className="divide-y divide-border">
            {filtered.map(entry => (
              <div key={entry.id} className="flex items-center justify-between py-2.5">
                <div className="min-w-0">
                  <p className="text-sm font-medium text-text truncate">{displayName(entry.source_name)}</p>
                  <p className="text-xs text-text-muted">
                    {formatBytes(entry.cache_size_bytes)} · cached {new Date(entry.cached_at).toLocaleDateString()}
                  </p>
                </div>
                <Button
                  variant="outline"
                  size="sm"
                  className="ml-3 h-7 text-xs text-danger border-danger/50 hover:bg-danger/10 shrink-0"
                  disabled={deleting.has(entry.id)}
                  onClick={() => handleDelete(entry.id)}
                >
                  <Trash2 className="w-3 h-3 mr-1" />
                  {deleting.has(entry.id) ? 'Deleting...' : 'Delete'}
                </Button>
              </div>
            ))}
          </div>
        )}
      </CardContent>
    </Card>
  );
}
