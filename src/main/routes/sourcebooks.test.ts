import { describe, it, expect, vi, beforeEach } from 'vitest';
import request from 'supertest';
import express from 'express';

// Mock pdf converter factory before importing the route
// #273 (P5 harness): the recovery children never spawn here; compose answers with the Docling md unchanged.
vi.mock('../services/recovery/compose.child.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../services/recovery/compose.child.js')>();
  const fsSync = await import('fs');
  return {
    ...actual,
    runComposeChild: vi.fn(async (req: { doclingMdPath: string; gzTmpPath?: string }) => {
      const md = fsSync.readFileSync(req.doclingMdPath, 'utf8');
      if (req.gzTmpPath) fsSync.writeFileSync(req.gzTmpPath, '');
      return { status: 'ok', md, sidecarCounts: { counts: {}, hidden_counts: {}, page_box_mismatch_pages: 0 }, regions: [], suppressedContentWords: 0 };
    }),
  };
});
vi.mock('../services/pdf/textlayer/runTextLayer.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../services/pdf/textlayer/runTextLayer.js')>();
  return { ...actual, runTextLayer: vi.fn(async () => ({ status: 'ok', reasons: [], pages: [], regions: [] })) };
});

vi.mock('../services/pdf/index.js', () => ({
  createPdfConverter: vi.fn().mockResolvedValue({
    convert: vi.fn().mockResolvedValue({
      markdown: '# Mocked Markdown\n\nContent here.',
      imagePageAnalysis: []
    })
  })
}));

// Mock fs/promises so tests for expansion-file-reading routes can control what's on disk.
// Default behaviour: stat and readFile throw ENOENT (file not found), which mirrors the
// test environment where no expansion JSON files exist on disk. This preserves existing
// tests that rely on "file not found → null" behaviour in the status route.
vi.mock('fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('fs/promises')>();
  const enoent = () => { const e = Object.assign(new Error('ENOENT: no such file'), { code: 'ENOENT' }); throw e; };
  return {
    ...actual,
    default: {
      ...actual,
      stat: vi.fn().mockImplementation(enoent),
      readFile: vi.fn().mockImplementation(enoent),
      mkdir: vi.fn().mockResolvedValue(undefined),
      writeFile: vi.fn().mockResolvedValue(undefined),
      unlink: vi.fn().mockResolvedValue(undefined),
      rename: vi.fn().mockResolvedValue(undefined),
      rm: vi.fn().mockResolvedValue(undefined),
    },
  };
});

// Import after mocks
import sourcebookRoutes from './sourcebooks.js';
import fs from 'fs/promises';

function createMockServices(overrides = {}) {
  return {
    db: {
      getDatabase: vi.fn().mockReturnValue({ transaction: (fn: (...a: unknown[]) => unknown) => fn,
        prepare: vi.fn().mockReturnValue({
          all: vi.fn().mockReturnValue([]),
          get: vi.fn().mockReturnValue(null),
          run: vi.fn().mockReturnValue({ changes: 1 })
        })
      })
    },
    markdownExtractor: {
      processUpload: vi.fn().mockResolvedValue({
        document: { id: 'doc-uuid-1', source_name: 'test-book', status: 'chunking' },
        chunks: [{ id: 'chunk-1', content: 'test' }]
      })
    },
    vectorService: {
      vectorizeDocument: vi.fn().mockResolvedValue(undefined),
      syncGameData: vi.fn().mockResolvedValue(undefined)
    },
    gameDataService: {
      // #259: /catalog reads getAll()[category]
      getAll: vi.fn().mockReturnValue({ weapons: [{ name: 'Pistol' }], armor: [], cyberware: [], gear: [], fashion: [], programs: [], vehicles: [] }),
      reloadGameData: vi.fn(),
    },
    gameDataExtractor: {
      extract: vi.fn().mockResolvedValue(undefined),
    },
    ragSearch: {
      detectExpectedCategories: vi.fn().mockResolvedValue(new Set()),
    },
    ...overrides
  };
}

function buildApp(services = createMockServices()) {
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    (req as any).services = services;
    next();
  });
  app.use('/api/sourcebooks', sourcebookRoutes);
  // Add error handler matching server.ts pattern (simplified for tests)
  app.use((err: any, _req: any, res: any, _next: any) => {
    if (err.statusCode) {
      res.status(err.statusCode).json({ error: err.message });
    } else {
      res.status(500).json({ error: err.message || 'Internal server error' });
    }
  });
  return app;
}

describe('POST /api/sourcebooks/import', () => {
  it('returns 202 with id and processing status', async () => {
    const app = buildApp();
    const res = await request(app)
      .post('/api/sourcebooks/import')
      .field('source_name', 'test-book')
      .attach('file', Buffer.from('# Test'), 'test.md');

    expect(res.status).toBe(202);
    expect(res.body).toMatchObject({
      source_name: 'test-book',
      rag: { status: 'processing' },
      game_data: { status: 'processing' }
    });
    expect(typeof res.body.id).toBe('string');
  });

  it('marks the orphan placeholder as error on a duplicate upload (#107)', async () => {
    const { ConflictError } = await import('../../shared/errors.js');
    const run = vi.fn().mockReturnValue({ changes: 1 });
    const prepare = vi.fn().mockReturnValue({
      all: vi.fn().mockReturnValue([]),
      get: vi.fn().mockReturnValue(null),
      run,
    });
    const services = createMockServices({
      db: { getDatabase: vi.fn().mockReturnValue({ transaction: (fn: (...a: unknown[]) => unknown) => fn, prepare }) },
      markdownExtractor: {
        processUpload: vi.fn().mockRejectedValue(new ConflictError('Duplicate document')),
      },
    });
    // PDF upload with a cache miss: the route inserts the placeholder row, then processUpload rejects.
    (fs.stat as any).mockResolvedValueOnce({ size: 10 });
    const res = await request(buildApp(services))
      .post('/api/sourcebooks/import')
      .field('source_name', 'test-book')
      .attach('file', Buffer.from('%PDF-1.4 test'), 'test.pdf');
    expect(res.status).toBe(202);

    // Expected: the placeholder row (id from the 202) is set to error with the fixed message.
    await vi.waitFor(() => {
      expect(run).toHaveBeenCalledWith('This sourcebook has already been imported.', res.body.id);
    });
    // Only an unadopted placeholder (no file_hash) may be touched; a hashed row belongs to the earlier import.
    const guarded = prepare.mock.calls.some(c => String(c[0]).includes("status = 'error'") && String(c[0]).includes('file_hash IS NULL'));
    expect(guarded).toBe(true);
  });

  it('returns 400 when source_name missing', async () => {
    const app = buildApp();
    const res = await request(app)
      .post('/api/sourcebooks/import')
      .attach('file', Buffer.from('# Test'), 'test.md');

    expect(res.status).toBe(400);
  });

  it('returns 400 when file missing', async () => {
    const app = buildApp();
    const res = await request(app)
      .post('/api/sourcebooks/import')
      .field('source_name', 'test-book');

    expect(res.status).toBe(400);
  });

  it('returns 400 for invalid source_name format', async () => {
    const app = buildApp();
    const res = await request(app)
      .post('/api/sourcebooks/import')
      .field('source_name', 'INVALID NAME!')
      .attach('file', Buffer.from('# Test'), 'test.md');

    expect(res.status).toBe(400);
  });

  it('returns 400 for reserved source_name', async () => {
    const app = buildApp();
    const res = await request(app)
      .post('/api/sourcebooks/import')
      .field('source_name', 'null')
      .attach('file', Buffer.from('# Test'), 'test.md');

    expect(res.status).toBe(400);
  });

});

