// #333 Phase 4 (plan .omc/02_plans/resolved/issue-333.md, Phase 4): Audit "Source PDF" and "Conversion" lines.
// Route via supertest on the sourcebooks router (mounted as the server does, harness as sourcebooks.llmAssist.test.ts);
// rows via recoveryRows (src/renderer/pages/auditHelpers.ts). Booleans only. Expected values are literals from the
// plan (signature '1:1:v1.13.0:2:1', recovery version 3, formats 1), never recomputed from the constants.
import { describe, it, expect, vi, beforeAll, beforeEach, afterEach } from 'vitest';
import request from 'supertest';

vi.hoisted(() => {
  process.env.ADMIN_TOKEN = '';
});
import express from 'express';
import fs from 'fs';
import path from 'path';
import { gzipSync } from 'zlib';

import sourcebookRoutes from './sourcebooks.js';
import { DatabaseService } from '../services/database/sqlite.js';
import { DIRS } from '../services/sourcebooks/importPipeline.js';
import { swapPaths } from '../services/sourcebooks/editionSwap.js';
import { markdownFileHash } from '../services/markdown/MarkdownExtractor.js';
import { _resetRegionAssistForTests } from '../services/recovery/llmAssist/queue.js';
import { recoveryRows } from '../../renderer/pages/auditHelpers.js';
import { RECOVERY_VERSION } from '../services/recovery/version.js';

const DATA_DIR = process.env.DATA_DIR!;
const SHA = 'd'.repeat(64);
let db: DatabaseService;
let app: express.Express;
const savedEnv = { PDF_CONVERTER: process.env.PDF_CONVERTER, DOCLING_URL: process.env.DOCLING_URL };

function makeApp(): express.Express {
  const svc = { db };
  const a = express();
  a.use(express.json());
  a.use((req, _res, next) => { (req as unknown as { services: unknown }).services = svc; next(); });
  a.use('/api/sourcebooks', sourcebookRoutes);
  a.use((err: Error & { statusCode?: number }, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
    res.status(err.statusCode ?? 500).json({ error: err.message });
  });
  return a;
}

/**
 * A ready global book. `sidecar: null` writes none (legacy); otherwise a recovery-current sidecar (with its gz)
 * merged with the given fields. `kept` writes `<sha>.pdf` in the PDF store. `sha: null` leaves pdf_source_hash NULL.
 */
function seedBook(name: string, opts: { sidecar?: Record<string, unknown> | null; kept?: boolean; sha?: string | null } = {}): string {
  const id = crypto.randomUUID();
  const sha = opts.sha === undefined ? SHA : opts.sha;
  const md = '# Synthetic\n';
  db.getDatabase().prepare(
    `INSERT INTO documents (id, scope, source_name, filename, file_hash, file_size_bytes, uploaded_at, status, game_data_status, enabled, md_cache_path, pdf_source_hash)
     VALUES (?, 'global', ?, ?, ?, ?, ?, 'ready', 'complete', 1, ?, ?)`,
  ).run(id, name, `${name}.md`, markdownFileHash(md), md.length, new Date().toISOString(), `${name}.md`, sha);
  if (opts.sidecar !== null) {
    const p = swapPaths(DIRS, name);
    const sc = {
      format: 1, pdf_sha256: sha, nonce: 'a1b2c3d4e5f60718', recovery_version: RECOVERY_VERSION, docling_format: 1, textlayer_format: 1,
      md_sha: markdownFileHash(md), counts: {}, hidden_counts: {}, page_box_mismatch_pages: 0, textlayer_status: 'ok',
      partial_reasons: [], compose: 'ok', ...(opts.sidecar ?? {}),
    };
    fs.writeFileSync(p.sidecar.final, JSON.stringify(sc));
    fs.writeFileSync(p.textlayer.final, gzipSync(Buffer.from('{"seeded":true}')));
  }
  if (opts.kept && sha) fs.writeFileSync(path.join(DIRS.pdfDir, `${sha}.pdf`), Buffer.from('%PDF-1.4 synthetic\n%%EOF')); // nosemgrep: path-join-resolve-traversal -- test-only; sha is a test constant under the per-file test dir
  return id;
}

function docRow(id: string): Record<string, unknown> {
  return db.getDatabase().prepare('SELECT * FROM documents WHERE id = ?').get(id) as Record<string, unknown>;
}

function rowText(rows: Array<{ label: string; value: string }>): string[] {
  return rows.map((r) => `${r.label}: ${r.value}`);
}

beforeAll(() => {
  db = new DatabaseService(path.join(DATA_DIR, 'conversionaudit.sqlite'));
});

beforeEach(() => {
  for (const t of ['document_picture_regions', 'document_retrieval_checks', 'text_chunks', 'parent_sections', 'documents']) {
    db.getDatabase().prepare(`DELETE FROM ${t}`).run();
  }
  for (const d of [DIRS.cacheDir, DIRS.pdfDir]) {
    fs.rmSync(d, { recursive: true, force: true });
    fs.mkdirSync(d, { recursive: true });
  }
  _resetRegionAssistForTests();
  process.env.PDF_CONVERTER = 'docling-http';
  delete process.env.DOCLING_URL;
  app = makeApp();
});

