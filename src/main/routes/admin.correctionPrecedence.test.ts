// #374: apply-gamedata-correction and approve-reextracted-item refuse (fixed 409) a row the last load drops by
// precedence, and apply-gamedata-correction targets the first same-key row that passes the guard and is not shadowed.
// Real GameDataService + CorrectionStoreService over temp dirs (per-file DATA_DIR from vitest.setup, empty temp base
// dir). Expected values come from loadAll's precedence rules (.omc/03_milestones/2026-11-29_issue-374-ralplan-review.md),
// not from running the code.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import request from 'supertest';
import express from 'express';
import fs from 'fs';
import os from 'os';
import path from 'path';

const { ADMIN_AUTH } = vi.hoisted(() => {
  const authValue = 'test-admin-auth-374';
  process.env.ADMIN_TOKEN = authValue;
  return { ADMIN_AUTH: authValue };
});

import adminRoutes, { CORRECTION_SHADOWED_ERROR } from './admin.js';
import { GameDataService } from '../services/GameDataService.js';
import { CorrectionStoreService } from '../services/CorrectionStoreService.js';
import { DatabaseService } from '../services/database/sqlite.js';
import { getDataDir } from '../utils/dataDir.js';

const SHADOWED = 'Item is shadowed by an earlier sourcebook and cannot be corrected';
const STORED_INVALID = 'Stored item failed catalog validation';
const CORE = 'cyberpunk-red';

type Row = Record<string, unknown>;
const skill = (name: string, description: string, extra: Row = {}) => ({ name, stat: 'DEX', category: 'fighting', description, ...extra });
const injury = (name: string, location: 'body' | 'head', roll: number) =>
  ({ name, location, roll, effect: `${location}-${name}-${roll}`, quick_fix: 'N/A', treatment: 'Surgery DV17', death_save_penalty: 0 });
const lp = (table: string, roll: number) =>
  ({ table, table_label: `Label ${table}`, die: 10, roll_min: roll, roll_max: roll, result: `${table}-${roll}` });
const program = (name: string, extra: Row = {}) =>
  ({ name, type: 'attacker', cost: 100, availability: 'premium', stats: { atk: 3, def: 0, rez: 0 }, slot_cost: 1, effect: 'x', ...extra });
const STATLESS_HELLHOUND = { name: 'Hellhound', type: 'black_ice', cost: 500, availability: 'luxury', effect: 'y' };

const EXPANSIONS = path.resolve(getDataDir(), 'expansions');
const cleanups: Array<() => void> = [];

beforeEach(() => {
  fs.rmSync(EXPANSIONS, { recursive: true, force: true });
  fs.mkdirSync(EXPANSIONS, { recursive: true });
  vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});
afterEach(() => {
  while (cleanups.length) cleanups.pop()!();
  vi.restoreAllMocks();
});

function setup(expansions: Record<string, unknown>, base: Record<string, unknown> = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'admin-374-'));
  const baseDataDir = path.join(root, 'base');
  fs.mkdirSync(baseDataDir);
  for (const [k, v] of Object.entries(base)) fs.writeFileSync(path.join(baseDataDir, `${k}.json`), JSON.stringify(v));
  for (const [k, v] of Object.entries(expansions)) fs.writeFileSync(path.join(EXPANSIONS, `${k}.json`), JSON.stringify(v));
  const db = new DatabaseService(path.join(root, 'test.sqlite'));
  const store = new CorrectionStoreService(db);
  cleanups.push(() => { db.close(); fs.rmSync(root, { recursive: true, force: true }); });
  const gds = new GameDataService(store, { baseDataDir, expansionsDir: EXPANSIONS });
  gds.init();
  const services = {
    db: { getDatabase: vi.fn().mockReturnValue({ prepare: vi.fn().mockReturnValue({ get: vi.fn().mockReturnValue(undefined) }) }) },
    gameDataService: gds,
    vectorService: { syncGameData: vi.fn().mockResolvedValue({ status: 'synced', synced: [], failed: [] }) },
    gameDataExtractor: { validateItem: vi.fn().mockReturnValue({ valid: true, errors: [] }) },
    correctionStore: store,
  };
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => { (req as unknown as { services: unknown }).services = services; next(); });
  app.use('/api/admin', adminRoutes);
  app.use((err: { statusCode?: number; message?: string }, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
    res.status(typeof err.statusCode === 'number' ? err.statusCode : 500).json({ error: err.message || 'Internal server error' });
  });
  const apply = (body: Row) => request(app).post('/api/admin/apply-gamedata-correction')
    .set('Authorization', `Bearer ${ADMIN_AUTH}`).send(body);
  const approve = (body: Row) => request(app).post('/api/admin/approve-reextracted-item')
    .set('Authorization', `Bearer ${ADMIN_AUTH}`).send(body);
  const served = (category: string) => (gds.getAll() as unknown as Record<string, Row[]>)[category];
  const suppCorrections = () => store.list().filter(c => c.sourcebook_slug === 'supp');
  return { gds, store, apply, approve, served, suppCorrections };
}

