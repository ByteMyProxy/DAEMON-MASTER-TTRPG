// #50 Phase 5: pure helpers for the Maps window.
import type { MapSummary } from '@shared/types/maps';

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

/** "<title> · PDF p.<page>" */
export function mapCaption(map: Pick<MapSummary, 'title' | 'page'>): string {
  return `${map.title} · PDF p.${map.page}`;
}
