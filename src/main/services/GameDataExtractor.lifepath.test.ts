// #260 Phase 2: lifepath extraction through extract() with fs/promises and the LLM mocked (harness of
// GameDataExtractor.newCategories.test.ts). Synthetic markdown and rows only, never book text. Expected values come
// from the plan's record contract (.omc/02_plans/resolved/issue-260.md) and the milestone's TIER 1 items.
import { describe, it, expect, vi, beforeEach } from 'vitest';
import path from 'path';
import { GameDataExtractor, VALID_CATEGORIES } from './GameDataExtractor.js';
import { getDataDir } from '../utils/dataDir.js';
import { CATALOG_CATEGORIES, LIFEPATH_GENERIC_TABLES } from '../../shared/types/gamedata.js';

vi.mock('fs/promises', () => ({
  default: {
    readFile: vi.fn(),
    writeFile: vi.fn(),
    mkdir: vi.fn().mockResolvedValue(undefined),
    rename: vi.fn().mockResolvedValue(undefined),
    unlink: vi.fn().mockResolvedValue(undefined),
  },
}));
import fs from 'fs/promises';

const VALID_UUID = '12345678-1234-4234-8234-123456789012';
const STAGING_PATH = path.resolve(`${getDataDir()}/expansions/staging/test-book.md`);
const CORE_STAGING_PATH = path.resolve(`${getDataDir()}/expansions/staging/cyberpunk-red.md`);

type Responder = (category: string, userText: string) => unknown;

function categoryOf(systemPrompt: string): string {
  return /Extract only (\S+) items/.exec(systemPrompt)?.[1] ?? '?';
}

function createRoutedLlm(responder: Responder) {
  return {
    complete: vi.fn().mockImplementation(async (sys: string, user: string) => {
      const out = responder(categoryOf(sys), user);
      return { text: JSON.stringify(out ?? []), provider: 'cli' };
    }),
    parseJSON: vi.fn().mockImplementation((text: string) => JSON.parse(text)),
  };
}

function callsFor(llm: ReturnType<typeof createRoutedLlm>, category: string): string[] {
  return (llm.complete.mock.calls as [string, string][])
    .filter(([sys]) => categoryOf(sys) === category)
    .map(([, user]) => user);
}

function createMockDb() {
  const runMock = vi.fn().mockReturnValue({ changes: 1 });
  const prepareMock = vi.fn().mockReturnValue({ run: runMock });
  return { getDatabase: vi.fn().mockReturnValue({ prepare: prepareMock }), _runMock: runMock };
}

function lastWritten(): Record<string, any> {
  const calls = vi.mocked(fs.writeFile).mock.calls;
  return JSON.parse(calls[calls.length - 1][1] as string);
}

function lastStatus(db: ReturnType<typeof createMockDb>): unknown {
  const runs = db._runMock.mock.calls as unknown[][];
  return runs[runs.length - 1][0];
}

async function run(markdown: string, responder: Responder = () => [], stagingPath = STAGING_PATH, options?: { maxItemsPerCategory?: number }) {
  const db = createMockDb();
  const llm = createRoutedLlm(responder);
  vi.mocked(fs.readFile).mockResolvedValue(markdown);
  const extractor = new GameDataExtractor(db as any, llm as any);
  await extractor.extract(VALID_UUID, stagingPath, undefined, undefined, options);
  return { llm, db, written: lastWritten(), extractor };
}

// ── Synthetic fixtures ────────────────────────────────────────────────────────
const LP_DOC = [
  '## ▶ Synthetic Lifepath ◀',
  '',
  '## Roll 1d10 or choose one.',
  '',
  '| Roll | Synthetic Column |',
  '|------|------------------|',
  '| 1    | Synthetic value  |',
  '',
].join('\n');
const PLAIN_DOC = '## Synthetic Chapter\n\nSynthetic prose without tables.\n';

type Row = { table: string; table_label: string; die: number | string; roll_min: number | string; roll_max: number | string; result: string; role?: string; detail?: string };