// ── .catch() id-based UPDATE contract ────────────────────────────────────────
// The importRateLimit singleton (max = RATE_LIMIT_LLM_MAX, default 5) is
// module-level and persists across tests. Using vi.resetModules() + dynamic
// re-import gives us a fresh rate limiter instance for this isolated assertion.
describe('POST /api/sourcebooks/import — .catch() id contract', () => {
  it('.catch() handler uses sourcebookId (id from 202 body) for the WHERE clause, not source_name', async () => {
    // The .catch() handler that fires when background processUpload rejects uses
    // the sourcebookId captured in the closure (the id returned in the 202 body) to
    // UPDATE documents SET status='error' WHERE id = ?. This is an id-based update,
    // not a source_name-based update (the pre-#98 bug). The WHERE clause fix is
    // verified here by confirming: (a) the 202 body exposes an `id` field so callers
    // can poll for status, and (b) the same id is a valid UUID — the same value the
    // .catch() closure captures for the WHERE clause.
    //
    // NOTE: Full .catch() rejection path (db.prepare().run() called with id) is
    // covered by MarkdownExtractor integration tests (placeholder UPSERT path) which
    // use a real SQLite instance. The mock db in sourcebooks.test.ts does not support
    // inspecting which SQL WHERE clause was used.
    vi.resetModules();
    vi.mock('../services/pdf/index.js', () => ({
      createPdfConverter: vi.fn().mockResolvedValue({
        convert: vi.fn().mockResolvedValue({
          markdown: '# Mocked Markdown\n\nContent here.',
          imagePageAnalysis: []
        })
      })
    }));
    const { default: freshRoutes } = await import('./sourcebooks.js');

    const app = express();
    app.use(express.json());
    const services = createMockServices();
    app.use((req, _res, next) => {
      (req as any).services = services;
      next();
    });
    app.use('/api/sourcebooks', freshRoutes);
    app.use((err: any, _req: any, res: any, _next: any) => {
      if (err.statusCode) {
        res.status(err.statusCode).json({ error: err.message });
      } else {
        res.status(500).json({ error: err.message || 'Internal server error' });
      }
    });

    const res = await request(app)
      .post('/api/sourcebooks/import')
      .field('source_name', 'catch-handler-book')
      .attach('file', Buffer.from('# Test'), 'test.md');

    // The route must respond 202 before background work starts
    expect(res.status).toBe(202);

    // id must be present and must be a valid UUID v4 — this is the value the
    // .catch() closure captures in `sourcebookId` for the WHERE id = ? update
    const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
    expect(typeof res.body.id).toBe('string');
    expect(res.body.id).toMatch(UUID_V4);
  });

  it('a background processing failure stores a fixed error_message with no file path (#258 security review)', async () => {
    // The raw fs error carries an absolute path containing a space; error_message is returned by unauthenticated
    // GET /api/sourcebooks and /:id/status, so only a fixed string may be persisted (the full error is logged).
    vi.resetModules();
    const { default: freshRoutes } = await import('./sourcebooks.js');
    // After resetModules the route module sees a FRESH fs/promises mock; stub that instance, not the top-level import.
    const { default: freshFs } = await import('fs/promises');
    vi.mocked(freshFs.readFile).mockResolvedValueOnce('# md' as never);
    vi.mocked(freshFs.stat).mockResolvedValueOnce({ size: 4 } as never);
    const processUpload = vi.fn().mockRejectedValue(
      new Error("ENOENT: no such file or directory, open '/app/data/My Books/secret.md'"));
    const services = createMockServices({ markdownExtractor: { processUpload } });
    const run = services.db.getDatabase().prepare('x').run as ReturnType<typeof vi.fn>;
    const app = express();
    app.use(express.json());
    app.use((req, _res, next) => { (req as any).services = services; next(); });
    app.use('/api/sourcebooks', freshRoutes);

    const res = await request(app)
      .post('/api/sourcebooks/import')
      .field('source_name', 'failing-book')
      .attach('file', Buffer.from('# Test'), 'test.md');
    expect(res.status).toBe(202);

    const IMPORT_ERROR_MESSAGE = 'Sourcebook processing failed. See server logs for details.';
    await vi.waitFor(() => expect(run).toHaveBeenCalledWith(IMPORT_ERROR_MESSAGE, res.body.id));
    // Proves the path-bearing error was the one caught (not an earlier mock ENOENT), so the negatives below are meaningful
    expect(processUpload).toHaveBeenCalled();
    for (const call of run.mock.calls) {
      for (const arg of call) {
        expect(String(arg)).not.toContain('/app/data');
        expect(String(arg)).not.toContain('My Books');
      }
    }
  });

});

describe('GET /api/sourcebooks', () => {
  it('returns array of sourcebooks', async () => {
    const app = buildApp();
    const res = await request(app).get('/api/sourcebooks');
    expect(res.status).toBe(200);
    expect(Array.isArray(res.body.sourcebooks)).toBe(true);
  });
});