describe('apply-gamedata-correction: shadowed rows answer 409 (#374)', () => {
  it('exports the fixed error text', () => {
    expect(CORRECTION_SHADOWED_ERROR).toBe(SHADOWED);
  });

  it('R1 supplement skill behind a core skill of the same name', async () => {
    const t = setup({ [CORE]: { skills: [skill('Athletics', 'core')] }, supp: { skills: [skill('Athletics', 'supp')] } });
    const res = await t.apply({ slug: 'supp', category: 'skills', item_name: 'Athletics', field: 'description', value: 'x' });
    expect(res.status).toBe(409);
    expect(res.body).toEqual({ error: SHADOWED });
    expect(t.suppCorrections()).toHaveLength(0);
  });

  it('R2 supplement injury at a core location|roll', async () => {
    const t = setup({ [CORE]: { 'critical-injuries': [injury('Broken Ribs', 'body', 5)] }, supp: { 'critical-injuries': [injury('Cracked Ribs', 'body', 5)] } });
    const res = await t.apply({ slug: 'supp', category: 'critical-injuries', item_name: 'body:Cracked Ribs', field: 'effect', value: 'x' });
    expect(res.status).toBe(409);
    expect(res.body).toEqual({ error: SHADOWED });
    expect(t.suppCorrections()).toHaveLength(0);
  });

  it('R3 supplement lifepath row in a core-owned table', async () => {
    const t = setup({ [CORE]: { lifepath: [lp('friends', 1)] }, supp: { lifepath: [lp('friends', 2)] } });
    const res = await t.apply({ slug: 'supp', category: 'lifepath', item_name: 'friends:2', field: 'result', value: 'x' });
    expect(res.status).toBe(409);
    expect(res.body).toEqual({ error: SHADOWED });
    expect(t.suppCorrections()).toHaveLength(0);
  });

  it('R4 supplement program named like a raw core program row (S1b)', async () => {
    const t = setup({ [CORE]: { programs: [program('Sword'), STATLESS_HELLHOUND] }, supp: { programs: [program('Hellhound')] } });
    const res = await t.apply({ slug: 'supp', category: 'programs', item_name: 'Hellhound', field: 'description', value: 'x' });
    expect(res.status).toBe(409);
    expect(res.body).toEqual({ error: SHADOWED });
    expect(t.suppCorrections()).toHaveLength(0);
  });

  it('R5 same-slug loser at one location|roll answers 409, the winner 200', async () => {
    const t = setup({ supp: { 'critical-injuries': [injury('A', 'body', 5), injury('B', 'body', 5)] } });
    const loser = await t.apply({ slug: 'supp', category: 'critical-injuries', item_name: 'body:B', field: 'effect', value: 'x' });
    expect(loser.status).toBe(409);
    expect(loser.body).toEqual({ error: SHADOWED });
    expect(t.suppCorrections()).toHaveLength(0);
    const winner = await t.apply({ slug: 'supp', category: 'critical-injuries', item_name: 'body:A', field: 'effect', value: 'x' });
    expect(winner.status).toBe(200);
  });
});