/** A complete table: one row per face (or the given ranges). */
function lpTable(table: string, die = 10, ranges?: [number, number][], extra: Partial<Row> = {}): Row[] {
  const r = ranges ?? Array.from({ length: die }, (_, i) => [i + 1, i + 1] as [number, number]);
  return r.map(([roll_min, roll_max]) => ({ table, table_label: `Label ${table}`, die, roll_min, roll_max, result: `${table}-${roll_min}`, ...extra }));
}

const ALL_GENERIC = LIFEPATH_GENERIC_TABLES.flatMap(t => lpTable(t));

beforeEach(() => {
  vi.mocked(fs.readFile).mockReset();
  vi.mocked(fs.writeFile).mockReset().mockResolvedValue(undefined);
  vi.mocked(fs.mkdir).mockReset().mockResolvedValue(undefined);
  vi.mocked(fs.rename).mockReset().mockResolvedValue(undefined);
  vi.mocked(fs.unlink).mockReset().mockResolvedValue(undefined);
});

describe('lifepath category lists (#260)', () => {
  it('VALID_CATEGORIES is a permutation of CATALOG_CATEGORIES, ending with lifepath, situational-modifiers (#468) role-templates (#484) and net-architecture (#573)', () => {
    expect([...VALID_CATEGORIES].sort()).toEqual([...CATALOG_CATEGORIES].sort());
    expect(VALID_CATEGORIES).toHaveLength(CATALOG_CATEGORIES.length);
    expect(VALID_CATEGORIES.slice(-13)).toEqual(['lifepath', 'situational-modifiers', 'role-templates', 'net-architecture', 'item-repair', 'medical-services', 'range-table', 'special-moves', 'economy', 'hazards', 'npc-stat-blocks', 'encounters', 'role-abilities']);
    expect(CATALOG_CATEGORIES.slice(-13)).toEqual(['lifepath', 'situational-modifiers', 'role-templates', 'net-architecture', 'item-repair', 'medical-services', 'range-table', 'special-moves', 'economy', 'hazards', 'npc-stat-blocks', 'encounters', 'role-abilities']);
  });
});

