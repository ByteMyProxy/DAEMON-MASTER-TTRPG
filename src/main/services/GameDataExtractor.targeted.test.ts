// #259 Phase 3: targeted re-extract against the real filesystem (global temp DATA_DIR from
// vitest.global-setup.ts; never ./data). Only the LLM and the DB are mocked.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import fs from 'fs/promises';
import path from 'path';
import { GameDataExtractor, UPGRADE_VERSION } from './GameDataExtractor.js';
import { getDataDir } from '../utils/dataDir.js';
import { meaningNameKey } from '../../shared/types/gamedata.js';
import { MAX_EXPANSION_FILE_BYTES } from '../../shared/data/expansionLimits.js';
import { upgradeCategories, UPGRADE_MAX_ATTEMPTS } from '../utils/extractionUpgrade.js';
import { OUTAGE_KEPT_MESSAGE } from '../utils/expansionMetadata.js';

// The 9 costed categories in CATALOG_CATEGORIES order (upgradeCategories result order).
const COSTED_IN_CATALOG_ORDER = ['weapons', 'armor', 'cyberware', 'gear', 'fashion', 'programs', 'vehicles', 'ammunition', 'weapon-attachments'];

const VALID_UUID = '12345678-1234-4234-8234-123456789012';
const EXPANSIONS = path.resolve(getDataDir(), 'expansions');
const STAGING = path.join(EXPANSIONS, 'staging');

const WEAPON = { name: 'Kept Pistol', type: 'ranged', damage: '2d6', rof: 2, hands: 1, cost: 50, availability: 'everyday' };
const CYBERWARE = { name: 'Kept Chip', type: 'neuralware', humanity_loss: '0', cost: 100, description: 'Chip.', install: 'mall' };
const SKILL_DOC = '## Fighting Skills\n## Brawling ............ DEX\nSkill text.';

let seq = 0;
let slug = '';
let stagingPath = '';
let outputPath = '';

function createMockDb() {
  const runMock = vi.fn().mockReturnValue({ changes: 1 });
  const prepareMock = vi.fn().mockReturnValue({ run: runMock });
  return { getDatabase: vi.fn().mockReturnValue({ prepare: prepareMock }), _runMock: runMock };
}

function categoryOf(systemPrompt: string): string {
  return /Extract only (\S+) items/.exec(systemPrompt)?.[1] ?? '?';
}

function createRoutedLlm(responder: (category: string) => unknown[] = () => []) {
  return {
    complete: vi.fn().mockImplementation(async (sys: string) => ({ text: JSON.stringify(responder(categoryOf(sys))), provider: 'cli' })),
    parseJSON: vi.fn().mockImplementation((text: string) => JSON.parse(text)),
  };
}

function existingExpansion(extra: Record<string, unknown> = {}) {
  return {
    sourcebook: slug,
    version: '1.0',
    extraction_metadata: {
      weapons: { status: 'success', count: 1 },
      cyberware: { status: 'success', count: 1, low_confidence_count: 3 },
      gear: { status: 'success', count: 0 },
      armor: { status: 'success', count: 0 },
      fashion: { status: 'success', count: 0 },
      programs: { status: 'success', count: 0 },
      vehicles: { status: 'success', count: 0 },
      extracted_at: '2026-01-01T00:00:00.000Z',
      normalization_version: 2,
    },
    weapons: [WEAPON], cyberware: [CYBERWARE], gear: [], armor: [], fashion: [], programs: [], vehicles: [],
    ...extra,
  };
}

/** Same rules as sourcebooks.ts validateExtractionMetadata: the 5 required category entries + extracted_at. */
function passesMetadataShape(meta: Record<string, any>): boolean {
  const entryOk = (e: any) => e && typeof e === 'object' && typeof e.status === 'string' && typeof e.count === 'number';
  return ['weapons', 'cyberware', 'gear', 'armor', 'fashion'].every(k => entryOk(meta[k]))
    && typeof meta.extracted_at === 'string';
}

async function extract(targets: string[], llm = createRoutedLlm(), db = createMockDb()) {
  await new GameDataExtractor(db as any, llm as any).extract(VALID_UUID, stagingPath, targets as any);
  return { llm, db };
}

const readOutput = async () => JSON.parse(await fs.readFile(outputPath, 'utf-8'));

beforeEach(async () => {
  seq++;
  slug = `targeted-test-${process.pid}-${seq}`;
  stagingPath = path.join(STAGING, `${slug}.md`);
  outputPath = path.join(EXPANSIONS, `${slug}.json`);
  await fs.mkdir(STAGING, { recursive: true });
  await fs.writeFile(stagingPath, SKILL_DOC, 'utf-8');
});

afterEach(async () => {
  vi.restoreAllMocks();
  await fs.rm(stagingPath, { force: true });
  await fs.rm(outputPath, { force: true });
});

