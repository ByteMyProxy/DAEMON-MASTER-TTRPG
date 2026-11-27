// #254 Phase 1: GET /api/sourcebooks/onboarding returns exactly one fixed key (import_active dropped, plan A2).
// Real Express router and SQLite in the per-file DATA_DIR; gameDataService.getCoreStatus is stubbed.
import { describe, it, expect, vi, beforeAll, beforeEach } from 'vitest';
import request from 'supertest';
import express from 'express';
import path from 'path';
import sourcebookRoutes from './sourcebooks.js';
import { DatabaseService } from '../services/database/sqlite.js';

let db: DatabaseService;

function makeApp(core: string): express.Express {
  const svc = { db, gameDataService: { getCoreStatus: vi.fn(() => core) } };
  const a = express();
  a.use((req, _res, next) => { (req as unknown as { services: unknown }).services = svc; next(); });
  a.use('/api/sourcebooks', sourcebookRoutes);
  return a;
}

beforeAll(() => {
  db = new DatabaseService(path.join(process.env.DATA_DIR!, 'onboarding.sqlite'));
});

beforeEach(() => {
  db.getDatabase().prepare('DELETE FROM documents').run();
});

describe('GET /api/sourcebooks/onboarding (#254)', () => {
  it('getCoreStatus not_imported -> exactly {core_rulebook:"not_imported"}', async () => {
    const res = await request(makeApp('not_imported')).get('/api/sourcebooks/onboarding');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ core_rulebook: 'not_imported' });
    expect(Object.keys(res.body)).toEqual(['core_rulebook']);
  });
  it('getCoreStatus loaded -> {core_rulebook:"loaded"}', async () => {
    const res = await request(makeApp('loaded')).get('/api/sourcebooks/onboarding');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ core_rulebook: 'loaded' });
    expect(res.headers['cache-control']).toBe('no-store');
  });
  it('a global ready/extracting row with source_name "my-book" changes nothing and leaks nothing', async () => {
    db.getDatabase().prepare(
      `INSERT INTO documents (id, scope, source_name, filename, file_hash, file_size_bytes, uploaded_at, status, game_data_status, enabled)
       VALUES (?, 'global', 'my-book', 'my-book.md', ?, 1, ?, 'ready', 'extracting', 1)`,
    ).run(crypto.randomUUID(), 'd'.repeat(64), new Date().toISOString());
    const res = await request(makeApp('not_imported')).get('/api/sourcebooks/onboarding');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ core_rulebook: 'not_imported' });
    expect(JSON.stringify(res.body)).not.toContain('my-book');
  });
});
