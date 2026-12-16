// #476 Phase 1: VEHICLES_SCHEMA / PROGRAMS_SCHEMA (extractor Ajv) and CATALOG_VALIDATORS (loader guard) agree on the
// new vehicle fields and `demon_stats`; LLM rows never carry them (stripLlmTableFacts). Invented [EXAMPLE] rows only.
import { describe, it, expect, vi, beforeEach } from 'vitest';
import path from 'path';
import Ajv from 'ajv';
import { GameDataExtractor, PROGRAMS_SCHEMA, VEHICLES_SCHEMA } from './GameDataExtractor.js';
import { stripLlmTableFacts } from './extractorRules.js';
import { CATALOG_VALIDATORS } from '../../shared/data/catalogGuards.js';
import { getDataDir } from '../utils/dataDir.js';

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

const SLED = {
  name: '[EXAMPLE] Hover Sled', cost: 30000, availability: 'super_luxury', sdp: 40, seats: 2, combat_move: 12,
  narrative_mph: 80, narrative_kph: 129,
};

const VEHICLE_ACCEPTED: Array<[string, Record<string, unknown>]> = [
  ['every new field', SLED],
  ['per_room true with seats 3', { ...SLED, per_room: true, seats: 3 }],
  ['sdp 1', { ...SLED, sdp: 1 }],
  ['sdp 1000', { ...SLED, sdp: 1000 }],
  ['none of the new fields', { name: '[EXAMPLE] Cart', cost: 100, availability: 'premium' }],
];

const VEHICLE_REJECTED: Array<[string, Record<string, unknown>]> = [
  ['sdp 0', { ...SLED, sdp: 0 }],
  ['sdp 1001', { ...SLED, sdp: 1001 }],
  ['sdp 40.5', { ...SLED, sdp: 40.5 }],
  ['combat_move -1', { ...SLED, combat_move: -1 }],
  ['combat_move "12"', { ...SLED, combat_move: '12' }],
  ['narrative_kph 10001', { ...SLED, narrative_kph: 10001 }],
  ['narrative_mph 10001', { ...SLED, narrative_mph: 10001 }],
  ['per_room false', { ...SLED, per_room: false }],
];

const GREMLIN = {
  name: '[EXAMPLE] Gremlin', type: 'demon', cost: 1000, availability: 'very_expensive',
  demon_stats: { rez: 9, interface: 2, net_actions: 1, combat_number: 11 },
};
const ds = (patch: Record<string, unknown>) => ({ ...GREMLIN, demon_stats: { ...GREMLIN.demon_stats, ...patch } });

/** JSON-parsed, so `__proto__` is an own key (as in an LLM answer or a hand-edited file). */
const protoExtra = JSON.parse('{"name":"[EXAMPLE] Gremlin","type":"demon","cost":1000,"availability":"very_expensive",'
  + '"demon_stats":{"rez":9,"interface":2,"net_actions":1,"combat_number":11,"__proto__":1}}') as Record<string, unknown>;
const protoSwap = JSON.parse('{"name":"[EXAMPLE] Gremlin","type":"demon","cost":1000,"availability":"very_expensive",'
  + '"demon_stats":{"rez":9,"interface":2,"net_actions":1,"__proto__":11}}') as Record<string, unknown>;

const PROGRAM_ACCEPTED: Array<[string, Record<string, unknown>]> = [
  ['Demon with demon_stats', GREMLIN],
  ['Demon without demon_stats', (({ demon_stats: _d, ...r }) => r)(GREMLIN)],
  ['demon_stats at the lower bounds', ds({ rez: 1, interface: 0, net_actions: 0, combat_number: 0 })],
  ['demon_stats at the upper bounds', ds({ rez: 100, interface: 20, net_actions: 10, combat_number: 30 })],
];

