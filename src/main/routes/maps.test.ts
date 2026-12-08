// #50 Phase 3 (plan .omc/02_plans/resolved/issue-50.md "Maps API", Security Success Criteria S6-S8): /api/maps.
// Expected values come from the plan, not from the code. Harness: the real app (`server.ts`), real SQLite in the
// per-file DATA_DIR (vitest.setup.ts), vector search stubbed, HyDE/decomposition spied. Fixtures are synthetic.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { randomUUID } from 'crypto';
import fs from 'fs';
import path from 'path';
import request from 'supertest';
import express from 'express';
import { app, db, ragSearch, vectorService } from '../server.js';
import { MAPS_DIR } from '../services/sourcebooks/importPipeline.js';
import { mapPngPath } from '../services/maps/mapStore.js';

const hex = (c: string): string => c.repeat(64);
const PNG_BYTES = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  Buffer.from('synthetic png body for the maps route test'),
]);

let seq = 0;
function addDoc(opts: { sourceName?: string; status?: string; enabled?: 0 | 1; sha?: string } = {}): { id: string; sha: string } {
  const id = randomUUID();
  const sha = opts.sha ?? (++seq).toString(16).padStart(64, '0');
  db.getDatabase().prepare(`INSERT INTO documents (id, scope, source_name, filename, file_hash, uploaded_at, status, enabled,
    pdf_source_hash) VALUES (?, 'global', ?, ?, ?, '2026-01-01', ?, ?, ?)`)
    .run(id, opts.sourceName ?? `book-${seq}`, 'book.pdf', `h-${id}`, opts.status ?? 'ready', opts.enabled ?? 1, sha);
  return { id, sha };
}
function addMap(docId: string, regionId: string, opts: {
  title?: string; page?: number; labels?: string[]; status?: string; markers?: unknown[];
} = {}): void {
  db.getDatabase().prepare(`INSERT INTO document_maps (document_id, region_id, page, title, labels_json, markers_json,
    image_status, attempts, width, height, render_version) VALUES (?, ?, ?, ?, ?, ?, ?, 0, 625, 417, 1)`)
    .run(docId, regionId, opts.page ?? 29, opts.title ?? 'NIGHT CITY', JSON.stringify(opts.labels ?? []),
      JSON.stringify(opts.markers ?? []), opts.status ?? 'ready');
}
function addLinkedChunk(docId: string, regionId: string, content: string): void {
  const chunkId = randomUUID();
  db.getDatabase().prepare(`INSERT INTO text_chunks (id, document_id, chunk_index, content, page_start, page_end, token_count)
    VALUES (?, ?, (SELECT COUNT(*) FROM text_chunks WHERE document_id = ?), ?, 1, 1, 5)`).run(chunkId, docId, docId, content);
  db.getDatabase().prepare('INSERT INTO chunk_regions (chunk_id, document_id, region_id) VALUES (?, ?, ?)').run(chunkId, docId, regionId);
}
function writePng(sha: string, regionId: string, bytes: Buffer = PNG_BYTES): void {
  const p = mapPngPath(MAPS_DIR, sha, regionId);
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, bytes);
}

type Spyable = { expand: (q: string) => Promise<string> };
type Decomposable = { decompose: (q: string) => Promise<string[]> };
const internals = ragSearch as unknown as { hydeService: Spyable; decompositionService: Decomposable };

beforeEach(() => {
  // Chroma is unreachable in tests: answer every vector query with no hits at once.
  vi.spyOn(vectorService, 'search').mockResolvedValue([]);
});
afterEach(() => {
  vi.restoreAllMocks();
});