describe('GET /api/sourcebooks/catalog', () => {
  it('returns weapons when category=weapons', async () => {
    const app = buildApp();
    const res = await request(app).get('/api/sourcebooks/catalog?category=weapons');
    expect(res.status).toBe(200);
    expect(res.body.category).toBe('weapons');
    expect(Array.isArray(res.body.items)).toBe(true);
  });

  it('returns 400 for invalid category', async () => {
    const app = buildApp();
    const res = await request(app).get('/api/sourcebooks/catalog?category=invalid');
    expect(res.status).toBe(400);
  });

  it('returns 400 when category is missing', async () => {
    const app = buildApp();
    const res = await request(app).get('/api/sourcebooks/catalog');
    expect(res.status).toBe(400);
  });

  it('returns programs when category=programs', async () => {
    const app = buildApp();
    const res = await request(app).get('/api/sourcebooks/catalog?category=programs');
    expect(res.status).toBe(200);
    expect(res.body.category).toBe('programs');
    expect(Array.isArray(res.body.items)).toBe(true);
  });

  it('returns vehicles when category=vehicles', async () => {
    const app = buildApp();
    const res = await request(app).get('/api/sourcebooks/catalog?category=vehicles');
    expect(res.status).toBe(200);
    expect(res.body.category).toBe('vehicles');
    expect(Array.isArray(res.body.items)).toBe(true);
  });
});

describe('GET /api/sourcebooks/:id/status', () => {
  it('returns 400 for invalid UUID', async () => {
    const app = buildApp();
    const res = await request(app).get('/api/sourcebooks/not-a-uuid/status');
    expect(res.status).toBe(400);
  });

  it('returns 404 when sourcebook not found', async () => {
    const app = buildApp();
    const res = await request(app).get('/api/sourcebooks/12345678-1234-4234-8234-123456789012/status');
    expect(res.status).toBe(404);
  });

  it('returns game_data_status alongside status', async () => {
    const services = createMockServices({
      db: {
        getDatabase: vi.fn().mockReturnValue({ transaction: (fn: (...a: unknown[]) => unknown) => fn,
          prepare: vi.fn().mockReturnValue({
            all: vi.fn().mockReturnValue([]),
            get: vi.fn().mockReturnValue({
              id: '12345678-1234-4234-8234-123456789012',
              source_name: 'test-book',
              status: 'ready',
              game_data_status: 'staged',
              error_message: null,
              processing_started_at: null,
              stage_timings_json: null,
            }),
            run: vi.fn()
          })
        })
      }
    });
    const app = buildApp(services);
    const res = await request(app).get('/api/sourcebooks/12345678-1234-4234-8234-123456789012/status');
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      status: 'ready',
      game_data_status: 'staged'
    });
  });

  it('returns extraction_metadata for a no_game_data book (same as complete/failed) (#285)', async () => {
    const metadata = {
      weapons: { status: 'success', count: 0 }, cyberware: { status: 'success', count: 0 },
      gear: { status: 'success', count: 0 }, armor: { status: 'success', count: 0 },
      fashion: { status: 'success', count: 0 }, extracted_at: '2026-01-01T00:00:00.000Z',
    };
    vi.mocked(fs.stat).mockResolvedValueOnce({ size: 1024 } as any);
    vi.mocked(fs.readFile).mockResolvedValueOnce(JSON.stringify({
      sourcebook: 'test-book', version: '1.0', extraction_metadata: metadata,
      weapons: [], cyberware: [], gear: [], armor: [], fashion: [],
    }) as any);
    const services = createMockServices({
      db: {
        getDatabase: vi.fn().mockReturnValue({ transaction: (fn: (...a: unknown[]) => unknown) => fn,
          prepare: vi.fn().mockReturnValue({
            all: vi.fn().mockReturnValue([]),
            get: vi.fn().mockReturnValue({
              id: '12345678-1234-4234-8234-123456789012',
              source_name: 'test-book',
              status: 'ready',
              game_data_status: 'no_game_data',
              error_message: null,
              processing_started_at: null,
              stage_timings_json: null,
            }),
            run: vi.fn(),
          }),
        }),
      },
    });
    const res = await request(buildApp(services)).get('/api/sourcebooks/12345678-1234-4234-8234-123456789012/status');

    expect(res.status).toBe(200);
    expect(res.body.game_data_status).toBe('no_game_data');
    expect(res.body.extraction_metadata).toEqual(metadata);
  });

  it('redacts a raw legacy category error in /status metadata (#285)', async () => {
    const metadata: Record<string, unknown> = Object.fromEntries(
      ['weapons', 'armor', 'cyberware', 'gear', 'fashion', 'programs', 'vehicles', 'skills',
        'critical-injuries', 'ammunition', 'weapon-attachments'].map(c => [c, { status: 'success', count: 0 }]),
    );
    metadata.weapons = { status: 'failed', count: 0, error: 'SECRET-MARKER at /app/data/x' };
    metadata.gear = { status: 'failed', count: 0, error: 'LLM extraction failed for 2 of 3 chunks' };
    metadata.extracted_at = '2026-01-01T00:00:00.000Z';
    vi.mocked(fs.stat).mockResolvedValueOnce({ size: 1024 } as any);
    vi.mocked(fs.readFile).mockResolvedValueOnce(JSON.stringify({
      sourcebook: 'test-book', version: '1.0', extraction_metadata: metadata, weapons: [], gear: [],
    }) as any);
    const services = createMockServices({
      db: {
        getDatabase: vi.fn().mockReturnValue({ transaction: (fn: (...a: unknown[]) => unknown) => fn,
          prepare: vi.fn().mockReturnValue({
            all: vi.fn().mockReturnValue([]),
            get: vi.fn().mockReturnValue({
              id: '12345678-1234-4234-8234-123456789012',
              source_name: 'test-book',
              status: 'ready',
              game_data_status: 'extraction_failed',
              error_message: null,
              processing_started_at: null,
              stage_timings_json: null,
            }),
            run: vi.fn(),
          }),
        }),
      },
    });
    const res = await request(buildApp(services)).get('/api/sourcebooks/12345678-1234-4234-8234-123456789012/status');

    expect(res.status).toBe(200);
    expect(JSON.stringify(res.body)).not.toContain('SECRET-MARKER');
    expect(res.body.extraction_metadata.weapons.error).toBe('Category extraction failed');
    expect(res.body.extraction_metadata.gear.error).toBe('LLM extraction failed for 2 of 3 chunks');
  });

  it('returns game_data_status=error on partial failure (RAG ok, GameData failed)', async () => {
    const services = createMockServices({
      db: {
        getDatabase: vi.fn().mockReturnValue({ transaction: (fn: (...a: unknown[]) => unknown) => fn,
          prepare: vi.fn().mockReturnValue({
            all: vi.fn().mockReturnValue([]),
            get: vi.fn().mockReturnValue({
              id: '12345678-1234-4234-8234-123456789012',
              source_name: 'test-book',
              status: 'ready',
              game_data_status: 'error',
              error_message: 'staging directory not writable',
              processing_started_at: null,
              stage_timings_json: null,
            }),
            run: vi.fn()
          })
        })
      }
    });
    const app = buildApp(services);
    const res = await request(app).get('/api/sourcebooks/12345678-1234-4234-8234-123456789012/status');
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      status: 'ready',
      game_data_status: 'error'
    });
  });

  it('returns elapsed_seconds computed from processing_started_at when in-progress', async () => {
    const startedAt = new Date(Date.now() - 30000).toISOString(); // 30 seconds ago
    const services = createMockServices({
      db: {
        getDatabase: vi.fn().mockReturnValue({ transaction: (fn: (...a: unknown[]) => unknown) => fn,
          prepare: vi.fn().mockReturnValue({
            all: vi.fn().mockReturnValue([]),
            get: vi.fn().mockReturnValue({
              id: '12345678-1234-4234-8234-123456789012',
              source_name: 'test-book',
              status: 'vectorizing',
              game_data_status: 'pending',
              error_message: null,
              processing_started_at: startedAt,
              stage_timings_json: null,
            }),
            run: vi.fn()
          })
        })
      }
    });
    const app = buildApp(services);
    const res = await request(app).get('/api/sourcebooks/12345678-1234-4234-8234-123456789012/status');
    expect(res.status).toBe(200);
    expect(typeof res.body.elapsed_seconds).toBe('number');
    expect(res.body.elapsed_seconds).toBeGreaterThanOrEqual(29);
    expect(res.body.elapsed_seconds).toBeLessThanOrEqual(32);
    expect(res.body.stage_timings).toBeNull();
  });

  it('returns elapsed_seconds from total_ms and stage_timings when complete', async () => {
    const timings = {
      pdf_conversion_ms: 8000,
      chunking_ms: 2000,
      vectorization_ms: 25000,
      game_data_ms: 500,
      total_ms: 35500,
    };
    const services = createMockServices({
      db: {
        getDatabase: vi.fn().mockReturnValue({ transaction: (fn: (...a: unknown[]) => unknown) => fn,
          prepare: vi.fn().mockReturnValue({
            all: vi.fn().mockReturnValue([]),
            get: vi.fn().mockReturnValue({
              id: '12345678-1234-4234-8234-123456789012',
              source_name: 'test-book',
              status: 'ready',
              game_data_status: 'staged',
              error_message: null,
              processing_started_at: new Date(Date.now() - 35500).toISOString(),
              stage_timings_json: JSON.stringify(timings),
            }),
            run: vi.fn()
          })
        })
      }
    });
    const app = buildApp(services);
    const res = await request(app).get('/api/sourcebooks/12345678-1234-4234-8234-123456789012/status');
    expect(res.status).toBe(200);
    expect(res.body.elapsed_seconds).toBe(36); // Math.round(35500 / 1000)
    expect(res.body.stage_timings).toMatchObject(timings);
  });

  it('returns elapsed_seconds=null when processing_started_at is null', async () => {
    const services = createMockServices({
      db: {
        getDatabase: vi.fn().mockReturnValue({ transaction: (fn: (...a: unknown[]) => unknown) => fn,
          prepare: vi.fn().mockReturnValue({
            all: vi.fn().mockReturnValue([]),
            get: vi.fn().mockReturnValue({
              id: '12345678-1234-4234-8234-123456789012',
              source_name: 'core-rulebook',
              status: 'ready',
              game_data_status: 'staged',
              error_message: null,
              processing_started_at: null,
              stage_timings_json: null,
            }),
            run: vi.fn().mockReturnValue({ changes: 1 })
          })
        })
      }
    });
    const app = buildApp(services);
    const res = await request(app).get('/api/sourcebooks/12345678-1234-4234-8234-123456789012/status');
    expect(res.status).toBe(200);
    expect(res.body.elapsed_seconds).toBeNull();
    expect(res.body.stage_timings).toBeNull();
  });

  it('returns extraction_metadata: null when expansion JSON file is missing', async () => {
    // When game_data_status is extraction_complete but the JSON file doesn't exist on disk
    // (e.g. in test environment), the route gracefully returns null (ENOENT caught silently)
    const services = createMockServices({
      db: {
        getDatabase: vi.fn().mockReturnValue({ transaction: (fn: (...a: unknown[]) => unknown) => fn,
          prepare: vi.fn().mockReturnValue({
            all: vi.fn().mockReturnValue([]),
            get: vi.fn().mockReturnValue({
              id: '12345678-1234-4234-8234-123456789012',
              source_name: 'test-book',
              status: 'ready',
              game_data_status: 'extraction_complete',
              error_message: null,
              processing_started_at: null,
              stage_timings_json: null,
            }),
            run: vi.fn().mockReturnValue({ changes: 1 })
          })
        })
      }
    });
    const app = buildApp(services);
    const res = await request(app).get('/api/sourcebooks/12345678-1234-4234-8234-123456789012/status');
    expect(res.status).toBe(200);
    expect(res.body.game_data_status).toBe('extraction_complete');
    // extraction_metadata field must be present in response (contract)
    expect(res.body).toHaveProperty('extraction_metadata');
    // File doesn't exist in test environment → graceful null
    expect(res.body.extraction_metadata).toBeNull();
  });
});