describe('targeted re-extract (real fs)', () => {
  it('(#362) a complete fashion price table is read in code with no LLM call; other categories still ask', async () => {
    const head = '|  | Bottoms | Top | Jacket | Footwear | Jewelry | Mirrorshades | Glasses | Contact Lenses | Hats |';
    const cells = ' 50eb (Costly) | 20eb (Everyday) | 50eb (Costly) | 20eb (Everyday) | 50eb (Costly) | 20eb (Everyday) | 20eb (Everyday) | 10eb (Cheap) | 10eb (Cheap) |';
    await fs.writeFile(stagingPath, ['## Fashion', '', head, '|---|---|---|---|---|---|---|---|---|---|',
      '| Gang Colors |  |  |  |  |  |  |  |  |  |', `| Feral Loud Restless |${cells}`].join('\n'), 'utf-8');
    const asked: string[] = [];
    const llm = createRoutedLlm(c => { asked.push(c); return c === 'fashion' ? [{ name: 'Feral Hats', category: 'Hats', style: 'Feral', cost: 10, availability: 'cheap' }] : []; });
    await extract(['fashion', 'programs'], llm);
    const out = await readOutput();
    expect(asked).not.toContain('fashion');
    expect(out.fashion).toHaveLength(9);
    expect(new Set(out.fashion.map((r: any) => r.style))).toEqual(new Set(['Gang Colors']));
    expect(out.extraction_metadata.fashion).toMatchObject({ status: 'success', count: 9 });
  });

  it('(#257) a complete fashion price table drops gear-routed fashion rows; without one they are still routed', async () => {
    const head = '|  | Bottoms | Top | Jacket | Footwear | Jewelry | Mirrorshades | Glasses | Contact Lenses | Hats |';
    const cells = ' 50eb (Costly) | 20eb (Everyday) | 50eb (Costly) | 20eb (Everyday) | 50eb (Costly) | 20eb (Everyday) | 20eb (Everyday) | 10eb (Cheap) | 10eb (Cheap) |';
    const table = ['## Fashion', '', head, '|---|---|---|---|---|---|---|---|---|---|',
      '| Gang Colors |  |  |  |  |  |  |  |  |  |', `| Feral Loud Restless |${cells}`].join('\n');
    const routed = { name: 'Feral Hats', category: 'Fashion', style: 'Feral', cost: 10, availability: 'cheap' };
    const llm = () => createRoutedLlm(c => (c === 'gear' ? [routed, { name: 'Synthetic Rope', category: 'Gear', cost: 20, availability: 'everyday' }] : []));

    await fs.writeFile(stagingPath, `${table}\n\n## Gear\nGear list. Cost: 20eb.`, 'utf-8');
    await extract(['gear', 'fashion'], llm());
    const out = await readOutput();
    expect(out.fashion).toHaveLength(9);
    expect(out.fashion.some((r: any) => r.style === 'Feral')).toBe(false);
    expect(out.gear.map((r: any) => r.name)).toEqual(['Synthetic Rope']);
    expect(out.extraction_metadata.fashion).toMatchObject({ status: 'success', count: 9 });
    expect(out.extraction_metadata.fashion.tableOwned).toBeUndefined();
    expect(out.extraction_metadata.gear.dropped_routing_items).toEqual([
      expect.objectContaining({ name: 'Feral Hats', target: 'fashion', ajv_errors: 'fashion owned by its price table' }),
    ]);

    await fs.rm(outputPath, { force: true });
    await fs.writeFile(stagingPath, '## Gear\nGear list. Cost: 20eb.', 'utf-8');
    await extract(['gear', 'fashion'], llm());
    expect((await readOutput()).fashion.map((r: any) => r.name)).toEqual(['Feral Hats']);
  });

  it('(#362) the programs pass never keeps a Bodyweight Suit or a cyberarm cyberdeck option', async () => {
    await fs.writeFile(stagingPath, '## Cyberdeck Hardware\nA cyberdeck program list. Cost: 100eb.', 'utf-8');
    const llm = createRoutedLlm(c => c === 'programs' ? [
      { name: 'Bodyweight Suit', type: 'hardware', cost: 1000, availability: 'very_expensive' },
      { name: 'Cyberdeck Cyberarm Option', type: 'cyberdeck', cost: 500, availability: 'expensive' },
      { name: 'Backup Drive', type: 'hardware', cost: 100, availability: 'premium' },
    ] : []);
    await extract(['programs'], llm);
    expect((await readOutput()).programs.map((r: any) => r.name)).toEqual(['Backup Drive']);
  });

  it('(#608) a run for the gear texts alone asks no LLM, changes only those texts and stamps the file', async () => {
    const gear = [
      { name: 'Tuning Fork', category: 'Tools', cost: 7, availability: 'everyday', description: '+2 to multiple Skills.' },
      { name: 'Rain Bell', category: 'Armor', cost: 9, availability: 'everyday', description: 'Kept as it is.' },
    ];
    const old = existingExpansion({ gear });
    const gearMeta = { status: 'suspicious', count: 2, failed_chunks: 3 };
    Object.assign(old.extraction_metadata, { gear: gearMeta, lifepath: { status: 'success', count: 0 } });
    await fs.writeFile(outputPath, JSON.stringify(old), 'utf-8');
    await fs.writeFile(stagingPath, '## Gear\n\nTuning Fork : Adds +2 to Humming and Whistling Skills.\n', 'utf-8');
    const llm = createRoutedLlm();
    const run = () => new GameDataExtractor(createMockDb() as any, llm as any).extract(VALID_UUID, stagingPath, ['gear'], undefined, { keepSnapshotOnFailure: true, gearTextsOnly: true });
    expect(await run()).toMatchObject({ wrote: true, outage: false });
    const out = await readOutput();
    expect(llm.complete).not.toHaveBeenCalled();
    expect(out.gear).toEqual([{ ...gear[0], description: 'Adds +2 to Humming and Whistling Skills.' }, gear[1]]);
    expect(out.weapons).toEqual([WEAPON]);
    expect(out.extraction_metadata.gear).toMatchObject(gearMeta);
    expect(out.extraction_metadata.upgrade_version).toBe(UPGRADE_VERSION);

    await fs.rm(outputPath);
    await expect(run()).rejects.toThrow('no previous file');
    await expect(fs.access(outputPath)).rejects.toThrow();
  });

  it('(#608) an ordinary gear run takes the book text too', async () => {
    await fs.writeFile(stagingPath, '## Gear\nCost: 20eb.\n\nTuning Fork : Adds +2 to Humming and Whistling Skills.\n', 'utf-8');
    await extract(['gear'], createRoutedLlm(c => (c === 'gear' ? [{ name: 'Tuning Fork', category: 'Gear', cost: 20, availability: 'everyday', description: 'Hums.' }] : [])));
    expect((await readOutput()).gear[0].description).toBe('Adds +2 to Humming and Whistling Skills.');
  });

  // #358: the upgrade stamp is written only when the run covers what the file still needs (existingExpansion() has no
  // lifepath entry, so it predates #260 and needs ['lifepath']).
  it('(#358) a skills-only run on a pre-#260 file keeps it unstamped; a lifepath run and a full run stamp it', async () => {
    expect(UPGRADE_VERSION).toBe(44);
    await fs.writeFile(outputPath, JSON.stringify(existingExpansion()), 'utf-8');
    await extract(['skills']);
    expect((await readOutput()).extraction_metadata).not.toHaveProperty('upgrade_version');

    await extract(['lifepath']);
    expect((await readOutput()).extraction_metadata.upgrade_version).toBe(UPGRADE_VERSION);

    await fs.writeFile(outputPath, JSON.stringify(existingExpansion()), 'utf-8');
    await new GameDataExtractor(createMockDb() as any, createRoutedLlm() as any).extract(VALID_UUID, stagingPath);
    expect((await readOutput()).extraction_metadata.upgrade_version).toBe(UPGRADE_VERSION);
  });

  it('(#358) any run stamps a file that needs nothing, and a non-covering run keeps an older stamp', async () => {
    const meta = (extra: Record<string, unknown>) => existingExpansion({
      extraction_metadata: { ...existingExpansion().extraction_metadata, lifepath: { status: 'success', count: 0 }, ...extra },
    });
    await fs.writeFile(outputPath, JSON.stringify(meta({})), 'utf-8');
    await extract(['skills']);
    expect((await readOutput()).extraction_metadata.upgrade_version).toBe(UPGRADE_VERSION);

    // an old stamp (0) on a file that still needs lifepath (no lifepath entry) is carried by a skills run
    const old = existingExpansion();
    (old.extraction_metadata as Record<string, unknown>).upgrade_version = 0;
    await fs.writeFile(outputPath, JSON.stringify(old), 'utf-8');
    await extract(['skills']);
    expect((await readOutput()).extraction_metadata.upgrade_version).toBe(0);
  });

  it('(#358) checkpoints carry the old stamps, never the new upgrade_version', async () => {
    await fs.writeFile(outputPath, JSON.stringify(existingExpansion()), 'utf-8');
    const writes: string[] = [];
    const real = fs.writeFile.bind(fs);
    vi.spyOn(fs, 'writeFile').mockImplementation(async (file: any, data: any, opts?: any) => {
      if (typeof data === 'string' && data.includes('extraction_metadata')) writes.push(data);
      return real(file, data, opts);
    });
    await extract(['lifepath', 'skills']);
    expect(writes.length).toBeGreaterThan(1);
    for (const ckpt of writes.slice(0, -1).map(w => JSON.parse(w).extraction_metadata)) {
      expect(ckpt.normalization_version).toBe(2);
      expect(ckpt).not.toHaveProperty('upgrade_version');
    }
    expect(JSON.parse(writes[writes.length - 1]).extraction_metadata.upgrade_version).toBe(UPGRADE_VERSION);
  });

  it('(#475) a weapons-only upgrade run stamps 7; a failed weapons answer keeps the previous rows unstamped', async () => {
    const OLD = { name: 'Kept Pistol', type: 'ranged', damage: '2d6', rof: 2, cost: 50, availability: 'everyday' }; // no #475 field
    const file = () => {
      const f = existingExpansion({ weapons: [OLD] });
      Object.assign(f.extraction_metadata, { lifepath: { status: 'success', count: 0 }, upgrade_version: 6 });
      return f;
    };
    expect(upgradeCategories(file(), UPGRADE_VERSION, slug)).toEqual(['weapons']);
    const run = async (responder: (c: string) => unknown) => {
      await fs.writeFile(outputPath, JSON.stringify(file()), 'utf-8');
      await new GameDataExtractor(createMockDb() as any, createRoutedLlm(responder as (c: string) => unknown[]) as any)
        .extract(VALID_UUID, stagingPath, ['weapons'], undefined, { keepSnapshotOnFailure: true });
      return readOutput();
    };

    const ok = await run(c => (c === 'weapons' ? [{ ...OLD, name: 'Fresh Pistol', hands: 1 }] : []));
    expect(ok.weapons.map((w: { name: string }) => w.name)).toEqual(['Fresh Pistol']);
    expect(ok.extraction_metadata.upgrade_version).toBe(UPGRADE_VERSION);
    expect(upgradeCategories(ok, UPGRADE_VERSION, slug)).toEqual([]);

    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const failed = await run(c => (c === 'weapons' ? { not: 'an array' } : []));
    expect(failed.weapons).toEqual([OLD]);
    expect(failed.extraction_metadata.weapons.carried_from_snapshot).toBe(true);
    expect(failed.extraction_metadata.upgrade_version).toBe(6);
  });

  // #476 (R-A2): the UPGRADE_VERSION 8 signals are Core-only, so this run writes the Core slug's own files.
  describe('(#476) a Core fashion+programs+vehicles upgrade run', () => {
    const CORE = 'cyberpunk-red';
    const corePaths = { staging: path.join(STAGING, `${CORE}.md`), output: path.join(EXPANSIONS, `${CORE}.json`) };
    const HAT = { name: '[EXAMPLE] Bohemian Hats', category: 'Hats', style: 'Bohemian', cost: 10, availability: 'cheap' };
    const SLED = { name: '[EXAMPLE] Hover Sled', seats: 2, cost: 30000, availability: 'super_luxury' };
    const GREMLIN = { name: '[EXAMPLE] Gremlin', type: 'demon', cost: 1000, availability: 'very_expensive', effect: 'x' };
    const coreFile = () => {
      const file = existingExpansion({ sourcebook: CORE, fashion: [HAT], vehicles: [SLED], programs: [GREMLIN] });
      Object.assign(file.extraction_metadata, {
        fashion: { status: 'success', count: 1 }, vehicles: { status: 'success', count: 1 },
        programs: { status: 'success', count: 1 }, lifepath: { status: 'success', count: 0 },
        'situational-modifiers': { status: 'success', count: 0 }, 'role-templates': { status: 'success', count: 0 }, 'net-architecture': { status: 'success', count: 0 }, 'item-repair': { status: 'success', count: 0 }, 'medical-services': { status: 'success', count: 0 }, 'range-table': { status: 'success', count: 0 }, 'special-moves': { status: 'success', count: 0 }, economy: { status: 'success', count: 0 }, hazards: { status: 'success', count: 0 }, 'npc-stat-blocks': { status: 'success', count: 0 }, encounters: { status: 'success', count: 0 }, 'role-abilities': { status: 'success', count: 0 }, upgrade_version: 7,
      });
      return file;
    };
    const run = async (responder: (c: string) => unknown) => {
      await fs.writeFile(corePaths.output, JSON.stringify(coreFile()), 'utf-8');
      await new GameDataExtractor(createMockDb() as any, createRoutedLlm(responder as (c: string) => unknown[]) as any)
        .extract(VALID_UUID, corePaths.staging, ['fashion', 'programs', 'vehicles'], undefined, { keepSnapshotOnFailure: true });
      return JSON.parse(await fs.readFile(corePaths.output, 'utf-8'));
    };
    const fresh = (c: string): unknown[] => {
      if (c === 'fashion') return [{ ...HAT, name: '[EXAMPLE] Fresh Hats' }];
      if (c === 'vehicles') return [{ ...SLED, name: '[EXAMPLE] Fresh Sled' }];
      if (c === 'programs') return [{ ...GREMLIN, name: '[EXAMPLE] Fresh Gremlin' }];
      return [];
    };
    beforeEach(async () => { await fs.writeFile(corePaths.staging, SKILL_DOC, 'utf-8'); });
    afterEach(async () => {
      await fs.rm(corePaths.staging, { force: true });
      await fs.rm(corePaths.output, { force: true });
    });

    it('needs the three categories before; a covering run stamps the file even with no table to read (no loop)', async () => {
      expect(upgradeCategories(coreFile(), UPGRADE_VERSION, CORE)).toEqual(['fashion', 'programs', 'vehicles']);
      const after = await run(fresh);
      expect(after.vehicles.map((v: { name: string }) => v.name)).toEqual(['[EXAMPLE] Fresh Sled']);
      expect(after.extraction_metadata.upgrade_version).toBe(UPGRADE_VERSION);
      expect(upgradeCategories(after, UPGRADE_VERSION, CORE)).toEqual([]);
    });

    it('a failed vehicles answer keeps the previous rows and leaves the stamp unwritten', async () => {
      vi.spyOn(console, 'warn').mockImplementation(() => undefined);
      const after = await run(c => (c === 'vehicles' ? { not: 'an array' } : fresh(c)));
      expect(after.vehicles).toEqual([SLED]);
      expect(after.extraction_metadata.vehicles.carried_from_snapshot).toBe(true);
      expect(after.extraction_metadata.upgrade_version).toBe(7);
    });
  });

  it('(#358) an upgrade run keeps the previous items when a category comes back empty', async () => {
    const program = { name: 'Sword', type: 'attacker', cost: 100, availability: 'premium', stats: { atk: 3, def: 0, rez: 0 }, slot_cost: 1, effect: 'x' };
    const file = existingExpansion({ programs: [program] });
    (file.extraction_metadata as Record<string, any>).programs = { status: 'success', count: 1 };
    await fs.writeFile(outputPath, JSON.stringify(file), 'utf-8');
    await new GameDataExtractor(createMockDb() as any, createRoutedLlm() as any)
      .extract(VALID_UUID, stagingPath, ['programs'], undefined, { keepSnapshotOnFailure: true });
    expect((await readOutput()).programs).toEqual([program]);
  });

  it('(#358) an upgrade run keeps a failed category\'s previous items; gear is untouched by a run without gear', async () => {
    const program = { name: 'Sword', type: 'attacker', cost: 100, availability: 'premium', stats: { atk: 3, def: 0, rez: 0 }, slot_cost: 1, effect: 'x' };
    const gearRow = { name: 'Rope (60m/yd)', category: 'Survival', cost: 20, availability: 'cheap' };
    const file = existingExpansion({ programs: [program], gear: [gearRow] });
    (file.extraction_metadata as Record<string, any>).programs = { status: 'success', count: 1 };
    (file.extraction_metadata as Record<string, any>).gear = { status: 'success', count: 1 };
    // lifepath present: the file needs nothing else, so this programs run covers it and stamps it (one attempt, R2)
    (file.extraction_metadata as Record<string, any>).lifepath = { status: 'success', count: 0 };
    await fs.writeFile(outputPath, JSON.stringify(file), 'utf-8');
    const failing = createRoutedLlm(category => { if (category === 'programs') throw new Error('CLI logged out'); return []; });

    // #415: weapons answers, so this is a partial failure, not an outage (an all-reject run writes nothing, below)
    await new GameDataExtractor(createMockDb() as any, failing as any)
      .extract(VALID_UUID, stagingPath, ['programs', 'weapons'], undefined, { keepSnapshotOnFailure: true });

    const out = await readOutput();
    expect(out.programs).toEqual([program]);
    expect(out.extraction_metadata.programs.carried_from_snapshot).toBe(true);
    expect(out.gear).toEqual([gearRow]);
    expect(out.extraction_metadata.gear).toEqual({ status: 'success', count: 1, carried_from_snapshot: true });
    expect(out.extraction_metadata.upgrade_version).toBe(UPGRADE_VERSION);
  });

  it('(#415) a programs-only upgrade run whose calls all reject is an outage: the file is byte-identical', async () => {
    const program = { name: 'Sword', type: 'attacker', cost: 100, availability: 'premium', stats: { atk: 3, def: 0, rez: 0 }, slot_cost: 1, effect: 'x' };
    const file = existingExpansion({ programs: [program] });
    const meta = file.extraction_metadata as Record<string, any>;
    meta.programs = { status: 'success', count: 1 };
    // every category has an entry (a missing entry marks a partial file: extraction_failed, outageKeptStatus)
    for (const c of ['skills', 'critical-injuries', 'ammunition', 'weapon-attachments', 'lifepath']) meta[c] = { status: 'success', count: 0 };
    const before = JSON.stringify(file);
    await fs.writeFile(outputPath, before, 'utf-8');
    const failing = createRoutedLlm(() => { throw new Error('CLI logged out'); });
    const db = createMockDb();
    const outcome = await new GameDataExtractor(db as any, failing as any)
      .extract(VALID_UUID, stagingPath, ['programs'], undefined, { keepSnapshotOnFailure: true });
    expect(outcome).toEqual({ wrote: false, outage: true });
    expect(await fs.readFile(outputPath, 'utf-8')).toBe(before);
    const last = db._runMock.mock.calls[db._runMock.mock.calls.length - 1] as unknown[];
    expect(last[0]).toBe('extraction_complete');
    expect(last[1]).toBe(OUTAGE_KEPT_MESSAGE);
  });

  // Epic #361 audit follow-through (Fix B): a partial chunk failure is a failure. The Core Rulebook file below needs
  // `programs` (a combat program without stats), so a programs-only upgrade run covers it.
  describe('(#358) partial chunk failure in an upgrade run', () => {
    const CORE = 'cyberpunk-red';
    const corePaths = { staging: path.join(STAGING, `${CORE}.md`), output: path.join(EXPANSIONS, `${CORE}.json`) };
    const SWORD = { name: 'Sword', type: 'attacker', cost: 100, availability: 'premium', stats: { atk: 3, def: 0, rez: 0 }, slot_cost: 1, effect: 'x' };
    const STATLESS = { name: 'Hellhound', type: 'black_ice', cost: 500, availability: 'luxury', effect: 'y' };
    const coreFile = () => {
      const file = existingExpansion({ sourcebook: CORE, programs: [SWORD, STATLESS] });
      // #468: a Core file that already has its situational-modifiers and role-templates entries (else the upgrade also needs them)
      Object.assign(file.extraction_metadata, {
        programs: { status: 'success', count: 2 }, lifepath: { status: 'success', count: 0 },
        'situational-modifiers': { status: 'success', count: 0 }, 'role-templates': { status: 'success', count: 0 }, 'net-architecture': { status: 'success', count: 0 }, 'item-repair': { status: 'success', count: 0 }, 'medical-services': { status: 'success', count: 0 }, 'range-table': { status: 'success', count: 0 }, 'special-moves': { status: 'success', count: 0 }, economy: { status: 'success', count: 0 }, hazards: { status: 'success', count: 0 }, 'npc-stat-blocks': { status: 'success', count: 0 }, encounters: { status: 'success', count: 0 }, 'role-abilities': { status: 'success', count: 0 },
      });
      return file;
    };
    const runPrograms = async (answer: { items: unknown[]; failed_chunks?: number }) => {
      const proto = GameDataExtractor.prototype as any;
      const original = proto.extractCategory;
      vi.spyOn(proto, 'extractCategory').mockImplementation(function (this: unknown, ...args: unknown[]) {
        if (args[0] !== 'programs') return original.apply(this, args);
        return Promise.resolve({
          metadata: { status: 'success', count: answer.items.length, ...(answer.failed_chunks ? { failed_chunks: answer.failed_chunks } : {}) },
          items: answer.items.map(i => ({ ...(i as object) })),
        });
      });
      vi.spyOn(console, 'warn').mockImplementation(() => undefined);
      await new GameDataExtractor(createMockDb() as any, createRoutedLlm() as any)
        .extract(VALID_UUID, corePaths.staging, ['programs'], undefined, { keepSnapshotOnFailure: true });
      return JSON.parse(await fs.readFile(corePaths.output, 'utf-8'));
    };
    beforeEach(async () => {
      await fs.writeFile(corePaths.staging, SKILL_DOC, 'utf-8');
      await fs.writeFile(corePaths.output, JSON.stringify(coreFile()), 'utf-8');
    });
    afterEach(async () => {
      await fs.rm(corePaths.staging, { force: true });
      await fs.rm(corePaths.output, { force: true });
    });

    it('a category with failed_chunks > 0 keeps the previous items and the file stays unstamped (retried next boot)', async () => {
      const out = await runPrograms({ items: [{ ...SWORD, name: 'Partial Sword' }], failed_chunks: 2 });
      expect(out.programs).toEqual([SWORD, STATLESS]);
      expect(out.extraction_metadata.programs.count).toBe(2);
      expect(out.extraction_metadata.programs.carried_from_snapshot).toBe(true);
      expect(out.extraction_metadata).not.toHaveProperty('upgrade_version');
    });

    it('a clean answer (no failed chunks) replaces the items and stamps the file (one attempt per UPGRADE_VERSION)', async () => {
      const out = await runPrograms({ items: [{ ...SWORD, name: 'Fresh Sword' }] });
      expect(out.programs.map((p: { name: string }) => p.name)).toEqual(['Fresh Sword']);
      expect(out.extraction_metadata.programs).not.toHaveProperty('carried_from_snapshot');
      expect(out.extraction_metadata.programs.count).toBe(out.programs.length);
      expect(out.extraction_metadata.upgrade_version).toBe(UPGRADE_VERSION);
    });
  });

  // Epic #361 final review (C1/C2/C3): the keep-snapshot decision is made from a category's OWN answer, before gear
  // dedup and routing, and gear's claims for a kept category come from the snapshot rows that will be written.
  describe('(#358) upgrade run: keep decision vs gear dedup and routing', () => {
    const AUDIO = { name: 'Audio Booster', type: 'cyberaudio', humanity_loss: '2', cost: 100, description: 'x', install: 'clinic', availability: 'premium' };
    const CHIP = { name: 'Other Chip', type: 'neuralware', humanity_loss: '2', cost: 100, description: 'x', install: 'clinic', availability: 'premium' };
    const DOC = '## Cyberware\n| Name | Cost |\n|---|---|\n| Audio Booster | 100eb (Premium) |\n## Gear\nCost: 100eb (Premium)\nAudio Booster\n';
    const COSTED = ['weapons', 'cyberware', 'gear', 'armor', 'fashion', 'programs', 'vehicles', 'ammunition', 'weapon-attachments'];
    // Needs every costed category (two gear rows with one meaning key, #357); lifepath present, so nothing else.
    const seamFile = () => {
      const meta: Record<string, unknown> = { extracted_at: '2026-01-01T00:00:00.000Z', normalization_version: 2 };
      const f: Record<string, unknown> = { sourcebook: slug, version: '1' };
      for (const c of [...COSTED, 'skills', 'critical-injuries', 'lifepath']) { meta[c] = { status: 'success', count: 0 }; f[c] = []; }
      f.cyberware = [AUDIO, CHIP]; meta.cyberware = { status: 'success', count: 2 };
      f.gear = [{ name: 'Rope (60m/yd)', category: 'Survival', cost: 20, availability: 'cheap' }, { name: 'Rope (60m/yds)', category: 'Survival', cost: 20, availability: 'cheap' }];
      meta.gear = { status: 'success', count: 2 };
      f.extraction_metadata = meta;
      return f;
    };
    const upgradeRun = async (
      responder: (category: string) => unknown[],
      llm: { complete: unknown; parseJSON: unknown } = createRoutedLlm(responder),
      targets: string[] = COSTED,
      options: { keepSnapshotOnFailure?: boolean } | undefined = { keepSnapshotOnFailure: true },
    ) => {
      vi.spyOn(console, 'warn').mockImplementation(() => undefined);
      vi.spyOn(console, 'log').mockImplementation(() => undefined);
      await new GameDataExtractor(createMockDb() as any, llm as any)
        .extract(VALID_UUID, stagingPath, targets as any, undefined, options);
      return readOutput();
    };
    // #376: extraction prompts sent (validation verdict calls carry no "Extract only <category> items" prompt).
    const extractionCalls = (llm: ReturnType<typeof createRoutedLlm>) =>
      llm.complete.mock.calls.map(([sys]: [string]) => categoryOf(sys)).filter((c: string) => c !== '?');
    // #376: every complete() resolves with this text (the model answered, but not with a usable array).
    const textLlm = (text: string) => ({
      complete: vi.fn().mockImplementation(async () => ({ text, provider: 'cli' })),
      parseJSON: vi.fn().mockImplementation((t: string) => JSON.parse(t)),
    });
    const outage = (): unknown[] => { throw new Error('CLI logged out'); };
    const withAttempts = (count: number) => {
      const f = seamFile();
      (f.extraction_metadata as Record<string, unknown>).upgrade_attempts = { version: UPGRADE_VERSION, count };
      return f;
    };
    const names = (rows: Array<{ name: string }>) => rows.map(r => r.name);
    beforeEach(async () => {
      await fs.writeFile(stagingPath, DOC, 'utf-8');
      await fs.writeFile(outputPath, JSON.stringify(seamFile()), 'utf-8');
    });

    it('C1: cyberware answered [] and gear routed one row into it -> cyberware keeps its snapshot rows (clean answer still stamps)', async () => {
      const routed = { name: 'Routed Implant', category: 'Cyberware', type: 'neuralware', humanity_loss: '2', cost: 500, availability: 'expensive', install: 'clinic', description: 'd' };
      const out = await upgradeRun(c => (c === 'gear' ? [routed] : []));
      expect(out.cyberware).toEqual([AUDIO, CHIP]);
      expect(out.extraction_metadata.cyberware).toMatchObject({ status: 'success', count: 2, carried_from_snapshot: true });
      // the routed row is neither written into the kept category nor left in gear; it is listed with a reason
      expect(names(out.gear)).not.toContain('Routed Implant');
      expect(out.extraction_metadata.gear.dropped_routing_items.map((d: { name: string }) => d.name)).toContain('Routed Implant');
      expect(out.extraction_metadata.upgrade_version).toBe(UPGRADE_VERSION);
    });

    it('C2: a category kept from the snapshot claims its snapshot rows, so gear does not keep a row it holds', async () => {
      const f = seamFile();
      f.weapons = [WEAPON];
      (f.extraction_metadata as Record<string, unknown>).weapons = { status: 'success', count: 1 };
      await fs.writeFile(outputPath, JSON.stringify(f), 'utf-8');
      const out = await upgradeRun(c => {
        if (c === 'weapons') throw new Error('down');
        return c === 'gear' ? [{ name: 'Kept Pistol', category: 'Electronics', cost: 50, availability: 'everyday' }] : [];
      });
      expect(out.weapons).toEqual([WEAPON]);
      expect(names(out.gear)).not.toContain('Kept Pistol');
      expect(out.extraction_metadata.gear.dropped_dedup_items).toEqual([{ name: 'Kept Pistol', winning_category: 'weapons' }]);
      expect(out.extraction_metadata).not.toHaveProperty('upgrade_version');
    });

    it('C2: kept cyberware claims like a fresh cyberware answer (the #357 gear-side rule applies the same way)', async () => {
      // The reviewer's case: gear 'Audio Booster' labelled Electronics, claimed only by cyberware. #357 keeps such a
      // gear row (isGearSideOfCyberwareName), so the invariant is parity with a fresh cyberware answer.
      const gearRow = { name: 'Audio Booster', category: 'Electronics', cost: 100, availability: 'premium' };
      const fresh = await upgradeRun(c => (c === 'cyberware' ? [AUDIO, CHIP] : c === 'gear' ? [gearRow] : []));
      await fs.writeFile(outputPath, JSON.stringify(seamFile()), 'utf-8');
      const kept = await upgradeRun(c => {
        if (c === 'cyberware') throw new Error('down');
        return c === 'gear' ? [gearRow] : [];
      });
      expect(kept.cyberware).toEqual([AUDIO, CHIP]);
      expect(kept.gear).toEqual(fresh.gear);
      // a cyberware-labelled gear row of a kept-cyberware name is dropped by the claim, as with a fresh answer
      await fs.writeFile(outputPath, JSON.stringify(seamFile()), 'utf-8');
      const labelled = await upgradeRun(c => {
        if (c === 'cyberware') throw new Error('down');
        return c === 'gear' ? [{ ...gearRow, category: 'Cyberaudio' }] : [];
      });
      expect(labelled.extraction_metadata.gear.dropped_dedup_items).toEqual([{ name: 'Audio Booster', winning_category: 'cyberware' }]);
    });

    // #377: gear kept from the snapshot (partial answer or whole failure). Routing still runs; this run's routing drops
    // are listed on the kept gear metadata, and kept gear rows claimed by this run's FRESH categories are dropped.
    const ROPES = () => (seamFile().gear as unknown[]);
    const ROUTED_IMPLANT = { name: 'Routed Implant', category: 'Cyberware', type: 'neuralware', humanity_loss: '2', cost: 500, availability: 'expensive', install: 'clinic', description: 'd' };
    const ROUTED_BIKE = { name: 'Routed Bike', category: 'Vehicles', cost: 1000, availability: 'expensive' };
    const MESH_VEST = { name: 'Mesh Vest', category: 'Armor', sp: 7, penalty: 0, cost: 100, availability: 'premium' };
    const NO_VEHICLES = COSTED.filter(c => c !== 'vehicles');
    const KEPT_TARGET = 'target category kept from the previous file';
    const NOT_IN_RUN = 'target category not in this run';
    // A gear answer with failed_chunks 1 (gear kept); every other category calls through. Spy once per test.
    const partialGear = (rows: unknown[]) => {
      const proto = GameDataExtractor.prototype as any;
      const original = proto.extractCategory;
      vi.spyOn(proto, 'extractCategory').mockImplementation(function (this: unknown, ...args: unknown[]) {
        if (args[0] !== 'gear') return original.apply(this, args);
        return Promise.resolve({
          metadata: { status: 'success', count: rows.length, failed_chunks: 1 },
          items: rows.map(r => ({ ...(r as object) })),
        });
      });
    };
    const cyberwareDown = (c: string): unknown[] => { if (c === 'cyberware') throw new Error('down'); return []; };
    const runRoutedPartial = () => upgradeRun(cyberwareDown, undefined, NO_VEHICLES);
    const writeFile = (gear: unknown[], gearMeta: Record<string, unknown>, extra: Record<string, unknown> = {}) => {
      const f = seamFile();
      f.gear = gear;
      Object.assign(f, extra);
      (f.extraction_metadata as Record<string, unknown>).gear = gearMeta;
      return fs.writeFile(outputPath, JSON.stringify(f), 'utf-8');
    };
    const routingNames = (out: any) => out.extraction_metadata.gear.dropped_routing_items.map((d: { name: string }) => d.name);

    it('#377 (a): kept gear lists this run\'s routing drops into a kept or out-of-run target', async () => {
      partialGear([ROUTED_IMPLANT, ROUTED_BIKE]);
      const out = await runRoutedPartial();
      expect(out.gear).toEqual(ROPES());
      expect(out.cyberware).toEqual([AUDIO, CHIP]);
      const drops = out.extraction_metadata.gear.dropped_routing_items;
      expect(drops.map((d: { name: string }) => d.name)).toEqual(['Routed Implant', 'Routed Bike']);
      expect(drops.map((d: { ajv_errors: string }) => d.ajv_errors)).toEqual([KEPT_TARGET, NOT_IN_RUN]);
      expect(out.extraction_metadata.gear.count).toBe(2);
      expect(out.extraction_metadata.gear.carried_from_snapshot).toBe(true);
    });

    it('#665: kept gear lists the skipped services rows, except a name the kept rows hold', async () => {
      const drop = (name: string) => ({ name, target: 'none', ajv_errors: 'services and entertainment price list, not gear' });
      const proto = GameDataExtractor.prototype as any;
      const original = proto.extractCategory;
      vi.spyOn(proto, 'extractCategory').mockImplementation(function (this: unknown, ...args: unknown[]) {
        if (args[0] !== 'gear') return original.apply(this, args);
        return Promise.resolve({
          metadata: { status: 'success', count: 1, failed_chunks: 1 },
          items: [{ ...ROUTED_IMPLANT }],
          servicesDrops: new Map([[meaningNameKey('Holo Show'), drop('Holo Show')], [meaningNameKey('Sky Taxi Ride'), drop('Sky Taxi Ride')]]),
        });
      });
      await writeFile([...ROPES(), { name: 'Holo Show', category: 'Gear', cost: 50, availability: 'costly' }], { status: 'success', count: 3 });
      const out = await runRoutedPartial();
      expect(names(out.gear)).toContain('Holo Show');
      expect(routingNames(out)).toEqual(['Routed Implant', 'Sky Taxi Ride']);
    });

    it('#377 (a\'): with gear kept, a row routed into a fresh target still lands there (routing is not skipped)', async () => {
      partialGear([MESH_VEST]);
      const out = await upgradeRun(() => []);
      expect(names(out.armor)).toEqual(['Mesh Vest']);
      expect(out.gear).toEqual(ROPES());
    });

    it('#377 (b): kept gear rows claimed by fresh categories are dropped and listed after the previous entries', async () => {
      await writeFile([
        ...ROPES(),
        { name: 'Kept Pistol', category: 'Electronics', cost: 50, availability: 'everyday' },
        { name: 'Other Chip', category: 'Cyberware - Neuralware', cost: 100, availability: 'premium' },
      ], { status: 'success', count: 4, dropped_dedup_items: [{ name: 'Old Row', winning_category: 'armor' }] });
      const out = await upgradeRun(c => {
        if (c === 'gear') throw new Error('down');
        return c === 'weapons' ? [WEAPON] : c === 'cyberware' ? [AUDIO, CHIP] : [];
      });
      expect(names(out.gear)).toEqual(['Rope (60m/yd)', 'Rope (60m/yds)']);
      expect(out.extraction_metadata.gear.dropped_dedup_items).toEqual([
        { name: 'Old Row', winning_category: 'armor' },
        { name: 'Kept Pistol', winning_category: 'weapons' },
        { name: 'Other Chip', winning_category: 'cyberware' },
      ]);
      expect(out.extraction_metadata.gear.count).toBe(2);
      expect(out.extraction_metadata.gear.status).toBe('success');
      expect(out.extraction_metadata.gear).not.toHaveProperty('count_corrected_from');
      expect(names(out.weapons)).toEqual(['Kept Pistol']);
      expect(names(out.cyberware)).toEqual(['Audio Booster', 'Other Chip']);
    });

    it('#377 (c): a kept gear row claimed only by cyberware that says gear survives; metadata is the snapshot entry', async () => {
      const booster = { name: 'Audio Booster', category: 'Electronics', cost: 100, availability: 'premium' };
      await writeFile([...ROPES(), booster], { status: 'success', count: 3 });
      const out = await upgradeRun(c => {
        if (c === 'gear') throw new Error('down');
        return c === 'cyberware' ? [AUDIO, CHIP] : [];
      });
      expect(out.gear).toEqual([...ROPES(), booster]);
      expect(out.extraction_metadata.gear).toEqual({ status: 'success', count: 3, carried_from_snapshot: true });
    });

    it('#377 (d): kept categories do not claim against kept gear (an outage leaves gear as it was)', async () => {
      const gear = [...ROPES(), { name: 'Kept Pistol', category: 'Electronics', cost: 50, availability: 'everyday' }];
      await writeFile(gear, { status: 'success', count: 3 }, { weapons: [WEAPON] });
      const f = JSON.parse(await fs.readFile(outputPath, 'utf-8'));
      f.extraction_metadata.weapons = { status: 'success', count: 1 };
      await fs.writeFile(outputPath, JSON.stringify(f), 'utf-8');
      const out = await upgradeRun(outage);
      expect(out.gear).toEqual(gear);
      expect(out.weapons).toEqual([WEAPON]);
      expect(out.extraction_metadata.gear).not.toHaveProperty('dropped_dedup_items');
    });

    it('#377 (H1): a malformed previous dropped_routing_items never aborts the run; only valid entries are kept', async () => {
      partialGear([ROUTED_IMPLANT, ROUTED_BIKE]);
      await writeFile(ROPES(), { status: 'success', count: 2, dropped_routing_items: 'x' });
      expect(routingNames(await runRoutedPartial())).toEqual(['Routed Implant', 'Routed Bike']);

      await writeFile(ROPES(), {
        status: 'success', count: 2,
        dropped_routing_items: [null, 5, { name: 1 }, { name: 'Prev', target: 'armor', ajv_errors: 'e' }],
      });
      expect(routingNames(await runRoutedPartial())).toEqual(['Prev', 'Routed Implant', 'Routed Bike']);
    });

    // #395 item 6: prior routing drops are projected once at snapshot read (known keys, scalar original_item, <= 1000).
    const LEAKY_PRIOR = { name: 'Prev', target: 'armor', ajv_errors: 'e', extra: 'LEAK', original_item: { name: 'P', nested: { a: 1 }, notes: 'n' } };
    const PROJECTED_PRIOR = { name: 'Prev', target: 'armor', ajv_errors: 'e', original_item: { name: 'P', notes: 'n' } };

    it('#395: a previous routing entry is written projected, before this run\'s fresh drops', async () => {
      partialGear([ROUTED_IMPLANT, ROUTED_BIKE]);
      await writeFile(ROPES(), { status: 'success', count: 2, dropped_routing_items: [LEAKY_PRIOR] });
      const drops = (await runRoutedPartial()).extraction_metadata.gear.dropped_routing_items;
      expect(drops[0]).toEqual(PROJECTED_PRIOR);
      expect(drops.slice(1).map((d: { name: string }) => d.name)).toEqual(['Routed Implant', 'Routed Bike']);
    });

    it('#395: with gear kept and no fresh drops, the previous routing list is written projected and capped at 1000', async () => {
      const prior = [LEAKY_PRIOR, ...Array.from({ length: 1005 }, (_, i) => ({ name: `Prev ${i}`, target: 'armor', ajv_errors: 'e' }))];
      await writeFile(ROPES(), { status: 'success', count: 2, dropped_routing_items: prior });
      const out = await upgradeRun(c => {
        if (c === 'gear') throw new Error('down');
        return c === 'cyberware' ? [AUDIO, CHIP] : [];
      });
      const drops = out.extraction_metadata.gear.dropped_routing_items;
      expect(drops).toHaveLength(1000);
      expect(drops[0]).toEqual(PROJECTED_PRIOR);
      expect(JSON.stringify(drops)).not.toContain('LEAK');
    });

    it('#377 (T2): a repeated kept run does not grow the list', async () => {
      partialGear([ROUTED_IMPLANT, ROUTED_BIKE]);
      await runRoutedPartial();
      const out = await runRoutedPartial();
      expect(routingNames(out)).toEqual(['Routed Implant', 'Routed Bike']);
    });

    it('#377 (T2): an entry with the same name, target and reason keeps the previous one (first wins)', async () => {
      partialGear([ROUTED_IMPLANT, ROUTED_BIKE]);
      await writeFile(ROPES(), {
        status: 'success', count: 2,
        dropped_routing_items: [{ name: 'Routed Implant', target: 'cyberware', ajv_errors: KEPT_TARGET, original_item: { marker: 'prev' } }],
      });
      const drops = (await runRoutedPartial()).extraction_metadata.gear.dropped_routing_items;
      expect(drops).toHaveLength(2);
      expect(drops[0].name).toBe('Routed Implant');
      expect(drops[0].original_item).toEqual({ marker: 'prev' });
    });

    it('#377 (T3): the merged list is capped at 1000 entries, previous entries first', async () => {
      partialGear([ROUTED_IMPLANT, ROUTED_BIKE]);
      const prior = Array.from({ length: 1000 }, (_, i) => ({ name: `Prev ${i}`, target: 'armor', ajv_errors: 'e' }));
      await writeFile(ROPES(), { status: 'success', count: 2, dropped_routing_items: prior });
      const out = await runRoutedPartial();
      expect(routingNames(out)).toEqual(prior.map(p => p.name));
    });

    it('#377: with only routing drops added, a stale kept count is still corrected and recorded', async () => {
      partialGear([ROUTED_IMPLANT, ROUTED_BIKE]);
      await writeFile(ROPES(), { status: 'success', count: 5 });
      const out = await runRoutedPartial();
      expect(routingNames(out)).toEqual(['Routed Implant', 'Routed Bike']);
      expect(out.extraction_metadata.gear.count).toBe(2);
      expect(out.extraction_metadata.gear.count_corrected_from).toBe(5);
    });

    it('#377: a row routed into a fresh target this run claims the same-name kept gear row', async () => {
      await writeFile([...ROPES(), { name: 'Mesh Vest', category: 'Survival', cost: 100, availability: 'premium' }], { status: 'success', count: 3 });
      partialGear([MESH_VEST]);
      const out = await upgradeRun(() => []);
      expect(names(out.armor)).toEqual(['Mesh Vest']);
      expect(out.gear).toEqual(ROPES());
      expect(out.extraction_metadata.gear.dropped_dedup_items).toEqual([{ name: 'Mesh Vest', winning_category: 'armor' }]);
    });

    it('#377: a kept gear Cyberdeck is claimed by the fresh programs deck under its canonical name', async () => {
      await writeFile([...ROPES(), { name: 'Cyberdeck', category: 'Electronics', cost: 500, availability: 'expensive' }], { status: 'success', count: 3 });
      const out = await upgradeRun(c => {
        if (c === 'gear') throw new Error('down');
        return c === 'programs' ? [{ name: 'Cyberdeck', type: 'cyberdeck', cost: 500, slots: 7, availability: 'expensive' }] : [];
      });
      expect(names(out.programs)).toEqual(['Cyberdeck (Standard Quality)']);
      expect(out.gear).toEqual(ROPES());
      expect(out.extraction_metadata.gear.dropped_dedup_items).toEqual([{ name: 'Cyberdeck', winning_category: 'programs' }]);
    });

    it('C3: three failed upgrade runs record attempts; upgradeCategories then returns [] (no 4th automatic run)', async () => {
      const failing = (c: string) => { if (c === 'cyberware') throw new Error('down'); return []; };
      const needsAfter = async () => upgradeCategories(await readOutput(), UPGRADE_VERSION, slug);
      expect(await needsAfter()).toEqual(COSTED_IN_CATALOG_ORDER);
      for (let n = 1; n <= UPGRADE_MAX_ATTEMPTS; n++) {
        const llm = createRoutedLlm(failing);
        const out = await upgradeRun(failing, llm);
        // #376: another category was asked and answered, so this is a failed run, not an outage
        expect(extractionCalls(llm)).toContain('gear');
        expect(out.extraction_metadata).not.toHaveProperty('upgrade_version');
        expect(out.extraction_metadata.upgrade_attempts).toEqual({ version: UPGRADE_VERSION, count: n });
        expect(await needsAfter()).toEqual(n < UPGRADE_MAX_ATTEMPTS ? COSTED_IN_CATALOG_ORDER : []);
      }
    });

    it('C3: attempts recorded for an older UPGRADE_VERSION restart at 1; a successful run stamps as before', async () => {
      const f = seamFile();
      (f.extraction_metadata as Record<string, unknown>).upgrade_attempts = { version: UPGRADE_VERSION - 1, count: 3 };
      await fs.writeFile(outputPath, JSON.stringify(f), 'utf-8');
      const failed = await upgradeRun(c => { if (c === 'cyberware') throw new Error('down'); return []; });
      expect(failed.extraction_metadata.upgrade_attempts).toEqual({ version: UPGRADE_VERSION, count: 1 });

      const ok = await upgradeRun(c => (c === 'cyberware' ? [AUDIO, CHIP] : []));
      expect(ok.extraction_metadata.upgrade_version).toBe(UPGRADE_VERSION);
      expect(upgradeCategories(ok, UPGRADE_VERSION, slug)).toEqual([]);
    });

    it('#376: three outage runs (every LLM call rejects) count no attempt; the file stays unstamped and needed', async () => {
      const before = await fs.readFile(outputPath, 'utf-8');
      for (let n = 1; n <= 3; n++) {
        const llm = createRoutedLlm(outage);
        const out = await upgradeRun(outage, llm);
        // #415: an outage run writes nothing
        expect(await fs.readFile(outputPath, 'utf-8')).toBe(before);
        expect(extractionCalls(llm).length).toBeGreaterThanOrEqual(1);
        expect(out.extraction_metadata).not.toHaveProperty('upgrade_version');
        expect(out.extraction_metadata).not.toHaveProperty('upgrade_attempts');
        expect(out.cyberware).toEqual([AUDIO, CHIP]);
        expect(upgradeCategories(out, UPGRADE_VERSION, slug)).toEqual(COSTED_IN_CATALOG_ORDER);
        // the run counters are in memory only
        expect(await fs.readFile(outputPath, 'utf-8')).not.toMatch(/attempted|responded|breaker/);
      }
    });

    it('#376: an outage run at count 2 leaves the count at 2', async () => {
      await fs.writeFile(outputPath, JSON.stringify(withAttempts(2)), 'utf-8');
      const out = await upgradeRun(outage);
      expect(out).toEqual(withAttempts(2)); // #415: the file is unchanged
      expect(out.extraction_metadata.upgrade_attempts).toEqual({ version: UPGRADE_VERSION, count: 2 });
      expect(upgradeCategories(out, UPGRADE_VERSION, slug)).toEqual(COSTED_IN_CATALOG_ORDER);
    });

    it('#376: prose answers are responses, so failed runs count attempts (1, 2, 3, then no automatic run)', async () => {
      for (let n = 1; n <= 3; n++) {
        const out = await upgradeRun(() => [], textLlm('I cannot help with that'));
        expect(out.extraction_metadata).not.toHaveProperty('upgrade_version');
        expect(out.extraction_metadata.upgrade_attempts).toEqual({ version: UPGRADE_VERSION, count: n });
      }
      expect(upgradeCategories(await readOutput(), UPGRADE_VERSION, slug)).toEqual([]);
    });

    it('#376: an object answer for every call of a cyberware-only upgrade run counts one attempt', async () => {
      const out = await upgradeRun(() => [], textLlm('{}'), ['cyberware']);
      expect(out.cyberware).toEqual([AUDIO, CHIP]);
      expect(out.extraction_metadata.upgrade_attempts).toEqual({ version: UPGRADE_VERSION, count: 1 });
    });

    // Six ~16 KB priced gear sections: each is its own extraction chunk (MAX_CHUNK_BYTES 25 KB).
    const bigGearDoc = (head = '') => head + Array.from({ length: 6 }, (_, i) =>
      `## Gear ${i + 1}\nCost: 100eb (Premium)\n\n${'Survival gear line for the outage breaker test.\n'.repeat(330)}`).join('\n');

    it('#376/#415: the breaker stops every outage run after at most 4 extraction calls, with or without the keep option', async () => {
      await fs.writeFile(stagingPath, bigGearDoc(), 'utf-8');

      // 3 settled rejections trip it; with 2 workers one more call can be in flight at that moment (K + 1)
      const kept = createRoutedLlm(outage);
      const out = await upgradeRun(outage, kept);
      expect(extractionCalls(kept).length).toBeGreaterThanOrEqual(1);
      expect(extractionCalls(kept).length).toBeLessThanOrEqual(4);
      expect(out.cyberware).toEqual([AUDIO, CHIP]);
      expect(out.gear).toEqual(seamFile().gear);
      expect(out.extraction_metadata).not.toHaveProperty('upgrade_attempts');

      await fs.writeFile(outputPath, JSON.stringify(seamFile()), 'utf-8');
      const before = await fs.readFile(outputPath, 'utf-8');
      const noKeep = createRoutedLlm(outage);
      await upgradeRun(outage, noKeep, COSTED, {});
      expect(extractionCalls(noKeep).length).toBeGreaterThanOrEqual(1);
      expect(extractionCalls(noKeep).length).toBeLessThanOrEqual(4);
      expect(await fs.readFile(outputPath, 'utf-8')).toBe(before);
    });

    it('#376: a call still in flight is not a failure: the breaker counts settled rejections only', async () => {
      await fs.writeFile(stagingPath, bigGearDoc('## Cyberware\nCyberware section.\n\n'), 'utf-8');
      let release!: (v: { text: string; provider: string }) => void;
      const pending = new Promise<{ text: string; provider: string }>(r => { release = r; });
      let cyberwareCalls = 0;
      const llm = {
        complete: vi.fn().mockImplementation(async (sys: string) => {
          const c = categoryOf(sys);
          if (c === 'gear') throw new Error('gear chunk rejected');
          if (c === 'cyberware' && ++cyberwareCalls === 1) return pending;
          return { text: '[]', provider: 'cli' };
        }),
        parseJSON: vi.fn().mockImplementation((t: string) => JSON.parse(t)),
      };
      vi.spyOn(console, 'warn').mockImplementation(() => undefined);
      vi.spyOn(console, 'log').mockImplementation(() => undefined);
      const run = new GameDataExtractor(createMockDb() as any, llm as any)
        .extract(VALID_UUID, stagingPath, ['cyberware', 'gear'] as any, undefined, { keepSnapshotOnFailure: true });
      const before = await fs.readFile(outputPath, 'utf-8');
      // the pending cyberware call is not a rejection: gear sends 3 chunks (2 rejections + 1 in flight would stop at 2)
      const gearCalls = () => extractionCalls(llm as any).filter((c: string) => c === 'gear').length;
      await vi.waitFor(() => expect(gearCalls()).toBe(3), { timeout: 5000 });
      await new Promise(r => setTimeout(r, 20));
      expect(cyberwareCalls).toBe(1);
      expect(gearCalls()).toBe(3); // then the breaker skipped the remaining gear chunks
      release({ text: '[]', provider: 'cli' });
      await run;
      // #415 (B1): the late cyberware answer came after the breaker skipped chunks, so the run is an outage: no write
      expect(await fs.readFile(outputPath, 'utf-8')).toBe(before);
    });

    it('#415: an outage run ends before the suspicious auto-retry, so a retry sends nothing past the breaker', async () => {
      await fs.writeFile(stagingPath, bigGearDoc(), 'utf-8');
      const retrySpy = vi.spyOn(GameDataExtractor.prototype as any, 'buildRagAugmentedContext');
      const llm = createRoutedLlm(outage);
      const out = await upgradeRun(outage, llm, ['gear']);
      // gear would be suspicious (Cost: lines, 0 items), but the outage outcome comes first; one worker: 3 calls
      expect(retrySpy).not.toHaveBeenCalled();
      expect(extractionCalls(llm)).toHaveLength(3);
      expect(out).toEqual(seamFile());
    });

    it('#415 (supersedes epic #382 final review): the breaker is on with no previous rows to keep; the outage writes nothing', async () => {
      await fs.writeFile(stagingPath, bigGearDoc(), 'utf-8');
      const f = seamFile();
      f.gear = [];
      delete (f.extraction_metadata as Record<string, unknown>).gear; // the crashed first import never finished gear
      await fs.writeFile(outputPath, JSON.stringify(f), 'utf-8');
      let calls = 0;
      const llm = createRoutedLlm(() => { if (++calls <= 3) throw new Error('transient CLI failure'); return []; });
      const before = await fs.readFile(outputPath, 'utf-8');
      await upgradeRun(outage, llm, ['gear']);
      // 3 early rejections trip the breaker (one worker): the remaining chunks are not sent, and nothing is lost
      // because an outage run writes nothing (Assumption 2: the book is retried or re-extracted later)
      expect(extractionCalls(llm)).toHaveLength(3);
      expect(await fs.readFile(outputPath, 'utf-8')).toBe(before);
    });

    it('#376: after the cap a skills-only re-extract (no options) does not stamp and keeps the attempts', async () => {
      await fs.writeFile(outputPath, JSON.stringify(withAttempts(UPGRADE_MAX_ATTEMPTS)), 'utf-8');
      await new GameDataExtractor(createMockDb() as any, createRoutedLlm() as any).extract(VALID_UUID, stagingPath, ['skills']);
      const out = await readOutput();
      expect(out.extraction_metadata).not.toHaveProperty('upgrade_version');
      expect(out.extraction_metadata.upgrade_attempts).toEqual({ version: UPGRADE_VERSION, count: 3 });
      expect((upgradeCategories as any)(out, UPGRADE_VERSION, slug, { ignoreAttemptCap: true })).toEqual(COSTED_IN_CATALOG_ORDER);
      expect(upgradeCategories(out, UPGRADE_VERSION, slug)).toEqual([]);
    });

    it('#376: after the cap a covering clean run stamps and drops the attempts', async () => {
      await fs.writeFile(outputPath, JSON.stringify(withAttempts(UPGRADE_MAX_ATTEMPTS)), 'utf-8');
      vi.spyOn(console, 'warn').mockImplementation(() => undefined);
      vi.spyOn(console, 'log').mockImplementation(() => undefined);
      await new GameDataExtractor(createMockDb() as any, createRoutedLlm(c => (c === 'cyberware' ? [AUDIO, CHIP] : [])) as any)
        .extract(VALID_UUID, stagingPath, COSTED as any);
      const out = await readOutput();
      expect(out.extraction_metadata.upgrade_version).toBe(UPGRADE_VERSION);
      expect(out.extraction_metadata).not.toHaveProperty('upgrade_attempts');
      expect(upgradeCategories(out, UPGRADE_VERSION, slug)).toEqual([]);
      expect((upgradeCategories as any)(out, UPGRADE_VERSION, slug, { ignoreAttemptCap: true })).toEqual([]);
    });
  });

  it('[skills, critical-injuries] keeps untouched weapons/cyberware items and their metadata', async () => {
    await fs.writeFile(outputPath, JSON.stringify(existingExpansion()), 'utf-8');
    const llm = createRoutedLlm(cat => (cat === 'skills'
      ? [{ name: 'Brawling', stat: 'DEX', category: 'fighting', description: 'Hit things.' }]
      : []));

    await extract(['skills', 'critical-injuries'], llm);

    const out = await readOutput();
    expect(out.weapons).toEqual([WEAPON]);
    expect(out.cyberware).toEqual([CYBERWARE]);
    expect(out.skills).toEqual([{ name: 'Brawling', stat: 'DEX', category: 'fighting', description: 'Hit things.', cost_multiplier: 1 }]);
    expect(out['critical-injuries']).toEqual([]);
    expect(out.extraction_metadata.weapons).toEqual({ status: 'success', count: 1, carried_from_snapshot: true });
    expect(out.extraction_metadata.cyberware).toEqual({ status: 'success', count: 1, low_confidence_count: 3, carried_from_snapshot: true });
    expect(out.extraction_metadata.skills).toMatchObject({ status: 'success', count: 1 });
    // categories this run extracted are fresh, not carried
    expect(out.extraction_metadata.skills).not.toHaveProperty('carried_from_snapshot');
    expect(out.extraction_metadata['critical-injuries']).not.toHaveProperty('carried_from_snapshot');
    expect(out.extraction_metadata.extracted_at).not.toBe('2026-01-01T00:00:00.000Z');
  });

  it('a stale snapshot (metadata count 16, no weapons array) is repaired and flagged in every write, never written as-is (#281)', async () => {
    const stale = existingExpansion({ weapons: undefined });
    stale.extraction_metadata = { ...stale.extraction_metadata, weapons: { status: 'success', count: 16 } };
    await fs.writeFile(outputPath, JSON.stringify(stale), 'utf-8');
    const writeSpy = vi.spyOn(fs, 'writeFile');
    const llm = createRoutedLlm(cat => (cat === 'skills'
      ? [{ name: 'Brawling', stat: 'DEX', category: 'fighting', description: 'Hit things.' }]
      : []));

    await extract(['skills'], llm);

    const expectedWeapons = {
      status: 'suspicious', count: 0, count_corrected_from: 16, carried_from_snapshot: true,
      suspicious_reason: 'recorded count did not match items; re-extract',
    };
    const writes = writeSpy.mock.calls.filter(c => String(c[0]).startsWith(`${outputPath}.tmp.`)).map(c => JSON.parse(c[1] as string));
    expect(writes.length).toBeGreaterThanOrEqual(2); // >= 1 checkpoint + final
    for (const w of writes) {
      expect(w.weapons).toEqual([]);
      expect(w.extraction_metadata.weapons).toEqual(expectedWeapons);
      // the untouched, consistent category is only flagged
      expect(w.extraction_metadata.cyberware).toEqual({ status: 'success', count: 1, low_confidence_count: 3, carried_from_snapshot: true });
      expect(passesMetadataShape(w.extraction_metadata)).toBe(true);
    }
    const out = await readOutput();
    expect(out.weapons).toEqual([]);
    expect(out.extraction_metadata.weapons).toEqual(expectedWeapons);
    // the category this run extracted is untouched by the reconcile step
    expect(out.extraction_metadata.skills).toMatchObject({ status: 'success', count: 1 });
    expect(out.extraction_metadata.skills).not.toHaveProperty('count_corrected_from');
    expect(out.extraction_metadata.skills).not.toHaveProperty('carried_from_snapshot');
  });

  it('every checkpoint keeps untouched categories, has extracted_at and passes the metadata shape check', async () => {
    await fs.writeFile(outputPath, JSON.stringify(existingExpansion()), 'utf-8');
    const writeSpy = vi.spyOn(fs, 'writeFile');

    await extract(['skills', 'critical-injuries']);

    // checkpoint and final writes go to a temp file next to the output, then rename (atomic)
    const writes = writeSpy.mock.calls.filter(c => String(c[0]).startsWith(`${outputPath}.tmp.`)).map(c => JSON.parse(c[1] as string));
    expect(writes.length).toBeGreaterThanOrEqual(2); // >= 1 checkpoint + final
    const checkpoints = writes.slice(0, -1);
    for (const ckpt of checkpoints) {
      expect(ckpt.weapons).toEqual([WEAPON]);
      expect(ckpt.cyberware).toEqual([CYBERWARE]);
      expect(typeof ckpt.extraction_metadata.extracted_at).toBe('string');
      expect(passesMetadataShape(ckpt.extraction_metadata)).toBe(true);
    }
  });

  it('writes atomically: temp file then rename, and leaves no temp file behind', async () => {
    await fs.writeFile(outputPath, JSON.stringify(existingExpansion()), 'utf-8');
    const renameSpy = vi.spyOn(fs, 'rename');

    await extract(['skills']);

    expect(renameSpy).toHaveBeenCalled();
    for (const call of renameSpy.mock.calls) {
      expect(String(call[0]).startsWith(`${outputPath}.tmp.`)).toBe(true);
      expect(call[1]).toBe(outputPath);
    }
    const leftovers = (await fs.readdir(path.dirname(outputPath))).filter(f => f.includes('.tmp.'));
    expect(leftovers).toEqual([]);
    expect(JSON.parse(await fs.readFile(outputPath, 'utf-8')).weapons).toEqual([WEAPON]);
  });

  it('gear-routed items for a non-target category are recorded in dropped_routing_items; the category and its prevMeta are kept', async () => {
    await fs.writeFile(outputPath, JSON.stringify(existingExpansion()), 'utf-8');
    const routed = { name: 'Routed Implant', category: 'Cyberware', type: 'neuralware', humanity_loss: '2', cost: 500, availability: 'expensive', install: 'clinic', description: 'Passes the cyberware schema.' };
    const llm = createRoutedLlm(cat => (cat === 'gear' ? [routed, { name: 'Torch', category: 'Gear', cost: 10, availability: 'cheap' }] : []));

    await extract(['gear'], llm);

    const out = await readOutput();
    expect(out.cyberware).toEqual([CYBERWARE]);
    expect(out.extraction_metadata.cyberware).toEqual({ status: 'success', count: 1, low_confidence_count: 3, carried_from_snapshot: true });
    expect(out.gear.map((g: any) => g.name)).toEqual(['Torch']);
    // the routed row is not lost silently: it is listed with the reason (#282)
    expect(out.extraction_metadata.gear.dropped_routing_items).toEqual([
      expect.objectContaining({ name: 'Routed Implant', target: 'cyberware', ajv_errors: 'target category not in this run' }),
    ]);
  });

  it('a gear-only run keeps the armor snapshot (items, metadata) and records a routed armor row as not in this run (#282)', async () => {
    const KEPT_VEST = { name: 'Kept Vest', sp: 7, penalty: 0, covers: ['body'], cost: 100, availability: 'everyday' };
    const base = existingExpansion();
    await fs.writeFile(outputPath, JSON.stringify({
      ...base,
      armor: [KEPT_VEST],
      extraction_metadata: { ...base.extraction_metadata, armor: { status: 'success', count: 1 } },
    }), 'utf-8');
    const routed = { name: 'Routed Vest', category: 'Armor', sp: 5, penalty: 0, cost: 50, availability: 'costly' };
    const llm = createRoutedLlm(cat => (cat === 'gear' ? [routed, { name: 'Torch', category: 'Gear', cost: 10, availability: 'cheap' }] : []));

    await extract(['gear'], llm);

    const out = await readOutput();
    expect(out.armor).toEqual([KEPT_VEST]);
    // snapshot metadata plus the carried flag; no derived_fields leaked from the discarded routing bucket
    expect(out.extraction_metadata.armor).toEqual({ status: 'success', count: 1, carried_from_snapshot: true });
    expect(out.gear.map((g: any) => g.name)).toEqual(['Torch']);
    expect(out.extraction_metadata.gear.count).toBe(out.gear.length);
    expect(out.extraction_metadata.gear.dropped_routing_items).toEqual([
      expect.objectContaining({ name: 'Routed Vest', target: 'armor', ajv_errors: 'target category not in this run' }),
    ]);
  });

  // ── #285: the final status is judged on the reconciled, written metadata of every category ───────────────
  // ELEVEN is the pre-lifepath file shape (#260 adds lifepath as the 12th category; see the T1-A1 cases).
  const ELEVEN = [
    'weapons', 'cyberware', 'gear', 'armor', 'fashion', 'programs', 'vehicles',
    'skills', 'critical-injuries', 'ammunition', 'weapon-attachments',
  ];
  /** A consistent expansion with all 11 arrays empty and all 11 metadata entries `success`, count 0. */
  function cleanExpansion(metaOverrides: Record<string, unknown> = {}, arrayOverrides: Record<string, unknown[]> = {}) {
    const meta: Record<string, unknown> = { extracted_at: '2026-01-01T00:00:00.000Z', normalization_version: 2 };
    const file: Record<string, unknown> = { sourcebook: slug, version: '1.0' };
    for (const c of ELEVEN) { meta[c] = { status: 'success', count: 0 }; file[c] = []; }
    Object.assign(meta, metaOverrides);
    Object.assign(file, arrayOverrides);
    file.extraction_metadata = meta;
    return file;
  }
  const lastStatus = (db: ReturnType<typeof createMockDb>) => {
    const runs = db._runMock.mock.calls as unknown[][];
    return runs[runs.length - 1][0];
  };

  it('(H1) a targeted run that leaves a carried failed category ends extraction_failed, not no_game_data', async () => {
    await fs.writeFile(outputPath, JSON.stringify(cleanExpansion({ weapons: { status: 'failed', count: 0, error: 'Category extraction failed' } })), 'utf-8');

    const { db } = await extract(['vehicles']);

    expect(lastStatus(db)).toBe('extraction_failed');
  });

  it('(H2) a targeted run over a fully clean snapshot with a clean run ends no_game_data', async () => {
    await fs.writeFile(outputPath, JSON.stringify(cleanExpansion()), 'utf-8');

    const { db } = await extract(['vehicles']);

    expect(lastStatus(db)).toBe('no_game_data');
  });

  it('(H3) a carried success entry that lost its data (count 1, empty array) is written suspicious and ends extraction_failed', async () => {
    await fs.writeFile(outputPath, JSON.stringify(cleanExpansion({ weapons: { status: 'success', count: 1 } })), 'utf-8');

    const { db } = await extract(['vehicles']);

    expect(lastStatus(db)).toBe('extraction_failed');
    const out = await readOutput();
    expect(out.extraction_metadata.weapons).toMatchObject({ status: 'suspicious', count: 0, count_corrected_from: 1 });
  });

  // ── #260 T1-A1: lifepath outside the run, absent from a pre-lifepath (11-key) file ─────────────────────────
  it('(T1-A1) an 11-key supplement file re-extracted for weapons gets lifepath success/0 and ends no_game_data', async () => {
    await fs.writeFile(outputPath, JSON.stringify(cleanExpansion()), 'utf-8');

    const { db, llm } = await extract(['weapons']);

    const out = await readOutput();
    expect(out.extraction_metadata.lifepath).toEqual({ status: 'success', count: 0 });
    expect(out.lifepath).toEqual([]);
    expect(llm.complete.mock.calls.every(([sys]: [string]) => categoryOf(sys) !== 'lifepath')).toBe(true);
    expect(lastStatus(db)).toBe('no_game_data');
  });

  it('(T1-A8) Phase B resuming lifepath only on a supplement makes no LLM call and writes lifepath success/0', async () => {
    await fs.writeFile(outputPath, JSON.stringify(cleanExpansion()), 'utf-8');

    const { db, llm } = await extract(['lifepath']);

    expect(llm.complete).not.toHaveBeenCalled();
    const out = await readOutput();
    expect(out.extraction_metadata.lifepath).toEqual({ status: 'success', count: 0 });
    expect(lastStatus(db)).toBe('no_game_data');
  });

  it('(T1-A1) an 11-key file whose book has a Lifepath heading gets no lifepath entry, never failed', async () => {
    await fs.writeFile(stagingPath, '## ▶ Synthetic Lifepath ◀\n\nSynthetic prose.\n', 'utf-8');
    await fs.writeFile(outputPath, JSON.stringify(cleanExpansion()), 'utf-8');

    const { db } = await extract(['weapons']);

    const out = await readOutput();
    expect(Object.hasOwn(out.extraction_metadata, 'lifepath')).toBe(false);
    expect(out.lifepath).toEqual([]);
    expect(lastStatus(db)).toBe('extraction_failed');
  });

  it('(S1) a whole-category failure persists fixed text only: the thrown message never reaches the written file', async () => {
    const proto = GameDataExtractor.prototype as any;
    const original = proto.extractCategory;
    const spy = vi.spyOn(proto, 'extractCategory').mockImplementation(function (this: unknown, ...args: unknown[]) {
      if (args[0] === 'weapons') throw new Error('CLI error: SECRET-MARKER');
      return original.apply(this, args);
    });
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
      const { db } = await extract(undefined as unknown as string[]);

      expect(lastStatus(db)).toBe('extraction_failed');
      const raw = await fs.readFile(outputPath, 'utf-8');
      expect(raw).not.toContain('SECRET-MARKER');
      expect(JSON.parse(raw).extraction_metadata.weapons).toEqual({ status: 'failed', count: 0, error: 'Category extraction failed' });
    } finally {
      spy.mockRestore();
      warn.mockRestore();
    }
  });

  it('corrupt existing JSON fails the run before any write; file unchanged, no LLM call', async () => {
    await fs.writeFile(outputPath, '{"weapons": [', 'utf-8');
    const db = createMockDb();
    const llm = createRoutedLlm();

    await expect(extract(['skills'], llm, db)).rejects.toThrow();

    expect(await fs.readFile(outputPath, 'utf-8')).toBe('{"weapons": [');
    expect(llm.complete).not.toHaveBeenCalled();
    const runs = db._runMock.mock.calls as unknown[][];
    expect(runs[runs.length - 1][0]).toBe('error');
  });

  it('wrong-shape existing JSON (category not an array) fails the run; file unchanged', async () => {
    const bad = JSON.stringify({ ...existingExpansion(), weapons: { name: 'x' } });
    await fs.writeFile(outputPath, bad, 'utf-8');
    await expect(extract(['skills'])).rejects.toThrow();
    expect(await fs.readFile(outputPath, 'utf-8')).toBe(bad);
  });

  it('existing file over 5 MB fails the run; file unchanged', async () => {
    const big = JSON.stringify(existingExpansion({ weapons: [{ ...WEAPON, notes: 'n'.repeat(MAX_EXPANSION_FILE_BYTES) }] }));
    await fs.writeFile(outputPath, big, 'utf-8');
    const llm = createRoutedLlm();
    await expect(extract(['skills'], llm)).rejects.toThrow();
    expect((await fs.readFile(outputPath, 'utf-8')).length).toBe(big.length);
    expect(llm.complete).not.toHaveBeenCalled();
  });

  it('missing existing file (ENOENT) proceeds and writes all categories', async () => {
    const llm = createRoutedLlm(cat => (cat === 'skills'
      ? [{ name: 'Brawling', stat: 'DEX', category: 'fighting', description: 'Hit things.' }]
      : []));
    await extract(['skills'], llm);
    const out = await readOutput();
    expect(out.skills).toHaveLength(1);
    expect(out.weapons).toEqual([]);
    expect(Object.keys(out.extraction_metadata)).toEqual(expect.arrayContaining(['weapons', 'skills', 'weapon-attachments', 'extracted_at']));
    // no snapshot, nothing carried: no category is flagged (#281)
    for (const [key, meta] of Object.entries<any>(out.extraction_metadata)) {
      if (meta && typeof meta === 'object' && 'status' in meta) expect(meta, key).not.toHaveProperty('carried_from_snapshot');
    }
  });

  it('0 new items is not allEmpty when the merged expansion still has items', async () => {
    await fs.writeFile(outputPath, JSON.stringify(existingExpansion()), 'utf-8');
    await fs.writeFile(stagingPath, '# No skills here', 'utf-8');
    const { db } = await extract(['skills']);
    const runs = db._runMock.mock.calls as unknown[][];
    expect(runs[runs.length - 1][0]).toBe('extraction_complete');
  });

  it('#395: a carried category writes its previous routing drops projected', async () => {
    const prior = { name: 'Prev', target: 'armor', ajv_errors: 'e', extra: 'LEAK', original_item: { name: 'P', nested: { a: 1 }, notes: 'n' } };
    const f = existingExpansion();
    (f.extraction_metadata as Record<string, unknown>).gear = { status: 'success', count: 0, dropped_routing_items: [prior] };
    await fs.writeFile(outputPath, JSON.stringify(f), 'utf-8');
    await extract(['weapons'], createRoutedLlm(c => (c === 'weapons' ? [WEAPON] : [])));
    const out = await readOutput();
    expect(out.extraction_metadata.gear.dropped_routing_items).toEqual([
      { name: 'Prev', target: 'armor', ajv_errors: 'e', original_item: { name: 'P', notes: 'n' } },
    ]);
  });

  it('#395: a fresh routing drop list is capped at 1000 entries', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    await fs.writeFile(stagingPath, '## Gear\nGear list. Cost: 20eb.', 'utf-8');
    const gear = Array.from({ length: 1005 }, (_, i) => ({ name: `Routed Item ${i}`, category: 'Armor', sp: 7, penalty: 0, cost: 100, availability: 'premium' }));
    await new GameDataExtractor(createMockDb() as any, createRoutedLlm(c => (c === 'gear' ? gear : [])) as any)
      .extract(VALID_UUID, stagingPath, ['gear'], undefined, { maxItemsPerCategory: 2000 });
    const drops = (await readOutput()).extraction_metadata.gear.dropped_routing_items;
    expect(drops).toHaveLength(1000);
    expect(drops[0].ajv_errors).toBe('target category not in this run');
  });

  it('merged output over 5 MB is not written (no checkpoint either; one fixed log line); file unchanged', async () => {
    const weapons: unknown[] = [];
    const notes = 'w'.repeat(990);
    let doc = existingExpansion({ weapons });
    while (JSON.stringify(doc).length < MAX_EXPANSION_FILE_BYTES - 300_000) {
      for (let i = 0; i < 200; i++) weapons.push({ ...WEAPON, name: `W${weapons.length}`, notes });
      doc = existingExpansion({ weapons });
    }
    const original = JSON.stringify(doc);
    expect(original.length).toBeLessThan(MAX_EXPANSION_FILE_BYTES);
    await fs.writeFile(outputPath, original, 'utf-8');
    const gear = Array.from({ length: 400 }, (_, i) => ({ name: `G${i}`, category: 'Gear', cost: 10, availability: 'cheap', description: 'd'.repeat(1900) }));
    const db = createMockDb();
    const warn = vi.spyOn(console, 'warn');

    await expect(extract(['gear'], createRoutedLlm(cat => (cat === 'gear' ? gear : [])), db)).rejects.toThrow();

    // #395 item 1: the skipped checkpoint is logged once, with the category and byte counts only
    const skips = warn.mock.calls.filter(args => typeof args[0] === 'string' && args[0].includes('Checkpoint for %s not written'));
    expect(skips).toHaveLength(1);
    expect(skips[0][0]).toBe('[GameDataExtractor] Checkpoint for %s not written: %d bytes, over the %d-byte cap; previous file kept');
    expect(skips[0].slice(1, 2)).toEqual(['gear']);
    expect(skips[0][2]).toBeGreaterThan(MAX_EXPANSION_FILE_BYTES);
    expect(skips[0][3]).toBe(MAX_EXPANSION_FILE_BYTES);
    for (const a of skips[0]) for (const needle of ['G0', 'ddd', slug]) expect(String(a)).not.toContain(needle);
    expect(await fs.readFile(outputPath, 'utf-8')).toBe(original);
    const runs = db._runMock.mock.calls as unknown[][];
    expect(runs[runs.length - 1][0]).toBe('error');
  });
});
