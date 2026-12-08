// #438 item 2 (plan .omc/02_plans/resolved/issue-438.md Phase 1): map ids are checked with the strict v4 rule. The
// marker survives parseMapMarkers (legend label, within the caps, clean), so the v4 control proves the fixture is live.
// Synthetic [EXAMPLE] data only.
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'fs';
import path from 'path';
import { DatabaseService } from '../database/sqlite.js';
import { legendMarkersFor } from './mapQueries.js';

const V4_ID = '0a1b2c3d-4e5f-4a6b-8c7d-0123456789ab';
const V1_ID = '0a1b2c3d-4e5f-1a6b-8c7d-0123456789ab';
const REGION = 'a'.repeat(64);
const MARKERS = '[{"label":"1","x":0.5,"y":0.5,"name":"Test Bar"}]';

let dir: string;
let db: DatabaseService;

function seed(docId: string): void {
  db.getDatabase().prepare(`INSERT INTO documents (id, scope, source_name, filename, file_hash, uploaded_at, status, enabled)
    VALUES (?, 'global', 'book-a', 'book-a.md', ?, '2026-01-01', 'ready', 1)`).run(docId, `h-${docId}`);
  db.getDatabase().prepare(`INSERT INTO document_maps (document_id, region_id, page, title, labels_json, markers_json,
    image_status, attempts, width, height, render_version) VALUES (?, ?, 3, 'EXAMPLE MAP', '[]', ?, 'ready', 0, 10, 10, 1)`)
    .run(docId, REGION, MARKERS);
}

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(process.env.DATA_DIR!, 'map-uuid-'));
  db = new DatabaseService(path.join(dir, 'test.sqlite'));
});

afterEach(() => {
  db.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

describe('legendMarkersFor id rule (#438 item 2)', () => {
  it('control: a v4 document id returns its named marker', () => {
    seed(V4_ID);
    const out = legendMarkersFor(db, [{ document_id: V4_ID, region_id: REGION }]);
    expect(out.size).toBe(1);
    expect(out.get(`${V4_ID}/${REGION}`)?.[0]?.name).toBe('Test Bar');
  });

  it('a v1-shaped document id returns nothing', () => {
    seed(V1_ID);
    expect(legendMarkersFor(db, [{ document_id: V1_ID, region_id: REGION }]).size).toBe(0);
  });
});