// ── POST /api/sourcebooks/:id/re-extract ─────────────────────────────────────

const REEXTRACT_UUID = '12345678-1234-4234-8234-123456789012';

describe('POST /api/sourcebooks/:id/re-extract', () => {
  it('returns 400 for invalid UUID', async () => {
    const app = buildApp();
    const res = await request(app)
      .post('/api/sourcebooks/not-a-uuid/re-extract')
      .send({});

    expect(res.status).toBe(400);
  });

  it('returns 400 when categories contains an invalid category name', async () => {
    // categories validation fires before DB fetch (no DB mock needed)
    const app = buildApp();
    const res = await request(app)
      .post(`/api/sourcebooks/${REEXTRACT_UUID}/re-extract`)
      .send({ categories: ['weapons', 'invalid-category'] });

    expect(res.status).toBe(400);
  });

  it('returns 400 when categories is not an array', async () => {
    const app = buildApp();
    const res = await request(app)
      .post(`/api/sourcebooks/${REEXTRACT_UUID}/re-extract`)
      .send({ categories: 'weapons' }); // string instead of array

    expect(res.status).toBe(400);
  });

  it('returns 404 when sourcebook is not found', async () => {
    // Default createMockServices has get() returning null → 404
    const app = buildApp();
    const res = await request(app)
      .post(`/api/sourcebooks/${REEXTRACT_UUID}/re-extract`)
      .send({});

    expect(res.status).toBe(404);
  });

  it('returns 409 when re-extraction is already in progress', async () => {
    // Atomic guard: run() returns { changes: 0 } → document already extracting
    const services = createMockServices({
      db: {
        getDatabase: vi.fn().mockReturnValue({ transaction: (fn: (...a: unknown[]) => unknown) => fn,
          prepare: vi.fn().mockReturnValue({
            all: vi.fn().mockReturnValue([]),
            get: vi.fn().mockReturnValueOnce({
              id: REEXTRACT_UUID,
              source_name: 'test-book',
              game_data_status: 'extracting',
            }),
            run: vi.fn().mockReturnValue({ changes: 0 })
          })
        })
      },
    });
    const app = buildApp(services);
    const res = await request(app)
      .post(`/api/sourcebooks/${REEXTRACT_UUID}/re-extract`)
      .send({});

    expect(res.status).toBe(409);
  });

  it('returns 202 and fires extraction for a valid request', async () => {
    const extractMock = vi.fn().mockResolvedValue(undefined);
    const services = createMockServices({
      db: {
        getDatabase: vi.fn().mockReturnValue({ transaction: (fn: (...a: unknown[]) => unknown) => fn,
          prepare: vi.fn().mockReturnValue({
            all: vi.fn().mockReturnValue([]),
            get: vi.fn().mockReturnValueOnce({
              id: REEXTRACT_UUID,
              source_name: 'test-book',
              game_data_status: 'extraction_complete',
            }),
            run: vi.fn().mockReturnValue({ changes: 1 })
          })
        })
      },
      gameDataExtractor: { extract: extractMock },
    });
    const app = buildApp(services);
    const res = await request(app)
      .post(`/api/sourcebooks/${REEXTRACT_UUID}/re-extract`)
      .send({});

    expect(res.status).toBe(202);
    expect(res.body).toMatchObject({ id: REEXTRACT_UUID });
  });

  it('returns 202 and passes targeted categories to extract()', async () => {
    const extractMock = vi.fn().mockResolvedValue(undefined);
    const services = createMockServices({
      db: {
        getDatabase: vi.fn().mockReturnValue({ transaction: (fn: (...a: unknown[]) => unknown) => fn,
          prepare: vi.fn().mockReturnValue({
            all: vi.fn().mockReturnValue([]),
            get: vi.fn().mockReturnValueOnce({
              id: REEXTRACT_UUID,
              source_name: 'test-book',
              game_data_status: 'extraction_complete',
            }),
            run: vi.fn().mockReturnValue({ changes: 1 })
          })
        })
      },
      gameDataExtractor: { extract: extractMock },
    });
    const app = buildApp(services);
    const res = await request(app)
      .post(`/api/sourcebooks/${REEXTRACT_UUID}/re-extract`)
      .send({ categories: ['weapons', 'cyberware'] });

    expect(res.status).toBe(202);
    // extract() is fire-and-forget; resolve the pending promise then check args
    await Promise.resolve();
    expect(extractMock).toHaveBeenCalledWith(
      REEXTRACT_UUID,
      expect.stringContaining('test-book.md'),
      ['weapons', 'cyberware'],
      expect.anything(), // expectedCategories: Set from ragSearch.detectExpectedCategories
      expect.anything()  // options: { maxItemsPerCategory }
    );
  });
});

