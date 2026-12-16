// Epic #361 audit follow-through (Fix A): an in-flight checkpoint never presents a category as emptier than the
// previous on-disk file, because GameDataService.applyOverlay marks a field_patch correction stale (permanently) when
// its row is missing. Real filesystem under the per-file temp DATA_DIR (never ./data); only extractCategory, the
// validator and the DB are stubbed. Expected values come from that invariant, not from running the code.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import fs from 'fs/promises';
import fsSync from 'fs';
import os from 'os';
import path from 'path';
import { GameDataExtractor, type LlmRunCalls } from './GameDataExtractor.js';
import { GameDataService } from './GameDataService.js';
import { CorrectionStoreService } from './CorrectionStoreService.js';
import { DatabaseService } from './database/sqlite.js';
import { getDataDir } from '../utils/dataDir.js';
import { phaseBSplit, phaseBResumeTargets, resumeStrandedExtraction, PHASE_B_RESUME_OPTIONS } from '../utils/startupExtraction.js';
import { CATALOG_CATEGORIES } from '../../shared/types/gamedata.js';

const VALID_UUID = '12345678-1234-4234-8234-123456789012';
const EXPANSIONS = path.resolve(getDataDir(), 'expansions');
const STAGING = path.join(EXPANSIONS, 'staging');

const WEAPON = { name: 'Kept Pistol', type: 'ranged', damage: '2d6', rof: 2, hands: 1, cost: 50, availability: 'everyday' };
const CYBERWARE = { name: 'Kept Chip', type: 'neuralware', humanity_loss: '0', cost: 100, description: 'Chip.', install: 'mall', availability: 'costly' };
const PROGRAM = { name: 'Sword', type: 'attacker', cost: 100, availability: 'premium', stats: { atk: 3, def: 0, rez: 0 }, slot_cost: 1, effect: 'x' };

let seq = 0;
let slug = '';
let stagingPath = '';
let outputPath = '';
const cleanups: Array<() => void> = [];

function createMockDb() {
  const runMock = vi.fn().mockReturnValue({ changes: 1 });
  return { getDatabase: vi.fn().mockReturnValue({ prepare: vi.fn().mockReturnValue({ run: runMock }) }) };
}

function previousFile() {
  return {
    sourcebook: slug,
    version: '1.0',
    extraction_metadata: {
      weapons: { status: 'success', count: 1 },
      cyberware: { status: 'success', count: 1 },
      programs: { status: 'success', count: 1 },
      gear: { status: 'success', count: 0 },
      armor: { status: 'success', count: 0 },
      fashion: { status: 'success', count: 0 },
      vehicles: { status: 'success', count: 0 },
      extracted_at: '2026-01-01T00:00:00.000Z',
      normalization_version: 2,
    },
    weapons: [WEAPON], cyberware: [CYBERWARE], programs: [PROGRAM], gear: [], armor: [], fashion: [], vehicles: [],
  };
}

/** Stub extractCategory: `gated` waits for release(), `fail` throws, anything else answers its `answers` rows. Each call
 *  counts one LLM call on the run's counters (#415: a run with no answer is an outage and writes no checkpoint). */
function stubCategories(opts: { gated: string; fail?: string; answers?: Record<string, unknown[]> }) {
  let release!: () => void;
  const gate = new Promise<void>(r => { release = r; });
  const proto = GameDataExtractor.prototype as any;
  vi.spyOn(proto, 'validateExtractedItems').mockResolvedValue([]);
  vi.spyOn(proto, 'extractCategory').mockImplementation(async (...args: unknown[]) => {
    const cat = args[0] as string;
    const llmRun = args[5] as LlmRunCalls;
    if (cat === opts.gated) await gate;
    llmRun.attempted++;
    if (cat === opts.fail) {
      llmRun.rejected++;
      throw new Error('CLI logged out');
    }
    llmRun.responded++;
    const items = opts.answers?.[cat] ?? [];
    return { metadata: { status: 'success', count: items.length }, items: items.map(i => ({ ...(i as object) })) };
  });
  return () => release();
}

const onDisk = () => JSON.parse(fsSync.readFileSync(outputPath, 'utf-8'));