describe('/api/maps validation (#50 Phase 3, S6, S7)', () => {
  it('answers 400 for a non-UUID document id or a non-hex region id (detail and image)', async () => {
    const { id } = addDoc();
    for (const url of [
      `/api/maps/not-a-uuid/${hex('a')}`,
      `/api/maps/${id}/xyz`,
      `/api/maps/${id}/${hex('A')}`,
      `/api/maps/${id}/${'a'.repeat(63)}`,
      `/api/maps/not-a-uuid/${hex('a')}/image`,
      `/api/maps/${id}/${'a'.repeat(65)}/image`,
    ]) {
      const res = await request(app).get(url);
      expect(res.status, url).toBe(400);
    }
  });

  it('answers 400 for non-string q / document_id / limit before any retrieval call', async () => {
    const retrieve = vi.spyOn(ragSearch, 'mapRetrieve');
    for (const qs of ['q=a&q=b', 'q[x]=1', 'document_id[]=x', 'limit=1&limit=2', 'limit[a]=1']) {
      const res = await request(app).get(`/api/maps?${qs}`);
      expect(res.status, qs).toBe(400);
      expect(res.body).toEqual({ error: expect.any(String) });
    }
    expect(retrieve).not.toHaveBeenCalled();
  });

  it('answers 400 for a limit outside 1..200 or not a decimal integer; accepts 1 and 200', async () => {
    for (const limit of ['-1', 'abc', '100000', '0', '201', '1.5', '', '1e2', ' 5']) {
      const res = await request(app).get('/api/maps').query({ limit });
      expect(res.status, `limit=${limit}`).toBe(400);
    }
    expect((await request(app).get('/api/maps?limit=200')).status).toBe(200);
    expect((await request(app).get('/api/maps?limit=1')).status).toBe(200);
  });

  it('answers 400 for a non-UUID document_id and for a q longer than 200 chars', async () => {
    expect((await request(app).get('/api/maps?document_id=nope')).status).toBe(400);
    expect((await request(app).get('/api/maps').query({ q: 'x'.repeat(201) })).status).toBe(400);
  });
});

describe('/api/maps list and detail (#50 Phase 3)', () => {
  it('lists maps of enabled ready books only, filtered by document_id, limit applied, default 50', async () => {
    const a = addDoc({ sourceName: 'list-book' });
    const off = addDoc({ enabled: 0 });
    const err = addDoc({ status: 'error' });
    addMap(a.id, hex('1'), { title: 'ALPHA', page: 3 });
    addMap(a.id, hex('2'), { title: 'BETA', page: 4, status: 'pending' });
    addMap(off.id, hex('3'), { title: 'HIDDEN OFF' });
    addMap(err.id, hex('4'), { title: 'HIDDEN ERR' });

    const res = await request(app).get('/api/maps').query({ document_id: a.id });
    expect(res.status).toBe(200);
    expect(res.body.maps.map((m: { title: string }) => m.title).sort()).toEqual(['ALPHA', 'BETA']);
    expect(res.body.maps.find((m: { title: string }) => m.title === 'ALPHA')).toMatchObject({
      document_id: a.id, region_id: hex('1'), title: 'ALPHA', page: 3, book: 'list-book', image_status: 'ready', width: 625, height: 417,
    });
    expect((await request(app).get('/api/maps').query({ document_id: off.id })).body.maps).toEqual([]);
    const all = (await request(app).get('/api/maps')).body.maps.map((m: { title: string }) => m.title);
    expect(all).not.toContain('HIDDEN OFF');
    expect(all).not.toContain('HIDDEN ERR');
    expect((await request(app).get('/api/maps').query({ document_id: a.id, limit: '1' })).body.maps).toHaveLength(1);

    const many = addDoc();
    for (let i = 0; i < 55; i++) addMap(many.id, (0x1000 + i).toString(16).padStart(64, '0'), { title: `M${i}`, page: i + 1 });
    expect((await request(app).get('/api/maps').query({ document_id: many.id })).body.maps).toHaveLength(50);
  });

  it('returns the detail (title, page, book, labels, markers, image_status, width, height)', async () => {
    const d = addDoc({ sourceName: 'nc2045' });
    addMap(d.id, hex('a'), {
      title: 'NIGHT CITY', page: 29, labels: ['[EXAMPLE] Neon Ward Influence', 'NIGHT CITY'], markers: [{ label: '12', x: 0.5, y: 0.25 }],
    });
    const res = await request(app).get(`/api/maps/${d.id}/${hex('a')}`);
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      document_id: d.id, region_id: hex('a'), title: 'NIGHT CITY', page: 29, book: 'nc2045',
      labels: ['[EXAMPLE] Neon Ward Influence', 'NIGHT CITY'], markers: [{ label: '12', x: 0.5, y: 0.25 }],
      image_status: 'ready', width: 625, height: 417,
    });
  });

  it('answers 404 for an unknown map and for a map of a disabled book', async () => {
    const d = addDoc();
    const off = addDoc({ enabled: 0 });
    addMap(off.id, hex('a'));
    expect((await request(app).get(`/api/maps/${d.id}/${hex('f')}`)).status).toBe(404);
    expect((await request(app).get(`/api/maps/${randomUUID()}/${hex('f')}`)).status).toBe(404);
    const res = await request(app).get(`/api/maps/${off.id}/${hex('a')}`);
    expect(res.status).toBe(404);
    expect(res.body).toEqual({ error: 'Map not found' });
  });
});

