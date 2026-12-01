// #255 Phase 4 (S2): GET /api/sourcebooks returns the projected filename and never file_hash.
// Real Express router and SQLite in the per-file DATA_DIR (pattern: sourcebooks.onboarding.test.ts).
import { describe, it, expect, beforeAll, beforeEach } from 'vitest';
import request from 'supertest';
import express from 'express';
import path from 'path';
import sourcebookRoutes from './sourcebooks.js';
import { DatabaseService } from '../services/database/sqlite.js';

let db: DatabaseService;

function makeApp(): express.Express {
  const svc = { db };
  const a = express();
  a.use((req, _res, next) => { (req as unknown as { services: unknown }).services = svc; next(); });
  a.use('/api/sourcebooks', sourcebookRoutes);
  return a;
}

function insert(sourceName: string, filename: string): string {
  const id = crypto.randomUUID();
  db.getDatabase().prepare(
    `INSERT INTO documents (id, scope, source_name, filename, file_hash, file_size_bytes, uploaded_at, status, game_data_status, enabled)
     VALUES (?, 'global', ?, ?, ?, 1, ?, 'ready', 'extraction_complete', 1)`,
  ).run(id, sourceName, filename, 'e'.repeat(64), new Date().toISOString());
  return id;
}

beforeAll(() => {
  db = new DatabaseService(path.join(process.env.DATA_DIR!, 'list-filename.sqlite'));
});

beforeEach(() => {
  db.getDatabase().prepare('DELETE FROM documents').run();
});

describe('GET /api/sourcebooks filename projection (#255 S2)', () => {
  it('a bidi override in the stored filename never reaches the response; no file_hash key', async () => {
    insert('evil-book', 'Evil\u202Egnp.md');
    const res = await request(makeApp()).get('/api/sourcebooks');
    expect(res.status).toBe(200);
    expect(res.body.sourcebooks).toHaveLength(1);
    const row = res.body.sourcebooks[0];
    expect(row.filename).toBe('Evilgnp.md');
    expect(JSON.stringify(res.body)).not.toContain('\u202E');
    expect(res.text).not.toContain('\u202E');
    expect(Object.keys(row)).not.toContain('file_hash');
  });

  it('an invisible-only filename is null', async () => {
    insert('blank-book', '\u3164\u200B');
    const res = await request(makeApp()).get('/api/sourcebooks');
    expect(res.body.sourcebooks[0].filename).toBeNull();
  });

  it('a long filename is capped at 120 code points', async () => {
    insert('long-book', 'L'.repeat(300) + '.md');
    const res = await request(makeApp()).get('/api/sourcebooks');
    expect(Array.from(res.body.sourcebooks[0].filename as string).length).toBe(120);
  });
});
