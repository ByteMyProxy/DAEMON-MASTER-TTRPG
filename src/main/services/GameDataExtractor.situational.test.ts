// #468 Phase 2: situational-modifiers as the 13th catalog category. Real filesystem under the per-file temp DATA_DIR
// (never ./data), an in-memory SQLite documents table, and a mock LLM. Invented [EXAMPLE] rows only (never the book's).
// Expected values come from the approved plan (.omc/02_plans/resolved/issue-468.md), never from running the code.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import Database from 'better-sqlite3';
import fs from 'fs/promises';
import path from 'path';
import { GameDataExtractor, outageKeptStatus, UPGRADE_VERSION, VALID_CATEGORIES } from './GameDataExtractor.js';
import { GameDataService } from './GameDataService.js';
import { getDataDir } from '../utils/dataDir.js';
import { upgradeCategories } from '../utils/extractionUpgrade.js';
import { OUTAGE_KEPT_MESSAGE, SUSPICIOUS_REASON_SITUATIONAL, projectStatusMetadata } from '../utils/expansionMetadata.js';
import { CATALOG_VALIDATORS } from '../../shared/data/catalogGuards.js';
import { CATALOG_CATEGORIES, CORE_SLUG } from '../../shared/types/gamedata.js';
import { SYN_SITUATIONAL, writeSyntheticCore } from '../../shared/data/__fixtures__/syntheticCatalog.js';

const ID = '12345678-1234-4234-8234-123456789012';
const EXPANSIONS = path.resolve(getDataDir(), 'expansions');
const STAGING = path.join(EXPANSIONS, 'staging');
const CAT = 'situational-modifiers';

const HEADING = '## ▶ [EXAMPLE] negative MODIFIER Examples';
const TABLE = ['| Condition | ModValue |', '|---|---|', '| [EXAMPLE] Fog | −2 |', '| [EXAMPLE] Rain | -1 |'];
const MD = [HEADING, ...TABLE, '## [EXAMPLE] Next Section', 'Prose.'].join('\n');

let seq = 0;
let slug = '';
let stagingPath = '';
let outputPath = '';
let raw: Database.Database;

const categoryOf = (sys: string): string | null => /Extract only (\S+) items/.exec(sys)?.[1] ?? null;

function makeDb() {
  raw = new Database(':memory:');
  raw.exec(`CREATE TABLE documents (id TEXT PRIMARY KEY, game_data_status TEXT, error_message TEXT,
    extraction_categories_done INTEGER, extraction_categories_total INTEGER,
    gd_retry_md_hash TEXT, gd_retry_count INTEGER NOT NULL DEFAULT 0)`);
  raw.prepare("INSERT INTO documents (id, game_data_status) VALUES (?, 'staged')").run(ID);
  return { getDatabase: () => raw };
}
const row = () => raw.prepare('SELECT game_data_status AS status, error_message AS message FROM documents WHERE id = ?').get(ID) as
  { status: string; message: string | null };

/** Records every extraction call by category (and the chunk sent); `answer` decides the text or throws. */
function makeLlm(answer: (category: string, chunk: string) => string) {
  const calls: { category: string; chunk: string }[] = [];
  const llm = {
    complete: vi.fn().mockImplementation(async (sys: string, chunk: string) => {
      const category = categoryOf(sys);
      if (category === null) return { text: 'NO_ISSUES', provider: 'cli' }; // validation pass
      calls.push({ category, chunk });
      return { text: answer(category, chunk), provider: 'cli' };
    }),
    parseJSON: vi.fn().mockImplementation((text: string) => JSON.parse(text)),
  };
  return { llm, calls };
}

async function readOutput(): Promise<Record<string, any>> {
  return JSON.parse(await fs.readFile(outputPath, 'utf-8'));
}

/** A v5 expansion file: every pre-#468 category entry, no situational-modifiers entry. */
function v5File(extra: Record<string, unknown> = {}) {
  const meta: Record<string, unknown> = {};
  const data: Record<string, unknown[]> = {};
  for (const c of CATALOG_CATEGORIES) {
    if (c === CAT) continue;
    meta[c] = { status: 'success', count: c === 'weapons' ? 1 : 0 };
    data[c] = [];
  }
  data.weapons = [{ name: '[EXAMPLE] Kept Pistol', type: 'ranged', damage: '2d6', rof: 2, hands: 1, cost: 50, availability: 'everyday' }];
  return {
    sourcebook: slug, version: '1.0',
    extraction_metadata: { ...meta, extracted_at: '2026-01-01T00:00:00.000Z', normalization_version: 2, upgrade_version: 5 },
    ...data,
    ...extra,
  };
}

beforeEach(async () => {
  seq++;
  slug = `situational-test-${process.pid}-${seq}`;
  stagingPath = path.join(STAGING, `${slug}.md`); // nosemgrep: path-join-resolve-traversal -- slug is built in this test from the pid and a counter
  outputPath = path.join(EXPANSIONS, `${slug}.json`); // nosemgrep: path-join-resolve-traversal -- slug is built in this test from the pid and a counter
  await fs.mkdir(STAGING, { recursive: true });
  vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});