describe('apply-gamedata-correction: non-shadowed rows and target selection (#374)', () => {
  it('R6 supplement-only skill is corrected and applied', async () => {
    const t = setup({ supp: { skills: [skill('Zero-G Combat', 'old')] } });
    const res = await t.apply({ slug: 'supp', category: 'skills', item_name: 'Zero-G Combat', field: 'description', value: 'new' });
    expect(res.status).toBe(200);
    expect(res.body.old_value).toBe('old');
    expect(t.served('skills').find(r => r.source === 'supp' && r.name === 'Zero-G Combat')!.description).toBe('new');
    expect(t.suppCorrections()[0].applied_at).not.toBeNull();
  });

  it('R7 core skill is corrected', async () => {
    const t = setup({ [CORE]: { skills: [skill('Athletics', 'core')] } });
    const res = await t.apply({ slug: CORE, category: 'skills', item_name: 'Athletics', field: 'description', value: 'fixed' });
    expect(res.status).toBe(200);
    expect(t.served('skills').find(r => r.name === 'Athletics')!.description).toBe('fixed');
  });

  it('R8 targets the first same-key row that passes the guard', async () => {
    const t = setup({ supp: { skills: [skill('Zero-G Combat', 'first', { stat: 'BOGUS' }), skill('Zero-G Combat', 'second')] } });
    const res = await t.apply({ slug: 'supp', category: 'skills', item_name: 'Zero-G Combat', field: 'description', value: 'third' });
    expect(res.status).toBe(200);
    expect(res.body.old_value).toBe('second');
    expect(t.served('skills').find(r => r.name === 'Zero-G Combat')!.description).toBe('third');
  });

  it('R9 every same-key row fails the guard: 400 stored-row text, nothing stored', async () => {
    const t = setup({ supp: { skills: [skill('Zero-G Combat', 'first', { stat: 'BOGUS' }), skill('Zero-G Combat', 'second', { stat: 'BOGUS' })] } });
    const res = await t.apply({ slug: 'supp', category: 'skills', item_name: 'Zero-G Combat', field: 'description', value: 'third' });
    expect(res.status).toBe(400);
    expect(res.body).toEqual({ error: STORED_INVALID });
    expect(t.suppCorrections()).toHaveLength(0);
  });

  it('R10 skips a shadowed same-key row and corrects the served one', async () => {
    const t = setup({
      [CORE]: { 'critical-injuries': [injury('Broken Ribs', 'body', 5)] },
      supp: { 'critical-injuries': [injury('X', 'body', 5), injury('X', 'body', 7)] },
    });
    const res = await t.apply({ slug: 'supp', category: 'critical-injuries', item_name: 'body:X', field: 'effect', value: 'patched' });
    expect(res.status).toBe(200);
    expect(res.body.old_value).toBe('body-X-7');
    const servedX = t.served('critical-injuries').filter(r => r.source === 'supp' && r.name === 'X');
    expect(servedX).toHaveLength(1);
    expect(servedX[0].roll).toBe(7);
    expect(servedX[0].effect).toBe('patched');
    expect(t.suppCorrections()[0].applied_at).not.toBeNull();
  });

  it('R11 lifepath tables differing in case: the row the loader serves is the one patched', async () => {
    const t = setup({ supp: { lifepath: [lp('Friends', 1), lp('friends', 1)] } });
    const res = await t.apply({ slug: 'supp', category: 'lifepath', item_name: 'friends:1', field: 'result', value: 'patched' });
    expect(res.status).toBe(200);
    const servedRows = t.served('lifepath').filter(r => r.source === 'supp');
    expect(servedRows).toHaveLength(1);
    expect(servedRows[0].result).toBe('patched');
    expect(t.suppCorrections()[0].applied_at).not.toBeNull();
  });
});

