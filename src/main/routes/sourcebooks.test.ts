import { describe, it, expect, vi, beforeEach } from 'vitest';
import request from 'supertest';
import express from 'express';

// Mock pdf converter factory before importing the route
vi.mock('../services/pdf/index.js', () => ({
  createPdfConverter: vi.fn().mockResolvedValue({
    convert: vi.fn().mockResolvedValue('# Mocked Markdown\n\nContent here.')
  })
}));

// Import after mocks
import sourcebookRoutes from './sourcebooks.js';

function createMockServices(overrides = {}) {
  return {
    db: {
      getDatabase: vi.fn().mockReturnValue({
        prepare: vi.fn().mockReturnValue({
          all: vi.fn().mockReturnValue([]),
          get: vi.fn().mockReturnValue(null),
          run: vi.fn()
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
      vectorizeDocument: vi.fn().mockResolvedValue(undefined)
    },
    gameDataService: {
      getWeapons: vi.fn().mockReturnValue([{ name: 'Pistol' }]),
      getArmor: vi.fn().mockReturnValue([]),
      getCyberware: vi.fn().mockReturnValue([]),
      getGear: vi.fn().mockReturnValue([]),
      getFashion: vi.fn().mockReturnValue([]),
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
  it('returns 202 with sourcebook_id and processing status', async () => {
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
    expect(typeof res.body.sourcebook_id).toBe('string');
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
        getDatabase: vi.fn().mockReturnValue({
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

  it('returns game_data_status=error on partial failure (RAG ok, GameData failed)', async () => {
    const services = createMockServices({
      db: {
        getDatabase: vi.fn().mockReturnValue({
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
        getDatabase: vi.fn().mockReturnValue({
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
        getDatabase: vi.fn().mockReturnValue({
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
        getDatabase: vi.fn().mockReturnValue({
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
            run: vi.fn()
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
});
