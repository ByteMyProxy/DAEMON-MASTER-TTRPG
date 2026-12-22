import { useState, useEffect, useCallback, useRef, Fragment, useId } from 'react';
import {
  AlertTriangle, RefreshCw, CheckCircle, XCircle, Circle,
  BookOpen, Zap, Wand2, ChevronRight, ChevronLeft, Trash2,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { apiClient, ApiError, getSourcebookRecovery, type SourcebookRecovery } from '@/lib/api';
import { useCatalogStore } from '@/state/catalogStore';
import { CATALOG_CATEGORIES, type CatalogCategory } from '@shared/types/gamedata';
import type { ExtractionCategoryMetadata, ExtractionMetadata } from '@shared/types/rag';
import { categoryBadges } from '@/components/sourcebooks/extractionCategories';
import {
  KNOWN_FIELD_NAMES, MULTILINE_FIELDS, applyFieldEdit, coerceFieldInput, correctionKey, displayItemKey,
  dropItemKey, dropLogCount, fieldOptions, hasDropLogEntries, hasRoutingTarget, recoveryRows,
} from './auditHelpers';

/** After a mutation that reloads server game data, refresh the client catalog if its version changed. */
function checkCatalogVersion(): void {
  void useCatalogStore.getState().checkVersion();
}

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

type Sourcebook = { id: string; source_name: string | null; game_data_status: string };

type AuditWarning = {
  category: string;
  item_name: string;
  field: string;
  discrepancies: string;
  fallback?: boolean;
  item_data?: Record<string, unknown>;
};

type AuditResult = {
  warnings: AuditWarning[];
  items_checked: number;
  flagged: number;
  category: string;
  total_items: number;
  offset: number;
  limit: number;
};

type NormWarning = {
  type: string;
  rawLine: string;
  costCell: string;
  candidate_names?: string[];
};

type DropRoutingItem = { name: string; target: string; ajv_errors: string; original_item?: Record<string, unknown> };
type DropDedupItem = { name: string; winning_category: string };

// Shared extraction metadata; the drop log also reads `original_item` from routing drops.
type CategoryMetadata = Omit<ExtractionCategoryMetadata, 'dropped_routing_items' | 'dropped_dedup_items'> & {
  dropped_routing_items?: DropRoutingItem[];
  dropped_dedup_items?: DropDedupItem[];
};

type ExpansionMetadataResponse = {
  slug: string;
  extraction_metadata:
    | (Omit<ExtractionMetadata, CatalogCategory | 'normalization_warnings'>
      & Partial<Record<CatalogCategory, CategoryMetadata>>
      & { normalization_warnings?: NormWarning[] })
    | null;
  normalization_warnings: NormWarning[];
};

type ProposedItemResponse = {
  proposed_item: Record<string, unknown>;
  slug: string;
  category: string;
  item_name: string;
};

type CorrectionType = 'field_patch' | 'item_upsert' | 'item_remove';

type GameDataCorrection = {
  id: string;
  correction_type: CorrectionType;
  sourcebook_slug: string;
  category: string;
  item_name: string;
  field: string;
  old_value: string;
  new_value: string;
  item_json: string | null;
  source: string;
  approved_at: string;
  applied_at: string | null;
  stale: number;
  stale_reason: string | null;
};

type ProposedLegacyCorrection = {
  category: string;
  item_name: string;
  field: string;
  base_value: string;
  expansion_value: string;
};

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

const CATEGORIES = CATALOG_CATEGORIES;

const TABS = [
  { id: 'audit-flags' as const, label: 'Audit Flags' },
  { id: 'merged-rows' as const, label: 'Merged Rows' },
  { id: 'drop-log' as const, label: 'Drop Log' },
  { id: 'dedup' as const, label: 'Duplicates' },
  { id: 're-extract' as const, label: 'Re-extract' },
  { id: 'corrections' as const, label: 'Corrections' },
  { id: 'recovery' as const, label: 'Recovery' },
];
type TabId = 'audit-flags' | 'merged-rows' | 'drop-log' | 'dedup' | 're-extract' | 'corrections' | 'recovery';

// Only the core rulebook slug has a matching static base catalog to diff against.
const LEGACY_SCAN_SLUGS = new Set(['cyberpunk-red']);

// ---------------------------------------------------------------------------
// Shared helpers
// ---------------------------------------------------------------------------

function ErrorBanner({ message }: { message: string }) {
  return (
    <div className="flex items-start gap-2 rounded border border-red-500/40 bg-red-950/30 p-3 text-xs text-red-400">
      <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
      <span>{message}</span>
    </div>
  );
}

function StatusIcon({ count }: { count: number | undefined }) {
  if (count === undefined) return <Circle className="h-3 w-3 text-text-muted/30" />;
  if (count === 0) return <CheckCircle className="h-3.5 w-3.5 text-green-400" />;
  return (
    <span className="flex h-4 min-w-4 items-center justify-center rounded-full bg-amber-400/20 px-1 text-[10px] font-bold text-amber-400 tabular-nums">
      {count > 99 ? '99+' : count}
    </span>
  );
}

function EmptySlugPrompt({ verb }: { verb?: string }) {
  return (
    <p className="text-sm text-text-muted italic">
      ← Select a sourcebook to {verb ?? 'inspect'}
    </p>
  );
}

function LoadingRow() {
  return (
    <div className="flex items-center gap-2 text-sm text-text-muted">
      <RefreshCw className="h-4 w-4 animate-spin" /> Loading…
    </div>
  );
}

interface ItemFieldTableProps {
  value: string; // JSON string of the item object
  onChange: (json: string) => void;
  highlightField?: string; // field name to highlight in amber (e.g. the flagged audit field)
  sourceSlugs?: string[];  // available sourcebook slugs for the 'source' field dropdown
}

function ItemFieldTable({ value, onChange, highlightField, sourceSlugs }: ItemFieldTableProps) {
  const tableId = useId();
  const [newFieldName, setNewFieldName] = useState('');

  let parsed: Record<string, unknown> | null = null;
  try {
    const p = JSON.parse(value);
    if (p && typeof p === 'object' && !Array.isArray(p)) parsed = p as Record<string, unknown>;
  } catch { /* fall through to error state */ }

  if (!parsed) {
    return <p className="text-[10px] text-red-400 px-1 py-2">Invalid JSON — unable to render as table</p>;
  }

  // Auto-syncs availability from cost only when the item already has an availability field
  const set = (key: string, val: unknown) => {
    onChange(JSON.stringify(applyFieldEdit(parsed!, key, val), null, 2));
  };

  return (
    <div className="rounded border border-border overflow-hidden">
      <table className="w-full text-[11px]">
        <tbody>
          {Object.entries(parsed).map(([key, val]) => {
            const isHighlighted = key === highlightField;
            const isPrimitive = val === null || typeof val !== 'object';
            const isLong = typeof val === 'string' && (val.length > 80 || MULTILINE_FIELDS.has(key));
            const staticOptions = fieldOptions(key);
            const options = key === 'source' && sourceSlugs?.length
              ? sourceSlugs
              : staticOptions;
            const datalistId = options ? `${tableId}-dl-${key}` : undefined;
            return (
              <tr
                key={key}
                className={`border-b border-border/30 last:border-0 ${isHighlighted ? 'bg-amber-400/5' : ''}`}
              >
                <td className={`pl-2.5 pr-3 py-1.5 font-mono text-[10px] whitespace-nowrap align-top pt-2 w-[130px] shrink-0 ${isHighlighted ? 'text-amber-400' : 'text-text-muted/60'}`}>
                  {key}
                </td>
                <td className="pr-2 py-1 w-full">
                  {!isPrimitive ? (
                    // Arrays/objects shown read-only — too complex for inline edit
                    <span className="text-[10px] text-text-muted/40 italic font-mono break-all">
                      {JSON.stringify(val)}
                    </span>
                  ) : isLong ? (
                    <textarea
                      value={String(val ?? '')}
                      onChange={e => set(key, e.target.value)}
                      rows={3}
                      className={`w-full rounded border bg-surface px-2 py-1 text-[10px] text-text focus:outline-none resize-y ${isHighlighted ? 'border-amber-400/40 focus:border-amber-400' : 'border-transparent focus:border-neon-cyan'}`}
                    />
                  ) : (
                    <>
                      <input
                        type="text"
                        list={datalistId}
                        value={String(val ?? '')}
                        onChange={e => {
                          set(key, coerceFieldInput(key, e.target.value, val));
                        }}
                        className={`w-full rounded border bg-surface px-2 py-0.5 text-[10px] text-text focus:outline-none ${isHighlighted ? 'border-amber-400/40 focus:border-amber-400' : 'border-transparent focus:border-neon-cyan'}`}
                      />
                      {options && datalistId && (
                        <datalist id={datalistId}>
                          {options.map(o => <option key={o} value={o} />)}
                        </datalist>
                      )}
                    </>
                  )}
                </td>
              </tr>
            );
          })}
          {/* Add field row */}
          <tr className="border-t border-border/30">
            <td className="pl-2.5 pr-3 py-1.5 align-middle w-[130px] shrink-0">
              <input
                type="text"
                list={`${tableId}-dl-new-field`}
                value={newFieldName}
                onChange={e => setNewFieldName(e.target.value.trim())}
                onKeyDown={e => {
                  if (e.key === 'Enter' && newFieldName && !(newFieldName in parsed!)) {
                    onChange(JSON.stringify({ ...parsed!, [newFieldName]: '' }, null, 2));
                    setNewFieldName('');
                  }
                }}
                placeholder="+ field"
                className="w-full rounded border border-dashed border-border/40 bg-transparent px-2 py-0.5 text-[10px] text-text-muted placeholder:text-text-muted/30 focus:outline-none focus:border-neon-cyan"
              />
              <datalist id={`${tableId}-dl-new-field`}>
                {KNOWN_FIELD_NAMES.filter(f => !(f in parsed!)).map(f => (
                  <option key={f} value={f} />
                ))}
              </datalist>
            </td>
            <td className="pr-2 py-1.5 align-middle">
              <button
                onClick={() => {
                  if (newFieldName && !(newFieldName in parsed!)) {
                    onChange(JSON.stringify({ ...parsed!, [newFieldName]: '' }, null, 2));
                    setNewFieldName('');
                  }
                }}
                disabled={!newFieldName || newFieldName in parsed!}
                className="px-2 py-0.5 rounded text-[10px] border border-border/30 text-text-muted/50 hover:text-text hover:border-neon-cyan/40 disabled:opacity-30 disabled:cursor-not-allowed transition-colors"
              >
                Add
              </button>
            </td>
          </tr>
        </tbody>
      </table>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Audit Flags tab
// ---------------------------------------------------------------------------

interface AuditFlagsTabProps {
  slug: string | null;
  onStatus: (count: number) => void;
  sourceSlugs: string[];
}

function AuditFlagsTab({ slug, onStatus, sourceSlugs }: AuditFlagsTabProps) {
  const [category, setCategory] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<AuditResult | null>(null);
  const [offset, setOffset] = useState(0);
  const [correcting, setCorrecting] = useState<string | null>(null);
  const [correctItemJson, setCorrectItemJson] = useState('');
  const [correctError, setCorrectError] = useState<string | null>(null);
  const [corrected, setCorrected] = useState<Set<string>>(new Set());

  const PAGE_SIZE = 50;

  useEffect(() => {
    setResult(null);
    setError(null);
    setCorrecting(null);
    setCorrected(new Set());
    setOffset(0);
  }, [slug]);

  const runAt = useCallback(async (pageOffset: number) => {
    setLoading(true);
    setError(null);
    try {
      const body: Record<string, unknown> = { limit: PAGE_SIZE, offset: pageOffset, slug };
      if (category) body.category = category;
      const data = await apiClient.post<AuditResult>('/api/admin/audit-gamedata', body);
      setResult(data);
      onStatus(data.flagged);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Request failed');
    } finally {
      setLoading(false);
    }
  }, [category, onStatus, slug]);

  const run = useCallback(() => {
    setOffset(0);
    runAt(0);
  }, [runAt]);

  const goPage = (newOffset: number) => {
    setOffset(newOffset);
    runAt(newOffset);
  };

  const submitFix = async (w: AuditWarning) => {
    // w.item_name is the backend correction key (catalogItemKey: `location:name` for injuries)
    const key = `${correctionKey(w.category, w.item_name)}:${w.field}`;
    setCorrectError(null);
    let item: unknown;
    try {
      item = JSON.parse(correctItemJson);
    } catch {
      setCorrectError('Invalid JSON — fix syntax before saving');
      return;
    }
    try {
      await apiClient.post('/api/admin/replace-gamedata-item', {
        slug,
        category: w.category,
        item_name: w.item_name,
        item,
      });
      // Persist all changed fields as overlay corrections so they survive re-extracts.
      // Diff edited item against original (w.item_data); one post per changed field.
      // Backend rejects fields not in the allowlist (400) — non-fatal (allSettled).
      const original = (w.item_data ?? {}) as Record<string, unknown>;
      const edited = item as Record<string, unknown>;
      const correctionPosts: Promise<unknown>[] = [];
      for (const [f, newVal] of Object.entries(edited)) {
        if (String(original[f] ?? '') !== String(newVal ?? '')) {
          correctionPosts.push(apiClient.post('/api/admin/apply-gamedata-correction', {
            slug,
            category: w.category,
            item_name: w.item_name,
            field: f,
            value: String(newVal),
          }));
        }
      }
      await Promise.allSettled(correctionPosts);
      checkCatalogVersion();
      setCorrected(prev => new Set([...prev, key]));
      setCorrecting(null);
    } catch (e) {
      const base = e instanceof Error ? e.message : 'Save failed';
      const detail = e instanceof ApiError ? (e.data.validation_errors as string[] | undefined) : undefined;
      setCorrectError(detail?.length ? `${base}\n${detail.join('\n')}` : base);
    }
  };

  if (!slug) return <EmptySlugPrompt verb="audit" />;

  return (
    <div className="space-y-4">
      <div className="rounded border border-border bg-surface-raised p-3 text-xs text-text-muted space-y-1">
        <p className="font-medium text-text">About Audit Flags</p>
        <p>
          Compares extracted game data fields against RAG-indexed sourcebook content.
          If you suspect extraction quality issues, re-extract the sourcebook from the{' '}
          <span className="text-neon-cyan">Drop Log</span> tab first, then run the audit.
        </p>
      </div>

      <div className="flex flex-wrap items-end gap-3">
        <div>
          <label className="block text-xs text-text-muted mb-1">Category (optional)</label>
          <select
            value={category}
            onChange={e => setCategory(e.target.value)}
            className="rounded border border-border bg-surface px-2 py-1 text-xs text-text focus:outline-none focus:border-neon-cyan"
          >
            <option value="">All categories</option>
            {CATEGORIES.map(c => <option key={c} value={c}>{c}</option>)}
          </select>
        </div>
        <Button size="sm" onClick={run} disabled={loading}>
          {loading && <RefreshCw className="h-3 w-3 animate-spin mr-1" />}
          {loading ? 'Running…' : 'Run Audit'}
        </Button>
      </div>

      {error && <ErrorBanner message={error} />}

      {result && (
        <div className="space-y-3">
          <p className="text-xs text-text-muted">
            Checked {result.items_checked} items — {result.flagged} flagged
            {result.total_items > result.limit &&
              ` (showing ${result.offset + 1}–${result.offset + result.limit} of ${result.total_items})`}
          </p>

          {result.warnings.length === 0 ? (
            <p className="text-xs text-green-400 flex items-center gap-1">
              <CheckCircle className="h-4 w-4" /> No discrepancies found in this batch
            </p>
          ) : (
            <div className="space-y-2">
              {result.warnings.map((w, i) => {
                const key = `${correctionKey(w.category, w.item_name)}:${w.field}`;
                const done = corrected.has(key);
                return (
                  <div key={i} className="rounded border border-amber-400/20 bg-surface-raised p-3 text-xs space-y-1 border-l-2 border-l-amber-400/40">
                    <div className="flex items-start justify-between gap-2">
                      <div className="space-y-0.5">
                        <p className="font-medium text-text">
                          {displayItemKey(w.category, w.item_name)}
                          <span className="ml-2 font-normal text-text-muted">{w.category} · {w.field}</span>
                          {w.fallback && <Badge variant="outline" className="ml-2 text-[10px]">fallback</Badge>}
                        </p>
                        <p className="text-text-muted">{w.discrepancies}</p>
                      </div>
                      {done ? (
                        <CheckCircle className="h-4 w-4 text-green-400 shrink-0 mt-0.5" />
                      ) : (
                        <Button
                          size="sm"
                          variant="outline"
                          className="shrink-0 text-[11px] h-6 px-2 border-amber-400/60 text-amber-400 hover:bg-amber-400/10 hover:border-amber-400"
                          onClick={() => {
                            setCorrecting(key);
                            setCorrectItemJson(w.item_data ? JSON.stringify(w.item_data, null, 2) : '{}');
                            setCorrectError(null);
                          }}
                        >
                          Fix
                        </Button>
                      )}
                    </div>

                    {correcting === key && (
                      <div className="mt-2 space-y-2 border-t border-border pt-2">
                        <p className="text-[10px] text-text-muted">
                          All fields will be saved. Flagged: <span className="text-amber-400 font-mono">{w.field}</span>
                        </p>
                        <ItemFieldTable
                          value={correctItemJson}
                          onChange={setCorrectItemJson}
                          highlightField={w.field}
                          sourceSlugs={sourceSlugs}
                        />
                        {correctError && <ErrorBanner message={correctError} />}
                        <div className="flex gap-2">
                          <Button
                            size="sm"
                            className="bg-neon-cyan text-black hover:bg-neon-cyan/90 shadow-sm shadow-neon-cyan/30 border-0"
                            onClick={() => submitFix(w)}
                          >
                            Save Correction
                          </Button>
                          <Button size="sm" variant="outline" onClick={() => setCorrecting(null)}>Cancel</Button>
                        </div>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}

          {result.total_items > PAGE_SIZE && (
            <div className="flex items-center gap-3 pt-1">
              <Button
                size="sm"
                variant="outline"
                className="h-6 px-2 text-[11px]"
                disabled={offset === 0 || loading}
                onClick={() => goPage(Math.max(0, offset - PAGE_SIZE))}
              >
                <ChevronLeft className="h-3 w-3 mr-0.5" /> Prev
              </Button>
              <span className="text-xs text-text-muted tabular-nums">
                Page {Math.floor(offset / PAGE_SIZE) + 1} of {Math.ceil(result.total_items / PAGE_SIZE)}
              </span>
              <Button
                size="sm"
                variant="outline"
                className="h-6 px-2 text-[11px]"
                disabled={offset + PAGE_SIZE >= result.total_items || loading}
                onClick={() => goPage(offset + PAGE_SIZE)}
              >
                Next <ChevronRight className="h-3 w-3 ml-0.5" />
              </Button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Merged Rows tab
// ---------------------------------------------------------------------------

interface MergedRowsTabProps {
  slug: string | null;
  onStatus: (count: number) => void;
  sourceSlugs: string[];
}

type SplitRow = {
  itemName: string;
  category: string;
  proposing: boolean;
  proposed: ProposedItemResponse | null;
  editedJson: string;
  approved: boolean;
  error: string;
};

/** Returns true if a pipe-split token looks like a price cell rather than an item name. */
function isPriceLike(s: string): boolean {
  const t = s.trim();
  return /^\d/.test(t) || /\deb\b/i.test(t) ||
    /^(very |super )?(cheap|costly|expensive|luxury|premium)/i.test(t);
}

const BLANK_ROW: SplitRow = { itemName: '', category: '', proposing: false, proposed: null, editedJson: '', approved: false, error: '' };

function initSplitRows(warning: NormWarning): SplitRow[] {
  const candidates = (warning.candidate_names ?? [])
    .map(n => n.trim())
    .filter(n => n.length > 0 && !isPriceLike(n));
  const names = candidates.length > 0 ? candidates : [];
  const rows = names.map(itemName => ({ ...BLANK_ROW, itemName }));
  // Always start with at least 2 rows — merged lines rarely contain only one item.
  while (rows.length < 2) rows.push({ ...BLANK_ROW });
  return rows;
}

function MergedRowsTab({ slug, onStatus, sourceSlugs }: MergedRowsTabProps) {
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [warnings, setWarnings] = useState<NormWarning[] | null>(null);
  // splits[warnIdx] = array of rows the player defined for that merged line
  const [splits, setSplits] = useState<Record<number, SplitRow[]>>({});
  const onStatusRef = useRef(onStatus);
  useEffect(() => { onStatusRef.current = onStatus; }, [onStatus]);

  useEffect(() => {
    setWarnings(null);
    setError(null);
    setSplits({});
  }, [slug]);

  const load = useCallback(async () => {
    if (!slug) return;
    setLoading(true);
    setError(null);
    try {
      const data = await apiClient.get<ExpansionMetadataResponse>(
        `/api/admin/expansion-metadata/${encodeURIComponent(slug)}`
      );
      const w = data.normalization_warnings ?? [];
      setWarnings(w);
      // Initialise splits for each warning from candidate_names
      const initial: Record<number, SplitRow[]> = {};
      w.forEach((warn, i) => { initial[i] = initSplitRows(warn); });
      setSplits(initial);
      onStatusRef.current(w.length);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Request failed');
    } finally {
      setLoading(false);
    }
  }, [slug]);

  useEffect(() => {
    if (slug) load();
  }, [slug, load]);

  const updateRow = (warnIdx: number, rowIdx: number, patch: Partial<SplitRow>) => {
    setSplits(prev => {
      const rows = [...(prev[warnIdx] ?? [])];
      rows[rowIdx] = { ...rows[rowIdx], ...patch };
      return { ...prev, [warnIdx]: rows };
    });
  };

  const addRow = (warnIdx: number) => {
    setSplits(prev => ({
      ...prev,
      [warnIdx]: [...(prev[warnIdx] ?? []), { ...BLANK_ROW }],
    }));
  };

  const removeRow = (warnIdx: number, rowIdx: number) => {
    setSplits(prev => {
      const rows = (prev[warnIdx] ?? []).filter((_, i) => i !== rowIdx);
      return { ...prev, [warnIdx]: rows };
    });
  };

  const proposeItem = async (warnIdx: number, rowIdx: number) => {
    const row = splits[warnIdx]?.[rowIdx];
    if (!row || !row.itemName.trim() || !row.category) return;
    updateRow(warnIdx, rowIdx, { proposing: true, error: '' });
    try {
      const data = await apiClient.post<ProposedItemResponse>('/api/admin/reextract-dropped-item', {
        slug,
        category: row.category,
        item_name: row.itemName.trim(),
      });
      updateRow(warnIdx, rowIdx, {
        proposing: false,
        proposed: data,
        editedJson: JSON.stringify(data.proposed_item, null, 2),
      });
    } catch (e) {
      updateRow(warnIdx, rowIdx, {
        proposing: false,
        error: e instanceof Error ? e.message : 'Propose failed',
      });
    }
  };

  const approveItem = async (warnIdx: number, rowIdx: number, warning: NormWarning) => {
    const row = splits[warnIdx]?.[rowIdx];
    if (!row?.proposed) return;
    let item: unknown;
    try {
      item = JSON.parse(row.editedJson);
    } catch {
      updateRow(warnIdx, rowIdx, { error: 'Invalid JSON — fix before approving' });
      return;
    }
    try {
      await apiClient.post('/api/admin/approve-reextracted-item', {
        slug: row.proposed.slug,
        category: row.proposed.category,
        item,
      });
      checkCatalogVersion();
      // Mark this row approved, then check if the whole warning is resolved
      const updatedRows = (splits[warnIdx] ?? []).map((r, i) =>
        i === rowIdx ? { ...r, approved: true, error: '' } : r
      );
      setSplits(prev => ({ ...prev, [warnIdx]: updatedRows }));
      // If every row for this warning is now approved, remove the warning from the expansion file
      if (updatedRows.every(r => r.approved)) {
        apiClient.post('/api/admin/resolve-normalization-warning', {
          slug,
          rawLine: warning.rawLine,
        }).catch(() => { /* non-fatal — warning just reappears on next load if this fails */ });
      }
    } catch (e) {
      const base = e instanceof Error ? e.message : 'Approve failed';
      const detail = e instanceof ApiError ? (e.data.validation_errors as string[] | undefined) : undefined;
      const errMsg = detail?.length
        ? `${base}\n${detail.join('\n')}`
        : base;
      updateRow(warnIdx, rowIdx, { error: errMsg });
    }
  };

  if (!slug) return <EmptySlugPrompt />;
  if (loading) return <LoadingRow />;

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <p className="text-xs text-text-muted">
          {warnings === null
            ? 'Loading…'
            : warnings.length === 0
            ? 'No merged rows'
            : `${warnings.length} merged row${warnings.length !== 1 ? 's' : ''} detected`}
        </p>
        <Button size="sm" variant="outline" onClick={load} disabled={loading}>
          <RefreshCw className="h-3 w-3 mr-1" /> Refresh
        </Button>
      </div>

      {error && <ErrorBanner message={error} />}

      {warnings !== null && warnings.length === 0 && (
        <p className="text-xs text-green-400 flex items-center gap-1">
          <CheckCircle className="h-4 w-4" /> No merged rows found
        </p>
      )}

      {warnings !== null && warnings.length > 0 && (
        <div className="space-y-4">
          <p className="text-xs text-text-muted/60">
            The PDF parser merged multiple items into one line. Define how to split each row,
            then ask the LLM to reconstruct the full schema per item.
          </p>

          {warnings.map((w, warnIdx) => {
            const rows = splits[warnIdx] ?? [];
            const allApproved = rows.length > 0 && rows.every(r => r.approved);

            return (
              <div key={warnIdx} className="rounded border border-amber-500/30 bg-amber-950/10 p-3 text-xs space-y-3 border-l-2 border-l-amber-400/60">
                {/* Merged line metadata */}
                <div className="space-y-1">
                  <div className="flex items-center gap-2">
                    <Badge variant="outline" className="text-[10px] border-amber-500/50 text-amber-400">
                      {w.type || 'merged'}
                    </Badge>
                    {allApproved && (
                      <span className="flex items-center gap-1 text-[10px] text-green-400">
                        <CheckCircle className="h-3 w-3" /> all items saved
                      </span>
                    )}
                  </div>
                  <p className="font-mono text-[11px] text-text break-all leading-relaxed">{w.rawLine}</p>
                  {w.costCell && (
                    <p className="text-text-muted/60 text-[11px]">Cost cell: {w.costCell}</p>
                  )}
                </div>

                {/* Split table */}
                <div className="border-t border-border/60 pt-2 space-y-2">
                  <p className="text-[11px] text-text-muted">
                    Define each item hidden in this row, then propose via LLM to reconstruct its full schema:
                  </p>

                  <table className="w-full text-[11px]">
                    <thead>
                      <tr className="text-text-muted/60 border-b border-border/40">
                        <th className="text-left py-1 pr-2 font-normal w-1/2">Item Name</th>
                        <th className="text-left py-1 pr-2 font-normal w-1/3">Category</th>
                        <th className="text-left py-1 font-normal">Actions</th>
                      </tr>
                    </thead>
                    <tbody>
                      {rows.map((row, rowIdx) => (
                        <Fragment key={rowIdx}>
                          <tr className="border-b border-border/20">
                            <td className="py-1.5 pr-2">
                              {row.approved ? (
                                <span className="flex items-center gap-1 text-green-400">
                                  <CheckCircle className="h-3 w-3" /> {row.itemName}
                                </span>
                              ) : (
                                <input
                                  type="text"
                                  value={row.itemName}
                                  onChange={e => updateRow(warnIdx, rowIdx, { itemName: e.target.value })}
                                  placeholder="Item name…"
                                  className="w-full rounded border border-border bg-surface px-2 py-0.5 text-xs text-text focus:outline-none focus:border-neon-cyan"
                                />
                              )}
                            </td>
                            <td className="py-1.5 pr-2">
                              {row.approved ? (
                                <span className="text-text-muted">{row.category}</span>
                              ) : (
                                <select
                                  value={row.category}
                                  onChange={e => updateRow(warnIdx, rowIdx, { category: e.target.value })}
                                  className="w-full rounded border border-border bg-surface px-2 py-0.5 text-xs text-text focus:outline-none focus:border-neon-cyan"
                                >
                                  <option value="">Category…</option>
                                  {CATEGORIES.map(c => <option key={c} value={c}>{c}</option>)}
                                </select>
                              )}
                            </td>
                            <td className="py-1.5">
                              {row.approved ? (
                                <CheckCircle className="h-3.5 w-3.5 text-green-400" />
                              ) : (
                                <div className="flex items-center gap-1">
                                  <Button
                                    size="sm"
                                    className="h-6 text-[11px] px-2"
                                    disabled={!row.itemName.trim() || !row.category || row.proposing}
                                    onClick={() => proposeItem(warnIdx, rowIdx)}
                                  >
                                    {row.proposing ? (
                                      <><RefreshCw className="h-3 w-3 animate-spin mr-1" />Proposing…</>
                                    ) : row.proposed ? (
                                      <><Wand2 className="h-3 w-3 mr-1" />Re-propose</>
                                    ) : (
                                      <><Wand2 className="h-3 w-3 mr-1" />Propose</>
                                    )}
                                  </Button>
                                  {rows.length > 1 && (
                                    <button
                                      onClick={() => removeRow(warnIdx, rowIdx)}
                                      className="text-text-muted/40 hover:text-red-400 transition-colors px-1"
                                      title="Remove row"
                                    >
                                      ×
                                    </button>
                                  )}
                                </div>
                              )}
                            </td>
                          </tr>

                          {/* Inline proposal panel */}
                          {(row.error || (row.proposed && !row.approved)) && (
                            <tr>
                              <td colSpan={3} className="pb-2 pt-1">
                                {row.error && <ErrorBanner message={row.error} />}
                                {row.proposed && !row.approved && (
                                  <div className="rounded border border-border bg-surface p-2 space-y-2 mt-1">
                                    <p className="text-[10px] text-text-muted flex items-center gap-1">
                                      <ChevronRight className="h-3 w-3" />
                                      LLM proposal for{' '}
                                      <span className="text-text font-medium">{row.itemName}</span>
                                      <span className="text-text-muted/60 ml-1">({row.proposed.category})</span>
                                      <span className="ml-auto text-text-muted/40 italic">review fields before approving</span>
                                    </p>
                                    <ItemFieldTable
                                      value={row.editedJson}
                                      onChange={json => updateRow(warnIdx, rowIdx, { editedJson: json })}
                                      sourceSlugs={sourceSlugs}
                                    />
                                    <div className="flex gap-2">
                                      <Button
                                        size="sm"
                                        className="bg-neon-cyan text-black hover:bg-neon-cyan/90 shadow-sm shadow-neon-cyan/30 border-0"
                                        onClick={() => approveItem(warnIdx, rowIdx, w)}
                                      >
                                        Save Correction
                                      </Button>
                                      <Button
                                        size="sm"
                                        variant="outline"
                                        onClick={() => updateRow(warnIdx, rowIdx, { proposed: null, editedJson: '' })}
                                      >
                                        Discard
                                      </Button>
                                    </div>
                                  </div>
                                )}
                              </td>
                            </tr>
                          )}
                        </Fragment>
                      ))}
                    </tbody>
                  </table>

                  <button
                    onClick={() => addRow(warnIdx)}
                    className="text-[11px] text-neon-cyan/70 hover:text-neon-cyan transition-colors flex items-center gap-1"
                  >
                    + Add item
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Drop Log tab
// ---------------------------------------------------------------------------

interface DropLogTabProps {
  slug: string | null;
  sourcebookId: string | null;
  onStatus: (count: number) => void;
  sourceSlugs: string[];
}

function DropLogTab({ slug, sourcebookId, onStatus, sourceSlugs }: DropLogTabProps) {
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [metadata, setMetadata] = useState<ExpansionMetadataResponse | null>(null);
  const onStatusRef = useRef(onStatus);
  useEffect(() => { onStatusRef.current = onStatus; }, [onStatus]);
  // Item-level re-extract
  const [proposed, setProposed] = useState<Record<string, ProposedItemResponse>>({});
  const [editedJsons, setEditedJsons] = useState<Record<string, string>>({});
  const [reextracting, setReextracting] = useState<Set<string>>(new Set());
  const [approved, setApproved] = useState<Set<string>>(new Set());
  const [itemErrors, setItemErrors] = useState<Record<string, string>>({});
  // Category-level re-extract (for truncated cap)
  const [maxItemsOverride, setMaxItemsOverride] = useState<Record<string, string>>({});
  const [catReextracting, setCatReextracting] = useState<Set<string>>(new Set());
  const [catErrors, setCatErrors] = useState<Record<string, string>>({});
  const [catSuccess, setCatSuccess] = useState<Set<string>>(new Set());

  useEffect(() => {
    setMetadata(null);
    setError(null);
    setProposed({});
    setEditedJsons({});
    setApproved(new Set());
    setItemErrors({});
    setMaxItemsOverride({});
    setCatReextracting(new Set());
    setCatErrors({});
    setCatSuccess(new Set());
  }, [slug]);

  const load = useCallback(async () => {
    if (!slug) return;
    setLoading(true);
    setError(null);
    try {
      const [data, correctionsData] = await Promise.all([
        apiClient.get<ExpansionMetadataResponse>(
          `/api/admin/expansion-metadata/${encodeURIComponent(slug)}`
        ),
        apiClient.get<{ corrections: GameDataCorrection[] }>(
          `/api/admin/corrections?sourcebook_slug=${encodeURIComponent(slug)}`
        ).catch(() => ({ corrections: [] as GameDataCorrection[] })),
      ]);
      setMetadata(data);
      // Pre-seed approved set from active item_upsert / item_remove corrections so
      // navigating away and back doesn't re-show already-handled routing drops.
      const alreadyHandled = new Set<string>(
        (correctionsData.corrections ?? [])
          .filter(c => c.stale === 0 && (c.correction_type === 'item_upsert' || c.correction_type === 'item_remove'))
          .map(c => correctionKey(c.category, c.item_name))
      );
      setApproved(alreadyHandled);
      const ext = data.extraction_metadata;
      if (ext) {
        let total = 0;
        for (const cat of CATEGORIES) total += dropLogCount(ext[cat]);
        onStatusRef.current(total);
      } else {
        onStatusRef.current(0);
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Request failed');
    } finally {
      setLoading(false);
    }
  }, [slug]);

  useEffect(() => {
    if (slug) load();
  }, [slug, load]);

  const reextractItem = async (cat: string, item: DropRoutingItem) => {
    const key = dropItemKey(cat, item);
    setReextracting(prev => new Set([...prev, key]));
    try {
      const data = await apiClient.post<ProposedItemResponse>('/api/admin/reextract-dropped-item', {
        slug,
        category: cat,
        item_name: item.name,
        ajv_errors: item.ajv_errors,
        target: item.target,
        original_item: item.original_item,
      });
      setProposed(prev => ({ ...prev, [key]: data }));
      setEditedJsons(prev => ({ ...prev, [key]: JSON.stringify(data.proposed_item, null, 2) }));
    } catch (e) {
      setItemErrors(prev => ({ ...prev, [key]: e instanceof Error ? e.message : 'Re-extract failed' }));
    } finally {
      setReextracting(prev => { const s = new Set(prev); s.delete(key); return s; });
    }
  };

  const approveItem = async (key: string, proposedItem: ProposedItemResponse) => {
    setItemErrors(prev => { const n = { ...prev }; delete n[key]; return n; });
    let item: unknown;
    try {
      item = JSON.parse(editedJsons[key] ?? JSON.stringify(proposedItem.proposed_item));
    } catch {
      setItemErrors(prev => ({ ...prev, [key]: 'Invalid JSON — fix before saving' }));
      return;
    }
    try {
      await apiClient.post('/api/admin/approve-reextracted-item', {
        slug: proposedItem.slug,
        category: proposedItem.category,
        item,
      });
      checkCatalogVersion();
      setApproved(prev => new Set([...prev, key]));
    } catch (e) {
      const base = e instanceof Error ? e.message : 'Save failed';
      const detail = e instanceof ApiError ? (e.data.validation_errors as string[] | undefined) : undefined;
      setItemErrors(prev => ({ ...prev, [key]: detail?.length ? `${base}\n${detail.join('\n')}` : base }));
    }
  };

  const reextractCategory = async (cat: string) => {
    if (!sourcebookId) return;
    const rawMax = maxItemsOverride[cat];
    const maxItems = rawMax ? parseInt(rawMax, 10) : undefined;
    if (maxItems !== undefined && (isNaN(maxItems) || maxItems < 1 || maxItems > 10000)) {
      setCatErrors(prev => ({ ...prev, [cat]: 'Max items must be between 1 and 10000' }));
      return;
    }
    setCatReextracting(prev => new Set([...prev, cat]));
    setCatErrors(prev => { const n = { ...prev }; delete n[cat]; return n; });
    try {
      await apiClient.post(`/api/sourcebooks/${sourcebookId}/re-extract`, {
        categories: [cat],
        ...(maxItems !== undefined && { max_items_per_category: maxItems }),
      });
      setCatSuccess(prev => new Set([...prev, cat]));
      // Give extraction a moment to start, then reload metadata
      setTimeout(() => {
        setCatSuccess(prev => { const s = new Set(prev); s.delete(cat); return s; });
        load();
      }, 3000);
    } catch (e) {
      setCatErrors(prev => ({ ...prev, [cat]: e instanceof Error ? e.message : 'Re-extract failed' }));
    } finally {
      setCatReextracting(prev => { const s = new Set(prev); s.delete(cat); return s; });
    }
  };

  const ext = metadata?.extraction_metadata;

  if (!slug) return <EmptySlugPrompt />;
  if (loading) return <LoadingRow />;

  const hasAnyDrops = ext && CATEGORIES.some(cat => hasDropLogEntries(ext[cat]));

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <p className="text-xs text-text-muted">
          Drop log for <span className="font-mono text-text">{slug}</span>
        </p>
        <Button size="sm" variant="outline" onClick={load} disabled={loading}>
          <RefreshCw className="h-3 w-3 mr-1" /> Refresh
        </Button>
      </div>

      {error && <ErrorBanner message={error} />}

      {!ext && metadata && (
        <div className="rounded border border-border bg-surface-raised p-3 text-xs text-text-muted space-y-1">
          <p>No extraction metadata found for this sourcebook.</p>
          <p>This book may have been extracted before drop tracking was added. Re-extract it to populate the drop log.</p>
        </div>
      )}

      {ext && !hasAnyDrops && (
        <p className="text-xs text-green-400 flex items-center gap-1">
          <CheckCircle className="h-4 w-4" /> No drops recorded for this sourcebook
        </p>
      )}

      {ext && hasAnyDrops && (
        <div className="space-y-5">
          {CATEGORIES.map(cat => {
            const catMeta = ext[cat];
            const routing = catMeta?.dropped_routing_items ?? [];
            const dedup = catMeta?.dropped_dedup_items ?? [];
            const truncated = catMeta?.truncated_count ?? 0;
            const badges = categoryBadges(catMeta);
            if (!hasDropLogEntries(catMeta)) return null;

            return (
              <div key={cat} className="space-y-2">
                <h4 className="text-xs font-semibold text-neon-cyan/80 uppercase tracking-wider border-b border-border pb-1.5">
                  {cat}
                </h4>

                {/* Extraction quality notes: short categories, code-derived fields, validation drops */}
                {badges.length > 0 && (
                  <ul className="flex flex-wrap gap-1.5" aria-label={`${cat} extraction notes`}>
                    {badges.map(b => (
                      <li key={`${b.kind}:${b.text}`}>
                        <Badge
                          variant="outline"
                          className={`text-[10px] ${b.kind === 'incomplete'
                            ? 'border-amber-500/50 text-amber-400'
                            : b.kind === 'derived'
                            ? 'border-neon-cyan/40 text-neon-cyan/80'
                            : 'border-red-500/40 text-red-400/80'}`}
                        >
                          {b.text}
                        </Badge>
                      </li>
                    ))}
                  </ul>
                )}

                {/* Truncated cap — re-extract controls */}
                {truncated > 0 && (
                  <div className="rounded border border-amber-500/30 bg-amber-950/10 p-3 text-xs space-y-2">
                    <p className="text-amber-400 font-medium">
                      {truncated} item{truncated !== 1 ? 's' : ''} truncated by per-category cap
                    </p>
                    <p className="text-text-muted text-[11px]">
                      Increase the item limit and re-extract this category to recover the missing items.
                    </p>

                    {catSuccess.has(cat) ? (
                      <p className="text-green-400 text-[11px] flex items-center gap-1">
                        <CheckCircle className="h-3.5 w-3.5" /> Re-extraction queued — refreshing…
                      </p>
                    ) : (
                      <div className="flex items-center gap-2 flex-wrap">
                        <label className="text-[11px] text-text-muted shrink-0">Max items per category:</label>
                        <input
                          type="number"
                          min={1}
                          max={10000}
                          placeholder="e.g. 1000"
                          value={maxItemsOverride[cat] ?? ''}
                          onChange={e => setMaxItemsOverride(prev => ({ ...prev, [cat]: e.target.value }))}
                          className="w-24 rounded border border-border bg-surface px-2 py-0.5 text-xs text-text focus:outline-none focus:border-neon-cyan"
                        />
                        <Button
                          size="sm"
                          disabled={catReextracting.has(cat) || !sourcebookId}
                          onClick={() => reextractCategory(cat)}
                          className="h-6 text-[11px] px-2"
                        >
                          {catReextracting.has(cat) ? (
                            <><RefreshCw className="h-3 w-3 animate-spin mr-1" />Re-extracting…</>
                          ) : (
                            <><Zap className="h-3 w-3 mr-1" />Re-extract {cat}</>
                          )}
                        </Button>
                      </div>
                    )}
                    {catErrors[cat] && <ErrorBanner message={catErrors[cat]} />}
                  </div>
                )}

                {/* Routing drops */}
                {routing.length > 0 && (
                  <div className="space-y-2">
                    <p className="text-[11px] text-text-muted">
                      Routing drops ({routing.length}) — items left out of the catalog, with the reason
                    </p>
                    {routing.map((item, i) => {
                      const key = dropItemKey(cat, item);
                      const isApproved = approved.has(key);
                      const prop = proposed[key];
                      const busy = reextracting.has(key);
                      return (
                        <div key={i} className={`rounded border bg-surface-raised p-3 text-xs space-y-1 border-l-2 ${isApproved ? 'border-border border-l-green-400/40' : 'border-border border-l-amber-400/40'}`}>
                          <div className="flex items-start justify-between gap-2">
                            <div className="space-y-0.5 min-w-0">
                              <p className="font-medium text-text truncate">{item.name}</p>
                              {hasRoutingTarget(item) && (
                                <p className="text-text-muted text-[11px]">Routed to: {item.target}</p>
                              )}
                              {item.ajv_errors && (
                                <p className="text-red-400/80 font-mono text-[10px] mt-0.5 break-all leading-relaxed">
                                  {item.ajv_errors}
                                </p>
                              )}
                            </div>
                            {isApproved ? (
                              <CheckCircle className="h-4 w-4 text-green-400 shrink-0 mt-0.5" />
                            ) : hasRoutingTarget(item) && (
                              <Button
                                size="sm"
                                variant="outline"
                                className="shrink-0 text-[11px] h-6 px-2"
                                disabled={busy}
                                onClick={() => reextractItem(cat, item)}
                              >
                                {busy
                                  ? <RefreshCw className="h-3 w-3 animate-spin" />
                                  : prop ? <><Wand2 className="h-3 w-3 mr-1" />Re-propose</> : <><Wand2 className="h-3 w-3 mr-1" />Propose Fix</>}
                              </Button>
                            )}
                          </div>

                          {itemErrors[key] && <ErrorBanner message={itemErrors[key]} />}

                          {prop && !isApproved && (
                            <div className="mt-2 border-t border-border pt-2 space-y-2">
                              <p className="text-[10px] text-text-muted flex items-center gap-1">
                                <ChevronRight className="h-3 w-3" />
                                LLM proposal for{' '}
                                <span className="text-text font-medium">{item.name}</span>
                                <span className="ml-auto text-text-muted/40 italic">review fields before saving</span>
                              </p>
                              <ItemFieldTable
                                value={editedJsons[key] ?? JSON.stringify(prop.proposed_item, null, 2)}
                                onChange={json => setEditedJsons(prev => ({ ...prev, [key]: json }))}
                                sourceSlugs={sourceSlugs}
                              />
                              <div className="flex gap-2">
                                <Button
                                  size="sm"
                                  className="bg-neon-cyan text-black hover:bg-neon-cyan/90 shadow-sm shadow-neon-cyan/30 border-0"
                                  onClick={() => approveItem(key, prop)}
                                >
                                  Save Correction
                                </Button>
                                <Button
                                  size="sm"
                                  variant="outline"
                                  onClick={() => {
                                    setProposed(prev => { const n = { ...prev }; delete n[key]; return n; });
                                    setEditedJsons(prev => { const n = { ...prev }; delete n[key]; return n; });
                                  }}
                                >
                                  Discard
                                </Button>
                              </div>
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                )}

                {/* Dedup drops */}
                {dedup.length > 0 && (
                  <div className="space-y-1">
                    <p className="text-[11px] text-text-muted">
                      Dedup drops ({dedup.length}) — name collision with another category
                    </p>
                    {dedup.map((item, i) => (
                      <div
                        key={i}
                        className="rounded border border-border bg-surface-raised p-2 text-xs flex items-center gap-2"
                      >
                        <XCircle className="h-3.5 w-3.5 text-text-muted shrink-0" />
                        <span className="text-text truncate">{item.name}</span>
                        <span className="text-text-muted shrink-0">kept in {item.winning_category}</span>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Dedup tab
// ---------------------------------------------------------------------------

type DupGroup = {
  category: string; name: string; count: number; items: Record<string, unknown>[];
  cross_category?: boolean; categories?: string[];
};
type FindDuplicatesResponse = { slug: string; duplicates: DupGroup[]; total: number };

interface DedupTabProps {
  slug: string | null;
  onStatus: (count: number) => void;
}

function DedupTab({ slug, onStatus }: DedupTabProps) {
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [groups, setGroups] = useState<DupGroup[] | null>(null);
  const [removing, setRemoving] = useState<Set<string>>(new Set());
  const [removed, setRemoved] = useState<Set<string>>(new Set());
  const [removeErrors, setRemoveErrors] = useState<Record<string, string>>({});
  const [expandedGroups, setExpandedGroups] = useState<Set<string>>(new Set());
  // key → which copy index was selected as the edit base
  const [selectedCopies, setSelectedCopies] = useState<Record<string, number>>({});
  // key → JSON string being edited
  const [editedJsons, setEditedJsons] = useState<Record<string, string>>({});
  // category names that are collapsed
  const [collapsedCategories, setCollapsedCategories] = useState<Set<string>>(new Set());
  const onStatusRef = useRef(onStatus);
  useEffect(() => { onStatusRef.current = onStatus; }, [onStatus]);

  useEffect(() => {
    setGroups(null);
    setError(null);
    setRemoving(new Set());
    setRemoved(new Set());
    setRemoveErrors({});
    setExpandedGroups(new Set());
    setSelectedCopies({});
    setEditedJsons({});
    setCollapsedCategories(new Set());
  }, [slug]);

  const scan = useCallback(async () => {
    if (!slug) return;
    setLoading(true);
    setError(null);
    try {
      const data = await apiClient.get<FindDuplicatesResponse>(
        `/api/admin/find-duplicates/${encodeURIComponent(slug)}`
      );
      setGroups(data.duplicates);
      onStatusRef.current(data.total);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Scan failed');
    } finally {
      setLoading(false);
    }
  }, [slug]);

  useEffect(() => {
    if (slug) scan();
  }, [slug, scan]);

  const removeDups = async (
    group: DupGroup,
    keepCopyIndex?: number,
    keepItem?: Record<string, unknown>,
  ) => {
    const key = `${group.category}:${group.name}`;
    setRemoving(prev => new Set([...prev, key]));
    setRemoveErrors(prev => { const n = { ...prev }; delete n[key]; return n; });
    try {
      await apiClient.post('/api/admin/remove-duplicates', {
        slug,
        category: group.category,
        item_name: group.name,
        ...(keepCopyIndex !== undefined && { keep_copy_index: keepCopyIndex }),
        ...(keepItem !== undefined && { keep_item: keepItem }),
      });
      checkCatalogVersion();
      setRemoved(prev => new Set([...prev, key]));
      setSelectedCopies(prev => { const n = { ...prev }; delete n[key]; return n; });
      setEditedJsons(prev => { const n = { ...prev }; delete n[key]; return n; });
      setGroups(prev => {
        if (!prev) return prev;
        const remaining = prev.filter(g => `${g.category}:${g.name}` !== key);
        onStatusRef.current(remaining.length);
        return remaining;
      });
    } catch (e) {
      setRemoveErrors(prev => ({ ...prev, [key]: e instanceof Error ? e.message : 'Remove failed' }));
    } finally {
      setRemoving(prev => { const s = new Set(prev); s.delete(key); return s; });
    }
  };

  // Remove a single instance from one category (cross-category cleanup)
  const removeFromCategory = async (group: DupGroup, fromCat: string) => {
    const key = `${group.name}:x-cat:${fromCat}`;
    setRemoving(prev => new Set([...prev, key]));
    setRemoveErrors(prev => { const n = { ...prev }; delete n[key]; return n; });
    try {
      await apiClient.post('/api/admin/remove-duplicates', {
        slug,
        category: fromCat,
        item_name: group.name,
        force_remove: true,
      });
      checkCatalogVersion();
      setRemoved(prev => new Set([...prev, key]));
      // If all categories in this group are now removed, remove the group from the list
      setGroups(prev => {
        if (!prev) return prev;
        const groupKey = `${group.category}:${group.name}`;
        const updatedGroups = prev.filter(g => `${g.category}:${g.name}` !== groupKey);
        onStatusRef.current(updatedGroups.filter(g => g.cross_category).length +
          updatedGroups.filter(g => !g.cross_category).length);
        return updatedGroups;
      });
    } catch (e) {
      setRemoveErrors(prev => ({ ...prev, [key]: e instanceof Error ? e.message : 'Remove failed' }));
    } finally {
      setRemoving(prev => { const s = new Set(prev); s.delete(key); return s; });
    }
  };

  if (!slug) return <EmptySlugPrompt verb="deduplicate" />;

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <p className="text-xs text-text-muted">
          {groups === null
            ? 'Scanning…'
            : groups.length === 0
            ? 'No duplicates found'
            : `${groups.length} duplicate group${groups.length !== 1 ? 's' : ''} found`}
        </p>
        <Button size="sm" variant="outline" onClick={scan} disabled={loading}>
          <RefreshCw className={`h-3 w-3 mr-1 ${loading ? 'animate-spin' : ''}`} /> Rescan
        </Button>
      </div>

      {error && <ErrorBanner message={error} />}

      {groups !== null && groups.length === 0 && (
        <p className="text-xs text-green-400 flex items-center gap-1">
          <CheckCircle className="h-4 w-4" /> No duplicate items in this sourcebook
        </p>
      )}

      {groups !== null && groups.length > 0 && (() => {
        const crossCatGroups = groups.filter(g => g.cross_category);
        // Within-category: exclude cross-category groups, then bucket by category
        const byCategory = CATEGORIES.reduce<Record<string, DupGroup[]>>((acc, cat) => {
          const catGroups = groups.filter(g => !g.cross_category && g.category === cat);
          if (catGroups.length > 0) acc[cat] = catGroups;
          return acc;
        }, {});

        return (
        <div className="space-y-4">
          {/* Cross-category duplicates */}
          {crossCatGroups.length > 0 && (
            <div className="space-y-2">
              <div className="flex items-center gap-2">
                <span className="text-xs font-semibold text-text tracking-wide">Cross-category</span>
                <span className="text-[11px] text-text-muted/60">{crossCatGroups.filter(g => !removed.has(`${g.category}:${g.name}`)).length} group{crossCatGroups.length !== 1 ? 's' : ''}</span>
                <span className="flex-1 border-t border-border/30 ml-1" />
              </div>
              <p className="text-[11px] text-text-muted/60">
                Same item name found in multiple categories. Remove from the incorrect category.
              </p>
              {crossCatGroups.map(group => {
                const groupKey = `${group.category}:${group.name}`;
                const isDone = (group.categories ?? []).every(cat => removed.has(`${group.name}:x-cat:${cat}`));
                return (
                  <div key={groupKey} className={`rounded border bg-surface-raised text-xs border-l-2 ${isDone ? 'border-border border-l-green-400/30' : 'border-border border-l-amber-400/40'}`}>
                    <div className="flex items-start justify-between gap-2 p-3">
                      <div className="space-y-1">
                        <p className="font-medium text-text">{group.name}</p>
                        <div className="flex flex-wrap gap-1.5">
                          {(group.categories ?? []).map(cat => (
                            <span key={cat} className="px-1.5 py-0.5 rounded text-[10px] bg-amber-400/10 text-amber-400 border border-amber-400/20">{cat}</span>
                          ))}
                        </div>
                      </div>
                      {isDone ? (
                        <CheckCircle className="h-4 w-4 text-green-400 mt-0.5 shrink-0" />
                      ) : (
                        <div className="flex flex-wrap gap-1.5 shrink-0">
                          {(group.categories ?? []).map(cat => {
                            const catKey = `${group.name}:x-cat:${cat}`;
                            const catDone = removed.has(catKey);
                            const catBusy = removing.has(catKey);
                            return catDone ? (
                              <span key={cat} className="flex items-center gap-1 text-[11px] text-green-400">
                                <CheckCircle className="h-3 w-3" /> removed from {cat}
                              </span>
                            ) : (
                              <Button
                                key={cat}
                                size="sm"
                                variant="outline"
                                className="text-[11px] h-6 px-2"
                                disabled={catBusy}
                                onClick={() => removeFromCategory(group, cat)}
                              >
                                {catBusy ? <RefreshCw className="h-3 w-3 animate-spin" /> : `Remove from ${cat}`}
                              </Button>
                            );
                          })}
                        </div>
                      )}
                    </div>
                    {removeErrors[`${group.name}:x-cat`] && (
                      <div className="px-3 pb-2">
                        <ErrorBanner message={removeErrors[`${group.name}:x-cat`]} />
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}

          {Object.keys(byCategory).length > 0 && (
          <p className="text-xs text-text-muted/60">
            Each group has multiple copies of the same item name within a category.
            "Keep latest" removes all earlier copies and retains the last-written version.
          </p>
          )}
          {Object.entries(byCategory).map(([cat, catGroups]) => {
            const isCollapsed = collapsedCategories.has(cat);
            const pendingCount = catGroups.filter(g => !removed.has(`${g.category}:${g.name}`)).length;
            return (
              <div key={cat} className="space-y-2">
                {/* Category header */}
                <button
                  onClick={() =>
                    setCollapsedCategories(prev => {
                      const next = new Set(prev);
                      next.has(cat) ? next.delete(cat) : next.add(cat);
                      return next;
                    })
                  }
                  className="w-full flex items-center gap-2 text-left select-none group"
                >
                  <ChevronRight className={`h-3.5 w-3.5 text-text-muted/50 transition-transform ${isCollapsed ? '' : 'rotate-90'}`} />
                  <span className="text-xs font-semibold text-text capitalize tracking-wide">{cat}</span>
                  <span className="text-[11px] text-text-muted/60">{pendingCount} group{pendingCount !== 1 ? 's' : ''}</span>
                  <span className="flex-1 border-t border-border/30 ml-1" />
                </button>

                {!isCollapsed && catGroups.map(group => {
            const key = `${group.category}:${group.name}`;
            const isDone = removed.has(key);
            const isBusy = removing.has(key);
            const isExpanded = expandedGroups.has(key);
            const toggleExpand = () =>
              setExpandedGroups(prev => {
                const next = new Set(prev);
                next.has(key) ? next.delete(key) : next.add(key);
                return next;
              });

            // Collect all field keys across all copies (union)
            const allKeys = [...new Set(group.items.flatMap(it => Object.keys(it)))];

            return (
              <div key={key} className={`rounded border bg-surface-raised text-xs border-l-2 ${isDone ? 'border-border border-l-green-400/30' : 'border-border border-l-amber-400/40'}`}>
                {/* Header row */}
                <div className="flex items-start justify-between gap-2 p-3">
                  <div className="space-y-0.5">
                    <p className="font-medium text-text">
                      {displayItemKey(group.category, group.name)}
                      <span className="ml-2 font-normal text-text-muted">{group.category}</span>
                    </p>
                    <p className="text-amber-400/80 text-[11px]">{group.count} copies</p>
                  </div>
                  <div className="flex items-center gap-1.5 shrink-0">
                    {!isDone && (
                      <Button
                        size="sm"
                        variant="outline"
                        className="text-[11px] h-6 px-2"
                        onClick={toggleExpand}
                      >
                        {isExpanded ? 'Hide diff' : 'Review'}
                      </Button>
                    )}
                    {isDone ? (
                      <CheckCircle className="h-4 w-4 text-green-400 mt-0.5" />
                    ) : (
                      <Button
                        size="sm"
                        variant="outline"
                        className="text-[11px] h-6 px-2"
                        disabled={isBusy}
                        onClick={() => removeDups(group)}
                      >
                        {isBusy
                          ? <RefreshCw className="h-3 w-3 animate-spin" />
                          : 'Keep latest'}
                      </Button>
                    )}
                  </div>
                </div>

                {/* Diff table */}
                {isExpanded && (
                  <div className="border-t border-border/50 overflow-x-auto">
                    <table className="w-full text-[10px]">
                      <thead>
                        <tr className="border-b border-border/50 bg-surface">
                          <th className="text-left px-2.5 py-1.5 font-normal text-text-muted/50 w-[110px] shrink-0">
                            Field
                          </th>
                          {group.items.map((_, i) => {
                            const isLatest = i === group.items.length - 1;
                            const isSelected = selectedCopies[key] === i;
                            return (
                              <th key={i} className="text-left px-2.5 py-1.5 align-bottom">
                                <div className="flex flex-col gap-1">
                                  <span className={`font-medium text-[10px] ${isLatest ? 'text-neon-cyan' : 'text-text-muted/60'}`}>
                                    {isLatest ? '★ Latest' : `Copy ${i + 1}`}
                                  </span>
                                  <button
                                    onClick={() => {
                                      setSelectedCopies(prev => ({ ...prev, [key]: i }));
                                      setEditedJsons(prev => ({
                                        ...prev,
                                        [key]: JSON.stringify(group.items[i], null, 2),
                                      }));
                                      // Expand if not already
                                      setExpandedGroups(prev => new Set([...prev, key]));
                                    }}
                                    className={`text-[10px] px-1.5 py-0.5 rounded border transition-colors self-start ${
                                      isSelected
                                        ? 'border-neon-cyan/60 text-neon-cyan bg-neon-cyan/10'
                                        : 'border-border hover:border-neon-cyan/60 hover:text-neon-cyan text-text-muted/60'
                                    }`}
                                  >
                                    {isSelected ? '✓ Selected' : 'Use as base'}
                                  </button>
                                </div>
                              </th>
                            );
                          })}
                        </tr>
                      </thead>
                      <tbody>
                        {allKeys.map(field => {
                          const vals = group.items.map(it => it[field]);
                          const serialized = vals.map(v => JSON.stringify(v));
                          const allSame = serialized.every(s => s === serialized[0]);
                          return (
                            <tr
                              key={field}
                              className={`border-b border-border/20 last:border-0 ${
                                !allSame ? 'bg-amber-950/25' : ''
                              }`}
                            >
                              <td className={`px-2.5 py-1 font-mono whitespace-nowrap align-top pt-1.5 ${
                                !allSame ? 'text-amber-400' : 'text-text-muted/50'
                              }`}>
                                {field}
                              </td>
                              {vals.map((v, i) => {
                                const isLatest = i === group.items.length - 1;
                                const differsFromLatest =
                                  !allSame &&
                                  serialized[i] !== serialized[group.items.length - 1];
                                return (
                                  <td
                                    key={i}
                                    className={`px-2.5 py-1 font-mono break-all align-top pt-1.5 ${
                                      isLatest
                                        ? 'text-text'
                                        : differsFromLatest
                                        ? 'text-red-400/80 line-through decoration-red-500/40'
                                        : 'text-text-muted/60'
                                    }`}
                                  >
                                    {v === undefined ? (
                                      <span className="text-text-muted/25 italic">—</span>
                                    ) : (
                                      String(JSON.stringify(v))
                                    )}
                                  </td>
                                );
                              })}
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  {/* Edit panel — shown when a copy has been selected as a base */}
                  {selectedCopies[key] !== undefined && (
                    <div className="border-t border-border/50 bg-surface-raised p-3 space-y-2">
                      <p className="text-[10px] text-text-muted flex items-center gap-1.5">
                        <ChevronRight className="h-3 w-3" />
                        Editing — based on{' '}
                        <span className="text-text font-medium">
                          {selectedCopies[key] === group.items.length - 1
                            ? '★ Latest'
                            : `Copy ${selectedCopies[key] + 1}`}
                        </span>
                        <span className="ml-auto text-text-muted/40 italic">
                          adjust any fields, then confirm
                        </span>
                      </p>
                      <ItemFieldTable
                        value={editedJsons[key] ?? '{}'}
                        onChange={json =>
                          setEditedJsons(prev => ({ ...prev, [key]: json }))
                        }
                      />
                      <div className="flex gap-2">
                        <Button
                          size="sm"
                          className="bg-neon-cyan text-black hover:bg-neon-cyan/90 shadow-sm shadow-neon-cyan/30 border-0"
                          disabled={removing.has(key)}
                          onClick={() => {
                            let parsed: Record<string, unknown> | undefined;
                            try { parsed = JSON.parse(editedJsons[key] ?? '{}'); } catch { /* invalid json */ }
                            if (!parsed) return;
                            removeDups(group, selectedCopies[key], parsed);
                          }}
                        >
                          {removing.has(key)
                            ? <><RefreshCw className="h-3 w-3 animate-spin mr-1" />Saving…</>
                            : 'Save Correction'}
                        </Button>
                        <Button
                          size="sm"
                          variant="outline"
                          onClick={() => {
                            setSelectedCopies(prev => { const n = { ...prev }; delete n[key]; return n; });
                            setEditedJsons(prev => { const n = { ...prev }; delete n[key]; return n; });
                          }}
                        >
                          Discard
                        </Button>
                      </div>
                    </div>
                  )}
                </div>
                )}

                {removeErrors[key] && (
                  <div className="px-3 pb-3">
                    <ErrorBanner message={removeErrors[key]} />
                  </div>
                )}
              </div>
            );
                })}
              </div>
            );
          })}
        </div>
        );
      })()}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Re-extract Tab
// ---------------------------------------------------------------------------

const ALL_EXTRACT_CATEGORIES = CATALOG_CATEGORIES;

interface ReExtractTabProps {
  slug: string | null;
  sourcebookId: string | null;
}

// ---------------------------------------------------------------------------
// Recovery tab (#273 P6): read-only status of the picture-region recovery and the retrieval self-test.
// Recovery is hands-off (the server retries by itself), so this tab has no action buttons.
// ---------------------------------------------------------------------------

function RecoveryTab({ sourcebookId, active }: { sourcebookId: string | null; active: boolean }) {
  const [recovery, setRecovery] = useState<SourcebookRecovery | null>(null);
  const [loading, setLoading] = useState(false);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    if (!active || !sourcebookId) return;
    const controller = new AbortController();
    setLoading(true);
    setFailed(false);
    setRecovery(null);
    getSourcebookRecovery(sourcebookId, controller.signal)
      .then(r => setRecovery(r))
      .catch(() => { if (!controller.signal.aborted) setFailed(true); })
      .finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [sourcebookId, active]);

  if (!sourcebookId) return <EmptySlugPrompt />;
  if (loading) return <LoadingRow />;
  if (failed) return <ErrorBanner message="Could not load the recovery status." />;
  if (!recovery) return null;

  return (
    <table className="w-full max-w-xl text-xs">
      <tbody>
        {recoveryRows(recovery).map(row => (
          <tr key={row.label} className="border-b border-border/50">
            <td className="py-1.5 pr-4 text-text-muted">{row.label}</td>
            <td className="py-1.5 text-text tabular-nums">{row.value}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function ReExtractTab({ slug, sourcebookId }: ReExtractTabProps) {
  const [selected, setSelected] = useState<Set<string>>(new Set(ALL_EXTRACT_CATEGORIES));
  const [maxItems, setMaxItems] = useState('');
  const [status, setStatus] = useState<'idle' | 'running' | 'done' | 'error'>('idle');
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  useEffect(() => {
    setStatus('idle');
    setErrorMsg(null);
    setSelected(new Set(ALL_EXTRACT_CATEGORIES));
    setMaxItems('');
  }, [slug]);

  const toggle = (cat: string) =>
    setSelected(prev => {
      const next = new Set(prev);
      if (next.has(cat)) next.delete(cat); else next.add(cat);
      return next;
    });

  const handleRun = async () => {
    if (!sourcebookId || selected.size === 0) return;
    setStatus('running');
    setErrorMsg(null);
    try {
      const body: Record<string, unknown> = { categories: [...selected] };
      const parsed = Number(maxItems);
      if (maxItems.trim() && Number.isInteger(parsed) && parsed > 0) {
        body.max_items_per_category = parsed;
      }
      await apiClient.post(`/api/sourcebooks/${sourcebookId}/re-extract`, body);
      setStatus('done');
    } catch (err) {
      setStatus('error');
      setErrorMsg(err instanceof ApiError ? err.message : 'Re-extraction request failed');
    }
  };

  if (!slug || !sourcebookId) return <EmptySlugPrompt verb="re-extract" />;

  const catLabel = selected.size === ALL_EXTRACT_CATEGORIES.length
    ? 'all categories'
    : `${selected.size} ${selected.size === 1 ? 'category' : 'categories'}`;

  return (
    <div className="space-y-6 max-w-lg">
      <div>
        <h3 className="text-sm font-semibold text-text mb-1">Category Re-extract</h3>
        <p className="text-xs text-text-muted">
          Re-run LLM extraction for selected categories in{' '}
          <span className="text-neon-cyan font-mono">{slug}</span>.
          Existing data for these categories will be replaced. Other categories are untouched.
        </p>
      </div>

      {/* Category checkboxes */}
      <div className="space-y-2">
        <div className="flex items-center justify-between">
          <span className="text-xs font-medium text-text-muted uppercase tracking-wider">Categories</span>
          <div className="flex items-center gap-2">
            <button
              onClick={() => setSelected(new Set(ALL_EXTRACT_CATEGORIES))}
              className="text-[10px] text-neon-cyan hover:underline"
            >
              All
            </button>
            <span className="text-[10px] text-text-muted/40">/</span>
            <button
              onClick={() => setSelected(new Set())}
              className="text-[10px] text-neon-cyan hover:underline"
            >
              None
            </button>
          </div>
        </div>
        <div className="grid grid-cols-2 gap-1.5 rounded border border-border bg-surface p-3">
          {ALL_EXTRACT_CATEGORIES.map(cat => (
            <label key={cat} className="flex items-center gap-2 cursor-pointer select-none group">
              <input
                type="checkbox"
                checked={selected.has(cat)}
                onChange={() => toggle(cat)}
                className="accent-neon-cyan"
              />
              <span className={`text-xs capitalize transition-colors ${selected.has(cat) ? 'text-text' : 'text-text-muted/40'}`}>
                {cat}
              </span>
            </label>
          ))}
        </div>
      </div>

      {/* Max items override */}
      <div className="space-y-1.5">
        <span className="text-xs font-medium text-text-muted uppercase tracking-wider">
          Max items per category{' '}
          <span className="normal-case font-normal text-text-muted/50">(optional)</span>
        </span>
        <div className="flex items-center gap-2">
          <input
            type="number"
            min={1}
            max={10000}
            value={maxItems}
            onChange={e => setMaxItems(e.target.value)}
            placeholder="Server default"
            className="w-36 rounded border border-border bg-surface px-2 py-1 text-xs text-text focus:border-neon-cyan focus:outline-none"
          />
        </div>
        <p className="text-[10px] text-text-muted/50">Leave blank to use the server's default extraction limit.</p>
      </div>

      {/* Action */}
      <div className="flex items-center gap-3 flex-wrap">
        <Button
          size="sm"
          variant="outline"
          onClick={handleRun}
          disabled={selected.size === 0 || status === 'running'}
          className="flex items-center gap-1.5 border-neon-cyan/60 text-neon-cyan hover:bg-neon-cyan/10 hover:border-neon-cyan disabled:border-border disabled:text-text-muted"
        >
          {status === 'running' ? (
            <><RefreshCw className="h-3.5 w-3.5 animate-spin" /> Running…</>
          ) : (
            <><Zap className="h-3.5 w-3.5" /> Re-extract {catLabel}</>
          )}
        </Button>
        {status === 'done' && (
          <span className="flex items-center gap-1.5 text-xs text-green-400">
            <CheckCircle className="h-3.5 w-3.5" /> Queued — extraction running in background
          </span>
        )}
      </div>

      {status === 'error' && errorMsg && <ErrorBanner message={errorMsg} />}

      <div className="rounded border border-border/40 bg-surface-raised/30 p-3 text-[11px] text-text-muted/60 space-y-1">
        <p>Re-extraction is LLM-powered and may take several minutes per category.</p>
        <p>
          Check <span className="text-neon-cyan">Drop Log</span> and{' '}
          <span className="text-neon-cyan">Audit Flags</span> after completion to validate results.
        </p>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// CorrectionsTab
// ---------------------------------------------------------------------------

function CorrectionsTab({
  slug,
  onStatus,
}: {
  slug: string | null;
  onStatus: (count: number) => void;
}) {
  const onStatusRef = useRef(onStatus);
  onStatusRef.current = onStatus;

  const [corrections, setCorrections] = useState<GameDataCorrection[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Legacy scan state
  const [proposed, setProposed] = useState<ProposedLegacyCorrection[]>([]);
  const [scanning, setScanning] = useState(false);
  const [scanError, setScanError] = useState<string | null>(null);
  const [approving, setApproving] = useState(false);
  const [showLegacy, setShowLegacy] = useState(false);

  const load = useCallback(async (targetSlug: string) => {
    setLoading(true);
    setError(null);
    try {
      const data = await apiClient.get<{ corrections: GameDataCorrection[] }>(
        `/api/admin/corrections?sourcebook_slug=${encodeURIComponent(targetSlug)}`
      );
      const list = data.corrections ?? [];
      setCorrections(list);
      onStatusRef.current(list.filter(c => c.stale === 1).length);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to load corrections');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    setCorrections([]);
    setProposed([]);
    setScanError(null);
    setShowLegacy(false);
    if (slug) load(slug);
  }, [slug, load]);

  async function handleDelete(id: string) {
    try {
      await apiClient.delete(`/api/admin/corrections/${id}`);
      if (slug) load(slug);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Delete failed');
    }
  }

  async function scanLegacy() {
    if (!slug) return;
    setScanning(true);
    setScanError(null);
    setProposed([]);
    try {
      const data = await apiClient.post<{ proposed: ProposedLegacyCorrection[]; total: number }>(
        '/api/admin/corrections/scan-legacy',
        { slug }
      );
      setProposed(data.proposed ?? []);
    } catch (err) {
      setScanError(err instanceof ApiError ? err.message : 'Scan failed');
    } finally {
      setScanning(false);
    }
  }

  async function approveLegacy() {
    if (!slug || proposed.length === 0) return;
    setApproving(true);
    try {
      for (const p of proposed) {
        await apiClient.post('/api/admin/apply-gamedata-correction', {
          slug,
          category: p.category,
          item_name: p.item_name,
          field: p.field,
          value: p.expansion_value,
          source: 'migrated_from_option_a',
        });
      }
      setProposed([]);
      setShowLegacy(false);
      if (slug) load(slug);
    } catch (err) {
      setScanError(err instanceof ApiError ? err.message : 'Approval failed');
    } finally {
      setApproving(false);
      checkCatalogVersion();
    }
  }

  if (!slug) return <EmptySlugPrompt verb="inspect corrections for" />;
  if (loading) return <LoadingRow />;

  const active = corrections.filter(c => c.stale === 0);
  const stale = corrections.filter(c => c.stale === 1);

  return (
    <div className="flex flex-col gap-5">
      {error && <ErrorBanner message={error} />}

      {/* Active corrections */}
      <div>
        <h3 className="text-xs font-semibold text-text-muted uppercase tracking-wider mb-2">
          Active Corrections ({active.length})
        </h3>
        {active.length === 0 ? (
          <p className="text-xs text-green-400 flex items-center gap-1">
            <CheckCircle className="h-4 w-4" /> No active corrections for this sourcebook
          </p>
        ) : (
          <div className="flex flex-col gap-2">
            {active.map(c => {
              const typeLabel = c.correction_type === 'item_upsert' ? 'Upsert'
                : c.correction_type === 'item_remove' ? 'Remove'
                : 'Patch';
              const typeBadgeClass = c.correction_type === 'item_upsert' ? 'text-blue-400'
                : c.correction_type === 'item_remove' ? 'text-red-400'
                : 'text-amber-400';
              return (
                <div key={c.id} className="flex items-start gap-3 rounded border border-border bg-surface-raised px-3 py-2 text-xs">
                  <div className="flex-1 min-w-0">
                    <span className="font-medium text-text">{displayItemKey(c.category, c.item_name)}</span>
                    <span className="text-text-muted mx-1">·</span>
                    <span className="text-neon-cyan">{c.category}</span>
                    <span className="text-text-muted mx-1">·</span>
                    <span className={typeBadgeClass}>[{typeLabel}]</span>
                    {c.correction_type === 'field_patch' && c.field && (
                      <>
                        <span className="text-text-muted mx-1">·</span>
                        <span className="text-amber-400">{c.field}</span>
                        <div className="mt-1 text-text-muted">
                          <span className="line-through">{c.old_value || '(empty)'}</span>
                          <span className="mx-1">→</span>
                          <span className="text-green-400">{c.new_value}</span>
                        </div>
                      </>
                    )}
                    {c.source !== 'manual' && (
                      <span className="mt-1 inline-block text-[10px] text-text-muted/60">{c.source}</span>
                    )}
                  </div>
                  <button
                    onClick={() => handleDelete(c.id)}
                    className="shrink-0 p-1 rounded text-text-muted hover:text-red-400 hover:bg-red-950/30 transition-colors"
                    title="Remove correction"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* Stale corrections */}
      {stale.length > 0 && (
        <div>
          <h3 className="text-xs font-semibold text-text-muted uppercase tracking-wider mb-2">
            Stale Corrections ({stale.length})
          </h3>
          <div className="flex flex-col gap-2">
            {stale.map(c => {
              const typeLabel = c.correction_type === 'item_upsert' ? 'Upsert'
                : c.correction_type === 'item_remove' ? 'Remove'
                : 'Patch';
              return (
                <div key={c.id} className="flex items-start gap-3 rounded border border-border/50 bg-surface-raised/50 px-3 py-2 text-xs opacity-60">
                  <div className="flex-1 min-w-0">
                    <span className="font-medium text-text">{displayItemKey(c.category, c.item_name)}</span>
                    <span className="text-text-muted mx-1">·</span>
                    <span className="text-text-muted">{c.category}</span>
                    <span className="text-text-muted mx-1">·</span>
                    <span className="text-text-muted">[{typeLabel}]</span>
                    {c.correction_type === 'field_patch' && c.field && (
                      <>
                        <span className="text-text-muted mx-1">·</span>
                        <span className="text-text-muted">{c.field}</span>
                      </>
                    )}
                    {c.stale_reason && (
                      <span className="ml-2 text-[10px] text-amber-400/70">({c.stale_reason})</span>
                    )}
                  </div>
                  <button
                    onClick={() => handleDelete(c.id)}
                    className="shrink-0 p-1 rounded text-text-muted hover:text-red-400 hover:bg-red-950/30 transition-colors"
                    title="Remove correction"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* Legacy migration panel (cyberpunk-red only) */}
      {slug && LEGACY_SCAN_SLUGS.has(slug) && (
        <div className="rounded border border-border/50 bg-surface-raised/30">
          <button
            onClick={() => setShowLegacy(v => !v)}
            className="w-full flex items-center gap-2 px-3 py-2 text-xs text-text-muted hover:text-text transition-colors"
          >
            <ChevronRight className={`h-3.5 w-3.5 shrink-0 transition-transform ${showLegacy ? 'rotate-90' : ''}`} />
            <span className="font-medium">Import Legacy Corrections (Option A)</span>
          </button>
          {showLegacy && (
            <div className="px-3 pb-3 flex flex-col gap-3">
              <p className="text-xs text-text-muted">
                Scan the expansion JSON for fields that differ from the base catalog.
                Proposed corrections will be imported as overlay records.
              </p>
              {scanError && <ErrorBanner message={scanError} />}
              <div className="flex gap-2">
                <Button size="sm" variant="outline" onClick={scanLegacy} disabled={scanning}>
                  {scanning ? <RefreshCw className="h-3 w-3 animate-spin mr-1" /> : <Zap className="h-3 w-3 mr-1" />}
                  Scan
                </Button>
                {proposed.length > 0 && (
                  <Button size="sm" onClick={approveLegacy} disabled={approving}>
                    {approving ? <RefreshCw className="h-3 w-3 animate-spin mr-1" /> : <CheckCircle className="h-3 w-3 mr-1" />}
                    Approve {proposed.length} correction{proposed.length !== 1 ? 's' : ''}
                  </Button>
                )}
              </div>
              {proposed.length > 0 && (
                <div className="flex flex-col gap-1.5">
                  {proposed.map((p, i) => (
                    <div key={i} className="flex items-center gap-2 text-xs rounded border border-border/40 bg-surface px-2 py-1.5">
                      <span className="text-neon-cyan">{p.category}</span>
                      <span className="text-text-muted">·</span>
                      <span className="font-medium text-text">{displayItemKey(p.category, p.item_name)}</span>
                      <span className="text-text-muted">·</span>
                      <span className="text-amber-400">{p.field}</span>
                      <span className="text-text-muted mx-1 flex-1 truncate">
                        <span className="line-through">{p.base_value || '(empty)'}</span>
                        <span className="mx-1">→</span>
                        <span className="text-green-400">{p.expansion_value}</span>
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Main page
// ---------------------------------------------------------------------------

export function SourcebookAuditPage() {
  const [sourcebooks, setSourcebooks] = useState<Sourcebook[]>([]);
  const [activeTab, setActiveTab] = useState<TabId>('merged-rows');
  const [selectedSlug, setSelectedSlug] = useState<string | null>(null);
  // statusCache[slug][tabId] = issue count (undefined = not yet loaded)
  const [statusCache, setStatusCache] = useState<Record<string, Partial<Record<TabId, number>>>>({});

  useEffect(() => {
    apiClient
      .get<{ sourcebooks: Sourcebook[] }>('/api/sourcebooks')
      .then(data => {
        const books = (data.sourcebooks ?? []).filter(s => s.source_name);
        setSourcebooks(books);
        if (books.length > 0) setSelectedSlug(books[0].source_name);
      })
      .catch(() => {});
  }, []);

  const handleStatus = useCallback((slug: string, tab: TabId, count: number) => {
    setStatusCache(prev => ({
      ...prev,
      [slug]: { ...(prev[slug] ?? {}), [tab]: count },
    }));
  }, []);

  // Prefetch correction counts for all sourcebooks when on the corrections tab.
  useEffect(() => {
    if (activeTab !== 'corrections' || sourcebooks.length === 0) return;
    sourcebooks.forEach(async s => {
      if (!s.source_name) return;
      const slug = s.source_name;
      try {
        const data = await apiClient.get<{ corrections: Array<{ stale: number }> }>(
          `/api/admin/corrections?sourcebook_slug=${encodeURIComponent(slug)}`
        );
        const staleCount = (data.corrections ?? []).filter(c => c.stale === 1).length;
        setStatusCache(prev => ({
          ...prev,
          [slug]: { ...(prev[slug] ?? {}), corrections: staleCount },
        }));
      } catch { /* non-fatal */ }
    });
  }, [activeTab, sourcebooks]);

  // Prefetch dedup counts for all sourcebooks when on the dedup tab.
  useEffect(() => {
    if (activeTab !== 'dedup' || sourcebooks.length === 0) return;
    sourcebooks.forEach(async s => {
      if (!s.source_name) return;
      const slug = s.source_name;
      try {
        const data = await apiClient.get<FindDuplicatesResponse>(
          `/api/admin/find-duplicates/${encodeURIComponent(slug)}`
        );
        setStatusCache(prev => ({
          ...prev,
          [slug]: { ...(prev[slug] ?? {}), dedup: data.total },
        }));
      } catch { /* non-fatal */ }
    });
  }, [activeTab, sourcebooks]);

  // Prefetch status counts for all sourcebooks when switching to a metadata-backed tab.
  // Audit flags and dedup are excluded — they use different/heavier endpoints and
  // handle their own per-selection loading rather than prefetching all sourcebooks.
  useEffect(() => {
    if (activeTab === 'audit-flags' || activeTab === 'dedup' || activeTab === 're-extract' || activeTab === 'corrections' || activeTab === 'recovery' || sourcebooks.length === 0) return;
    sourcebooks.forEach(async s => {
      if (!s.source_name) return;
      const slug = s.source_name;
      try {
        const data = await apiClient.get<ExpansionMetadataResponse>(
          `/api/admin/expansion-metadata/${encodeURIComponent(slug)}`
        );
        let count = 0;
        if (activeTab === 'merged-rows') {
          count = data.normalization_warnings?.length ?? 0;
        } else {
          const ext = data.extraction_metadata;
          if (ext) {
            for (const cat of CATEGORIES) count += dropLogCount(ext[cat]);
          }
        }
        setStatusCache(prev => ({
          ...prev,
          [slug]: { ...(prev[slug] ?? {}), [activeTab]: count },
        }));
      } catch { /* non-fatal — sidebar icon stays unloaded */ }
    });
  }, [activeTab, sourcebooks]);

  const selectedBook = sourcebooks.find(s => s.source_name === selectedSlug);

  return (
    <div className="flex h-full overflow-hidden">
      {/* Sidebar */}
      <div className="w-52 shrink-0 border-r border-border bg-surface flex flex-col overflow-hidden">
        <div className="flex items-center gap-2 px-3 py-2.5 border-b border-border shrink-0">
          <BookOpen className="h-3.5 w-3.5 text-neon-cyan shrink-0" />
          <span className="text-xs font-semibold text-text uppercase tracking-wider">Sourcebooks</span>
        </div>
        <div className="flex-1 overflow-y-auto py-1">
          {sourcebooks.map(s => {
            const slug = s.source_name!;
            const count = statusCache[slug]?.[activeTab];
            const isSelected = slug === selectedSlug;
            return (
              <button
                key={s.id}
                onClick={() => setSelectedSlug(slug)}
                className={`w-full flex items-center gap-2 px-3 py-2 text-left transition-colors border-l-2 ${
                  isSelected
                    ? 'bg-neon-cyan/10 text-text border-neon-cyan'
                    : 'text-text-muted hover:bg-surface-raised hover:text-text border-transparent'
                }`}
              >
                <span className="flex-1 min-w-0 truncate text-xs">{slug}</span>
                <StatusIcon count={count} />
              </button>
            );
          })}
          {sourcebooks.length === 0 && (
            <p className="px-3 py-3 text-[11px] text-text-muted/50 italic">No sourcebooks indexed</p>
          )}
        </div>
      </div>

      {/* Content area */}
      <div className="flex-1 flex flex-col overflow-hidden min-w-0">
        {/* Tab button bar */}
        <div className="flex items-center gap-2 px-4 py-3 border-b border-border bg-surface shrink-0">
          {TABS.map(tab => {
            const allCounts = Object.values(statusCache).map(bc => bc?.[tab.id]);
            const anyLoaded = allCounts.some(c => c !== undefined);
            const total = anyLoaded ? allCounts.reduce<number>((sum, c) => sum + (c ?? 0), 0) : undefined;
            const isActive = activeTab === tab.id;
            return (
              <button
                key={tab.id}
                onClick={() => setActiveTab(tab.id)}
                className={`flex items-center gap-1.5 px-3.5 py-1.5 rounded text-xs font-medium transition-all select-none ${
                  isActive
                    ? 'bg-neon-cyan text-black shadow-sm shadow-neon-cyan/30'
                    : 'bg-surface-raised text-text-muted border border-border hover:border-neon-cyan/50 hover:text-text cursor-pointer'
                }`}
              >
                {tab.label}
                {total !== undefined && total > 0 && (
                  <span
                    className={`flex h-4 min-w-4 items-center justify-center rounded-full px-1 text-[10px] font-bold tabular-nums ${
                      isActive ? 'bg-black/20 text-black' : 'bg-amber-400/20 text-amber-400'
                    }`}
                  >
                    {total > 99 ? '99+' : total}
                  </span>
                )}
                {total === 0 && (
                  <CheckCircle className={`h-3 w-3 ${isActive ? 'text-black/50' : 'text-green-400'}`} />
                )}
              </button>
            );
          })}
        </div>

        {/* Tab content — all tabs stay mounted to preserve in-progress state (audit results,
            proposed fixes, etc.) across tab switches. Only the active tab is visible. */}
        <div className="flex-1 overflow-y-auto p-5">
          <div className={activeTab !== 'audit-flags' ? 'hidden' : ''}>
            <AuditFlagsTab
              slug={selectedSlug}
              onStatus={count => { if (selectedSlug) handleStatus(selectedSlug, 'audit-flags', count); }}
              sourceSlugs={sourcebooks.map(s => s.source_name).filter((s): s is string => s !== null)}
            />
          </div>
          <div className={activeTab !== 'merged-rows' ? 'hidden' : ''}>
            <MergedRowsTab
              slug={selectedSlug}
              onStatus={count => { if (selectedSlug) handleStatus(selectedSlug, 'merged-rows', count); }}
              sourceSlugs={sourcebooks.map(s => s.source_name).filter((s): s is string => s !== null)}
            />
          </div>
          <div className={activeTab !== 'drop-log' ? 'hidden' : ''}>
            <DropLogTab
              slug={selectedSlug}
              sourcebookId={selectedBook?.id ?? null}
              onStatus={count => { if (selectedSlug) handleStatus(selectedSlug, 'drop-log', count); }}
              sourceSlugs={sourcebooks.map(s => s.source_name).filter((s): s is string => s !== null)}
            />
          </div>
          <div className={activeTab !== 'dedup' ? 'hidden' : ''}>
            <DedupTab
              slug={selectedSlug}
              onStatus={count => { if (selectedSlug) handleStatus(selectedSlug, 'dedup', count); }}
            />
          </div>
          <div className={activeTab !== 're-extract' ? 'hidden' : ''}>
            <ReExtractTab
              slug={selectedSlug}
              sourcebookId={selectedBook?.id ?? null}
            />
          </div>
          <div className={activeTab !== 'corrections' ? 'hidden' : ''}>
            <CorrectionsTab
              slug={selectedSlug}
              onStatus={count => { if (selectedSlug) handleStatus(selectedSlug, 'corrections', count); }}
            />
          </div>
          <div className={activeTab !== 'recovery' ? 'hidden' : ''}>
            <RecoveryTab sourcebookId={selectedBook?.id ?? null} active={activeTab === 'recovery'} />
          </div>
        </div>
      </div>
    </div>
  );
}