afterEach(() => {
  for (const [k, v] of Object.entries(savedEnv)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
});

describe('#333 P4 recovery route and Audit rows', () => {
  it("a book with a sidecar and no <sha>.pdf -> source_pdf_kept false, row unchanged; recoveryRows has 'Source PDF' = 'not kept (no re-conversion needed from you)' and no 'Conversion' row", async () => {
    const id = seedBook('nopdf', { sidecar: { converter_version: 0 } });
    const before = docRow(id);
    const res = await request(app).get(`/api/sourcebooks/${id}/recovery`);
    expect(res.status).toBe(200);
    expect(res.body.source_pdf_kept).toBe(false);
    expect(docRow(id)).toEqual(before);
    const rows = recoveryRows(res.body);
    expect(rows).toContainEqual({ label: 'Source PDF', value: 'not kept (no re-conversion needed from you)' });
    expect(rows.find((r) => r.label === 'Conversion')).toBeUndefined();
  });

  it("a legacy row (pdf_source_hash NULL, recovery not_run) -> source_pdf_kept false; rows = ['Recovery: not run', 'Source PDF: not kept (no re-conversion needed from you)']", async () => {
    const id = seedBook('legacy', { sidecar: null, sha: null });
    const res = await request(app).get(`/api/sourcebooks/${id}/recovery`);
    expect(res.status).toBe(200);
    expect(res.body.recovery).toBe('not_run');
    expect(res.body.source_pdf_kept).toBe(false);
    expect(rowText(recoveryRows(res.body))).toEqual(['Recovery: not run', 'Source PDF: not kept (no re-conversion needed from you)']);
  });

  it("kept PDF, converter_version 0, PDF_CONVERTER=docling-http -> conversion_current false, conversion_retry_stopped false, conversion_runs_here true; rows include 'Conversion' = 'update pending (next restart)'", async () => {
    const id = seedBook('pending', { sidecar: { converter_version: 0 }, kept: true });
    const res = await request(app).get(`/api/sourcebooks/${id}/recovery`);
    expect(res.status).toBe(200);
    expect(res.body.source_pdf_kept).toBe(true);
    expect(res.body.conversion_current).toBe(false);
    expect(res.body.conversion_retry_stopped).toBe(false);
    expect(res.body.conversion_runs_here).toBe(true);
    const rows = recoveryRows(res.body);
    expect(rows).toContainEqual({ label: 'Source PDF', value: 'kept' });
    expect(rows).toContainEqual({ label: 'Conversion', value: 'update pending (next restart)' });
  });

  it("kept PDF, converter_version 0 and phase_d_skipped_signature '1:1:v1.13.0:2:1' -> conversion_retry_stopped true; rows include 'Conversion' = 'not updated (stopped after 3 attempts)'", async () => {
    const id = seedBook('stopped', { sidecar: { converter_version: 0, phase_d_skipped_signature: '1:1:v1.13.0:2:1' }, kept: true });
    const res = await request(app).get(`/api/sourcebooks/${id}/recovery`);
    expect(res.status).toBe(200);
    expect(res.body.conversion_current).toBe(false);
    expect(res.body.conversion_retry_stopped).toBe(true);
    expect(recoveryRows(res.body)).toContainEqual({ label: 'Conversion', value: 'not updated (stopped after 3 attempts)' });
  });

  it("kept PDF, converter_version 0, PDF_CONVERTER=pdf-parse -> conversion_runs_here false; rows include 'Conversion' = 'not updated (needs the Docling converter)'", async () => {
    process.env.PDF_CONVERTER = 'pdf-parse';
    const id = seedBook('pdfparse', { sidecar: { converter_version: 0 }, kept: true });
    const res = await request(app).get(`/api/sourcebooks/${id}/recovery`);
    expect(res.status).toBe(200);
    expect(res.body.conversion_current).toBe(false);
    expect(res.body.conversion_runs_here).toBe(false);
    expect(recoveryRows(res.body)).toContainEqual({ label: 'Conversion', value: 'not updated (needs the Docling converter)' });
  });

  it("no PDF, converter_version 0, recovery-current -> current true, conversion_current false, no 'Conversion' row", async () => {
    const id = seedBook('nopdfcur', { sidecar: { converter_version: 0 } });
    const res = await request(app).get(`/api/sourcebooks/${id}/recovery`);
    expect(res.status).toBe(200);
    expect(res.body.current).toBe(true);
    expect(res.body.conversion_current).toBe(false);
    expect(res.body.source_pdf_kept).toBe(false);
    expect(recoveryRows(res.body).find((r) => r.label === 'Conversion')).toBeUndefined();
  });

  it('the response carries no path, sha or version string: keys are a subset of the documented list and every new value is a boolean', async () => {
    const documented = [
      'id', 'recovery', 'recovery_version', 'current', 'compose', 'partial_reasons', 'counts', 'hidden_counts', 'regions',
      'llm_assisted', 'llm_queue', 'page_box_mismatch_pages', 'suppressed_content_words', 'last_upload', 'self_test',
      'source_pdf_kept', 'conversion_current', 'conversion_retry_stopped', 'conversion_runs_here', 'ocr',
    ];
    const newKeys = ['source_pdf_kept', 'conversion_current', 'conversion_retry_stopped', 'conversion_runs_here'];
    const kept = seedBook('keys', { sidecar: { converter_version: 0, phase_d_skipped_signature: '1:1:v1.13.0:2:1' }, kept: true });
    const legacy = seedBook('keyslegacy', { sidecar: null, sha: null });
    for (const id of [kept, legacy]) {
      const res = await request(app).get(`/api/sourcebooks/${id}/recovery`);
      expect(res.status).toBe(200);
      for (const k of Object.keys(res.body)) expect(documented).toContain(k);
      for (const k of newKeys) if (k in res.body) expect(typeof res.body[k]).toBe('boolean');
      const text = JSON.stringify(res.body);
      for (const bad of [SHA, DIRS.pdfDir, DATA_DIR, 'v1.13.0', '1:1:v1.13.0:2:1', '.pdf', 'docling-http']) expect(text).not.toContain(bad);
    }
    const res = await request(app).get(`/api/sourcebooks/${kept}/recovery`);
    for (const k of newKeys) expect(typeof res.body[k]).toBe('boolean');
  });
});