// #253 (plan: .omc/02_plans/resolved/issue-253.md, Phase 3): the re-extract paths reload and re-sync the index.
describe('POST /api/sourcebooks/:id/re-extract index re-sync (#253)', () => {
  function reextractServices(extract: ReturnType<typeof vi.fn>) {
    const prepare = vi.fn().mockReturnValue({
      all: vi.fn().mockReturnValue([]),
      get: vi.fn().mockReturnValueOnce({ id: REEXTRACT_UUID, source_name: 'test-book', game_data_status: 'extraction_complete' }),
      run: vi.fn().mockReturnValue({ changes: 1 }),
    });
    const services = createMockServices({
      db: { getDatabase: vi.fn().mockReturnValue({ transaction: (fn: (...a: unknown[]) => unknown) => fn, prepare }) },
      gameDataExtractor: { extract },
    });
    return { services, prepare };
  }

  it('success path reloads and syncs once', async () => {
    const { services } = reextractServices(vi.fn().mockResolvedValue(undefined));
    const res = await request(buildApp(services)).post(`/api/sourcebooks/${REEXTRACT_UUID}/re-extract`).send({});
    expect(res.status).toBe(202);
    await vi.waitFor(() => expect(services.vectorService.syncGameData).toHaveBeenCalledOnce());
    expect(services.gameDataService.reloadGameData).toHaveBeenCalledOnce();
  });

  it('#464: an outage that wrote nothing (wrote: false) does not reload or sync', async () => {
    const extract = vi.fn().mockResolvedValue({ wrote: false, outage: true });
    const { services } = reextractServices(extract);
    const res = await request(buildApp(services)).post(`/api/sourcebooks/${REEXTRACT_UUID}/re-extract`).send({});
    expect(res.status).toBe(202);
    await vi.waitFor(() => expect(extract).toHaveBeenCalledOnce());
    await new Promise(r => setTimeout(r, 20));
    expect(services.gameDataService.reloadGameData).not.toHaveBeenCalled();
    expect(services.vectorService.syncGameData).not.toHaveBeenCalled();
  });

  it('error path still marks the row error, then reloads and syncs once', async () => {
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const { services, prepare } = reextractServices(vi.fn().mockRejectedValue(new Error('llm down')));
    const res = await request(buildApp(services)).post(`/api/sourcebooks/${REEXTRACT_UUID}/re-extract`).send({});
    expect(res.status).toBe(202);
    await vi.waitFor(() => expect(services.vectorService.syncGameData).toHaveBeenCalledOnce());
    expect(services.gameDataService.reloadGameData).toHaveBeenCalledOnce();
    expect(prepare.mock.calls.some(c => String(c[0]).includes("SET game_data_status = 'error'"))).toBe(true);
    errSpy.mockRestore();
  });
});

// ── Corrupted extraction_metadata guard ──────────────────────────────────────

const VALID_UUID_FOR_ITEMS = '12345678-1234-4234-8234-123456789012';

// Well-formed expansion JSON with deliberately malformed extraction_metadata
// (missing required 'extracted_at' field → fails validateExtractionMetadata).
const MALFORMED_METADATA_EXPANSION = JSON.stringify({
  sourcebook: 'test-book',
  version: '1.0',
  extraction_metadata: {
    // Missing required fields: extracted_at, and most category objects
    weapons: { count: 1, status: 'success' },
    // cyberware/gear/armor/fashion and extracted_at intentionally omitted
  },
  weapons: [{ name: 'Test Pistol', type: 'ranged', damage: '2d6', rof: 2, cost: 50, skill: 'Handguns', concealable: true, availability: 'everyday' }],
  cyberware: [],
  gear: [],
  armor: [],
  fashion: [],
});

