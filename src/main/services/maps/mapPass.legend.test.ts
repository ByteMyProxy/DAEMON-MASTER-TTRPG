// #339 Phase 2: expected values from .omc/02_plans/resolved/issue-339.md (A2, Phase 2 Success Criteria), computed by
// hand. `runRenderChild` is mocked at the module boundary; the database is real SQLite in a temp dir. Synthetic
// [EXAMPLE] data only, no RTG text.
import fs from 'fs';
import os from 'os';
import path from 'path';
import { vi } from 'vitest';

const child = vi.hoisted(() => ({ calls: 0 }));
vi.mock('./render.child.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./render.child.js')>();
  return {
    ...actual,
    runRenderChild: vi.fn(async () => {
      child.calls++;
      throw new Error('render child must not run');
    }),
  };
});

import { DatabaseService } from '../database/sqlite.js';
import { mapDir, mapPngPath } from './mapStore.js';
import { runMapPass, type MapPassDeps } from './mapPass.js';
import { MAP_RENDER_VERSION } from './version.js';

const SHA = 'a'.repeat(64);
const DOC = '00000001-0000-4000-8000-000000000000';
const REGION = 'f'.repeat(64);

let tmp: string;
let db: DatabaseService;
let deps: MapPassDeps;

const line = (text: string, b: [number, number, number, number]) => [0, 0, 0, b[0], b[1], b[2], b[3], text, null];

beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mappass-legend-'));
  const pdfDir = path.join(tmp, 'pdfs');
  fs.mkdirSync(pdfDir);
  db = new DatabaseService(path.join(tmp, 'test.sqlite'));
  // nosemgrep: path-join-resolve-traversal -- test-local temp dir; sha is a test-supplied hex digest
  deps = { db, mapsDir: path.join(tmp, 'maps'), pdfStore: { pdfPath: (sha: string) => path.join(pdfDir, `${sha}.pdf`), refcount: () => 0 } };
  child.calls = 0;
  const raw = db.getDatabase();
  raw.prepare(`INSERT INTO documents (id, scope, campaign_id, source_name, filename, file_hash, uploaded_at, status, pdf_source_hash)
    VALUES (?, 'global', NULL, 'example-book', 'book.md', 'h', '2026-01-01', 'ready', ?)`).run(DOC, SHA);
  fs.writeFileSync(path.join(pdfDir, `${SHA}.pdf`), '%PDF-1.7 fixture');
  // Region [1000,1000,4000,3000]; markers 1 at (1100,1100) and 2 at (2500,2000); legend in the right strip.
  const lines = [
    line('1', [1080, 1080, 1120, 1120]),
    line('2', [2480, 1980, 2520, 2020]),
    line('#1 [EXAMPLE] Dock (page 12)', [3200, 1100, 3900, 1200]),
    line('#2 [EXAMPLE] Clinic', [3200, 1220, 3900, 1320]),
  ];
  raw.prepare(`INSERT INTO document_picture_regions
      (document_id, id, page, ordinal, bbox_json, class, outcome, placement, hidden_count, features_json, lines_json, recovery_version)
    VALUES (?, ?, 9, 0, ?, 'map', 'recovered', 'token', 0, '{}', ?, 1)`)
    .run(DOC, REGION, JSON.stringify([1000, 1000, 4000, 3000]), JSON.stringify(lines));
  // A ready row from before #339 (plain markers) with its PNG on disk.
  raw.prepare(`INSERT INTO document_maps (document_id, region_id, page, title, labels_json, markers_json, image_status, attempts,
      width, height, render_version) VALUES (?, ?, 9, 'T', '[]', '[{"label":"1","x":0.0333,"y":0.05}]', 'ready', 0, 12, 9, ?)`)
    .run(DOC, REGION, MAP_RENDER_VERSION);
  fs.mkdirSync(mapDir(deps.mapsDir, SHA), { recursive: true });
  fs.writeFileSync(mapPngPath(deps.mapsDir, SHA, REGION), 'png');
});

afterEach(() => {
  db.close();
  fs.rmSync(tmp, { recursive: true, force: true });
});

describe('runMapPass legend refresh (#339)', () => {
  it('rewrites markers_json of a ready map with legend fields without re-rendering', async () => {
    await runMapPass(deps, DOC);
    const row = db.getDatabase().prepare('SELECT * FROM document_maps WHERE document_id = ? AND region_id = ?').get(DOC, REGION) as {
      image_status: string; render_version: number; width: number; height: number; markers_json: string;
    };
    expect(row.image_status).toBe('ready');
    expect(row.render_version).toBe(MAP_RENDER_VERSION);
    expect([row.width, row.height]).toEqual([12, 9]);
    expect(child.calls).toBe(0);
    // Extent 1400 x 900 (both above 5% of 3000 x 2000): marker 1 at (0,0), marker 2 at (1,1).
    expect(JSON.parse(row.markers_json)).toEqual([
      { label: '1', x: 0.0333, y: 0.05, name: '[EXAMPLE] Dock', ref_page: 12, area: 'top left' },
      { label: '2', x: 0.5, y: 0.5, name: '[EXAMPLE] Clinic', area: 'bottom right' },
    ]);
  });
});
