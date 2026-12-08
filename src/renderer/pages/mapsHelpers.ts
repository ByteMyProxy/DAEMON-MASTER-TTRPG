// #50 Phase 5: pure helpers for the Maps window.
import type { MapMarker, MapSummary } from '@shared/types/maps';

export interface MapBookGroup {
  book: string;
  maps: MapSummary[];
}

/** Groups maps by `book`: books sorted by name, maps within a book by PDF page. Does not mutate the input. */
export function groupByBook(maps: readonly MapSummary[]): MapBookGroup[] {
  const byBook = new Map<string, MapSummary[]>();
  for (const m of maps) {
    const list = byBook.get(m.book);
    if (list) list.push(m);
    else byBook.set(m.book, [m]);
  }
  return [...byBook.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([book, list]) => ({ book, maps: [...list].sort((a, b) => a.page - b.page) }));
}

const IMAGE_STATUS_TEXT: ReadonlyMap<string, string> = new Map([
  ['pending', 'Image not rendered yet.'],
  ['failed', 'Image could not be rendered.'],
  ['too_large', 'Image is too large to render.'],
]);

/** #438 item 3: fixed text for a non-ready image status; any other value (prototype names too) gets the fallback. */
export function imageStatusText(status: unknown): string {
  return (typeof status === 'string' && IMAGE_STATUS_TEXT.get(status)) || 'Image unavailable.';
}

/** "<title> · PDF p.<page>" */
export function mapCaption(map: Pick<MapSummary, 'title' | 'page'>): string {
  return `${map.title} · PDF p.${map.page}`;
}

function clamp01(v: number): number {
  return Number.isFinite(v) ? Math.min(1, Math.max(0, v)) : 0;
}

/** #339 (A13): ring position on the crop (the crop is the region, so x/y map 1:1), as clamped percentages. */
export function markerStyle(m: Pick<MapMarker, 'x' | 'y'>): { left: string; top: string } {
  const pct = (v: number): string => `${Math.round(clamp01(v) * 10000) / 100}%`;
  return { left: pct(m.x), top: pct(m.y) };
}

export interface LegendRow {
  /** Index of the marker in `markers` (links a row to its ring). */
  index: number;
  number: string;
  name: string;
  page?: number;
  area?: string;
  near?: string;
}

/** #339 (A13): one Locations row per marker with a legend name, in marker order. */
export function legendRows(markers: readonly MapMarker[]): LegendRow[] {
  const rows: LegendRow[] = [];
  markers.forEach((m, index) => {
    if (typeof m.name !== 'string' || m.name === '') return;
    rows.push({ index, number: m.label, name: m.name, page: m.ref_page, area: m.area, near: m.near });
  });
  return rows;
}
