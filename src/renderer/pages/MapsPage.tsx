// #50 Phase 5: Maps window. Lists map regions recovered from the player's sourcebooks, grouped by book, with a
// detail pane (image when rendered, derived labels). All book-derived strings are rendered as React text nodes.
import { useEffect, useState } from 'react';
import { Map as MapIcon, RefreshCw } from 'lucide-react';
import { Input } from '@/components/ui/input';
import { ApiError, getMap, listMaps, mapImageUrl } from '@/lib/api';
import type { MapDetail, MapImageStatus, MapSummary } from '@shared/types/maps';
import { groupByBook, legendRows, mapCaption, markerStyle } from './mapsHelpers';

/** Search is debounced so typing never approaches the server's 60/min map search limiter. */
const SEARCH_DEBOUNCE_MS = 400;

const IMAGE_STATUS_TEXT: Record<Exclude<MapImageStatus, 'ready'>, string> = {
  pending: 'Image not rendered yet.',
  failed: 'Image could not be rendered.',
  too_large: 'Image is too large to render.',
};

function errorText(err: unknown): string {
  if (err instanceof ApiError && err.status === 429) return 'Too many searches. Wait a moment and try again.';
  return 'Could not load maps.';
}

export function MapsPage() {
  const [query, setQuery] = useState('');
  const [debouncedQuery, setDebouncedQuery] = useState('');
  const [maps, setMaps] = useState<MapSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [reloadKey, setReloadKey] = useState(0);
  const [selected, setSelected] = useState<{ documentId: string; regionId: string } | null>(null);
  const [detail, setDetail] = useState<MapDetail | null>(null);
  const [detailError, setDetailError] = useState<string | null>(null);
  // #339: the marker index highlighted by hovering or focusing its ring or its Locations row.
  const [hoveredIndex, setHoveredIndex] = useState<number | null>(null);

  useEffect(() => {
    const t = setTimeout(() => setDebouncedQuery(query.trim()), SEARCH_DEBOUNCE_MS);
    return () => clearTimeout(t);
  }, [query]);

  useEffect(() => {
    const ac = new AbortController();
    setLoading(true);
    setError(null);
    listMaps(debouncedQuery ? { q: debouncedQuery } : undefined, ac.signal)
      .then((res) => { setMaps(res.maps); })
      .catch((err: unknown) => {
        if (ac.signal.aborted) return;
        setMaps([]);
        setError(errorText(err));
      })
      .finally(() => { if (!ac.signal.aborted) setLoading(false); });
    return () => ac.abort();
  }, [debouncedQuery, reloadKey]);

  useEffect(() => {
    setDetail(null);
    setDetailError(null);
    setHoveredIndex(null);
    if (!selected) return;
    const ac = new AbortController();
    getMap(selected.documentId, selected.regionId, ac.signal)
      .then((d) => { setDetail(d); })
      .catch(() => { if (!ac.signal.aborted) setDetailError('Could not load this map.'); });
    return () => ac.abort();
  }, [selected]);

  const groups = groupByBook(maps);
  const rows = detail ? legendRows(detail.markers) : [];
  const rowByIndex = new Map(rows.map((r) => [r.index, r]));

  return (
    <div className="p-6 h-full flex flex-col gap-4 overflow-hidden">
      <div className="flex items-center gap-3">
        <h2 className="text-2xl font-bold text-text flex items-center gap-2">
          <MapIcon className="h-5 w-5 text-neon-cyan" />
          Location Maps
        </h2>
        <button
          type="button"
          onClick={() => setReloadKey((k) => k + 1)}
          className="ml-auto text-text-muted hover:text-neon-cyan transition-colors"
          aria-label="Reload maps"
          title="Reload maps"
        >
          <RefreshCw className={`h-4 w-4 ${loading ? 'animate-spin' : ''}`} />
        </button>
      </div>

      <Input
        type="search"
        value={query}
        onChange={(e) => setQuery(e.target.value)}
        placeholder="Search maps by name or label"
        aria-label="Search maps"
        maxLength={200}
      />

      <div className="flex-1 min-h-0 flex gap-4">
        <div className="w-72 shrink-0 overflow-y-auto border border-border bg-surface-raised">
          {error ? (
            <p className="p-3 text-xs text-red-400">{error}</p>
          ) : loading && maps.length === 0 ? (
            <p className="p-3 text-xs text-text-muted">Loading maps...</p>
          ) : groups.length === 0 ? (
            <p className="p-3 text-sm text-text-muted italic">
              {debouncedQuery ? 'No maps match this search.' : 'No maps found in your sourcebooks yet'}
            </p>
          ) : (
            groups.map((g) => (
              <section key={g.book} className="py-2">
                <h3 className="px-3 pb-1 text-xs font-semibold text-neon-cyan/80 uppercase tracking-wider border-b border-border">
                  {g.book}
                </h3>
                <ul>
                  {g.maps.map((m) => {
                    const isSelected = selected?.documentId === m.document_id && selected.regionId === m.region_id;
                    return (
                      <li key={`${m.document_id}:${m.region_id}`}>
                        <button
                          type="button"
                          onClick={() => setSelected({ documentId: m.document_id, regionId: m.region_id })}
                          className={`w-full text-left px-3 py-1.5 text-xs transition-colors ${
                            isSelected ? 'bg-neon-cyan/15 text-neon-cyan' : 'text-text hover:bg-neon-cyan/5'
                          }`}
                        >
                          {mapCaption(m)}
                        </button>
                      </li>
                    );
                  })}
                </ul>
              </section>
            ))
          )}
        </div>

        <div className="flex-1 min-w-0 overflow-y-auto border border-border bg-surface-raised p-4">
          {!selected ? (
            <p className="text-sm text-text-muted italic">Select a map to view it.</p>
          ) : detailError ? (
            <p className="text-xs text-red-400">{detailError}</p>
          ) : !detail ? (
            <p className="text-xs text-text-muted">Loading map...</p>
          ) : (
            <div className="space-y-4">
              <div>
                <h3 className="text-lg font-semibold text-text">{detail.title}</h3>
                <p className="text-xs text-text-muted">{detail.book} · PDF p.{detail.page}</p>
              </div>
              {detail.image_status === 'ready' ? (
                // #339 (A13): the wrapper carries the border, so its content box equals the image and the rings
                // (x/y fractions of the crop) sit on the printed numbers.
                <div className="relative block w-fit max-w-full border border-border bg-void">
                  <img
                    src={mapImageUrl(detail.document_id, detail.region_id)}
                    alt={detail.title}
                    className="block max-w-full h-auto"
                    {...(detail.width && detail.height ? { width: detail.width, height: detail.height } : {})}
                  />
                  {detail.markers.map((m, i) => {
                    const row = rowByIndex.get(i);
                    const active = hoveredIndex === i;
                    const ringClass = `absolute h-4 w-4 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 ${
                      active ? 'border-neon-cyan bg-neon-cyan/30' : 'border-neon-cyan/60'
                    }`;
                    return row ? (
                      <span
                        key={`${i}:${m.label}`}
                        role="img"
                        tabIndex={0}
                        aria-label={`#${row.number} ${row.name}`}
                        title={`#${row.number} ${row.name}`}
                        className={ringClass}
                        style={markerStyle(m)}
                        onMouseEnter={() => setHoveredIndex(i)}
                        onMouseLeave={() => setHoveredIndex(null)}
                        onFocus={() => setHoveredIndex(i)}
                        onBlur={() => setHoveredIndex(null)}
                      />
                    ) : (
                      <span key={`${i}:${m.label}`} aria-hidden="true" className={ringClass} style={markerStyle(m)} />
                    );
                  })}
                </div>
              ) : (
                <p className="text-xs text-text-muted italic">{IMAGE_STATUS_TEXT[detail.image_status] ?? 'Image unavailable.'}</p>
              )}
              {rows.length > 0 && (
                <div>
                  <h4 className="text-xs font-semibold text-neon-cyan/80 uppercase tracking-wider border-b border-border pb-1.5 mb-2">
                    Locations
                  </h4>
                  <ul className="space-y-0.5">
                    {rows.map((r) => (
                      <li
                        key={`${r.index}:${r.number}`}
                        tabIndex={0}
                        className={`rounded px-2 py-0.5 text-xs ${hoveredIndex === r.index ? 'bg-neon-cyan/15 text-neon-cyan' : 'text-text'}`}
                        onMouseEnter={() => setHoveredIndex(r.index)}
                        onMouseLeave={() => setHoveredIndex(null)}
                        onFocus={() => setHoveredIndex(r.index)}
                        onBlur={() => setHoveredIndex(null)}
                      >
                        #{r.number} {r.name}
                        {r.page !== undefined && <span className="text-text-muted"> · p.{r.page}</span>}
                        {r.area !== undefined && <span className="text-text-muted"> · {r.area}</span>}
                        {r.near !== undefined && <span className="text-text-muted"> · near {r.near}</span>}
                      </li>
                    ))}
                  </ul>
                </div>
              )}
              <div>
                <h4 className="text-xs font-semibold text-neon-cyan/80 uppercase tracking-wider border-b border-border pb-1.5 mb-2">
                  Labels
                </h4>
                {detail.labels.length === 0 ? (
                  <p className="text-xs text-text-muted italic">No labels found on this map.</p>
                ) : (
                  <ul className="flex flex-wrap gap-1.5">
                    {detail.labels.map((label, i) => (
                      <li key={`${i}:${label}`} className="rounded border border-border px-2 py-0.5 text-xs text-text">
                        {label}
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