describe('lifepath extraction (#260)', () => {
  it('writes valid records with status success and count = array length', async () => {
    const rows = [...lpTable('cultural_origins', 10, undefined, { detail: 'Synthetic languages' }), ...lpTable('solo_type', 6, undefined, { role: 'Solo' })];
    const { written } = await run(LP_DOC, cat => (cat === 'lifepath' ? rows : []));
    expect(written.lifepath).toHaveLength(16);
    expect(written.extraction_metadata.lifepath).toMatchObject({ status: 'success', count: 16 });
    expect(written.lifepath[0]).toEqual({ table: 'cultural_origins', table_label: 'Label cultural_origins', die: 10, roll_min: 1, roll_max: 1, result: 'cultural_origins-1', detail: 'Synthetic languages' });
  });

  it('drops an Ajv-invalid row and a guard-invalid row (roll_max > die) and counts them', async () => {
    const rows = [
      ...lpTable('personality'),
      { table: 'hairstyle', table_label: 'Hair', die: 8, roll_min: 1, roll_max: 1, result: 'bad die' },
      { table: 'hairstyle', table_label: 'Hair', die: 6, roll_min: 7, roll_max: 8, result: 'roll beyond die' },
    ];
    const { written } = await run(LP_DOC, cat => (cat === 'lifepath' ? rows : []));
    expect(written.lifepath).toHaveLength(10);
    expect(written.lifepath.every((r: Row) => r.table === 'personality')).toBe(true);
    expect(written.extraction_metadata.lifepath).toMatchObject({ status: 'success', count: 10, dropped_count: 2 });
  });

  it('coerces integer strings for die, roll_min and roll_max', async () => {
    const rows = lpTable('personality').map(r => ({ ...r, die: '10', roll_min: String(r.roll_min), roll_max: String(r.roll_max) }));
    const { written } = await run(LP_DOC, cat => (cat === 'lifepath' ? rows : []));
    expect(written.lifepath).toHaveLength(10);
    expect(written.lifepath[2]).toMatchObject({ die: 10, roll_min: 3, roll_max: 3 });
  });

  it('normalises a role case-insensitively and drops an unknown role (T1-A7)', async () => {
    const rows = [...lpTable('solo_type', 6, undefined, { role: 'solo' }), ...lpTable('wizard_type', 6, undefined, { role: 'wizard' })];
    const { written } = await run(LP_DOC, cat => (cat === 'lifepath' ? rows : []));
    expect(written.lifepath).toHaveLength(6);
    expect(written.lifepath.every((r: Row) => r.role === 'Solo')).toBe(true);
    expect(written.extraction_metadata.lifepath.dropped_count).toBe(6);
  });

  it('a supplement without a Lifepath heading makes no lifepath LLM call and is success/0, even with Cost: lines', async () => {
    const doc = '## Synthetic Gear\n\nSynthetic Torch. Cost: 10eb (Cheap)\n\n## Roll 1d10 for the weather\n';
    const { llm, written } = await run(doc, cat => (cat === 'lifepath' ? ALL_GENERIC : []));
    expect(callsFor(llm, 'lifepath')).toHaveLength(0);
    expect(written.lifepath).toEqual([]);
    expect(written.extraction_metadata.lifepath).toEqual({ status: 'success', count: 0 });
  });

  it('sends only chunks with a Lifepath heading or a Roll 1d6/1d10 line to the LLM', async () => {
    const pad = (s: string) => s + '\n\n' + 'Synthetic filler prose. '.repeat(900) + '\n';
    const doc = [
      pad('## Page 1\n\n## ▶ Synthetic Lifepath ◀'),
      pad('## Page 2\n\n## Synthetic Weapons'),
      pad('## Page 3\n\n## Roll 1d6 or choose one.\n\n| Roll | Type |\n|---|---|\n| 1 | Synthetic |'),
    ].join('');
    // rows returned, so the category is success and no auto-retry adds calls
    const { llm } = await run(doc, cat => (cat === 'lifepath' ? lpTable('personality') : []));
    const calls = callsFor(llm, 'lifepath');
    expect(calls).toHaveLength(2);
    expect(calls.some(c => c.includes('Synthetic Weapons'))).toBe(false);
  });
});

