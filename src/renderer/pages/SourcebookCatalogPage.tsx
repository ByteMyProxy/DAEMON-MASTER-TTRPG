import { useState, useEffect, useMemo } from 'react';
import { useCatalogStore } from '@/state/catalogStore';
import { useWindowManagerStore } from '@/state/windowManagerStore';
import { useWindowContext } from '@/components/layout/WindowFrame';
import { ChevronDown, ChevronRight, AlertTriangle, ArrowLeft } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Tabs, TabsList, TabsTrigger, TabsContent } from '@/components/ui/tabs';
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from '@/components/ui/tooltip';
import { apiClient } from '@/lib/api';
import { encounterTarget } from '@shared/combat/encounters';
import { getMedicalServices, getNetArchitecture, getNpcStatBlocks } from '@shared/data/GameDataLoader';
import { CATALOG_CATEGORIES, type CatalogCategory } from '@shared/types/gamedata';
import type { ExtractionMetadata } from '@shared/types/rag';
import { categoryLabel } from '@/components/sourcebooks/extractionCategories';
import { isRecordCategory, recordColumns, recordRow, type KnownName, type RecordCategory } from './catalogRecordColumns';

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

type ExtractionSummary = {
  id: string;
  source_name: string;
  game_data_status: string;
  extraction_metadata: ExtractionMetadata | null;
};

type ExtractionSummaryResponse = {
  summaries: ExtractionSummary[];
};

type ItemsResponse = Record<string, unknown[]>;

type Category = CatalogCategory;

const CATEGORIES: readonly Category[] = CATALOG_CATEGORIES;

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function relativeTime(iso: string | undefined): string {
  if (!iso) return '—';
  const diff = Date.now() - new Date(iso).getTime();
  const minutes = Math.floor(diff / 60_000);
  if (minutes < 1) return 'just now';
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.floor(hours / 24);
  return `${days}d ago`;
}

function getCount(meta: ExtractionMetadata | null, cat: Category): number {
  if (!meta) return 0;
  return meta[cat]?.count ?? 0;
}

function getStatus(meta: ExtractionMetadata | null, cat: Category): string | undefined {
  if (!meta) return undefined;
  return meta[cat]?.status;
}

function isExpected(meta: ExtractionMetadata | null, cat: Category): boolean {
  if (!meta?.expected_categories) return false;
  return meta.expected_categories.includes(cat);
}

// ---------------------------------------------------------------------------
// Cell rendering for health table
// ---------------------------------------------------------------------------

interface CellProps {
  meta: ExtractionMetadata | null;
  cat: Category;
}

function CategoryCell({ meta, cat }: CellProps) {
  const count = getCount(meta, cat);
  const status = getStatus(meta, cat);

  if (status === 'failed') {
    return (
      <span className="font-mono text-danger text-xs">
        ✗ fail
      </span>
    );
  }

  if (count > 0) {
    return (
      <span className="font-mono text-neon-green text-xs">
        {count}
      </span>
    );
  }

  if (isExpected(meta, cat)) {
    return (
      <TooltipProvider>
        <Tooltip>
          <TooltipTrigger asChild>
            <span className="font-mono text-warning text-xs cursor-help flex items-center gap-0.5">
              <AlertTriangle className="w-3 h-3 inline" />
              <span>0</span>
            </span>
          </TooltipTrigger>
          <TooltipContent>
            RAG detected content, nothing extracted
          </TooltipContent>
        </Tooltip>
      </TooltipProvider>
    );
  }

  return <span className="text-text-muted text-xs">—</span>;
}

// ---------------------------------------------------------------------------
// Item tables
// ---------------------------------------------------------------------------