function makeService() {
  const root = fsSync.mkdtempSync(path.join(os.tmpdir(), 'ckpt-gds-'));
  const baseDataDir = path.join(root, 'base');
  fsSync.mkdirSync(baseDataDir);
  const db = new DatabaseService(path.join(root, 'test.sqlite'));
  const store = new CorrectionStoreService(db);
  cleanups.push(() => { db.close(); fsSync.rmSync(root, { recursive: true, force: true }); });
  return { svc: new GameDataService(store, { baseDataDir, expansionsDir: EXPANSIONS }), store };
}

beforeEach(async () => {
  seq++;
  slug = `ckpt-test-${process.pid}-${seq}`;
  stagingPath = path.join(STAGING, `${slug}.md`);
  outputPath = path.join(EXPANSIONS, `${slug}.json`);
  await fs.mkdir(STAGING, { recursive: true });
  await fs.writeFile(stagingPath, '## Some Book\nText.', 'utf-8');
  await fs.writeFile(outputPath, JSON.stringify(previousFile()), 'utf-8');
  vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});

afterEach(async () => {
  vi.restoreAllMocks();
  while (cleanups.length) cleanups.pop()!();
  await fs.rm(stagingPath, { force: true });
  await fs.rm(outputPath, { force: true });
});

describe('extraction checkpoints keep the previous rows (epic #361 audit, Fix A)', () => {
  it('a full run: an unfinished category in a mid-run checkpoint still holds the previous file\'s rows', async () => {
    const release = stubCategories({ gated: 'cyberware', answers: { cyberware: [CYBERWARE] } });
    const run = new GameDataExtractor(createMockDb() as any, {} as any).extract(VALID_UUID, stagingPath);
    // every other category completes on the other worker; the last one is lifepath
    await vi.waitFor(() => expect(onDisk().extraction_metadata).toHaveProperty('lifepath'), { timeout: 5000 });
    const ckpt = onDisk();
    expect(ckpt.extraction_metadata).not.toHaveProperty('cyberware');
    expect(ckpt.cyberware).toEqual([CYBERWARE]);
    release();
    await run;
    expect(onDisk().cyberware).toEqual([CYBERWARE]);
  });

  it('an upgrade run: a failed category keeps the previous rows in the checkpoint, not []', async () => {
    // #415: weapons answers first, so the run has a response and checkpoints are written.
    const release = stubCategories({ gated: 'cyberware', fail: 'programs', answers: { weapons: [WEAPON], cyberware: [CYBERWARE] } });
    const run = new GameDataExtractor(createMockDb() as any, {} as any)
      .extract(VALID_UUID, stagingPath, ['weapons', 'programs', 'cyberware'], undefined, { keepSnapshotOnFailure: true });
    await vi.waitFor(() => expect(onDisk().extraction_metadata.extracted_at).not.toBe('2026-01-01T00:00:00.000Z'), { timeout: 5000 });
    const ckpt = onDisk();
    expect(ckpt.programs).toEqual([PROGRAM]);
    expect(ckpt.extraction_metadata.programs.count).toBe(1);
    expect(ckpt.extraction_metadata.programs.carried_from_snapshot).toBe(true);
    expect(ckpt.cyberware).toEqual([CYBERWARE]);
    release();
    await run;
    expect(onDisk().programs).toEqual([PROGRAM]);
  });

  it.each([
    ['full run', 'cyberware', 'Kept Chip', undefined, undefined],
    ['upgrade run with a failing category', 'programs', 'Sword', ['weapons', 'programs', 'cyberware'], 'programs'],
  ] as const)('%s: a catalog reload over the checkpoint leaves the field_patch active, and it applies after the final write',
    async (_label, category, itemName, targets, fail) => {
      const { svc, store } = makeService();
      const c = store.insert({ sourcebook_slug: slug, category, item_name: itemName, field: 'cost', old_value: '100', new_value: '150', source: 'manual', approved_at: '2026-01-01T00:00:00.000Z' });
      const release = stubCategories({ gated: 'cyberware', fail, answers: { weapons: [WEAPON], cyberware: [CYBERWARE] } });
      const run = new GameDataExtractor(createMockDb() as any, {} as any)
        .extract(VALID_UUID, stagingPath, targets ? [...targets] : undefined, undefined, targets ? { keepSnapshotOnFailure: true } : undefined);
      await vi.waitFor(() => expect(onDisk().extraction_metadata.extracted_at).not.toBe('2026-01-01T00:00:00.000Z'), { timeout: 5000 });
      if (!targets) await vi.waitFor(() => expect(onDisk().extraction_metadata).toHaveProperty('lifepath'), { timeout: 5000 });

      svc.reloadGameData(); // a reload while the run is in flight (another book finishing, a restart)
      const row = () => store.list().find(x => x.id === c.id)!;
      expect(row().stale).toBe(0);

      release();
      await run;
      svc.reloadGameData();
      expect(row().stale).toBe(0);
      expect(row().applied_at).not.toBeNull();
      const served = (svc.getAll() as unknown as Record<string, Array<Record<string, unknown>>>)[category]
        .find(r => r.name === itemName && r.source === slug);
      expect(served?.cost).toBe(150);
    });

  it('a Phase B resume of a crashed upgrade checkpoint keeps a failed category\'s previous rows (#364)', async () => {
    // The crashed upgrade run finished cyberware; programs was unfinished: rows still there, no metadata entry.
    const ckpt = previousFile() as ReturnType<typeof previousFile> & { extraction_metadata: Record<string, unknown> };
    delete ckpt.extraction_metadata.programs;
    await fs.writeFile(outputPath, JSON.stringify(ckpt), 'utf-8');
    const targets = phaseBSplit(ckpt.extraction_metadata).pending;
    expect(targets).toContain('programs');
    stubCategories({ gated: '(none)', fail: 'programs' });
    await resumeStrandedExtraction(new GameDataExtractor(createMockDb() as any, {} as any), VALID_UUID, stagingPath, [...targets]);
    expect(onDisk().programs).toEqual([PROGRAM]);
    expect(onDisk().extraction_metadata.programs.count).toBe(1);
    // A2: no prior metadata entry -> the final-merge `failed` default, rows kept and flagged as carried.
    expect(onDisk().extraction_metadata.programs.status).toBe('failed');
    expect(onDisk().extraction_metadata.programs.carried_from_snapshot).toBe(true);
  });

  function noSuccessCheckpoint() {
    const ckpt = previousFile() as ReturnType<typeof previousFile> & { extraction_metadata: Record<string, unknown> };
    ckpt.extraction_metadata = { extracted_at: '2026-01-01T00:00:00.000Z', normalization_version: 2 };
    return ckpt;
  }

  it('a Phase B resume of a checkpoint with no success entry keeps every failed or empty category\'s rows (#364 A1)', async () => {
    const ckpt = noSuccessCheckpoint();
    const raw = JSON.stringify(ckpt);
    await fs.writeFile(outputPath, raw, 'utf-8');
    const { done, pending } = phaseBSplit(ckpt.extraction_metadata);
    expect(done).toEqual([]);
    expect(pending).toHaveLength(CATALOG_CATEGORIES.length);
    const targets = phaseBResumeTargets(ckpt, pending, Buffer.byteLength(raw, 'utf8'));
    expect(targets).toEqual(pending);
    stubCategories({ gated: '(none)', fail: 'programs' });
    await resumeStrandedExtraction(new GameDataExtractor(createMockDb() as any, {} as any), VALID_UUID, stagingPath, targets);
    const out = onDisk();
    expect(out.weapons).toEqual([WEAPON]);
    expect(out.cyberware).toEqual([CYBERWARE]);
    expect(out.programs).toEqual([PROGRAM]);
    expect(out.extraction_metadata.programs).toMatchObject({ status: 'failed', count: 1, carried_from_snapshot: true });
    expect(out.extraction_metadata.weapons).toMatchObject({ count: 1, carried_from_snapshot: true });
  });

  // Epic #382 audit: a finished category's checkpoint is this run's own answer, written before gear routing and the
  // suspicious retry. A row the previous file held only because routing put it there must stay in the checkpoint, or a
  // reload over it (or a boot after a crash) stales a field_patch on it for good.
  const HELMET = { name: 'Test Helmet', covers: ['head'], sp: 7, penalty: 0, cost: 100, availability: 'everyday' };
  const VEST = { name: 'Other Vest', covers: ['body'], sp: 11, penalty: 0, cost: 50, availability: 'everyday' };
  const HELMET_AS_GEAR = { name: 'Test Helmet', category: 'Armor', sp: 7, penalty: 0, cost: 100, availability: 'everyday', description: 'A helmet.' };

  async function withRoutedHelmet() {
    const prev = previousFile() as Record<string, any>;
    prev.armor = [HELMET];
    prev.extraction_metadata.armor = { status: 'success', count: 1 };
    await fs.writeFile(outputPath, JSON.stringify(prev), 'utf-8');
  }
  const armorPatch = (store: CorrectionStoreService) => store.insert({ sourcebook_slug: slug, category: 'armor', item_name: 'Test Helmet', field: 'cost', old_value: '100', new_value: '150', source: 'manual', approved_at: '2026-01-01T00:00:00.000Z' });
  const servedHelmetCost = (svc: GameDataService) => (svc.getAll() as unknown as Record<string, Array<Record<string, unknown>>>)
    .armor.find(r => r.name === 'Test Helmet' && r.source === slug)?.cost;

  it('a finished category\'s checkpoint keeps a previous row this run only adds by gear routing; a reload over it leaves the field_patch active', async () => {
    await withRoutedHelmet();
    const { svc, store } = makeService();
    const c = armorPatch(store);
    const release = stubCategories({ gated: 'gear', answers: { armor: [VEST], gear: [HELMET_AS_GEAR] } });
    const run = new GameDataExtractor(createMockDb() as any, {} as any).extract(VALID_UUID, stagingPath);
    await vi.waitFor(() => expect(onDisk().armor.map((r: { name: string }) => r.name)).toContain('Other Vest'), { timeout: 5000 });
    expect(onDisk().armor.map((r: { name: string }) => r.name).sort()).toEqual(['Other Vest', 'Test Helmet']);

    svc.reloadGameData(); // another book finishing, an enable/disable: a reload inside the window
    const row = () => store.list().find(x => x.id === c.id)!;
    expect(row().stale).toBe(0);

    release();
    await run;
    svc.reloadGameData();
    expect(row().stale).toBe(0);
    expect(servedHelmetCost(svc)).toBe(150);
  });

  it('a crash in that window: boot load and the Phase B resume keep the routed row and the field_patch applies (#364)', async () => {
    await withRoutedHelmet();
    const release = stubCategories({ gated: 'gear', answers: { armor: [VEST], gear: [HELMET_AS_GEAR] } });
    const run = new GameDataExtractor(createMockDb() as any, {} as any).extract(VALID_UUID, stagingPath);
    await vi.waitFor(() => expect(onDisk().armor.map((r: { name: string }) => r.name)).toContain('Other Vest'), { timeout: 5000 });
    const crashLeft = fsSync.readFileSync(outputPath, 'utf-8'); // the file a crash here would leave behind
    release();
    await run;
    vi.restoreAllMocks();
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    await fs.writeFile(outputPath, crashLeft, 'utf-8');

    const { svc, store } = makeService();
    const c = armorPatch(store);
    svc.reloadGameData(); // boot: gameDataService.init() over the stranded checkpoint
    const row = () => store.list().find(x => x.id === c.id)!;
    expect(row().stale).toBe(0);

    const parsed = JSON.parse(crashLeft);
    const { pending } = phaseBSplit(parsed.extraction_metadata);
    expect(pending).toContain('gear');
    expect(pending).not.toContain('armor');
    const targets = phaseBResumeTargets(parsed, pending, Buffer.byteLength(crashLeft, 'utf8'));
    stubCategories({ gated: '(none)', answers: { gear: [HELMET_AS_GEAR] } });
    await resumeStrandedExtraction(new GameDataExtractor(createMockDb() as any, {} as any), VALID_UUID, stagingPath, targets);
    expect(onDisk().armor.map((r: { name: string }) => r.name)).toContain('Test Helmet');
    svc.reloadGameData();
    expect(row().stale).toBe(0);
    expect(servedHelmetCost(svc)).toBe(150);
  });

  // #311 / epic #249 review: a crash after cyberware finished must not leave the old cyberarm-deck spelling next to
  // the renamed row (Phase B would not resume a `success` category).
  it('a previous "Cyberdeck Cyberarm Option" is not kept next to this run\'s "Cyberdeck" in the checkpoint', async () => {
    const prev = previousFile();
    prev.cyberware = [{ ...CYBERWARE, name: 'Cyberdeck Cyberarm Option', type: 'cyberlimbs' }];
    await fs.writeFile(outputPath, JSON.stringify(prev), 'utf-8');
    const release = stubCategories({ gated: 'gear', answers: { cyberware: [{ ...CYBERWARE, name: 'Cyberdeck', type: 'cyberlimbs' }] } });
    const run = new GameDataExtractor(createMockDb() as any, {} as any).extract(VALID_UUID, stagingPath);
    // the previous file already has a cyberware entry: wait for this run's last category (lifepath) instead
    await vi.waitFor(() => expect(onDisk().extraction_metadata).toHaveProperty('lifepath'), { timeout: 5000 });
    expect(onDisk().cyberware.map((r: { name: string }) => r.name)).toEqual(['Cyberdeck']);
    release();
    await run;
  });

  it('a previous row is not added next to a same-meaning row of this run\'s answer (no duplicate in the checkpoint)', async () => {
    await withRoutedHelmet();
    const release = stubCategories({ gated: 'gear', answers: { armor: [VEST, { ...HELMET, name: 'Test  Helmets' }] } });
    const run = new GameDataExtractor(createMockDb() as any, {} as any).extract(VALID_UUID, stagingPath);
    await vi.waitFor(() => expect(onDisk().armor.map((r: { name: string }) => r.name)).toContain('Test  Helmets'), { timeout: 5000 });
    expect(onDisk().armor.map((r: { name: string }) => r.name).sort()).toEqual(['Other Vest', 'Test  Helmets']);
    release();
    await run;
  });

  it('epic #382: lifepath tables are kept whole: a previous table the answer also has is not mixed in; another is kept', async () => {
    const lp = (table: string, roll_min: number) => ({ table, table_label: table, die: 10, roll_min, roll_max: roll_min + 1, result: `${table} ${roll_min}` });
    const prev = previousFile() as Record<string, any>;
    prev.lifepath = [lp('T', 1), lp('T', 3), lp('T', 5), lp('U', 1)];
    await fs.writeFile(outputPath, JSON.stringify(prev), 'utf-8');
    const release = stubCategories({ gated: 'gear', answers: { lifepath: [lp('T', 1), lp('T', 4)] } });
    const run = new GameDataExtractor(createMockDb() as any, {} as any).extract(VALID_UUID, stagingPath);
    await vi.waitFor(() => expect(onDisk().lifepath.map((r: { roll_min: number }) => r.roll_min)).toContain(4), { timeout: 5000 });
    const keys = onDisk().lifepath.map((r: { table: string; roll_min: number }) => `${r.table}:${r.roll_min}`);
    expect(keys).toEqual(['T:1', 'T:4', 'U:1']);
    release();
    await run;
  });

  it('#419: a previous role table under another slug with the same rows is one table in the checkpoint', async () => {
    const role = (table: string) => Array.from({ length: 6 }, (_, i) =>
      ({ table, table_label: `[EXAMPLE] ${table}`, role: 'Fixer', die: 6, roll_min: i + 1, roll_max: i + 1, result: `[EXAMPLE] client ${i + 1}` }));
    const prev = previousFile() as Record<string, any>;
    prev.lifepath = role('x_clients');
    await fs.writeFile(outputPath, JSON.stringify(prev), 'utf-8');
    const release = stubCategories({ gated: 'gear', answers: { lifepath: role('x_main_clients') } });
    const run = new GameDataExtractor(createMockDb() as any, {} as any).extract(VALID_UUID, stagingPath);
    await vi.waitFor(() => expect(onDisk().lifepath.map((r: { table: string }) => r.table)).toContain('x_main_clients'), { timeout: 5000 });
    const tables = onDisk().lifepath.map((r: { table: string }) => r.table);
    expect(tables).toEqual(Array(6).fill('x_main_clients'));
    release();
    await run;
  });

  it('control: without a snapshot (full run) the option is a no-op and a failed category is written [] (residual)', async () => {
    await fs.writeFile(outputPath, JSON.stringify(noSuccessCheckpoint()), 'utf-8');
    stubCategories({ gated: '(none)', fail: 'programs' });
    await new GameDataExtractor(createMockDb() as any, {} as any)
      .extract(VALID_UUID, stagingPath, undefined, undefined, PHASE_B_RESUME_OPTIONS);
    expect(onDisk().programs).toEqual([]);
  });
});