describe('lifepath completeness on the Core Rulebook (T1-A2)', () => {
  it('2 generic tables -> suspicious with incomplete_reason', async () => {
    const rows = [...lpTable('cultural_origins'), ...lpTable('personality')];
    const { written } = await run(LP_DOC, cat => (cat === 'lifepath' ? rows : []), CORE_STAGING_PATH);
    expect(written.extraction_metadata.lifepath).toMatchObject({
      status: 'suspicious', count: 20, incomplete_reason: '2 of 19 Core Rulebook lifepath tables extracted',
    });
    expect(typeof written.extraction_metadata.lifepath.suspicious_reason).toBe('string');
  });

  it('all 19 generic tables complete -> success without incomplete_reason', async () => {
    const { written } = await run(LP_DOC, cat => (cat === 'lifepath' ? ALL_GENERIC : []), CORE_STAGING_PATH);
    expect(written.extraction_metadata.lifepath).toMatchObject({ status: 'success', count: 190 });
    expect(written.extraction_metadata.lifepath.incomplete_reason).toBeUndefined();
    expect(written.extraction_metadata.lifepath.suspicious_reason).toBeUndefined();
  });

  it('19 slugs with one row missing -> suspicious (18 of 19)', async () => {
    const rows = ALL_GENERIC.filter(r => !(r.table === 'life_goals' && r.roll_min === 4));
    const { written } = await run(LP_DOC, cat => (cat === 'lifepath' ? rows : []), CORE_STAGING_PATH);
    expect(written.extraction_metadata.lifepath).toMatchObject({
      status: 'suspicious', incomplete_reason: '18 of 19 Core Rulebook lifepath tables extracted',
    });
  });

  it('a mixed-die table counts as incomplete', async () => {
    const rows = [
      ...ALL_GENERIC.filter(r => r.table !== 'hairstyle'),
      ...lpTable('hairstyle', 10, [[1, 5]]),
      ...lpTable('hairstyle', 6, [[6, 6]]),
    ];
    const { written } = await run(LP_DOC, cat => (cat === 'lifepath' ? rows : []), CORE_STAGING_PATH);
    expect(written.extraction_metadata.lifepath.incomplete_reason).toBe('18 of 19 Core Rulebook lifepath tables extracted');
  });

  it('#311: all 19 generic tables complete but a role table with a gap -> suspicious (n of m tables)', async () => {
    const nomad = lpTable('nomad_if_on_land_what_do_they_do', 10, undefined, { role: 'Nomad' }).filter(r => r.roll_min !== 10);
    const rows = [...ALL_GENERIC, ...lpTable('solo_type', 10, undefined, { role: 'Solo' }), ...nomad];
    const { written } = await run(LP_DOC, cat => (cat === 'lifepath' ? rows : []), CORE_STAGING_PATH);
    expect(written.extraction_metadata.lifepath).toMatchObject({
      status: 'suspicious', incomplete_reason: '20 of 21 Core Rulebook lifepath tables extracted',
    });
  });

  it('a supplement with a few lifepath tables stays success (completeness is Core-only)', async () => {
    const { written } = await run(LP_DOC, cat => (cat === 'lifepath' ? lpTable('personality') : []));
    expect(written.extraction_metadata.lifepath).toMatchObject({ status: 'success', count: 10 });
    expect(written.extraction_metadata.lifepath.incomplete_reason).toBeUndefined();
  });

  it('a table split across a chunk boundary loses its continuation and is reported incomplete (A10 risk)', async () => {
    const filler = 'Synthetic filler prose. '.repeat(900);
    const page1 = ['## Page 1', '', '## ▶ Synthetic Lifepath ◀', '', '## Roll 1d10 or choose one.', '', '| Roll | Synthetic Column |', '|---|---|',
      ...[1, 2, 3, 4, 5].map(n => `| ${n} | part-one ${n} |`), '', filler, ''].join('\n');
    const page2 = ['## Page 2', '', ...[6, 7, 8, 9, 10].map(n => `| ${n} | part-two ${n} |`), '', filler, ''].join('\n');
    const others = ALL_GENERIC.filter(r => r.table !== 'life_goals');
    const responder: Responder = (cat, text) => {
      if (cat !== 'lifepath') return [];
      const out: Row[] = text.includes('part-one') ? [...others, ...lpTable('life_goals', 10, [[1, 1], [2, 2], [3, 3], [4, 4], [5, 5]])] : [];
      return text.includes('part-two') ? [...out, ...lpTable('life_goals', 10, [[6, 6], [7, 7], [8, 8], [9, 9], [10, 10]])] : out;
    };
    const { llm, written } = await run(page1 + page2, responder, CORE_STAGING_PATH);
    // the continuation chunk has no Lifepath heading and no Roll line: it never reaches the LLM
    expect(callsFor(llm, 'lifepath').some(c => c.includes('part-two'))).toBe(false);
    expect(written.extraction_metadata.lifepath).toMatchObject({
      status: 'suspicious', incomplete_reason: '18 of 19 Core Rulebook lifepath tables extracted',
    });
  });
});