describe('/api/maps/:documentId/:regionId/image (#50 Phase 3)', () => {
  it('serves the stored PNG bytes with image/png, nosniff and a private no-cache header (#438 item 5)', async () => {
    const d = addDoc();
    addMap(d.id, hex('a'));
    writePng(d.sha, hex('a'));
    const res = await request(app).get(`/api/maps/${d.id}/${hex('a')}/image`).buffer(true)
      .parse((r, cb) => { const parts: Buffer[] = []; r.on('data', (c: Buffer) => parts.push(c)); r.on('end', () => cb(null, Buffer.concat(parts))); });
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toBe('image/png');
    expect(res.headers['x-content-type-options']).toBe('nosniff');
    expect(res.headers['cache-control']).toBe('private, no-cache');
    expect(Buffer.compare(res.body as Buffer, PNG_BYTES)).toBe(0);
  });

  it('regression guard (#438 item 5): a matching If-None-Match revalidates to 304 with no body', async () => {
    const d = addDoc();
    addMap(d.id, hex('a'));
    writePng(d.sha, hex('a'));
    const url = `/api/maps/${d.id}/${hex('a')}/image`;
    const first = await request(app).get(url);
    expect(first.status).toBe(200);
    const etag = first.headers['etag'];
    expect(typeof etag).toBe('string');
    const second = await request(app).get(url).set('If-None-Match', etag);
    expect(second.status).toBe(304);
    expect(second.text ?? '').toBe('');
  });

  it('regression guard (#438 item 5): a re-rendered PNG gets a new ETag and the old one answers 200', async () => {
    const d = addDoc();
    addMap(d.id, hex('a'));
    writePng(d.sha, hex('a'));
    const url = `/api/maps/${d.id}/${hex('a')}/image`;
    const oldEtag = (await request(app).get(url)).headers['etag'];
    writePng(d.sha, hex('a'), Buffer.concat([PNG_BYTES, Buffer.from(' re-rendered with more bytes')]));
    const p = mapPngPath(MAPS_DIR, d.sha, hex('a'));
    const later = new Date(fs.statSync(p).mtimeMs + 1000);
    fs.utimesSync(p, later, later);
    const res = await request(app).get(url).set('If-None-Match', oldEtag);
    expect(res.status).toBe(200);
    expect(res.headers['etag']).not.toBe(oldEtag);
  });

  it('answers 404 when the row is missing, not ready, the book is disabled or the file is missing', async () => {
    const d = addDoc();
    addMap(d.id, hex('b'), { status: 'pending' });
    writePng(d.sha, hex('b'));
    addMap(d.id, hex('c')); // ready but no file
    const off = addDoc({ enabled: 0 });
    addMap(off.id, hex('a'));
    writePng(off.sha, hex('a'));
    for (const url of [
      `/api/maps/${d.id}/${hex('f')}/image`,
      `/api/maps/${d.id}/${hex('b')}/image`,
      `/api/maps/${d.id}/${hex('c')}/image`,
      `/api/maps/${off.id}/${hex('a')}/image`,
    ]) {
      const res = await request(app).get(url);
      expect(res.status, url).toBe(404);
      expect(res.body).toEqual({ error: 'Map image not found' });
    }
  });
});