const PROGRAM_REJECTED: Array<[string, Record<string, unknown>]> = [
  ['demon_stats missing combat_number', { ...GREMLIN, demon_stats: { rez: 9, interface: 2, net_actions: 1 } }],
  ['demon_stats with an extra key atk', ds({ atk: 1 })],
  ['demon_stats with a JSON __proto__ fifth key', protoExtra],
  ['demon_stats with a JSON __proto__ key instead of combat_number', protoSwap],
  ['rez 0', ds({ rez: 0 })],
  ['rez 101', ds({ rez: 101 })],
  ['interface 21', ds({ interface: 21 })],
  ['net_actions 11', ds({ net_actions: 11 })],
  ['combat_number 31', ds({ combat_number: 31 })],
  ['combat_number 2.5', ds({ combat_number: 2.5 })],
  ['demon_stats an array', { ...GREMLIN, demon_stats: [9, 2, 1, 11] }],
  ['demon_stats on type utility', { ...GREMLIN, type: 'utility' }],
];

describe('#476 VEHICLES_SCHEMA / CATALOG_VALIDATORS.vehicles parity', () => {
  const schema = new Ajv().compile(VEHICLES_SCHEMA);
  const guard = CATALOG_VALIDATORS.vehicles;

  it.each(VEHICLE_ACCEPTED)('both accept: %s', (_label, row) => {
    expect(schema(row)).toBe(true);
    expect(guard(row)).toBe(true);
  });

  it.each(VEHICLE_REJECTED)('both reject: %s', (_label, row) => {
    expect(schema(row)).toBe(false);
    expect(guard(row)).toBe(false);
  });
});

describe('#476 PROGRAMS_SCHEMA / CATALOG_VALIDATORS.programs parity', () => {
  // A fresh default (strict) Ajv: compiling pins that the demon_stats if/then is valid in strict mode.
  const schema = new Ajv().compile(PROGRAMS_SCHEMA);
  const guard = CATALOG_VALIDATORS.programs;

  it('compiles under default (strict) Ajv', () => {
    expect(typeof schema).toBe('function');
  });

  it.each(PROGRAM_ACCEPTED)('both accept: %s', (_label, row) => {
    expect(schema(row)).toBe(true);
    expect(guard(row)).toBe(true);
  });

  it.each(PROGRAM_REJECTED)('both reject: %s', (_label, row) => {
    expect(schema(row)).toBe(false);
    expect(guard(row)).toBe(false);
  });

  it('the JSON fixtures really carry an own __proto__ key', () => {
    expect(Object.keys(protoExtra.demon_stats as object)).toContain('__proto__');
    expect(Object.keys(protoSwap.demon_stats as object)).toContain('__proto__');
  });
});

describe('#476 stripLlmTableFacts', () => {
  it('vehicles: drops the table-only vehicle fields, keeps the rest', () => {
    expect(stripLlmTableFacts('vehicles', { name: 'X', cost: 5, sdp: 5, per_room: true, seats: 2 }))
      .toEqual({ name: 'X', cost: 5, seats: 2 });
    const all = { name: 'X', cost: 5, sdp: 5, combat_move: 1, narrative_mph: 2, narrative_kph: 3, per_room: true };
    expect(stripLlmTableFacts('vehicles', all)).toEqual({ name: 'X', cost: 5 });
  });

  it('programs: drops demon_stats', () => {
    expect(stripLlmTableFacts('programs', GREMLIN)).toEqual((({ demon_stats: _d, ...r }) => r)(GREMLIN));
  });

  it('gear: drops both sets and does not mutate the input', () => {
    const row = { name: 'X', category: 'Vehicle', cost: 5, seats: 2, sdp: 9, combat_move: 3, demon_stats: { rez: 1 } };
    const snapshot = structuredClone(row);
    const out = stripLlmTableFacts('gear', row);
    expect(out).toEqual({ name: 'X', category: 'Vehicle', cost: 5, seats: 2 });
    expect(out).not.toBe(row);
    expect(row).toEqual(snapshot);
  });

  it('other categories and non-objects pass through unchanged', () => {
    const row = { name: 'X', sdp: 5 };
    expect(stripLlmTableFacts('weapons', row)).toBe(row);
    expect(stripLlmTableFacts('vehicles', null)).toBeNull();
    expect(stripLlmTableFacts('vehicles', 'x')).toBe('x');
  });
});