// #395 item 3: a name patch that moves the row to a precedence key an earlier source holds is refused like a shadowed row.
describe('apply-gamedata-correction: a name patch onto an earlier source\'s precedence key (#395)', () => {
  it('P1 supplement-only skill renamed to the core skill\'s name: 409, nothing stored, no reload', async () => {
    const t = setup({ [CORE]: { skills: [skill('Athletics', 'core')] }, supp: { skills: [skill('Zero-G Combat', 'z')] } });
    const reload = vi.spyOn(t.gds, 'reloadGameData');
    const res = await t.apply({ slug: 'supp', category: 'skills', item_name: 'Zero-G Combat', field: 'name', value: 'Athletics' });
    expect(res.status).toBe(409);
    expect(res.body).toEqual({ error: SHADOWED });
    expect(t.suppCorrections()).toHaveLength(0);
    expect(reload).not.toHaveBeenCalled();
  });

  it('P2 supplement program renamed to a raw core program name (S1b): 409, nothing stored', async () => {
    const t = setup({ [CORE]: { programs: [program('Sword'), STATLESS_HELLHOUND] }, supp: { programs: [program('Netcutter')] } });
    const res = await t.apply({ slug: 'supp', category: 'programs', item_name: 'Netcutter', field: 'name', value: 'Hellhound' });
    expect(res.status).toBe(409);
    expect(res.body).toEqual({ error: SHADOWED });
    expect(t.suppCorrections()).toHaveLength(0);
  });

  it('P3 (guard) supplement skill renamed to an unused name: 200, applied after reload', async () => {
    const t = setup({ [CORE]: { skills: [skill('Athletics', 'core')] }, supp: { skills: [skill('Zero-G Combat', 'z')] } });
    const res = await t.apply({ slug: 'supp', category: 'skills', item_name: 'Zero-G Combat', field: 'name', value: 'Void Grappling' });
    expect(res.status).toBe(200);
    expect(t.served('skills').some(r => r.source === 'supp' && r.name === 'Void Grappling')).toBe(true);
  });

  it('P4 (guard) the supplement\'s own winning injury renamed: 200 (location|roll unchanged, no false 409)', async () => {
    const t = setup({ supp: { 'critical-injuries': [injury('Cracked Ribs', 'body', 5)] } });
    const res = await t.apply({ slug: 'supp', category: 'critical-injuries', item_name: 'body:Cracked Ribs', field: 'name', value: 'Bruised Ribs' });
    expect(res.status).toBe(200);
  });

  it('P5 (guard) the supplement\'s own program "DNA Lock" renamed "DNALock" (same programNameKey): 200', async () => {
    const t = setup({ supp: { programs: [program('DNA Lock')] } });
    const res = await t.apply({ slug: 'supp', category: 'programs', item_name: 'DNA Lock', field: 'name', value: 'DNALock' });
    expect(res.status).toBe(200);
  });
});

describe('approve-reextracted-item: shadowed rows answer 409 (#374)', () => {
  it('A1 supplement skill behind a core skill: 409, file unchanged, nothing stored', async () => {
    const t = setup({ [CORE]: { skills: [skill('Athletics', 'core')] }, supp: { skills: [skill('Zero-G Combat', 'z')] } });
    const suppPath = path.join(EXPANSIONS, 'supp.json');
    const before = fs.readFileSync(suppPath);
    const res = await t.approve({ slug: 'supp', category: 'skills', item: skill('Athletics', 'supp') });
    expect(res.status).toBe(409);
    expect(res.body).toEqual({ error: SHADOWED });
    expect(fs.readFileSync(suppPath).equals(before)).toBe(true);
    expect(t.suppCorrections()).toHaveLength(0);
  });

  it('A2 replacing the supplement winner is approved', async () => {
    const t = setup({ supp: { skills: [skill('Zero-G Combat', 'old')] } });
    const res = await t.approve({ slug: 'supp', category: 'skills', item: skill('Zero-G Combat', 'new') });
    expect(res.status).toBe(200);
    expect(t.served('skills').find(r => r.name === 'Zero-G Combat')!.description).toBe('new');
  });

  it('A3 a core skill under the base fallback is approved and served from core', async () => {
    const t = setup({ [CORE]: { skills: [] } }, { skills: [skill('Athletics', 'base')] });
    const res = await t.approve({ slug: CORE, category: 'skills', item: skill('Athletics', 'core') });
    expect(res.status).toBe(200);
    const athletics = t.served('skills').filter(r => r.name === 'Athletics');
    expect(athletics).toHaveLength(1);
    expect(athletics[0].source).toBe(CORE);
  });

  it('A4 a core skill a supplement currently wins is approved and served from core (C1)', async () => {
    const t = setup({ [CORE]: { skills: [skill('Athletics', 'core')] }, supp: { skills: [skill('Zero-G Combat', 'supp')] } });
    const res = await t.approve({ slug: CORE, category: 'skills', item: skill('Zero-G Combat', 'core') });
    expect(res.status).toBe(200);
    const zeroG = t.served('skills').filter(r => r.name === 'Zero-G Combat');
    expect(zeroG).toHaveLength(1);
    expect(zeroG[0].source).toBe(CORE);
  });
});