describe('lifepath auto-retry (T1-A5)', () => {
  /** First lifepath call answers `first`; any later (retry) call answers `retry`. */
  function twoPass(first: Row[], retry: Row[]): Responder {
    let n = 0;
    return cat => (cat === 'lifepath' ? (n++ === 0 ? first : retry) : []);
  }
  const missingOne = ALL_GENERIC.filter(r => r.table !== 'life_goals');

  it('a retry with fewer complete tables keeps the first pass tables and adds only the tables it completes (#311 merge)', async () => {
    const retry = [...ALL_GENERIC.filter(r => !['life_goals', 'hairstyle', 'personality'].includes(r.table)),
      ...lpTable('solo_type', 10, undefined, { role: 'Solo' }), ...lpTable('nomad_type', 10, undefined, { role: 'Nomad' }),
      ...lpTable('fixer_type', 10, undefined, { role: 'Fixer' })];
    expect(retry.length).toBeGreaterThan(missingOne.length);
    const { llm, written } = await run(LP_DOC, twoPass(missingOne, retry), CORE_STAGING_PATH);
    expect(callsFor(llm, 'lifepath').length).toBeGreaterThanOrEqual(2);
    // every first-pass table is kept (hairstyle, personality too); the retry adds its 3 role tables, never life_goals
    expect(written.lifepath).toHaveLength(missingOne.length + 30);
    expect(written.lifepath.filter((r: Row) => r.table === 'hairstyle')).toHaveLength(10);
    expect(written.extraction_metadata.lifepath).toMatchObject({
      auto_retried: true, incomplete_reason: '18 of 19 Core Rulebook lifepath tables extracted',
    });
  });

  it('a retry with fewer rows than the first pass keeps the first pass', async () => {
    const { written } = await run(LP_DOC, twoPass(missingOne, lpTable('personality')), CORE_STAGING_PATH);
    expect(written.lifepath).toHaveLength(missingOne.length);
    expect(written.extraction_metadata.lifepath.auto_retried).toBe(true);
  });

  it('#311: tables are merged per table, so each pass fills the table the other dropped a row of', async () => {
    const nomad = lpTable('nomad_if_on_land_what_do_they_do', 10, undefined, { role: 'Nomad' });
    const first = [...ALL_GENERIC, ...nomad.filter(r => r.roll_min !== 10)];
    const retry = [...ALL_GENERIC.filter(r => !(r.table === 'friends' && r.roll_min === 3)), ...nomad];
    const { written } = await run(LP_DOC, twoPass(first, retry), CORE_STAGING_PATH);
    expect(written.lifepath).toHaveLength(200);
    expect(written.lifepath.filter((r: Row) => r.table === 'friends')).toHaveLength(10);
    expect(written.lifepath.filter((r: Row) => r.table === 'nomad_if_on_land_what_do_they_do')).toHaveLength(10);
    expect(written.extraction_metadata.lifepath).toMatchObject({ status: 'success', auto_retried: true, count: 200 });
    expect(written.extraction_metadata.lifepath.incomplete_reason).toBeUndefined();
  });

  it('#311: a role table still missing a row after the retry stays suspicious', async () => {
    const nomad = lpTable('nomad_if_on_land_what_do_they_do', 10, undefined, { role: 'Nomad' }).filter(r => r.roll_min !== 10);
    const rows = [...ALL_GENERIC, ...nomad];
    const { written } = await run(LP_DOC, twoPass(rows, rows), CORE_STAGING_PATH);
    expect(written.lifepath).toHaveLength(199);
    expect(written.extraction_metadata.lifepath).toMatchObject({
      status: 'suspicious', auto_retried: true, incomplete_reason: '19 of 20 Core Rulebook lifepath tables extracted',
    });
  });

  it('#311 review: a retry spelling a role table slug differently replaces the gapped table, never duplicates it', async () => {
    const label = { role: 'Nomad', table_label: 'If on Land, What Do They Do?' };
    const first = [...ALL_GENERIC, ...lpTable('nomad_if_on_land_what_do_they_do', 10, undefined, label).filter(r => r.roll_min !== 10)];
    const retry = [...ALL_GENERIC, ...lpTable('nomad_if_on_land', 10, undefined, { ...label, table_label: 'If on Land What Do They Do' })];
    const { written } = await run(LP_DOC, twoPass(first, retry), CORE_STAGING_PATH);
    expect(written.lifepath).toHaveLength(200);
    expect(written.lifepath.some((r: Row) => r.table === 'nomad_if_on_land_what_do_they_do')).toBe(false);
    expect(written.extraction_metadata.lifepath).toMatchObject({ status: 'success', count: 200 });
  });

  it('a strictly more complete retry replaces the first pass', async () => {
    const { written } = await run(LP_DOC, twoPass(missingOne, ALL_GENERIC), CORE_STAGING_PATH);
    expect(written.lifepath).toHaveLength(190);
    expect(written.extraction_metadata.lifepath).toMatchObject({ status: 'success', auto_retried: true, count: 190 });
  });
});

