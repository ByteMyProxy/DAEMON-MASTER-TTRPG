// #476 Phase 4: vehicle table numbers (Core PDF p.191-192) and the Demon stat block (Core PDF p.373) come only from
// their printed tables. Every table, name and number below is invented ([EXAMPLE] caption); headers appear only as
// structural column names. Harness as GameDataExtractor.gearTable.test.ts.
import { describe, it, expect, vi, beforeEach } from 'vitest';
import path from 'path';
import { GameDataExtractor } from './GameDataExtractor.js';
import {
  parseSdpCell, parseCombatMoveCell, parseNarrativeSpeedCell, parseSeatsCell, costCellPerRoom, parseMinRooms, vehicleTierCell,
  tierFromCostCell, VEHICLE_CELL_MAX_CHARS,
} from './extractorRules.js';
import { deriveActivePrograms } from './netrunning/catalogFallbacks.js';
import { getDataDir } from '../utils/dataDir.js';
import type { NetrunnerProgram } from '../../shared/types/gamedata.js';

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

function createMockDb() {
  const runMock = vi.fn().mockReturnValue({ changes: 1 });
  const prepareMock = vi.fn().mockReturnValue({ run: runMock });
  return { getDatabase: vi.fn().mockReturnValue({ prepare: prepareMock }) };
}

type LlmRows = Partial<Record<string, unknown[]>>;

function createLlm(rows: LlmRows) {
  return {
    complete: vi.fn().mockImplementation(async (sys: string) => {
      const category = /Extract only (\S+) items/.exec(sys)?.[1] ?? '';
      return { text: JSON.stringify(rows[category] ?? []), provider: 'cli' };
    }),
    parseJSON: vi.fn().mockImplementation((text: string) => JSON.parse(text)),
  };
}

async function run(markdown: string, rows: LlmRows = {}) {
  vi.mocked(fs.readFile).mockResolvedValue(markdown);
  await new GameDataExtractor(createMockDb() as any, createLlm(rows) as any).extract(VALID_UUID, STAGING_PATH);
  const calls = vi.mocked(fs.writeFile).mock.calls;
  return JSON.parse(calls[calls.length - 1][1] as string) as Record<string, any>;
}

/** The private table pass on its own (no LLM, no file, no normalization). */
const tableRows = (markdown: string, category: string): Array<Record<string, unknown>> =>
  (new GameDataExtractor({} as never, {} as never) as any).parseTableItems(markdown, category);

const sep = (header: string) => '|' + header.split('|').slice(1, -1).map(() => '---').join('|') + '|';
const table = (header: string, rows: string[]) => ['', '[EXAMPLE] table', '', header, sep(header), ...rows, ''].join('\n');
const byName = (rows: unknown, name: string) => (rows as Array<Record<string, unknown>>).find(r => r.name === name);

const VEHICLE_HEAD = '| Vehicle | Description | SDP | Seats | Speed (Combat) | Speed (Narrative) | Cost |';
const SLED = '| Hover Sled | Flies low. | 40 | 2 | 12 MOVE | 80 MPH/ 129 KPH | 30,000eb (Super Luxury) |';
const BARGE = '| Barge Cabin | Floats. | 20 | 3 per Room | 4 MOVE | 10 MPH/ 16 KPH | 1,000eb (V. Expensive) per room (minimum two rooms) |';
const VEHICLE_FIELDS = ['sdp', 'combat_move', 'narrative_mph', 'narrative_kph', 'per_room', 'min_rooms'];

const DEMON_HEAD = '| Name | REZ | Interface | NET Actions | Combat Number | Cost |';
const GREMLIN = '| Gremlin | 9 | 2 | 1 | 11 | 1,000eb (V. Expensive) |';
const ICON_ROW = '| ' + Array.from({ length: 6 }, () => 'Icon: [EXAMPLE] a small grey shape').join(' | ') + ' |';
const GREMLIN_STATS = { rez: 9, interface: 2, net_actions: 1, combat_number: 11 };
const PROGRAMS_MD = (rows: string[]) => `## Demons\n\nNetrunning programs. Cost: 1000eb.\n${table(DEMON_HEAD, rows)}`;

beforeEach(() => {
  vi.mocked(fs.readFile).mockReset();
  vi.mocked(fs.writeFile).mockReset().mockResolvedValue(undefined);
  vi.mocked(fs.mkdir).mockReset().mockResolvedValue(undefined);
  vi.mocked(fs.rename).mockReset().mockResolvedValue(undefined);
  vi.mocked(fs.unlink).mockReset().mockResolvedValue(undefined);
});

