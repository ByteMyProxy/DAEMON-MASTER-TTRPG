// #339 Phase 2: expected values from .omc/02_plans/resolved/issue-339.md (A10, Phase 2 Success Criteria), computed by
// hand. Harness: the real app (`server.ts`), real SQLite in the per-file DATA_DIR. Synthetic [EXAMPLE] data only.
import { describe, it, expect } from 'vitest';
import { randomUUID } from 'crypto';
import request from 'supertest';
import { app, db } from '../server.js';

const REGION = 'c'.repeat(64);

function addDocWithMap(enabled: 0 | 1, markers: unknown[]): string {
  const id = randomUUID();
  db.getDatabase().prepare(`INSERT INTO documents (id, scope, source_name, filename, file_hash, uploaded_at, status, enabled)
    VALUES (?, 'global', ?, 'book.pdf', ?, '2026-01-01', 'ready', ?)`).run(id, `book-${id}`, `h-${id}`, enabled);
  db.getDatabase().prepare(`INSERT INTO document_maps (document_id, region_id, page, title, labels_json, markers_json,
    image_status, attempts, width, height, render_version) VALUES (?, ?, 29, 'EXAMPLE CITY', '[]', ?, 'ready', 0, 10, 10, 1)`)
    .run(id, REGION, JSON.stringify(markers));
  return id;
}

const MARKERS = [
  { label: '7', x: 1.4, y: 0.25, name: '[EXAMPLE] Dock', ref_page: 12, near: '[EXAMPLE] HARBOR', area: 'top right' },
  { label: '8', x: 0.5, y: 0.5, name: '[EXAMPLE]\u202E Gate', ref_page: 0, area: 'north' },
  { label: '(a+)+$', x: 0.1, y: 0.1, name: 'ok' },
];

describe('GET /api/maps/:documentId/:regionId legend (#339)', () => {
  it('returns markers with name, ref_page and near validated through parseMapMarkers', async () => {
    const id = addDocWithMap(1, MARKERS);
    const res = await request(app).get(`/api/maps/${id}/${REGION}`);
    expect(res.status).toBe(200);
    expect(res.body.markers).toEqual([
      { label: '7', x: 1, y: 0.25, name: '[EXAMPLE] Dock', ref_page: 12, near: '[EXAMPLE] HARBOR', area: 'top right' },
      { label: '8', x: 0.5, y: 0.5 },
      { label: '(a+)+$', x: 0.1, y: 0.1 },
    ]);
  });

  it('hides legend data of a disabled book', async () => {
    const id = addDocWithMap(0, MARKERS);
    const res = await request(app).get(`/api/maps/${id}/${REGION}`);
    expect(res.status).toBe(404);
    expect(JSON.stringify(res.body)).not.toContain('EXAMPLE');
  });
});