describe('lifepath role tables are identified by their rows (#419)', () => {
  const pad = (t: string) => t + '\n\n' + 'Synthetic filler prose. '.repeat(900) + '\n';
  const TWO_CHUNKS = [
    pad('## Page 1\n\n## ▶ Synthetic Lifepath ◀'),
    pad('## Page 2\n\n## Roll 1d6 or choose one.\n\n| Roll | Type |\n|---|---|\n| 1 | Synthetic |'),
  ].join('');
  /** A complete d6 role table with explicit [EXAMPLE] results (same results under any slug). */
  const roleTable = (table: string, tag: string, extra: Partial<Row> = {}): Row[] =>
    Array.from({ length: 6 }, (_, i) => ({ table, table_label: `[EXAMPLE] ${table}`, role: 'Solo', die: 6, roll_min: i + 1, roll_max: i + 1, result: `[EXAMPLE] ${tag} ${i + 1}`, ...extra }));
  const twoChunkResponder = (a: Row[], b: Row[]): Responder => (cat, text) =>
    (cat !== 'lifepath' ? [] : text.includes('Synthetic Lifepath') ? a : text.includes('Roll 1d6') ? b : []);
  const precedence = (rows: Row[]) => new Set(rows.map(r => `${r.table}|${r.roll_min}`)).size;

  it('one role table under two slugs from two chunks ends as one table, count = its rows', async () => {
    const { llm, written } = await run(TWO_CHUNKS, twoChunkResponder(roleTable('solo_type', 'A'), roleTable('solo_type_main', 'A')));
    expect(callsFor(llm, 'lifepath')).toHaveLength(2);
    expect(written.lifepath).toHaveLength(6);
    expect(new Set(written.lifepath.map((r: Row) => r.table))).toEqual(new Set(['solo_type']));
    expect(written.extraction_metadata.lifepath).toMatchObject({ status: 'success', count: 6 });
  });

  it('the same with string rolls and a lowercase role', async () => {
    const raw = (rows: Row[]) => rows.map(r => ({ ...r, die: '6', roll_min: String(r.roll_min), roll_max: String(r.roll_max), role: 'solo' }));
    const { written } = await run(TWO_CHUNKS, twoChunkResponder(raw(roleTable('solo_type', 'A')), raw(roleTable('solo_type_main', 'A'))));
    expect(written.lifepath).toHaveLength(6);
    expect(written.lifepath.every((r: Row) => r.table === 'solo_type' && r.role === 'Solo' && typeof r.roll_min === 'number')).toBe(true);
  });

  it('one slug holding two printed tables keeps both (slug__2) instead of losing the second to the dedup', async () => {
    const { written } = await run(TWO_CHUNKS, twoChunkResponder(roleTable('solo_type', 'A'), roleTable('solo_type', 'B')));
    expect(written.lifepath).toHaveLength(12);
    expect(written.lifepath.filter((r: Row) => r.table === 'solo_type__2').map((r: Row) => r.result)).toEqual(roleTable('x', 'B').map(r => r.result));
    expect(precedence(written.lifepath)).toBe(12);
  });

  describe('Core retry', () => {
    function twoPass(first: Row[], retry: Row[]): Responder {
      let n = 0;
      return cat => (cat === 'lifepath' ? (n++ === 0 ? first : retry) : []);
    }
    const missingOne = ALL_GENERIC.filter(r => r.table !== 'life_goals');

    it('a retry that renames a role table collapses into the first pass table', async () => {
      const first = [...missingOne, ...roleTable('solo_type', 'A')];
      const retry = [...ALL_GENERIC, ...roleTable('solo_kind', 'A')];
      const { written } = await run(LP_DOC, twoPass(first, retry), CORE_STAGING_PATH);
      expect(written.lifepath).toHaveLength(196);
      expect(written.lifepath.some((r: Row) => r.table === 'solo_kind')).toBe(false);
      expect(written.extraction_metadata.lifepath).toMatchObject({ status: 'success', auto_retried: true, count: 196 });
    });

    it('a retry group under the first pass slug with another label becomes slug__2; no row is left for the loader to drop', async () => {
      const first = [...missingOne, ...roleTable('solo_type', 'A', { table_label: '[EXAMPLE] One' })];
      const retry = [...ALL_GENERIC, ...roleTable('solo_type', 'B', { table_label: '[EXAMPLE] Two' })];
      const { written } = await run(LP_DOC, twoPass(first, retry), CORE_STAGING_PATH);
      expect(written.lifepath).toHaveLength(202);
      expect(written.lifepath.filter((r: Row) => r.table === 'solo_type')).toHaveLength(6);
      expect(written.lifepath.filter((r: Row) => r.table === 'solo_type__2')).toHaveLength(6);
      expect(precedence(written.lifepath)).toBe(202);
      expect(written.extraction_metadata.lifepath).toMatchObject({ status: 'success', count: 202 });
    });
  });
});