// ── End to end (fs/promises and the LLM mocked, as GameDataExtractor.counts357.test.ts) ─────────────
const VALID_UUID = '12345678-1234-4234-8234-123456789012';
const STAGING_PATH = path.resolve(`${getDataDir()}/expansions/staging/test-book.md`);

function createMockDb() {
  const runMock = vi.fn().mockReturnValue({ changes: 1 });
  const prepareMock = vi.fn().mockReturnValue({ run: runMock });
  return { getDatabase: vi.fn().mockReturnValue({ prepare: prepareMock }) };
}

function createLlm(rows: Partial<Record<string, unknown[]>>) {
  return {
    complete: vi.fn().mockImplementation(async (sys: string) => {
      const category = /Extract only (\S+) items/.exec(sys)?.[1] ?? '';
      return { text: JSON.stringify(rows[category] ?? []), provider: 'cli' };
    }),
    parseJSON: vi.fn().mockImplementation((text: string) => JSON.parse(text)),
  };
}

async function run(markdown: string, rows: Partial<Record<string, unknown[]>>) {
  vi.mocked(fs.readFile).mockResolvedValue(markdown);
  await new GameDataExtractor(createMockDb() as any, createLlm(rows) as any).extract(VALID_UUID, STAGING_PATH);
  const calls = vi.mocked(fs.writeFile).mock.calls;
  return JSON.parse(calls[calls.length - 1][1] as string) as Record<string, any>;
}

beforeEach(() => {
  vi.mocked(fs.readFile).mockReset();
  vi.mocked(fs.writeFile).mockReset().mockResolvedValue(undefined);
  vi.mocked(fs.mkdir).mockReset().mockResolvedValue(undefined);
  vi.mocked(fs.rename).mockReset().mockResolvedValue(undefined);
  vi.mocked(fs.unlink).mockReset().mockResolvedValue(undefined);
});

describe('#476 end to end: LLM rows never supply table-only facts', () => {
  it('an LLM-only vehicle row carrying sdp is stored without sdp', async () => {
    const written = await run('Text.\n', {
      vehicles: [{ name: '[EXAMPLE] Hover Sled', cost: 30000, availability: 'super_luxury', seats: 2, sdp: 40, combat_move: 12 }],
    });
    expect(written.vehicles).toHaveLength(1);
    expect(written.vehicles[0]).toMatchObject({ name: '[EXAMPLE] Hover Sled', seats: 2 });
    expect(written.vehicles[0]).not.toHaveProperty('sdp');
    expect(written.vehicles[0]).not.toHaveProperty('combat_move');
  });

  it('an LLM-only Demon row carrying demon_stats is stored without them', async () => {
    const written = await run('Text.\n', { programs: [GREMLIN] });
    expect(written.programs).toHaveLength(1);
    expect(written.programs[0]).toMatchObject({ name: '[EXAMPLE] Gremlin', type: 'demon' });
    expect(written.programs[0]).not.toHaveProperty('demon_stats');
  });

  it('an LLM gear row labelled Vehicle with sdp routes to vehicles without sdp (not dropped by GEAR_SCHEMA)', async () => {
    const written = await run('Text.\n', {
      gear: [{ name: '[EXAMPLE] Sky Skiff', category: 'Vehicle', seats: 2, sdp: 9, cost: 12000, availability: 'luxury' }],
    });
    expect(written.gear).toEqual([]);
    expect(written.vehicles).toHaveLength(1);
    expect(written.vehicles[0]).toMatchObject({ name: '[EXAMPLE] Sky Skiff', seats: 2, cost: 12000 });
    expect(written.vehicles[0]).not.toHaveProperty('sdp');
  });
});
