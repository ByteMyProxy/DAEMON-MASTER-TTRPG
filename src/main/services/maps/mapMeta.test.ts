// #50 Phase 1: expected values come from .omc/02_plans/resolved/issue-50.md (Phase 1 Success Criteria, A5).
import fs from 'fs';
import os from 'os';
import path from 'path';
import { deriveMapMeta } from './mapMeta.js';
import { DatabaseService } from '../database/sqlite.js';
import type { EncodedLine } from '../recovery/types.js';

/** Region bbox in tenths of a point, top-left origin: 200 x 200 pt at (100, 200) pt. */
const BBOX: [number, number, number, number] = [1000, 2000, 3000, 4000];

function line(text: string, bbox: [number, number, number, number], hidden = 0, seq = 0): EncodedLine {
  return [seq, 0, hidden, bbox[0], bbox[1], bbox[2], bbox[3], text, null];
}

// "12" centred on the region centre (2000, 3000) -> x = 0.5, y = 0.5; labels are 10 pt and 12 pt tall, the title 30 pt.
const BASE: EncodedLine[] = [
  line('12', [1900, 2900, 2100, 3100]),
  line('[EXAMPLE] Harbor Ward', [1100, 2100, 2500, 2220]),
  line('NIGHT CITY', [1100, 3500, 2900, 3800]),
];