describe('/api/maps?q= search (#50 Phase 3, S8)', () => {
  it('makes zero HyDE and decomposition calls on ?q= and finds a map through its linked chunk text', async () => {
    const expand = vi.spyOn(internals.hydeService, 'expand');
    const decompose = vi.spyOn(internals.decompositionService, 'decompose');
    const d = addDoc({ sourceName: 'retrieval-book' });
    addMap(d.id, hex('a'), { title: 'HARBOR DISTRICT', labels: [] });
    addLinkedChunk(d.id, hex('a'), 'the zephyrionquay docks sprawl along the bay');

    const res = await request(app).get('/api/maps?q=zephyrionquay');
    expect(res.status).toBe(200);
    expect(res.body.maps.map((m: { title: string }) => m.title)).toEqual(['HARBOR DISTRICT']);
    expect(expand).toHaveBeenCalledTimes(0);
    expect(decompose).toHaveBeenCalledTimes(0);

    const retrieve = vi.spyOn(ragSearch, 'mapRetrieve');
    await request(app).get('/api/maps?q=Lightning');
    expect(retrieve).toHaveBeenCalledWith('Lightning', 20);
    expect(expand).toHaveBeenCalledTimes(0);
    expect(decompose).toHaveBeenCalledTimes(0);
  });

  it('finds a map by label with q when RAG search throws (LIKE fallback), escaping % and _', async () => {
    vi.spyOn(ragSearch, 'mapRetrieve').mockRejectedValue(new Error('retrieval down'));
    const d = addDoc();
    addMap(d.id, hex('a'), { title: 'NIGHT CITY', labels: ['[EXAMPLE] Neon Ward Influence', 'NIGHT CITY'] });
    addMap(d.id, hex('b'), { title: 'DISCOUNT ROW', labels: ['Prices 50% off'] });
    addMap(d.id, hex('c'), { title: 'FIFTY ROW', labels: ['Prices 50 off'] });
    addMap(d.id, hex('d'), { title: 'SNAKE a_b', labels: [] });
    addMap(d.id, hex('e'), { title: 'SNAKE axb', labels: [] });
    const off = addDoc({ enabled: 0 });
    addMap(off.id, hex('a'), { title: 'OFF', labels: ['[EXAMPLE] Neon Ward Influence'] });

    const titles = async (q: string): Promise<string[]> => {
      const res = await request(app).get('/api/maps').query({ q, document_id: d.id });
      expect(res.status).toBe(200);
      return res.body.maps.map((m: { title: string }) => m.title).sort();
    };
    expect(await titles('Neon Ward')).toEqual(['NIGHT CITY']);
    expect(await titles('50%')).toEqual(['DISCOUNT ROW']);
    expect(await titles('a_b')).toEqual(['SNAKE a_b']);
    const unfiltered = await request(app).get('/api/maps').query({ q: 'Neon Ward' });
    expect(unfiltered.body.maps.map((m: { title: string }) => m.title)).not.toContain('OFF');
  });

  it('matches label text, not the JSON encoding of the label list', async () => {
    vi.spyOn(ragSearch, 'mapRetrieve').mockRejectedValue(new Error('retrieval down'));
    const d = addDoc();
    addMap(d.id, hex('a'), { title: 'TWO LABELS', labels: ['North', 'South'] });
    addMap(d.id, hex('b'), { title: 'QUOTED', labels: ['The "Afterlife" bar', 'C:\\dir'] });
    const titles = async (q: string): Promise<string[]> => {
      const res = await request(app).get('/api/maps').query({ q, document_id: d.id });
      expect(res.status).toBe(200);
      return res.body.maps.map((m: { title: string }) => m.title).sort();
    };
    // `","` and `["` only occur in the JSON encoding, never in a label.
    expect(await titles('","')).toEqual([]);
    expect(await titles('["')).toEqual([]);
    // A label containing `"` or `\` is found by its text (JSON stores them escaped).
    expect(await titles('"Afterlife"')).toEqual(['QUOTED']);
    expect(await titles('C:\\dir')).toEqual(['QUOTED']);
  });
});

describe('/api/maps search limiter (#50 Phase 3, S8)', () => {
  it('answers 429 on the 61st ?q= request in a minute; plain list requests are not counted', async () => {
    // A fresh router so the module-level limiter starts empty (as sourcebooks.security.test.ts does).
    vi.resetModules();
    const { default: mapRoutes } = await import('./maps.js');
    const mini = express();
    mini.use((req, _res, next) => { (req as unknown as { services: unknown }).services = { db, ragSearch }; next(); });
    mini.use('/api/maps', mapRoutes);
    vi.spyOn(ragSearch, 'mapRetrieve').mockResolvedValue([]);

    for (let i = 0; i < 30; i++) expect((await request(mini).get('/api/maps?q=harbor')).status).toBe(200);
    for (let i = 0; i < 70; i++) expect((await request(mini).get('/api/maps')).status).toBe(200);
    for (let i = 0; i < 30; i++) expect((await request(mini).get('/api/maps?q=harbor')).status).toBe(200);
    expect((await request(mini).get('/api/maps?q=harbor')).status).toBe(429);
    expect((await request(mini).get('/api/maps')).status).toBe(200);
    expect((await request(mini).get(`/api/maps/${randomUUID()}/${hex('a')}`)).status).toBe(404);
  }, 60_000);
});