describe('lifepath item cap and final status', () => {
  it('lifepath keeps up to 1500 rows even below a lower admin cap (A12)', async () => {
    const roles = ['Solo', 'Netrunner', 'Tech', 'Medtech', 'Media', 'Exec', 'Lawman', 'Fixer', 'Nomad', 'Rockerboy'];
    const rows = roles.flatMap(role => Array.from({ length: 6 }, (_, k) => lpTable(`${role.toLowerCase()}_t${k}`, 10, undefined, { role }))).flat();
    expect(rows.length).toBe(600);
    const { written } = await run(LP_DOC, cat => (cat === 'lifepath' ? rows : []), STAGING_PATH, { maxItemsPerCategory: 100 });
    expect(written.lifepath).toHaveLength(600);
  });

  it('an all-empty book with every one of the 12 entries success ends no_game_data', async () => {
    const { db, written } = await run(PLAIN_DOC);
    for (const cat of CATALOG_CATEGORIES) expect(written.extraction_metadata[cat]?.status, cat).toBe('success');
    expect(lastStatus(db)).toBe('no_game_data');
  });
});

describe('validateItem guards lifepath beyond Ajv (T1-S1)', () => {
  const extractor = new GameDataExtractor(createMockDb() as any, createRoutedLlm(() => []) as any);
  const ok = { table: 'personality', table_label: 'Personality', die: 6, roll_min: 1, roll_max: 2, result: 'Synthetic' };

  it('accepts a valid row', () => {
    expect(extractor.validateItem('lifepath', ok)).toEqual({ valid: true, errors: [] });
  });

  it('Ajv alone rejects prototype-named table slugs', () => {
    for (const table of ['constructor', 'prototype', '__proto__']) {
      const r = extractor.validateItem('lifepath', { ...ok, table });
      expect(r.valid, table).toBe(false);
      expect(r.errors, table).not.toEqual(['/ roll range or field out of bounds']);
    }
  });

  it('rejects an Ajv-valid row whose roll exceeds its die, with fixed text', () => {
    expect(extractor.validateItem('lifepath', { ...ok, roll_max: 8 })).toEqual({
      valid: false, errors: ['/ roll range or field out of bounds'],
    });
  });
});