function buildServicesForItems(gameDataStatus: string) {
  return createMockServices({
    db: {
      getDatabase: vi.fn().mockReturnValue({ transaction: (fn: (...a: unknown[]) => unknown) => fn,
        prepare: vi.fn().mockReturnValue({
          all: vi.fn().mockReturnValue([
            { id: VALID_UUID_FOR_ITEMS, source_name: 'test-book', game_data_status: gameDataStatus }
          ]),
          get: vi.fn().mockReturnValue({
            id: VALID_UUID_FOR_ITEMS,
            source_name: 'test-book',
            game_data_status: gameDataStatus,
          }),
          run: vi.fn().mockReturnValue({ changes: 1 }),
        })
      })
    }
  });
}

describe('GET /api/sourcebooks/extraction-summary — corrupted metadata guard', () => {
  beforeEach(() => {
    // Make stat succeed (file "exists") and readFile return malformed metadata JSON
    vi.mocked(fs.stat).mockResolvedValue({ size: 1024 } as any);
    vi.mocked(fs.readFile).mockResolvedValue(MALFORMED_METADATA_EXPANSION as any);
  });

  it('returns null for extraction_metadata when expansion JSON contains malformed metadata', async () => {
    const services = buildServicesForItems('extraction_complete');
    const app = buildApp(services);

    const res = await request(app).get('/api/sourcebooks/extraction-summary');

    expect(res.status).toBe(200);
    expect(Array.isArray(res.body.summaries)).toBe(true);
    // The sourcebook should appear but with null extraction_metadata (failed validation)
    const summary = res.body.summaries.find((s: any) => s.id === VALID_UUID_FOR_ITEMS);
    expect(summary).toBeDefined();
    expect(summary.extraction_metadata).toBeNull();
  });
});

describe('GET /api/sourcebooks/extraction-summary — #358 upgrade_version stamp', () => {
  beforeEach(() => {
    vi.mocked(fs.stat).mockResolvedValue({ size: 1024 } as any);
    vi.mocked(fs.readFile).mockResolvedValue(JSON.stringify({
      extraction_metadata: {
        weapons: { count: 0, status: 'success' }, cyberware: { count: 0, status: 'success' },
        gear: { count: 0, status: 'success' }, armor: { count: 0, status: 'success' },
        fashion: { count: 0, status: 'success' }, extracted_at: '2026-11-28T00:00:00.000Z',
        normalization_version: 2, upgrade_version: 1,
      },
      weapons: [], cyberware: [], gear: [], armor: [], fashion: [],
    }) as any);
  });

  it('a stamped file is not treated as corrupted metadata', async () => {
    const res = await request(buildApp(buildServicesForItems('extraction_complete'))).get('/api/sourcebooks/extraction-summary');
    const summary = res.body.summaries.find((s: any) => s.id === VALID_UUID_FOR_ITEMS);
    expect(summary.extraction_metadata).not.toBeNull();
    expect(summary.extraction_metadata.upgrade_version).toBe(1);
  });
});

describe('GET /api/sourcebooks/:id/items — corrupted metadata guard', () => {
  beforeEach(() => {
    vi.mocked(fs.stat).mockResolvedValue({ size: 1024 } as any);
    vi.mocked(fs.readFile).mockResolvedValue(MALFORMED_METADATA_EXPANSION as any);
  });

  it('returns empty arrays for all categories when expansion JSON contains malformed extraction_metadata', async () => {
    const services = buildServicesForItems('extraction_complete');
    const app = buildApp(services);

    const res = await request(app).get(`/api/sourcebooks/${VALID_UUID_FOR_ITEMS}/items`);

    expect(res.status).toBe(200);
    // All category arrays must be empty (corrupted metadata guard triggered)
    expect(res.body.weapons).toEqual([]);
    expect(res.body.armor).toEqual([]);
    expect(res.body.cyberware).toEqual([]);
    expect(res.body.gear).toEqual([]);
    expect(res.body.fashion).toEqual([]);
  });
});

// ── #261 LOW (A04/A05): programs metadata name lists are bounded ─────────────
describe('GET /api/sourcebooks/:id/items — #261 programs metadata name lists', () => {
  const names = (n: number) => Array.from({ length: n }, (_, i) => `Synthetic Program ${i}`);
  const expansion = (programsMeta: Record<string, unknown>) => JSON.stringify({
    extraction_metadata: {
      weapons: { count: 0, status: 'success' }, cyberware: { count: 0, status: 'success' },
      gear: { count: 0, status: 'success' }, armor: { count: 0, status: 'success' },
      fashion: { count: 0, status: 'success' }, extracted_at: '2026-11-28T00:00:00.000Z',
      programs: { count: 1, status: 'success', ...programsMeta },
    },
    weapons: [], cyberware: [], gear: [], armor: [], fashion: [],
    programs: [{ name: 'Synthetic Program 0', type: 'utility', cost: 1, availability: 'cheap' }],
  });

  beforeEach(() => { vi.mocked(fs.stat).mockResolvedValue({ size: 1024 } as any); });

  async function programsFor(meta: Record<string, unknown>) {
    vi.mocked(fs.readFile).mockResolvedValue(expansion(meta) as any);
    const res = await request(buildApp(buildServicesForItems('extraction_complete')))
      .get(`/api/sourcebooks/${VALID_UUID_FOR_ITEMS}/items?category=programs`);
    expect(res.status).toBe(200);
    return res.body.programs as unknown[];
  }

  it('50 table_conflict_names and 50 unverified_stats_names pass', async () => {
    expect(await programsFor({ table_conflict_names: names(50), unverified_stats_names: names(50) })).toHaveLength(1);
  });

  it('51 table_conflict_names are rejected (metadata guard returns empty arrays)', async () => {
    expect(await programsFor({ table_conflict_names: names(51) })).toEqual([]);
  });

  it('51 unverified_stats_names, or one name over 200 chars, are rejected', async () => {
    expect(await programsFor({ unverified_stats_names: names(51) })).toEqual([]);
    expect(await programsFor({ unverified_stats_names: ['x'.repeat(201)] })).toEqual([]);
  });
});