function WeaponsTable({ items }: { items: unknown[] }) {
  if (items.length === 0) {
    return <p className="text-text-muted text-xs py-4 text-center">No weapons extracted.</p>;
  }
  return (
    <div className="overflow-auto max-h-[400px]">
      <table className="w-full text-xs border-collapse">
        <thead className="sticky top-0 bg-surface-bright z-10">
          <tr className="border-b border-border">
            {['Name', 'Type', 'Damage', 'RoF', 'Cost', 'Availability'].map(h => (
              <th key={h} className="text-left py-1.5 px-2 text-text-muted font-semibold uppercase tracking-wider whitespace-nowrap">{h}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {items.map((item, i) => {
            const r = item as Record<string, unknown>;
            return (
              <tr key={i} className="border-b border-border/50 hover:bg-surface-bright/50 transition-colors">
                <td className="py-1.5 px-2 text-text font-medium">{String(r.name ?? '—')}</td>
                <td className="py-1.5 px-2 text-text-muted">{String(r.type ?? r.weapon_type ?? '—')}</td>
                <td className="py-1.5 px-2 font-mono text-neon-cyan">{String(r.damage ?? r.dmg ?? '—')}</td>
                <td className="py-1.5 px-2 font-mono text-text-muted">{String(r.rof ?? r.rate_of_fire ?? '—')}</td>
                <td className="py-1.5 px-2 font-mono text-warning">{String(r.cost ?? r.price ?? '—')}</td>
                <td className="py-1.5 px-2 text-text-muted">{String(r.availability ?? '—')}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

function ArmorTable({ items }: { items: unknown[] }) {
  if (items.length === 0) {
    return <p className="text-text-muted text-xs py-4 text-center">No armor extracted.</p>;
  }
  return (
    <div className="overflow-auto max-h-[400px]">
      <table className="w-full text-xs border-collapse">
        <thead className="sticky top-0 bg-surface-bright z-10">
          <tr className="border-b border-border">
            {['Name', 'SP', 'Penalty', 'Covers', 'Cost', 'Availability'].map(h => (
              <th key={h} className="text-left py-1.5 px-2 text-text-muted font-semibold uppercase tracking-wider whitespace-nowrap">{h}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {items.map((item, i) => {
            const r = item as Record<string, unknown>;
            return (
              <tr key={i} className="border-b border-border/50 hover:bg-surface-bright/50 transition-colors">
                <td className="py-1.5 px-2 text-text font-medium">{String(r.name ?? '—')}</td>
                <td className="py-1.5 px-2 font-mono text-neon-cyan">{String(r.sp ?? r.stopping_power ?? '—')}</td>
                <td className="py-1.5 px-2 font-mono text-text-muted">{String(r.penalty ?? r.ev_penalty ?? '—')}</td>
                <td className="py-1.5 px-2 text-text-muted">{String(r.covers ?? r.coverage ?? '—')}</td>
                <td className="py-1.5 px-2 font-mono text-warning">{String(r.cost ?? r.price ?? '—')}</td>
                <td className="py-1.5 px-2 text-text-muted">{String(r.availability ?? '—')}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

function CyberwareTable({ items }: { items: unknown[] }) {
  if (items.length === 0) {
    return <p className="text-text-muted text-xs py-4 text-center">No cyberware extracted.</p>;
  }
  return (
    <div className="overflow-auto max-h-[400px]">
      <table className="w-full text-xs border-collapse">
        <thead className="sticky top-0 bg-surface-bright z-10">
          <tr className="border-b border-border">
            {['Name', 'Type', 'Humanity Loss', 'Install', 'Cost'].map(h => (
              <th key={h} className="text-left py-1.5 px-2 text-text-muted font-semibold uppercase tracking-wider whitespace-nowrap">{h}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {items.map((item, i) => {
            const r = item as Record<string, unknown>;
            return (
              <tr key={i} className="border-b border-border/50 hover:bg-surface-bright/50 transition-colors">
                <td className="py-1.5 px-2 text-text font-medium">{String(r.name ?? '—')}</td>
                <td className="py-1.5 px-2 text-text-muted capitalize">{String(r.type ?? r.install_location ?? '—')}</td>
                <td className="py-1.5 px-2 font-mono text-neon-magenta">{String(r.humanity_loss ?? r.hl ?? '—')}</td>
                <td className="py-1.5 px-2 text-text-muted">{String(r.install ?? r.installation ?? '—')}</td>
                <td className="py-1.5 px-2 font-mono text-warning">{String(r.cost ?? r.price ?? '—')}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

function GearTable({ items }: { items: unknown[] }) {
  if (items.length === 0) {
    return <p className="text-text-muted text-xs py-4 text-center">No gear extracted.</p>;
  }
  return (
    <div className="overflow-auto max-h-[400px]">
      <table className="w-full text-xs border-collapse">
        <thead className="sticky top-0 bg-surface-bright z-10">
          <tr className="border-b border-border">
            {['Name', 'Category', 'Cost', 'Availability'].map(h => (
              <th key={h} className="text-left py-1.5 px-2 text-text-muted font-semibold uppercase tracking-wider whitespace-nowrap">{h}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {items.map((item, i) => {
            const r = item as Record<string, unknown>;
            return (
              <tr key={i} className="border-b border-border/50 hover:bg-surface-bright/50 transition-colors">
                <td className="py-1.5 px-2 text-text font-medium">{String(r.name ?? '—')}</td>
                <td className="py-1.5 px-2 text-text-muted capitalize">{String(r.category ?? r.type ?? '—')}</td>
                <td className="py-1.5 px-2 font-mono text-warning">{String(r.cost ?? r.price ?? '—')}</td>
                <td className="py-1.5 px-2 text-text-muted">{String(r.availability ?? '—')}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

function FashionTable({ items }: { items: unknown[] }) {
  if (items.length === 0) {
    return <p className="text-text-muted text-xs py-4 text-center">No fashion extracted.</p>;
  }
  return (
    <div className="overflow-auto max-h-[400px]">
      <table className="w-full text-xs border-collapse">
        <thead className="sticky top-0 bg-surface-bright z-10">
          <tr className="border-b border-border">
            {['Name', 'Category', 'Style', 'Cost', 'Availability'].map(h => (
              <th key={h} className="text-left py-1.5 px-2 text-text-muted font-semibold uppercase tracking-wider whitespace-nowrap">{h}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {items.map((item, i) => {
            const r = item as Record<string, unknown>;
            return (
              <tr key={i} className="border-b border-border/50 hover:bg-surface-bright/50 transition-colors">
                <td className="py-1.5 px-2 text-text font-medium">{String(r.name ?? '—')}</td>
                <td className="py-1.5 px-2 text-text-muted capitalize">{String(r.category ?? r.type ?? '—')}</td>
                <td className="py-1.5 px-2 text-text-muted">{String(r.style ?? r.fashion_type ?? '—')}</td>
                <td className="py-1.5 px-2 font-mono text-warning">{String(r.cost ?? r.price ?? '—')}</td>
                <td className="py-1.5 px-2 text-text-muted">{String(r.availability ?? '—')}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

const TONE_CLASS: Record<'name' | 'mono' | 'cost' | 'text', string> = {
  name: 'text-text font-medium',
  mono: 'font-mono text-neon-cyan',
  cost: 'font-mono text-warning',
  text: 'text-text-muted',
};

/** Generic table for the record categories (skills, critical injuries, ammunition, weapon attachments). */
function RecordTable({ cat, items }: { cat: RecordCategory; items: unknown[] }) {
  const snapshotVersion = useCatalogStore((s) => s.snapshotVersion);
  // #637: the printed names of an encounter against the catalog of now; without one nothing is said about them
  const known = useMemo((): KnownName | undefined => {
    const c = { blocks: getNpcStatBlocks(), medical: getMedicalServices(), defenses: getNetArchitecture() };
    return c.blocks.length > 0 ? (name) => encounterTarget(name, c) !== null : undefined;
  }, [snapshotVersion]); // eslint-disable-line react-hooks/exhaustive-deps -- the loader's snapshot is the one this version names
  if (items.length === 0) {
    return <p className="text-text-muted text-xs py-4 text-center">No {categoryLabel(cat).toLowerCase()} extracted.</p>;
  }
  const columns = recordColumns(cat);
  return (
    <div className="overflow-auto max-h-[400px]">
      <table className="w-full text-xs border-collapse">
        <thead className="sticky top-0 bg-surface-bright z-10">
          <tr className="border-b border-border">
            {columns.map(col => (
              <th key={col.field} className="text-left py-1.5 px-2 text-text-muted font-semibold uppercase tracking-wider whitespace-nowrap">{col.header}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {items.map((item, i) => (
            <tr key={i} className="border-b border-border/50 hover:bg-surface-bright/50 transition-colors align-top">
              {recordRow(item, columns, known).map((text, c) => (
                <td key={columns[c].field} className={`py-1.5 px-2 ${TONE_CLASS[columns[c].tone]}`}>{text}</td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function ItemTable({ cat, items }: { cat: Category; items: unknown[] }) {
  if (isRecordCategory(cat)) return <RecordTable cat={cat} items={items} />;
  if (cat === 'weapons') return <WeaponsTable items={items} />;
  if (cat === 'armor') return <ArmorTable items={items} />;
  if (cat === 'cyberware') return <CyberwareTable items={items} />;
  if (cat === 'gear') return <GearTable items={items} />;
  if (cat === 'fashion') return <FashionTable items={items} />;
  // programs, vehicles: generic name/category/cost/availability table
  return <GearTable items={items} />;
}

// ---------------------------------------------------------------------------
// Sourcebook detail section (collapsible + tabbed)
// ---------------------------------------------------------------------------

interface SourcebookDetailProps {
  summary: ExtractionSummary;
  open: boolean;
  onToggle: () => void;
}

function SourcebookDetailSection({ summary, open, onToggle }: SourcebookDetailProps) {
  const [activeTab, setActiveTab] = useState<Category>('weapons');
  const [itemCache, setItemCache] = useState<Partial<Record<Category, unknown[]>>>({});
  const [loadingCat, setLoadingCat] = useState<Category | null>(null);

  const meta = summary.extraction_metadata;

  const availableCats = CATEGORIES.filter(cat => {
    if (!meta) return false;
    return (meta[cat]?.count ?? 0) > 0;
  });

  async function loadCategory(cat: Category) {
    if (itemCache[cat] !== undefined) return;
    setLoadingCat(cat);
    try {
      const data = await apiClient.get<ItemsResponse>(
        `/api/sourcebooks/${encodeURIComponent(summary.id)}/items?category=${cat}`
      );
      const items = (data[cat] as unknown[] | undefined) ?? [];
      setItemCache(prev => ({ ...prev, [cat]: items }));
    } catch {
      setItemCache(prev => ({ ...prev, [cat]: [] }));
    } finally {
      setLoadingCat(null);
    }
  }

  function handleTabChange(cat: string) {
    const c = cat as Category;
    setActiveTab(c);
    if (open) {
      void loadCategory(c);
    }
  }

  function handleToggle() {
    if (!open && itemCache[activeTab] === undefined) {
      void loadCategory(activeTab);
    }
    onToggle();
  }

  const isFailed = summary.game_data_status === 'extraction_failed';
  const extractedAt = meta?.extracted_at;

  function tabLabel(cat: Category): string {
    const count = getCount(meta, cat);
    const label = categoryLabel(cat);
    return count > 0 ? `${label} (${count})` : label;
  }

  return (
    <Card className={isFailed ? 'border-danger/40' : ''}>
      <CardHeader className="pb-3">
        <button
          type="button"
          className="flex items-center justify-between w-full text-left group"
          onClick={handleToggle}
          aria-expanded={open}
        >
          <div className="flex items-center gap-2 min-w-0">
            {open
              ? <ChevronDown className="w-4 h-4 text-text-muted shrink-0 transition-transform" />
              : <ChevronRight className="w-4 h-4 text-text-muted shrink-0 transition-transform" />
            }
            <CardTitle className="text-sm group-hover:text-neon-cyan transition-colors">
              {summary.source_name}
            </CardTitle>
            {isFailed && (
              <Badge variant="gritty" className="text-xs ml-1">extraction failed</Badge>
            )}
          </div>
          {extractedAt && (
            <span className="text-xs text-text-muted shrink-0 ml-2">
              {relativeTime(extractedAt)}
            </span>
          )}
        </button>
      </CardHeader>

      {open && (
        <CardContent className="pt-0">
          {availableCats.length === 0 ? (
            <p className="text-text-muted text-xs py-2">No extracted items available.</p>
          ) : (
            <Tabs value={activeTab} onValueChange={handleTabChange}>
              <TabsList className="mb-4 bg-surface h-auto flex-wrap gap-1 w-fit">
                {availableCats.map(cat => (
                  <TabsTrigger
                    key={cat}
                    value={cat}
                    className="text-xs px-3 py-1.5 data-[state=active]:bg-neon-cyan/10 data-[state=active]:text-neon-cyan"
                  >
                    {tabLabel(cat)}
                  </TabsTrigger>
                ))}
              </TabsList>

              {availableCats.map(cat => (
                <TabsContent key={cat} value={cat}>
                  {loadingCat === cat ? (
                    <div className="flex items-center justify-center py-8">
                      <p className="text-text-muted text-xs animate-pulse">Loading {categoryLabel(cat).toLowerCase()}...</p>
                    </div>
                  ) : (
                    <ItemTable cat={cat} items={itemCache[cat] ?? []} />
                  )}
                </TabsContent>
              ))}
            </Tabs>
          )}
        </CardContent>
      )}
    </Card>
  );
}

// ---------------------------------------------------------------------------
// Health summary table
// ---------------------------------------------------------------------------

interface HealthTableProps {
  summaries: ExtractionSummary[];
}

function HealthTable({ summaries }: HealthTableProps) {
  if (summaries.length === 0) {
    return (
      <div className="flex flex-col items-center justify-center py-16 space-y-2">
        <p className="text-text-muted text-sm">No sourcebooks with extraction data found.</p>
      </div>
    );
  }

  return (
    <div className="overflow-x-auto rounded-lg border border-border">
      <table className="w-full text-xs border-collapse">
        <thead>
          <tr className="border-b border-border bg-surface-bright">
            <th className="text-left py-2.5 px-3 text-text-muted font-semibold uppercase tracking-wider">Sourcebook</th>
            {CATEGORIES.map(cat => (
              <th key={cat} className="text-center py-2.5 px-3 text-text-muted font-semibold uppercase tracking-wider">{categoryLabel(cat)}</th>
            ))}
            <th className="text-center py-2.5 px-3 text-text-muted font-semibold uppercase tracking-wider">Extracted</th>
          </tr>
        </thead>
        <tbody>
          {summaries.map(s => {
            const meta = s.extraction_metadata;
            const isFailed = s.game_data_status === 'extraction_failed';
            return (
              <tr
                key={s.id}
                className={[
                  'border-b border-border/60 transition-colors hover:bg-surface-bright/40',
                  isFailed ? 'bg-danger/5' : '',
                ].join(' ')}
              >
                <td className="py-2.5 px-3">
                  <div className="flex items-center gap-1.5">
                    {isFailed && (
                      <AlertTriangle className="w-3 h-3 text-danger shrink-0" />
                    )}
                    <span className={isFailed ? 'text-danger font-medium' : 'text-text font-medium'}>
                      {s.source_name}
                    </span>
                  </div>
                </td>
                {CATEGORIES.map(cat => (
                  <td key={cat} className="py-2.5 px-3 text-center">
                    <CategoryCell meta={meta} cat={cat} />
                  </td>
                ))}
                <td className="py-2.5 px-3 text-center font-mono text-text-muted">
                  {relativeTime(meta?.extracted_at)}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Page
// ---------------------------------------------------------------------------

export function SourcebookCatalogPage() {
  const { openWindow } = useWindowManagerStore();
  const [summaries, setSummaries] = useState<ExtractionSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [selectedSourceId, setSelectedSourceId] = useState<string | null>(null);

  const { windowId, pushHistory } = useWindowContext();
  const historyEntry = useWindowManagerStore(s => {
    const w = s.windows.find(win => win.id === windowId);
    if (!w || w.historyIndex < 0) return null;
    return w.history[w.historyIndex] ?? null;
  });

  // Push initial history entry on mount
  useEffect(() => {
    pushHistory('list');
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // Sync selectedSourceId from back/forward navigation
  useEffect(() => {
    if (historyEntry === null) return;
    setSelectedSourceId(historyEntry === 'list' ? null : historyEntry);
  }, [historyEntry]);

  function handleSourceToggle(sourceId: string) {
    const next = selectedSourceId === sourceId ? null : sourceId;
    setSelectedSourceId(next);
    pushHistory(next ?? 'list');
  }

  useEffect(() => {
    setLoading(true);
    apiClient
      .get<ExtractionSummaryResponse>('/api/sourcebooks/extraction-summary')
      .then(data => {
        setSummaries(data.summaries ?? []);
        setError(null);
      })
      .catch((err: unknown) => {
        const message = err instanceof Error ? err.message : 'Failed to load extraction summary.';
        setError(message);
      })
      .finally(() => setLoading(false));
  }, []);

  return (
    <div className="p-6 space-y-6 h-full overflow-y-auto">
      {/* Header */}
      <div className="flex items-center justify-between gap-4 flex-wrap">
        <div className="space-y-1">
          <button
            onClick={() => openWindow('sourcebooks')}
            className="inline-flex items-center gap-1.5 text-xs text-text-muted hover:text-neon-cyan transition-colors mb-1"
          >
            <ArrowLeft className="w-3 h-3" />
            Back to Sourcebooks
          </button>
          <h2 className="text-2xl font-bold text-text tracking-tight">
            Sourcebook Catalog Health
          </h2>
          <p className="text-sm text-text-muted">
            Extraction status and item counts across all imported sourcebooks.
          </p>
        </div>
        <Button variant="outline" size="sm" onClick={() => openWindow('sourcebooks')}>
          Manage Sourcebooks
        </Button>
      </div>

      {/* Error */}
      {error && (
        <div className="rounded-md border border-danger/50 bg-danger/10 p-3">
          <p className="text-sm text-danger">{error}</p>
        </div>
      )}

      {/* Loading skeleton */}
      {loading && (
        <div className="space-y-2">
          {[1, 2, 3].map(i => (
            <div key={i} className="h-10 rounded-md bg-surface-bright animate-pulse" />
          ))}
        </div>
      )}

      {/* Section 1 — Health summary table */}
      {!loading && (
        <>
          <section className="space-y-3">
            <h3 className="text-sm font-semibold text-text-muted uppercase tracking-wider">
              Extraction Summary
            </h3>
            <HealthTable summaries={summaries} />
          </section>

          {/* Section 2 — Per-sourcebook detail sections */}
          {summaries.length > 0 && (
            <section className="space-y-3">
              <h3 className="text-sm font-semibold text-text-muted uppercase tracking-wider">
                Catalog Detail
              </h3>
              <div className="space-y-3">
                {summaries.map(s => (
                  <SourcebookDetailSection
                    key={s.id}
                    summary={s}
                    open={selectedSourceId === s.id}
                    onToggle={() => handleSourceToggle(s.id)}
                  />
                ))}
              </div>
            </section>
          )}
        </>
      )}
    </div>
  );
}