describe('deriveMapMeta (#50)', () => {
  it('picks the tallest non-marker line with >=3 letters as the title', () => {
    // lines "12", "[EXAMPLE] Harbor Ward", "NIGHT CITY" (tallest) -> title "NIGHT CITY"
    expect(deriveMapMeta(JSON.stringify(BASE), 29, BBOX).title).toBe('NIGHT CITY');
    // A taller marker ("12" at 50 pt) and a taller line with < 3 letters ("A-1" at 40 pt) are never the title.
    const tallMarker = [line('12', [1900, 2000, 2100, 2500]), line('A-1', [1000, 2000, 1500, 2400]), ...BASE.slice(1)];
    expect(deriveMapMeta(JSON.stringify(tallMarker), 29, BBOX).title).toBe('NIGHT CITY');
    // Surrounding whitespace is trimmed.
    const padded = [line('  NIGHT CITY  ', [1100, 3500, 2900, 3800])];
    expect(deriveMapMeta(JSON.stringify(padded), 29, BBOX).title).toBe('NIGHT CITY');
  });

  it('splits marker lines from labels, deduped, with marker centres as 0..1 fractions of the region bbox', () => {
    // labels ["[EXAMPLE] Harbor Ward","NIGHT CITY"], markers [{label:"12", x, y}] with 0<=x,y<=1
    const meta = deriveMapMeta(JSON.stringify([...BASE, line('NIGHT CITY', [1000, 2000, 1500, 2100])]), 29, BBOX);
    expect(meta.labels).toEqual(['[EXAMPLE] Harbor Ward', 'NIGHT CITY']);
    expect(meta.markers).toEqual([{ label: '12', x: 0.5, y: 0.5 }]);
    // A letter marker in the top-left corner -> (0, 0); one outside the bbox is clamped to 1.
    const corner = deriveMapMeta(JSON.stringify([line('B', [1000, 2000, 1000, 2000]), line('7a', [4000, 5000, 4200, 5200])]), 29, BBOX);
    expect(corner.markers).toEqual([{ label: 'B', x: 0, y: 0 }, { label: '7a', x: 1, y: 1 }]);
  });

  it('excludes hidden lines (hiddenCode !== 0) from title, labels and markers', () => {
    const base = deriveMapMeta(JSON.stringify(BASE), 29, BBOX);
    const withHidden = [...BASE, line('HIDDEN TALLER TITLE', [1000, 2000, 3000, 3900], 1), line('7', [1500, 2500, 1600, 2600], 1)];
    expect(deriveMapMeta(JSON.stringify(withHidden), 29, BBOX)).toEqual(base);
    expect(base).toEqual({
      title: 'NIGHT CITY',
      labels: ['[EXAMPLE] Harbor Ward', 'NIGHT CITY'],
      markers: [{ label: '12', x: 0.5, y: 0.5 }],
    });
  });

  it('strips Private Use Area icon glyphs (icon fonts) from titles, labels and markers', () => {
    // NC2045 station labels start with U+F075 (an icon-font glyph) + U+2006; the title must read "NCART Red Line Station".
    const lines = [
      line('\uF075\u2006NCART Red Line Station', [1100, 3500, 2900, 3800]),
      line('[EXAMPLE] Dock \u{F0000}Gate', [1100, 2100, 2500, 2220]),
      line('\uE000', [1000, 2000, 1500, 2600]),
      line('\uF8FF 12', [1900, 2900, 2100, 3100]),
    ];
    expect(deriveMapMeta(JSON.stringify(lines), 56, BBOX)).toEqual({
      title: 'NCART Red Line Station',
      labels: ['NCART Red Line Station', '[EXAMPLE] Dock Gate'],
      markers: [{ label: '12', x: 0.5, y: 0.5 }],
    });
  });

  it('falls back to "Map, PDF p.N" with empty lists on null or malformed lines_json', () => {
    // deriveMapMeta(null, 29) -> {title:'Map, PDF p.29', labels:[], markers:[]}; never throws
    const empty = { title: 'Map, PDF p.29', labels: [], markers: [] };
    expect(deriveMapMeta(null, 29, BBOX)).toEqual(empty);
    expect(deriveMapMeta('{not json', 29, BBOX)).toEqual(empty);
    expect(deriveMapMeta('{"a":1}', 29, BBOX)).toEqual(empty);
    expect(deriveMapMeta('null', 29, BBOX)).toEqual(empty);
    expect(deriveMapMeta('[1, "x", null, [0, 0], {"t": 1}]', 29, BBOX)).toEqual(empty);
    // Only hidden lines, or no line with >= 3 letters: fallback title, the markers stay.
    expect(deriveMapMeta(JSON.stringify([line('NIGHT CITY', [1000, 2000, 3000, 3000], 2)]), 7, BBOX)).toEqual({
      title: 'Map, PDF p.7', labels: [], markers: [],
    });
    expect(deriveMapMeta(JSON.stringify([line('12', [1900, 2900, 2100, 3100]), line('   ', [1000, 2000, 3000, 3000])]), 7, BBOX)).toEqual({
      title: 'Map, PDF p.7', labels: [], markers: [{ label: '12', x: 0.5, y: 0.5 }],
    });
  });

  it('caps: 2000-char tallest line + 1000 marker lines -> title 200, 500 markers, labels <= 200 x 120, JSON < 65536, insert OK', () => {
    const lines: EncodedLine[] = [line('N'.repeat(2000), [1000, 2000, 3000, 3000])];
    for (let i = 0; i < 1000; i++) lines.push(line(String(i % 1000), [1000, 2000, 1010, 2010], 0, i + 1));
    for (let i = 0; i < 300; i++) lines.push(line(`District ${i} `.padEnd(400, 'x'), [1000, 2000, 1100, 2050], 0, 2000 + i));
    const meta = deriveMapMeta(JSON.stringify(lines), 29, BBOX);
    expect(meta.title).toBe('N'.repeat(200));
    expect(meta.markers).toHaveLength(500);
    expect(meta.markers[499].label).toBe('499');
    expect(meta.labels).toHaveLength(200);
    expect(meta.labels[0]).toBe('N'.repeat(120));
    for (const l of meta.labels) expect(l.length).toBeLessThanOrEqual(120);
    for (const m of meta.markers) expect(m.label.length).toBeLessThanOrEqual(16);
    const labelsJson = JSON.stringify(meta.labels);
    const markersJson = JSON.stringify(meta.markers);
    expect(labelsJson.length).toBeLessThan(65536);
    expect(markersJson.length).toBeLessThan(65536);

    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mapmeta-'));
    const db = new DatabaseService(path.join(dir, 'test.sqlite'));
    try {
      const raw = db.getDatabase();
      raw.prepare(`INSERT INTO documents (id, scope, campaign_id, source_name, filename, file_hash, uploaded_at, status)
        VALUES ('d1', 'global', NULL, 'src', 'book.md', 'h', '2026-01-01T00:00:00.000Z', 'ready')`).run();
      expect(() => raw.prepare(`INSERT INTO document_maps (document_id, region_id, page, title, labels_json, markers_json,
        image_status, attempts, render_version) VALUES ('d1', ?, 29, ?, ?, ?, 'pending', 0, 1)`)
        .run('a'.repeat(64), meta.title, labelsJson, markersJson)).not.toThrow();
    } finally {
      db.close();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('drops trailing labels while JSON.stringify(labels).length >= 65536 (escape-heavy text)', () => {
    // Each label: 119 x U+0001 (6 chars escaped) + one distinct CJK char -> 717 JSON chars incl. quotes.
    // n labels -> 718n + 1 chars; n = 91 -> 65339 < 65536, n = 92 -> 66057, so 91 are kept.
    const lines: EncodedLine[] = [];
    for (let i = 0; i < 200; i++) lines.push(line('\u0001'.repeat(119) + String.fromCharCode(0x4e00 + i), [1000, 2000, 1100, 2050], 0, i));
    const meta = deriveMapMeta(JSON.stringify(lines), 29, BBOX);
    expect(meta.labels).toHaveLength(91);
    expect(meta.labels[90].endsWith(String.fromCharCode(0x4e00 + 90))).toBe(true);
    expect(JSON.stringify(meta.labels).length).toBeLessThan(65536);
  });

  // #430 Phase 1 (plan A10): the title goes through the shared `cleanAndCap` (write side).
  it('cleans the title: a NUL-led title becomes the visible text (#430)', () => {
    const lines = [line('\u0000Night City', [1100, 3500, 2900, 3800])];
    expect(deriveMapMeta(JSON.stringify(lines), 29, BBOX).title).toBe('Night City');
  });

  it('cleans zero-width and bidi characters out of the title (#430)', () => {
    const lines = [line('Night\u200B City\u202E', [1100, 3500, 2900, 3800])];
    expect(deriveMapMeta(JSON.stringify(lines), 29, BBOX).title).toBe('Night City');
  });

  it('caps a 250-letter title at 200 code points (#430)', () => {
    const lines = [line('a'.repeat(250), [1100, 3500, 2900, 3800])];
    expect(Array.from(deriveMapMeta(JSON.stringify(lines), 29, BBOX).title)).toHaveLength(200);
  });

  it('a line of only U+200B is never the title -> fallback (#430 regression guard)', () => {
    const lines = [line('\u200B', [1100, 3500, 2900, 3800])];
    expect(deriveMapMeta(JSON.stringify(lines), 29, BBOX).title).toBe('Map, PDF p.29');
  });
});
