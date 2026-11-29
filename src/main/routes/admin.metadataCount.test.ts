// #281: admin expansion writes keep extraction_metadata[cat].count equal to the array length.
// Harness mirrors newCategories.routes.test.ts (sync fs mock, supertest). Expected values are hand-written.
import { describe, it, expect, vi, beforeEach } from 'vitest';
import request from 'supertest';
import express from 'express';

// admin.ts reads ADMIN_TOKEN at module load.
const { ADMIN_AUTH } = vi.hoisted(() => {
  const authValue = 'test-admin-auth-281';
  process.env.ADMIN_TOKEN = authValue;
  return { ADMIN_AUTH: authValue };
});

vi.mock('fs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('fs')>();
  return {
    ...actual,
    default: {
      ...actual,
      existsSync: vi.fn().mockReturnValue(true),
      statSync: vi.fn().mockReturnValue({ size: 1024 }),
      readFileSync: vi.fn(),
      writeFileSync: vi.fn(),
      renameSync: vi.fn(),
    },
  };
});

import adminRoutes from './admin.js';
import fs from 'fs';

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(fs.existsSync).mockReturnValue(true);
  vi.mocked(fs.statSync).mockReturnValue({ size: 1024 } as never);
  vi.mocked(fs.writeFileSync).mockImplementation(() => undefined);
  vi.mocked(fs.renameSync).mockImplementation(() => undefined);
});

const SLUG = 'test-book';
const AUTH = `Bearer ${ADMIN_AUTH}`;
const REASON = 'recorded count did not match items; re-extract';

const weapon = (name: string) => ({ name, type: 'ranged', damage: '2d6', rof: 2, cost: 50, availability: 'everyday' });

function makeDb() {
  const run = vi.fn().mockReturnValue({ changes: 1 });
  const prepare = vi.fn(() => ({ all: vi.fn().mockReturnValue([]), get: vi.fn().mockReturnValue(undefined), run }));
  return { getDatabase: vi.fn().mockReturnValue({ prepare }) };
}

function createServices() {
  return {
    db: makeDb(),
    gameDataService: { reloadGameData: vi.fn(), precedenceShadowed: vi.fn().mockReturnValue(false) },
    vectorService: { syncGameData: vi.fn().mockResolvedValue(undefined) },
    gameDataExtractor: { validateItem: vi.fn().mockReturnValue({ valid: true, errors: [] }) },
    correctionStore: { insertUpsert: vi.fn(), insertRemove: vi.fn() },
  };
}

function buildApp(services: ReturnType<typeof createServices>) {
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => { (req as unknown as { services: unknown }).services = services; next(); });
  app.use('/api/admin', adminRoutes);
  app.use((err: { statusCode?: number; message?: string }, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
    res.status(typeof err.statusCode === 'number' ? err.statusCode : 500).json({ error: err.message || 'Internal server error' });
  });
  return app;
}

function expansion(weapons: unknown[], weaponsMeta: Record<string, unknown> | undefined, extra: Record<string, unknown> = {}) {
  const file: Record<string, unknown> = { sourcebook: SLUG, version: '1.0', weapons, ...extra };
  if (weaponsMeta) {
    file.extraction_metadata = {
      weapons: weaponsMeta,
      cyberware: { status: 'success', count: 0 }, gear: { status: 'success', count: 0 },
      armor: { status: 'success', count: 0 }, fashion: { status: 'success', count: 0 },
      extracted_at: '2026-01-01T00:00:00.000Z',
    };
    for (const c of ['cyberware', 'gear', 'armor', 'fashion']) file[c] = [];
  }
  return JSON.stringify(file);
}

const written = () => JSON.parse(String(vi.mocked(fs.writeFileSync).mock.calls[0][1]));

async function approve(services: ReturnType<typeof createServices>, item: unknown) {
  return request(buildApp(services)).post('/api/admin/approve-reextracted-item').set('Authorization', AUTH)
    .send({ slug: SLUG, category: 'weapons', item });
}

describe('admin expansion writes keep extraction_metadata count equal to the array length (#281)', () => {
  it('approve-reextracted-item for a new item raises the category count by 1 without count_corrected_from', async () => {
    vi.mocked(fs.readFileSync).mockReturnValue(expansion([weapon('Kept')], { status: 'success', count: 1 }));

    const res = await approve(createServices(), weapon('Brand New'));

    expect(res.status).toBe(200);
    const out = written();
    expect(out.weapons.map((w: { name: string }) => w.name)).toEqual(['Kept', 'Brand New']);
    expect(out.extraction_metadata.weapons).toEqual({ status: 'success', count: 2 });
  });

  it('approving an item that replaces an existing one leaves the count unchanged', async () => {
    vi.mocked(fs.readFileSync).mockReturnValue(expansion([weapon('Same')], { status: 'success', count: 1 }));

    const res = await approve(createServices(), { ...weapon('Same'), cost: 75 });

    expect(res.status).toBe(200);
    expect(written().extraction_metadata.weapons).toEqual({ status: 'success', count: 1 });
  });

  it('approve on an already drifted file records the drift instead of hiding it (weapons 16 with [] then 1 approved)', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    vi.mocked(fs.readFileSync).mockReturnValue(expansion([], { status: 'success', count: 16 }));

    const res = await approve(createServices(), weapon('Only One'));

    expect(res.status).toBe(200);
    // 1 item now: count-corrected from 16 but not downgraded (the array is not empty)
    expect(written().extraction_metadata.weapons).toEqual({ status: 'success', count: 1, count_corrected_from: 16 });
    expect(warn).toHaveBeenCalledWith('[admin] extraction_metadata.%s.count %d did not match %d items; corrected', 'weapons', 16, 1);
    warn.mockRestore();
  });

  it('any admin write repairs a stale count and records count_corrected_from (resolve-normalization-warning)', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    vi.mocked(fs.readFileSync).mockReturnValue(
      expansion([weapon('A'), weapon('B'), weapon('C')], { status: 'success', count: 5 }),
    );

    const res = await request(buildApp(createServices())).post('/api/admin/resolve-normalization-warning')
      .set('Authorization', AUTH).send({ slug: SLUG, rawLine: 'x' });

    expect(res.status).toBe(200);
    expect(written().extraction_metadata.weapons).toEqual({ status: 'success', count: 3, count_corrected_from: 5 });
    expect(warn).toHaveBeenCalledWith('[admin] extraction_metadata.%s.count %d did not match %d items; corrected', 'weapons', 5, 3);
    warn.mockRestore();
  });

  it('a stale success category with no items is downgraded to suspicious by any admin write', async () => {
    vi.mocked(fs.readFileSync).mockReturnValue(expansion([], { status: 'success', count: 16 }));

    const res = await request(buildApp(createServices())).post('/api/admin/resolve-normalization-warning')
      .set('Authorization', AUTH).send({ slug: SLUG, rawLine: 'x' });

    expect(res.status).toBe(200);
    expect(written().extraction_metadata.weapons).toEqual({
      status: 'suspicious', count: 0, count_corrected_from: 16, suspicious_reason: REASON,
    });
  });

  it('a file without extraction_metadata is written without one (no key is added)', async () => {
    vi.mocked(fs.readFileSync).mockReturnValue(expansion([weapon('A')], undefined));

    const res = await request(buildApp(createServices())).post('/api/admin/resolve-normalization-warning')
      .set('Authorization', AUTH).send({ slug: SLUG, rawLine: 'x' });

    expect(res.status).toBe(200);
    expect('extraction_metadata' in written()).toBe(false);
  });
});