describe('#476 vehicle table row', () => {
  it('reads SDP, seats, both speeds, the printed tier and the description', async () => {
    const written = await run(table(VEHICLE_HEAD, [SLED]));
    expect(written.vehicles).toEqual([{
      name: 'Hover Sled', cost: 30000, availability: 'super_luxury', description: 'Flies low.',
      seats: 2, sdp: 40, combat_move: 12, narrative_mph: 80, narrative_kph: 129,
    }]);
  });

  it('(R-A5) a per-room row: seats per room, per_room, cost 1000, the printed tier', async () => {
    const written = await run(table(VEHICLE_HEAD, [BARGE]));
    expect(byName(written.vehicles, 'Barge Cabin')).toMatchObject({
      seats: 3, per_room: true, min_rooms: 2, cost: 1000, availability: 'very_expensive',
    });
  });

  it('(#587) the smallest number of rooms is the table\'s, never the model\'s', async () => {
    const llm = { cost: 1000, availability: 'very_expensive', per_room: true, min_rooms: 9 };
    const written = await run(`## Vehicles\n${table(VEHICLE_HEAD, [BARGE])}`, { vehicles: [{ name: 'Barge Cabin', ...llm }, { name: 'Raft Hall', ...llm }] });
    expect(byName(written.vehicles, 'Barge Cabin')).toMatchObject({ min_rooms: 2 });
    expect(Object.hasOwn(byName(written.vehicles, 'Raft Hall')!, 'min_rooms')).toBe(false);
  });

  it('(#587) parseMinRooms: the bracket of a per-room cell, a word or a number; anything else is unknown', () => {
    const cell = (text: string) => parseMinRooms(`1,000eb (V. Expensive) per room ${text}`);
    expect(['(minimum two rooms)', 'above deck ( Minimum  TWELVE rooms )', '(minimum 7 rooms)', '(minimum one room)'].map(cell)).toEqual([2, 12, 7, 1]);
    expect(['', 'minimum two rooms', '(minimum some rooms)', '(minimum 0 rooms)', '(minimum 51 rooms)', '(minimum -2 rooms)', '(minimum two or three rooms)', '(minimum two seats)', `${'x'.repeat(300)}(minimum two rooms)`].map(cell)).toEqual(Array(9).fill(undefined));
    expect(parseMinRooms('1,000eb (minimum two rooms)')).toBeUndefined();
    const start = performance.now();
    for (const evil of ['(minimum '.repeat(40000), `(${' '.repeat(200000)}minimum`, 'per room ('.repeat(40000)]) expect(parseMinRooms(`per room ${evil}`)).toBeUndefined();
    expect(performance.now() - start).toBeLessThan(200);
  });

  it('(C1) a per-room row whose printed tier differs from the price band keeps the printed tier', () => {
    const [row] = tableRows(table(VEHICLE_HEAD, [
      '| Barge Cabin | Floats. | 20 | 3 per Room | 4 MOVE | 10 MPH/ 16 KPH | 50eb (Luxury) per room (minimum two rooms) |',
    ]), 'vehicles');
    expect(row).toMatchObject({ cost: 50, availability: 'luxury', per_room: true });
    expect(vehicleTierCell('1,000eb (V. Expensive) per room (minimum two rooms)')).toBe('1,000eb (V. Expensive)');
    expect(tierFromCostCell(vehicleTierCell('1,000eb (V. Expensive) per room (minimum two rooms)'))).toBe('very_expensive');
    expect(vehicleTierCell('x'.repeat(10_000) + ' per room').length).toBeLessThanOrEqual(VEHICLE_CELL_MAX_CHARS);
  });

  it('a `per room` cost cell flags per_room even when the seats cell is a plain number', () => {
    const [row] = tableRows(table(VEHICLE_HEAD, [
      '| Barge Cabin | Floats. | 20 | 3 | 4 MOVE | 10 MPH/ 16 KPH | 1,000eb (V. Expensive) per room |',
    ]), 'vehicles');
    expect(row).toMatchObject({ seats: 3, per_room: true });
  });

  it('no invention: unparsable cells leave their fields out', () => {
    const rows = tableRows(table(VEHICLE_HEAD, [
      '| Odd Cart | Rolls. | see text | 2+ | — | see text | 500eb (Expensive) |',
      '| Slow Cart | Rolls. | 10 | 2 | 12 MOVES | 80 MPH | 500eb (Expensive) |',
    ]), 'vehicles');
    const odd = byName(rows, 'Odd Cart')!;
    for (const f of [...VEHICLE_FIELDS, 'seats']) expect(Object.hasOwn(odd, f)).toBe(false);
    const slow = byName(rows, 'Slow Cart')!;
    expect(slow).toMatchObject({ sdp: 10, seats: 2 });
    for (const f of ['combat_move', 'narrative_mph', 'narrative_kph']) expect(Object.hasOwn(slow, f)).toBe(false);
  });

  it('table authority: the printed numbers win over an LLM twin, which keeps its prose; an LLM-only row loses sdp', async () => {
    const written = await run(`## Vehicles\n${table(VEHICLE_HEAD, [SLED])}`, { vehicles: [
      { name: 'Hover Sled', cost: 30000, availability: 'super_luxury', seats: 9, sdp: 99, description: 'LLM prose' },
      { name: 'Dune Buggy', cost: 9000, availability: 'super_luxury', seats: 2, sdp: 9 },
    ] });
    expect(byName(written.vehicles, 'Hover Sled')).toMatchObject({ seats: 2, sdp: 40, description: 'LLM prose' });
    const buggy = byName(written.vehicles, 'Dune Buggy')!;
    expect(buggy).toMatchObject({ seats: 2 });
    expect(Object.hasOwn(buggy, 'sdp')).toBe(false);
  });

  it('cell parsers: anchored, capped (ReDoS shape inputs are undefined after the cap)', () => {
    expect(parseSdpCell('40')).toBe(40);
    expect(parseSdpCell('0')).toBeUndefined();
    expect(parseSdpCell('1001')).toBeUndefined();
    expect(parseCombatMoveCell('12 MOVE')).toBe(12);
    expect(parseNarrativeSpeedCell('80 MPH/ 129 KPH')).toEqual({ mph: 80, kph: 129 });
    expect(parseSeatsCell('3 per Room')).toEqual({ seats: 3, per_room: true });
    expect(parseSeatsCell('2+')).toEqual({});
    expect(costCellPerRoom('1,000eb (V. Expensive) per  room')).toBe(true);
    expect(costCellPerRoom('1,000eb (V. Expensive)')).toBe(false);
    expect(parseCombatMoveCell('1 '.repeat(5000) + 'MOVE')).toBeUndefined();
    expect(parseSdpCell('9'.repeat(10_000))).toBeUndefined();
    expect(parseNarrativeSpeedCell('1 MPH/'.repeat(2000))).toBeUndefined();
    expect(parseSeatsCell('1 '.repeat(5000) + 'per room')).toEqual({});
    // a valid cell past the cap is never read
    expect(parseCombatMoveCell(' '.repeat(VEHICLE_CELL_MAX_CHARS) + '12 MOVE')).toBeUndefined();
  });
});