afterEach(async () => {
  vi.restoreAllMocks();
  if (raw?.open) raw.close();
  await fs.rm(stagingPath, { force: true });
  await fs.rm(outputPath, { force: true });
});

describe('GameDataExtractor situational-modifiers (#468)', () => {
  it('is the 13th category, followed by role-templates (#484)', () => {
    expect(CATALOG_CATEGORIES).toHaveLength(18);
    expect(CATALOG_CATEGORIES[12]).toBe(CAT);
    expect(VALID_CATEGORIES[12]).toBe(CAT);
    expect(VALID_CATEGORIES[13]).toBe('role-templates');
    expect([...VALID_CATEGORIES].sort()).toEqual([...CATALOG_CATEGORIES].sort());
    expect(UPGRADE_VERSION).toBe(20);
  });

  it('a full extraction writes the table rows with 0 LLM calls for the category and its metadata entry', async () => {
    await fs.writeFile(stagingPath, MD, 'utf-8');
    const { llm, calls } = makeLlm(() => '[]');
    const outcome = await new GameDataExtractor(makeDb() as any, llm as any).extract(ID, stagingPath);

    expect(outcome).toEqual({ wrote: true, outage: false });
    expect(calls.filter(c => c.category === CAT)).toHaveLength(0);
    const out = await readOutput();
    expect(out[CAT]).toEqual([{ name: '[EXAMPLE] Fog', value: -2 }, { name: '[EXAMPLE] Rain', value: -1 }]);
    expect(out.extraction_metadata[CAT]).toMatchObject({ status: 'success', count: 2 });
  });

  it('without the heading: success/0 and 0 LLM calls for the category', async () => {
    await fs.writeFile(stagingPath, ['## [EXAMPLE] Weapon Notes', ...TABLE].join('\n'), 'utf-8');
    const { llm, calls } = makeLlm(() => '[]');
    await new GameDataExtractor(makeDb() as any, llm as any).extract(ID, stagingPath);

    expect(calls.filter(c => c.category === CAT)).toHaveLength(0);
    const out = await readOutput();
    expect(out[CAT]).toEqual([]);
    expect(out.extraction_metadata[CAT]).toMatchObject({ status: 'success', count: 0 });
  });

  it('an incomplete parse sends only evidence chunks to the LLM; LLM rows join the table rows', async () => {
    // > 25 KB of unrelated prose before the section, so the document has several chunks
    const filler = Array.from({ length: 40 }, (_, i) => `## [EXAMPLE] Lore ${i}\n${'Invented lore text. '.repeat(50)}`).join('\n');
    const section = [HEADING, '| Condition | ModValue |', '|---|---|', '| [EXAMPLE] Fog | -2 |', '| [EXAMPLE] Odd | see text |'].join('\n');
    await fs.writeFile(stagingPath, `${filler}\n${section}\n## [EXAMPLE] After\nProse.`, 'utf-8');
    const { llm, calls } = makeLlm((category) => (category === CAT ? JSON.stringify([{ name: '[EXAMPLE] Odd', value: '−3' }]) : '[]'));
    await new GameDataExtractor(makeDb() as any, llm as any).extract(ID, stagingPath);

    const own = calls.filter(c => c.category === CAT);
    expect(own.length).toBeGreaterThanOrEqual(1);
    for (const c of own) expect(c.chunk).toMatch(/modifier examples/i);
    const out = await readOutput();
    expect(out[CAT]).toEqual(expect.arrayContaining([{ name: '[EXAMPLE] Fog', value: -2 }, { name: '[EXAMPLE] Odd', value: -3 }]));
    expect(out[CAT]).toHaveLength(2);
    expect(out.extraction_metadata[CAT]).toMatchObject({ status: 'success', count: 2 });
  });

  it('an incomplete parse the LLM does not repair is suspicious with the fixed reason (public projection keeps it)', async () => {
    const section = [HEADING, '| Condition | ModValue |', '|---|---|', '| [EXAMPLE] Fog | -2 |', '| [EXAMPLE] Odd | see text |'].join('\n');
    await fs.writeFile(stagingPath, section, 'utf-8');
    const { llm } = makeLlm(() => '[]');
    await new GameDataExtractor(makeDb() as any, llm as any).extract(ID, stagingPath);

    const out = await readOutput();
    expect(out[CAT]).toEqual([{ name: '[EXAMPLE] Fog', value: -2 }]);
    expect(out.extraction_metadata[CAT]).toMatchObject({ status: 'suspicious', suspicious_reason: SUSPICIOUS_REASON_SITUATIONAL });
    const projected = projectStatusMetadata(out.extraction_metadata) as Record<string, any>;
    expect(projected[CAT].suspicious_reason).toBe(SUSPICIOUS_REASON_SITUATIONAL);
  });

  it('UPGRADE_VERSION 6 re-extracts only situational-modifiers for a Core file lacking it', () => {
    const file = v5File();
    expect(upgradeCategories(file, 6, CORE_SLUG)).toEqual([CAT]);
    expect(upgradeCategories(file, 6, 'example-supplement')).toEqual([]);
    const withEntry = v5File();
    (withEntry.extraction_metadata as Record<string, unknown>)[CAT] = { status: 'success', count: 0 };
    expect(upgradeCategories(withEntry, 6, CORE_SLUG)).toEqual([]);
  });

  it('guard and schema: bad value, proto name or an extra key -> dropped and counted', async () => {
    const guard = CATALOG_VALIDATORS[CAT];
    expect(guard({ name: '[EXAMPLE] Fog', value: -2 })).toBe(true);
    expect(guard({ name: '[EXAMPLE] Fog', value: 11 })).toBe(false);
    expect(guard({ name: '[EXAMPLE] Fog', value: -1.5 })).toBe(false);
    expect(guard({ name: '__proto__', value: -1 })).toBe(false);
    expect(guard({ name: '[EXAMPLE] Fog', value: -1, extra: 1 })).toBe(false);
    expect(guard({ name: '​ ', value: -1 })).toBe(false);
    expect(guard(JSON.parse('{"name":"x","value":-1,"__proto__":{}}'))).toBe(false);

    // extraction path: the LLM fallback rows go through Ajv + guard
    const section = [HEADING, 'No table here.'].join('\n');
    await fs.writeFile(stagingPath, section, 'utf-8');
    const { llm } = makeLlm((category) => (category === CAT ? JSON.stringify([
      { name: '[EXAMPLE] Good', value: -2 },
      { name: '[EXAMPLE] Big', value: 11 },
      { name: '[EXAMPLE] Frac', value: -1.5 },
      { name: '__proto__', value: -1 },
      { name: '[EXAMPLE] Extra', value: -1, extra: true },
    ]) : '[]'));
    await new GameDataExtractor(makeDb() as any, llm as any).extract(ID, stagingPath);
    const out = await readOutput();
    expect(out[CAT]).toEqual([{ name: '[EXAMPLE] Good', value: -2 }]);
    expect(out.extraction_metadata[CAT]).toMatchObject({ count: 1, dropped_count: 4 });
  });

  it('precedence keeps the first source per lowercase name; template rows are filtered; rows are not purchasable', async () => {
    const dir = path.join(getDataDir(), `situational-gds-${process.pid}-${seq}`);
    writeSyntheticCore(dir, {
      [CAT]: [...SYN_SITUATIONAL, { name: '[EXAMPLE] Template Row', value: -3, source: 'template' }],
    });
    await fs.writeFile(path.join(dir, 'zz-example-supplement.json'), JSON.stringify({
      sourcebook: 'zz-example-supplement', version: '1.0',
      [CAT]: [{ name: '[example] synthetic haze', value: -9 }, { name: '[EXAMPLE] Supplement Only', value: 2 }],
    }), 'utf-8');
    try {
      const svc = new GameDataService(undefined, { expansionsDir: dir });
      svc.init();
      const rows = svc.getSituationalModifiers();
      const haze = rows.filter(r => r.name.toLowerCase() === '[example] synthetic haze');
      expect(haze).toEqual([{ ...SYN_SITUATIONAL[0], source: CORE_SLUG }]);
      expect(rows.some(r => r.name === '[EXAMPLE] Supplement Only' && r.value === 2)).toBe(true);
      expect(rows.some(r => r.source === 'template')).toBe(false);
      expect(svc.getItemByKey(`${CAT}:[example] synthetic glare`)).toBeUndefined();
    } finally {
      await fs.rm(dir, { recursive: true, force: true });
    }
  });

  describe('outage over a v5 file (B1)', () => {
    const snapshotOf = (file: Record<string, any>) => {
      const items: Record<string, unknown[]> = {};
      for (const c of CATALOG_CATEGORIES) if (Array.isArray(file[c])) items[c] = file[c];
      return { items, metadata: file.extraction_metadata, hasMetadata: true } as any;
    };

    it('outageKeptStatus: a missing situational-modifiers entry is not partial; a missing weapons entry still is', () => {
      expect(outageKeptStatus(snapshotOf(v5File()))).toBe('extraction_complete');
      const noWeapons = v5File();
      delete (noWeapons.extraction_metadata as Record<string, unknown>).weapons;
      expect(outageKeptStatus(snapshotOf(noWeapons))).toBe('extraction_failed');
    });

    it('extract() with an all-rejecting LLM keeps the v5 file byte-identical and ends extraction_complete', async () => {
      await fs.writeFile(stagingPath, '# [EXAMPLE] Sourcebook\nInvented prose.', 'utf-8');
      const before = JSON.stringify(v5File());
      await fs.writeFile(outputPath, before, 'utf-8');
      const { llm } = makeLlm(() => { throw new Error('CLI not logged in'); });
      const outcome = await new GameDataExtractor(makeDb() as any, llm as any).extract(ID, stagingPath);

      expect(outcome).toEqual({ wrote: false, outage: true });
      expect(await fs.readFile(outputPath, 'utf-8')).toBe(before);
      expect(row()).toEqual({ status: 'extraction_complete', message: OUTAGE_KEPT_MESSAGE });
    });
  });
});
