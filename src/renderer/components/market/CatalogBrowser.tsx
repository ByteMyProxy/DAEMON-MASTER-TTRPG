import { useState, useEffect, useMemo } from 'react';
import { Search } from 'lucide-react';
import { Input } from '@/components/ui/input';
import { apiClient } from '@/lib/api';
import { ItemCard } from './ItemCard';

interface CatalogEntry {
  itemKey: string;
  name: string;
  cost: number;
  category: string;
  availability?: string;
  covers?: ('head' | 'body')[];
  is_set?: boolean;
}

interface CatalogData {
  [category: string]: Array<Record<string, unknown>>;
}

// Catalog categories that have a cost field and are purchaseable
const PURCHASEABLE_CATEGORIES = ['weapons', 'armor', 'gear', 'cyberware', 'programs', 'fashion', 'weapon_attachments', 'ammunition'];

function normalizeCost(item: Record<string, unknown>): number {
  const cost = item.cost;
  if (typeof cost === 'number') return cost;
  return 0;
}

function normalizeAvailability(item: Record<string, unknown>): string | undefined {
  const av = item.availability;
  if (typeof av === 'string') return av.replace(/_/g, ' ');
  return undefined;
}

function buildCatalogEntries(catalogData: CatalogData): CatalogEntry[] {
  const entries: CatalogEntry[] = [];
  const seen = new Set<string>();
  for (const [category, items] of Object.entries(catalogData)) {
    if (!PURCHASEABLE_CATEGORIES.includes(category)) continue;
    if (!Array.isArray(items)) continue;
    for (const item of items) {
      const name = item.name as string;
      if (!name) continue;
      const cost = normalizeCost(item);
      if (cost <= 0) continue;
      const itemKey = `${category}:${name.toLowerCase()}`;
      if (seen.has(itemKey)) continue;
      seen.add(itemKey);
      const covers = category === 'armor' && Array.isArray(item.covers)
        ? (item.covers as unknown[]).filter((v): v is 'head' | 'body' => v === 'head' || v === 'body')
        : undefined;
      const is_set = category === 'armor' && item.is_set === true ? true : undefined;
      entries.push({
        itemKey,
        name,
        cost,
        category,
        availability: normalizeAvailability(item),
        covers,
        is_set,
      });
    }
  }
  return entries.sort((a, b) => a.name.localeCompare(b.name));
}

interface CatalogBrowserProps {
  characterId: string;
  initialCategory?: string;
  initialSearch?: string;
}

export function CatalogBrowser({ characterId, initialCategory, initialSearch }: CatalogBrowserProps) {
  const [catalog, setCatalog] = useState<CatalogEntry[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [search, setSearch] = useState(initialSearch ?? '');
  const [selectedCategory, setSelectedCategory] = useState<string>(initialCategory ?? 'all');

  useEffect(() => {
    if (initialCategory) setSelectedCategory(initialCategory);
  }, [initialCategory]);

  useEffect(() => {
    if (initialSearch !== undefined) setSearch(initialSearch);
  }, [initialSearch]);

  useEffect(() => {
    setLoading(true);
    apiClient.get<CatalogData>('/api/catalog')
      .then((data) => {
        setCatalog(buildCatalogEntries(data));
        setLoading(false);
      })
      .catch(() => {
        setError('Failed to load catalog.');
        setLoading(false);
      });
  }, []);

  const categories = useMemo(() => {
    const seen = new Set<string>();
    for (const e of catalog) seen.add(e.category);
    return ['all', ...Array.from(seen).sort()];
  }, [catalog]);

  const filtered = useMemo(() => {
    return catalog.filter((e) => {
      if (selectedCategory !== 'all' && e.category !== selectedCategory) return false;
      if (search.trim()) {
        const q = search.toLowerCase();
        return e.name.toLowerCase().includes(q) || e.category.includes(q);
      }
      return true;
    });
  }, [catalog, selectedCategory, search]);

  if (loading) {
    return <p className="text-sm text-text-muted py-4">Loading catalog...</p>;
  }

  if (error) {
    return <p className="text-sm text-danger py-4">{error}</p>;
  }

  return (
    <div className="space-y-3">
      {/* Search + Filter */}
      <div className="flex gap-2">
        <div className="relative flex-1">
          <Search className="absolute left-2.5 top-2.5 h-3.5 w-3.5 text-text-muted pointer-events-none" />
          <Input
            className="pl-8 h-8 text-sm"
            placeholder="Search items..."
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
        </div>
        <select
          className="h-8 rounded-md border border-input bg-background px-2 text-xs text-text focus:outline-none"
          value={selectedCategory}
          onChange={(e) => setSelectedCategory(e.target.value)}
        >
          {categories.map((c) => (
            <option key={c} value={c}>
              {c === 'all' ? 'All categories' : c}
            </option>
          ))}
        </select>
      </div>

      {/* Results count */}
      <p className="text-xs text-text-muted">{filtered.length} item{filtered.length !== 1 ? 's' : ''}</p>

      {/* Item grid — armor splits into Head / Body subsections */}
      {selectedCategory === 'armor' && filtered.length > 0 ? (
        <div className="space-y-4">
          {(['head', 'body'] as const).map((slot) => {
            const slotItems = filtered.filter((e) => e.covers?.includes(slot));
            if (slotItems.length === 0) return null;
            return (
              <div key={slot}>
                <p className="text-xs font-semibold uppercase tracking-wider text-text-muted mb-2">
                  {slot === 'head' ? 'Head Armor' : 'Body Armor'}
                </p>
                <div className="grid grid-cols-1 gap-2">
                  {slotItems.map((entry) => (
                    <ItemCard
                      key={entry.itemKey}
                      itemKey={entry.itemKey}
                      name={entry.name}
                      cost={entry.cost}
                      category={entry.category}
                      availability={entry.availability}
                      covers={entry.covers}
                      is_set={entry.is_set}
                      characterId={characterId}
                    />
                  ))}
                </div>
              </div>
            );
          })}
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-2">
          {filtered.map((entry) => (
            <ItemCard
              key={entry.itemKey}
              itemKey={entry.itemKey}
              name={entry.name}
              cost={entry.cost}
              category={entry.category}
              availability={entry.availability}
              covers={entry.covers}
              is_set={entry.is_set}
              characterId={characterId}
            />
          ))}
          {filtered.length === 0 && (
            <p className="text-sm text-text-muted text-center py-8">No items found</p>
          )}
        </div>
      )}
    </div>
  );
}