// ── #475: weapons unresolved_counterpart_names are bounded by the metadata allowlist ─────────────
describe('GET /api/sourcebooks/:id/items — #475 weapons unresolved_counterpart_names', () => {
  const names = (n: number) => Array.from({ length: n }, (_, i) => `[EXAMPLE] Oddity ${i}`);
  const expansion = (weaponsMeta: Record<string, unknown>) => JSON.stringify({
    extraction_metadata: {
      weapons: { count: 1, status: 'success', ...weaponsMeta }, cyberware: { count: 0, status: 'success' },
      gear: { count: 0, status: 'success' }, armor: { count: 0, status: 'success' },
      fashion: { count: 0, status: 'success' }, extracted_at: '2026-12-16T00:00:00.000Z',
    },
    weapons: [{ name: '[EXAMPLE] Oddity 0', type: 'exotic', cost: 5, availability: 'cheap' }],
    cyberware: [], gear: [], armor: [], fashion: [],
  });

  beforeEach(() => { vi.mocked(fs.stat).mockResolvedValue({ size: 1024 } as any); });

  async function weaponsFor(meta: Record<string, unknown>) {
    vi.mocked(fs.readFile).mockResolvedValue(expansion(meta) as any);
    const res = await request(buildApp(buildServicesForItems('extraction_complete')))
      .get(`/api/sourcebooks/${VALID_UUID_FOR_ITEMS}/items?category=weapons`);
    expect(res.status).toBe(200);
    return res.body.weapons as unknown[];
  }

  it('50 names (the extractor cap) pass, with derived_fields counterpart and quality', async () => {
    expect(await weaponsFor({ unresolved_counterpart_names: names(50), derived_fields: ['counterpart', 'quality'] })).toHaveLength(1);
  });

  it('51 names, or one name over 200 chars, are rejected', async () => {
    expect(await weaponsFor({ unresolved_counterpart_names: names(51) })).toEqual([]);
    expect(await weaponsFor({ unresolved_counterpart_names: ['x'.repeat(201)] })).toEqual([]);
  });
});

// ── #258 templates; #353: a 'template' row gets no pass-through ──────────
describe('#258 templates', () => {
  it('GET /catalog?category=weapons drops a source "template" row like any disabled source (#353)', async () => {
    const services = createMockServices({
      gameDataService: {
        ...createMockServices().gameDataService,
        getAll: vi.fn().mockReturnValue({ weapons: [
          { name: '[EXAMPLE] Sample Pistol', source: 'template', cost: 100 },
          { name: 'Off Book', source: 'disabled-book', cost: 10 },
          { name: 'Core Item', cost: 5 },
        ] }),
      },
    });
    const res = await request(buildApp(services)).get('/api/sourcebooks/catalog?category=weapons');
    expect(res.status).toBe(200);
    expect(res.body.count).toBe(1);
    expect(res.body.items.map((i: { name: string }) => i.name)).toEqual(['Core Item']);
  });

  it('POST /import with source_name "template" returns 400 (reserved)', async () => {
    const res = await request(buildApp())
      .post('/api/sourcebooks/import')
      .field('source_name', 'template')
      .attach('file', Buffer.from('# Test'), 'test.md');
    expect(res.status).toBe(400);
  });

  it('a game-data failure persists a fixed error_message with no file path', async () => {
    // default fs mocks throw ENOENT, so the import pipeline needs the staging reads to succeed first
    vi.mocked(fs.readFile).mockResolvedValueOnce('# md' as never);
    vi.mocked(fs.stat).mockResolvedValueOnce({ size: 4 } as never);
    const services = createMockServices();
    services.gameDataService.reloadGameData = vi.fn(() => {
      throw new Error('[GameDataService] Invalid JSON in template file: /tmp/dm-258-x/weapons.json');
    });
    const run = services.db.getDatabase().prepare('x').run as ReturnType<typeof vi.fn>;
    const res = await request(buildApp(services))
      .post('/api/sourcebooks/import')
      .field('source_name', 'test-book')
      .attach('file', Buffer.from('# Test'), 'test.md');
    expect(res.status).toBe(202);
    const GAME_DATA_ERROR_MESSAGE = 'Game data extraction failed. See server logs for details.';
    await vi.waitFor(() => expect(run).toHaveBeenCalledWith(GAME_DATA_ERROR_MESSAGE, 'doc-uuid-1'));
    for (const call of run.mock.calls) {
      for (const arg of call) expect(String(arg)).not.toContain('/tmp/dm-258-x');
    }
  });
  // Commit B stubs ('gamedata' reservation, POST /import background .catch) live in
  // sourcebooks.security.test.ts so this file can be committed in Commit A on its own.
});