describe('#476 Demon table', () => {
  it('a Demon row (with its repeated Icon row) is one demon row with demon_stats and an icon, no stats/slot_cost', async () => {
    const written = await run(PROGRAMS_MD([GREMLIN, ICON_ROW]));
    const gremlin = byName(written.programs, 'Gremlin')!;
    expect(gremlin).toMatchObject({ type: 'demon', cost: 1000, availability: 'very_expensive', demon_stats: GREMLIN_STATS });
    expect(gremlin.icon).toContain('[EXAMPLE] a small grey shape');
    expect(Object.hasOwn(gremlin, 'stats')).toBe(false);
    expect(Object.hasOwn(gremlin, 'slot_cost')).toBe(false);
  });

  it('a partial or out-of-range Demon row gives no table row; an LLM twin stays without demon_stats', async () => {
    expect(tableRows(table(DEMON_HEAD, ['| Gremlin | 9 | 2 | — | 11 | 1,000eb (V. Expensive) |']), 'programs')).toEqual([]);
    expect(tableRows(table(DEMON_HEAD, ['| Gremlin | 101 | 2 | 1 | 11 | 1,000eb (V. Expensive) |']), 'programs')).toEqual([]);
    const written = await run(PROGRAMS_MD(['| Gremlin | 9 | 2 | — | 11 | 1,000eb (V. Expensive) |']), { programs: [
      { name: 'Gremlin', type: 'demon', cost: 1000, availability: 'very_expensive', demon_stats: GREMLIN_STATS },
    ] });
    const gremlin = byName(written.programs, 'Gremlin')!;
    expect(gremlin.type).toBe('demon');
    expect(Object.hasOwn(gremlin, 'demon_stats')).toBe(false);
  });

  it('(R-A1) header routing: an inexact Demon header is not read; a Demon header never gives utility; both sets -> combat', () => {
    const inexact = '| Name | REZ | Interface | NET Actions | Combat Number* | Cost |';
    expect(tableRows(table(inexact, [GREMLIN]), 'programs')).toEqual([]);
    const demonRows = tableRows(table(DEMON_HEAD, [GREMLIN, '| Imp | x | 2 | 1 | 11 | 500eb (Expensive) |']), 'programs');
    expect(demonRows.map(r => r.type)).toEqual(['demon']);
    const both = '| Name | Class | ATK | DEF | REZ | Interface | NET Actions | Combat Number | Cost |';
    const [row] = tableRows(table(both, ['| Spike | Attacker | 3 | 0 | 0 | 2 | 1 | 11 | 100eb (Premium) |']), 'programs');
    expect(row).toMatchObject({ type: 'attacker', stats: { atk: 3, def: 0, rez: 0 } });
    expect(Object.hasOwn(row, 'demon_stats')).toBe(false);
    // an ATK/DEF/REZ table is never read as a Demon row
    const combat = tableRows(table('| Name | Class | ATK | DEF | REZ | Cost |', ['| Spike | Attacker | 3 | 0 | 0 | 100eb (Premium) |']), 'programs');
    expect(combat.every(r => r.type !== 'demon' && !Object.hasOwn(r, 'demon_stats'))).toBe(true);
  });

  it('(R-A11) copies with disagreeing demon_stats are a table conflict; equal copies are not', async () => {
    const conflicting = await run(PROGRAMS_MD([GREMLIN, '', ...table(DEMON_HEAD, ['| Gremlin | 8 | 2 | 1 | 11 | 1,000eb (V. Expensive) |']).split('\n')]));
    expect((conflicting.programs as unknown[]).filter(r => (r as { name: string }).name === 'Gremlin')).toHaveLength(1);
    expect(conflicting.extraction_metadata.programs.table_conflict_names).toContain('Gremlin');
    const equal = await run(PROGRAMS_MD([GREMLIN, '', ...table(DEMON_HEAD, [GREMLIN]).split('\n')]));
    expect(equal.extraction_metadata.programs.table_conflict_names ?? []).not.toContain('Gremlin');
  });

  it('merge: the table makes an LLM utility twin a Demon with the printed stats and no slot_cost; a gear copy is dropped', async () => {
    const md = `${PROGRAMS_MD([GREMLIN])}\n## Gear\nGear list. Cost: 20eb.`;
    const written = await run(md, {
      programs: [{
        name: 'Gremlin', type: 'utility', slot_cost: 1, cost: 1000, availability: 'very_expensive',
        demon_stats: { rez: 1, interface: 1, net_actions: 1, combat_number: 1 },
      }],
      gear: [{ name: 'Gremlin', category: 'Demon', cost: 1000, availability: 'very_expensive' }],
    });
    const gremlins = (written.programs as Array<Record<string, unknown>>).filter(r => r.name === 'Gremlin');
    expect(gremlins).toHaveLength(1);
    expect(gremlins[0]).toMatchObject({ type: 'demon', demon_stats: GREMLIN_STATS });
    expect(Object.hasOwn(gremlins[0], 'slot_cost')).toBe(false);
    // the programs row claims the name first (cross-category dedup, #357), so the gear copy never reaches routing
    expect(byName(written.gear, 'Gremlin')).toBeUndefined();
    expect(written.extraction_metadata.gear.dropped_dedup_items).toEqual([
      expect.objectContaining({ name: 'Gremlin', winning_category: 'programs' }),
    ]);
  });

  it('netrunning unchanged: a Demon is never on a deck, with or without demon_stats (#567)', () => {
    const base: NetrunnerProgram = { name: 'Gremlin', type: 'demon', cost: 1000, availability: 'very_expensive' };
    const withStats: NetrunnerProgram = { ...base, demon_stats: GREMLIN_STATS };
    for (const row of [base, withStats]) expect(deriveActivePrograms(['Gremlin'], () => row)).toEqual({ programs: [], hardware: [], unknown: 0 });
  });
});
