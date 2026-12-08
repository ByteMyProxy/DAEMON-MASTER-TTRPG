// #50 Phase 5: expected values from .omc/02_plans/resolved/issue-50.md (books sorted by name, maps by page;
// caption "<title> · PDF p.<page>").
import type { MapSummary } from '@shared/types/maps';
import { groupByBook, imageStatusText, mapCaption } from './mapsHelpers';

function map(book: string, page: number, title: string): MapSummary {
  return {
    document_id: `doc-${book}`,
    region_id: `${book}-${page}-${title}`,
    title,
    page,
    book,
    image_status: 'ready',
    width: 100,
    height: 100,
  };
}

describe('mapsHelpers (#50)', () => {
  it('groups maps by book, books sorted by name, maps by page', () => {
    const input = [
      map('Night City 2045', 120, 'Watson'),
      map('Black Chrome', 40, 'Arasaka Tower'),
      map('Night City 2045', 12, 'Heywood'),
      map('Black Chrome', 7, 'Lobby'),
      map('Night City 2045', 55, 'Pacifica'),
    ];
    const groups = groupByBook(input);
    expect(groups.map((g) => g.book)).toEqual(['Black Chrome', 'Night City 2045']);
    expect(groups[0].maps.map((m) => m.page)).toEqual([7, 40]);
    expect(groups[1].maps.map((m) => m.page)).toEqual([12, 55, 120]);
    expect(groups[1].maps.map((m) => m.title)).toEqual(['Heywood', 'Pacifica', 'Watson']);
    // Input is not mutated.
    expect(input[0].title).toBe('Watson');
  });

  it('returns no groups for no maps', () => {
    expect(groupByBook([])).toEqual([]);
  });

  it('captions a map as "<title> · PDF p.<page>"', () => {
    expect(mapCaption(map('Night City 2045', 12, 'Heywood'))).toBe('Heywood · PDF p.12');
  });
});

// #438 item 3 (plan .omc/02_plans/resolved/issue-438.md Phase 3): a Map lookup with a fixed fallback, so a
// prototype-named status never reaches the window.
describe('imageStatusText (#438 item 3)', () => {
  it('maps the three non-ready statuses to their text', () => {
    expect(imageStatusText('pending')).toBe('Image not rendered yet.');
    expect(imageStatusText('failed')).toBe('Image could not be rendered.');
    expect(imageStatusText('too_large')).toBe('Image is too large to render.');
  });

  it('falls back to the fixed text for prototype names, ready and non-strings', () => {
    for (const s of ['constructor', '__proto__', 'toString', 'hasOwnProperty', 'ready', 42, undefined]) {
      expect(imageStatusText(s)).toBe('Image unavailable.');
    }
  });
});