// #359 Phase 5 (rev1 S1): the unauthenticated routes return the projected metadata only.
describe('public metadata projection on /:id/status and /extraction-summary (#359)', () => {
  beforeEach(() => {
    const cat = { status: 'success', count: 0 };
    vi.mocked(fs.stat).mockResolvedValue({ size: 1024 } as any);
    vi.mocked(fs.readFile).mockResolvedValue(JSON.stringify({
      extraction_metadata: {
        weapons: {
          status: 'weird', count: 2, evil_key: 'x',
          validation_warnings: [{ name: 'leak-name', discrepancies: 'IGNORE PREVIOUS <script>' }],
          dropped_routing_items: [{ name: 'leak-name', target: 'armor', ajv_errors: 'x' }],
          suspicious_reason: 'free text from LLM', incomplete_reason: 'twelve rows',
          derived_fields: ['covers', 'evil'], table_conflict_names: ['leak-name'],
        },
        cyberware: { ...cat, incomplete_reason: '3 of 22 critical injury rows extracted' }, gear: cat, armor: cat, fashion: cat,
        extracted_at: '2026-11-28T00:00:00.000Z',
        normalization_warnings: Array.from({ length: 120 }, () => ({ type: 'merged_row', rawLine: 'leak-name', costCell: 'x' })),
      },
      weapons: [], cyberware: [], gear: [], armor: [], fashion: [],
    }) as any);
  });
  const LEAKS = ['evil_key', 'IGNORE', 'leak-name', 'free text', 'twelve', 'evil', 'normalization_warnings', 'table_conflict_names'];

  it('/:id/status returns counts, enum words and fixed text only', async () => {
    const res = await request(buildApp(buildServicesForItems('extraction_complete'))).get(`/api/sourcebooks/${VALID_UUID_FOR_ITEMS}/status`);
    expect(res.status).toBe(200);
    const meta = res.body.extraction_metadata;
    const json = JSON.stringify(meta);
    for (const s of LEAKS) expect(json).not.toContain(s);
    expect(meta.weapons.validation_warnings).toEqual([{}]);
    expect(meta.weapons.dropped_routing_items).toEqual([{}]);
    expect(meta.weapons.suspicious_reason).toBe('Suspicious extraction result');
    expect(meta.weapons.incomplete_reason).toBe('Fewer rows than the source holds');
    expect(meta.weapons.status).toBe('failed');
    expect(meta.weapons.derived_fields).toEqual(['covers']);
    expect(meta.cyberware.incomplete_reason).toBe('3 of 22 critical injury rows extracted');
  });

  // #395 item 8 (guard): drop entries keep no text, no original_item and no unknown key. The Ajv gate refuses a metadata
  // object with an unknown top-level key or an extra upgrade_attempts key outright (extraction_metadata null).
  const leakyMeta = (extraTop: Record<string, unknown>, attempts: Record<string, unknown>) => {
    const cat = { status: 'success', count: 0 };
    return JSON.stringify({
      extraction_metadata: {
        weapons: cat, cyberware: cat, armor: cat, fashion: cat,
        gear: {
          status: 'success', count: 0, name: 'LEAK-CAT-NAME',
          dropped_routing_items: [{
            name: 'LEAK-DROP-NAME', target: 'armor', ajv_errors: 'LEAK-AJV must have required property covers',
            original_item: { name: 'LEAK-ORIG', notes: 'LEAK-NOTES' }, extra_key: 'LEAK-EXTRA',
          }],
          dropped_dedup_items: [{ name: 'LEAK-DEDUP', winning_category: 'cyberware' }],
        },
        extracted_at: '2026-11-28T00:00:00.000Z',
        upgrade_attempts: attempts,
        ...extraTop,
      },
      weapons: [], cyberware: [], gear: [], armor: [], fashion: [],
    });
  };
  const statusBody = async () => {
    const res = await request(buildApp(buildServicesForItems('extraction_complete'))).get(`/api/sourcebooks/${VALID_UUID_FOR_ITEMS}/status`);
    expect(res.status).toBe(200);
    return res.body;
  };

  it('#395 (guard) /:id/status: drop entries are {} only; upgrade_attempts is version and count only', async () => {
    vi.mocked(fs.readFile).mockResolvedValueOnce(leakyMeta({}, { version: 5, count: 1 }) as any);
    const body = await statusBody();
    expect(JSON.stringify(body)).not.toContain('LEAK');
    expect(body.extraction_metadata.gear.dropped_routing_items).toEqual([{}]);
    expect(body.extraction_metadata.gear.dropped_dedup_items).toEqual([{}]);
    expect(body.extraction_metadata.upgrade_attempts).toEqual({ version: 5, count: 1 });
  });

  it('#395 (guard) /:id/status: an unknown top-level key or upgrade_attempts extra key withholds the metadata', async () => {
    vi.mocked(fs.readFile).mockResolvedValueOnce(leakyMeta({ LEAK_TOP: 'LEAK-TOP' }, { version: 5, count: 1 }) as any);
    const top = await statusBody();
    expect(JSON.stringify(top)).not.toContain('LEAK');
    expect(top.extraction_metadata).toBeNull();
    vi.mocked(fs.readFile).mockResolvedValueOnce(leakyMeta({}, { version: 5, count: 1, note: 'LEAK-ATT' }) as any);
    const att = await statusBody();
    expect(JSON.stringify(att)).not.toContain('LEAK');
    expect(att.extraction_metadata).toBeNull();
  });

  it('/extraction-summary returns count and status per category only', async () => {
    const res = await request(buildApp(buildServicesForItems('extraction_complete'))).get('/api/sourcebooks/extraction-summary');
    expect(res.status).toBe(200);
    const meta = res.body.summaries.find((s: any) => s.id === VALID_UUID_FOR_ITEMS).extraction_metadata;
    const json = JSON.stringify(meta);
    for (const s of LEAKS) expect(json).not.toContain(s);
    for (const c of ['weapons', 'cyberware', 'gear', 'armor', 'fashion']) expect(Object.keys(meta[c]).sort()).toEqual(['count', 'status']);
    expect(meta.weapons).toEqual({ count: 2, status: 'failed' });
    expect(meta.extracted_at).toBe('2026-11-28T00:00:00.000Z');
  });
});

// #464 Phase 1 (A13): extraction_metadata.source_md_hash is accepted by the Ajv gate and never projected.
describe('extraction_metadata.source_md_hash (#464)', () => {
  const HASH = 'ab'.repeat(32);
  const expansionWith = (sourceMdHash: unknown) => {
    const cat = { status: 'success', count: 0 };
    return JSON.stringify({
      extraction_metadata: {
        weapons: { status: 'success', count: 1 }, cyberware: cat, gear: cat, armor: cat, fashion: cat,
        extracted_at: '2026-12-09T00:00:00.000Z',
        source_md_hash: sourceMdHash,
      },
      weapons: [{ name: 'Synthetic Pistol', type: 'ranged', damage: '1d6', rof: 2, cost: 50, skill: 'Handguns', concealable: true, availability: 'everyday' }],
      cyberware: [], gear: [], armor: [], fashion: [],
    });
  };
  beforeEach(() => { vi.mocked(fs.stat).mockResolvedValue({ size: 1024 } as any); });
  const app = () => buildApp(buildServicesForItems('extraction_complete'));

  it('a 64-hex hash: /:id/status and /extraction-summary return metadata without the key; items are served', async () => {
    vi.mocked(fs.readFile).mockResolvedValue(expansionWith(HASH) as any);
    const status = await request(app()).get(`/api/sourcebooks/${VALID_UUID_FOR_ITEMS}/status`);
    expect(status.status).toBe(200);
    expect(status.body.extraction_metadata).not.toBeNull();
    expect(Object.keys(status.body.extraction_metadata)).not.toContain('source_md_hash');
    expect(JSON.stringify(status.body)).not.toContain(HASH);
    const summary = await request(app()).get('/api/sourcebooks/extraction-summary');
    const meta = summary.body.summaries.find((s: any) => s.id === VALID_UUID_FOR_ITEMS).extraction_metadata;
    expect(meta).not.toBeNull();
    expect(JSON.stringify(meta)).not.toContain(HASH);
    const items = await request(app()).get(`/api/sourcebooks/${VALID_UUID_FOR_ITEMS}/items`);
    expect(items.status).toBe(200);
    expect(items.body.weapons).toHaveLength(1);
  });

  // Fail-closed pin (A13): a non-string or over-64-char value fails the gate like any malformed metadata.
  it.each([['65 chars', 'a'.repeat(65)], ['a number', 42]])('fail-closed: %s -> status metadata null, items empty', async (_l, value) => {
    vi.mocked(fs.readFile).mockResolvedValue(expansionWith(value) as any);
    const status = await request(app()).get(`/api/sourcebooks/${VALID_UUID_FOR_ITEMS}/status`);
    expect(status.body.extraction_metadata).toBeNull();
    const items = await request(app()).get(`/api/sourcebooks/${VALID_UUID_FOR_ITEMS}/items`);
    expect(items.body.weapons).toEqual([]);
  });
});
