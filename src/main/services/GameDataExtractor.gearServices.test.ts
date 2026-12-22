// #665: the gear table pass skips services and entertainment price lists and lists their rows in the gear metadata.
// Every table is invented ([EXAMPLE]). Same harness as GameDataExtractor.gearTable.test.ts.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import path from 'path';
import { GameDataExtractor } from './GameDataExtractor.js';
import { hasServicesWord, isSectionHeading } from './extractorRules.js';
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

const VALID_UUID = '12345678-1234-4234-8234-123456789012';
const STAGING_PATH = path.resolve(`${getDataDir()}/expansions/staging/test-book.md`);
const REASON = 'services and entertainment price list, not gear';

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
function createMockDb() {
  const run = vi.fn().mockReturnValue({ changes: 1 });
  return { getDatabase: vi.fn().mockReturnValue({ prepare: vi.fn().mockReturnValue({ run }) }) };
}

async function run(markdown: string, rows: LlmRows = {}, vectorService?: unknown) {
  vi.mocked(fs.readFile).mockResolvedValue(markdown);
  await new GameDataExtractor(createMockDb() as any, createLlm(rows) as any, vectorService as any).extract(VALID_UUID, STAGING_PATH);
  const calls = vi.mocked(fs.writeFile).mock.calls;
  return JSON.parse(calls[calls.length - 1][1] as string) as Record<string, any>;
}
const names = (rows: unknown): string[] => (rows as Array<{ name: string }>).map(r => r.name);
const dropsOf = (out: Record<string, any>): any[] => out.extraction_metadata.gear.dropped_routing_items ?? [];

/** The private table pass on its own. */
const pass = (md: string, category = 'gear', services = new Map<string, any>()) => ({
  rows: (new GameDataExtractor({} as never, {} as never) as any).parseTableItems(md, category, undefined, services) as Array<Record<string, unknown>>,
  services,
});

const HEADER = '| Item | Description | Cost |';
const table = (rows: string[], header = HEADER) =>
  [header, '|' + header.split('|').slice(1, -1).map(() => '---').join('|') + '|', ...rows, ''].join('\n');
const SERVICES = '## [EXAMPLE] Services and Entertainment';
const RIDE = '| Sky Taxi Ride | A short hop. | 20eb (Everyday) |';
const SHOW = '| Holo Show | One evening. | 50eb (Costly) |';
const PROBE = '| Widget Probe | Scans things. | 100eb (Premium) |';

beforeEach(() => {
  vi.mocked(fs.readFile).mockReset();
  vi.mocked(fs.writeFile).mockReset().mockResolvedValue(undefined);
  vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  vi.spyOn(console, 'log').mockImplementation(() => undefined);
});
afterEach(() => { vi.restoreAllMocks(); });

describe('#665 services and entertainment price lists are not gear', () => {
  it('only the rows of the real gear table are written; the services rows are listed with the fixed reason', async () => {
    const out = await run([SERVICES, '', table([RIDE, SHOW]), '## [EXAMPLE] Tools', '', table([PROBE])].join('\n'));
    expect(names(out.gear)).toEqual(['Widget Probe']);
    expect(dropsOf(out)).toEqual([
      { name: 'Sky Taxi Ride', target: 'none', ajv_errors: REASON, original_item: { name: 'Sky Taxi Ride', cost: 20 } },
      { name: 'Holo Show', target: 'none', ajv_errors: REASON, original_item: { name: 'Holo Show', cost: 50 } },
    ]);
  });

  it('a page marker does not end the section; the next heading does', () => {
    const { rows, services } = pass([SERVICES, '', '## Page 9', '', table([RIDE]), '### [EXAMPLE] Tools', table([PROBE])].join('\n'));
    expect(names(rows)).toEqual(['Widget Probe']);
    expect([...services.values()].map(d => d.name)).toEqual(['Sky Taxi Ride']);
  });

  it('a book with only a services table: no gear, the list is written', async () => {
    const out = await run([SERVICES, '', table([RIDE])].join('\n'));
    expect(out.gear).toEqual([]);
    expect(names(dropsOf(out))).toEqual(['Sky Taxi Ride']);
    expect(out.extraction_metadata.gear.count).toBe(0);
  });

  it('a header row with a services word is skipped under a neutral heading', () => {
    const { rows, services } = pass(['## [EXAMPLE] Prices', table([RIDE], '| Service Name | Description | Cost |')].join('\n'));
    expect(rows).toEqual([]);
    expect(services.size).toBe(1);
  });

  it('an LLM gear row of the same name stays in the catalog and is not listed', async () => {
    const out = await run([SERVICES, '', table([RIDE, SHOW])].join('\n'), {
      gear: [{ name: 'Holo Show', category: 'Electronics', cost: 50, availability: 'costly' }],
    });
    expect(names(out.gear)).toEqual(['Holo Show']);
    expect(names(dropsOf(out))).toEqual(['Sky Taxi Ride']);
  });

  it('a row this run routed out of gear is not listed as a services row', async () => {
    const out = await run([SERVICES, '', table([RIDE, SHOW])].join('\n'), {
      gear: [{ name: 'Holo Show', category: 'Vehicles', cost: 50, availability: 'costly' }],
    });
    expect(names(dropsOf(out).filter(d => d.target === 'none'))).toEqual(['Sky Taxi Ride']);
  });
});

describe('#665 auto-retry', () => {
  // The retry reads 25 lines around a "Cost:" line, so the services heading is not in its text.
  const filler = Array.from({ length: 30 }, (_, i) => `Filler line ${i}.`);
  const doc = [SERVICES, ...filler, '', table([RIDE]), 'Cost: see above.'].join('\n');

  it('the retry never turns a services row of the first pass into gear', async () => {
    const out = await run(doc);
    expect(out.gear).toEqual([]);
    expect(out.extraction_metadata.gear.auto_retried).toBe(true);
    expect(names(dropsOf(out))).toEqual(['Sky Taxi Ride']);
  });

  it('nor when the search context brings the table back without its heading', async () => {
    const search = vi.fn().mockResolvedValue([{ content: table([RIDE]), text: table([RIDE]), score: 1, metadata: {} }]);
    const out = await run([SERVICES, '', table([RIDE]), ...filler, 'Cost: see above.'].join('\n'), {}, { search });
    expect(out.gear).toEqual([]);
    expect(names(dropsOf(out))).toEqual(['Sky Taxi Ride']);
  });
});

describe('#665 bounds and table boundaries', () => {
  it('gear header, row, sub-heading row, separator, row keeps both priced rows', () => {
    const md = [HEADER, '|---|---|---|', PROBE, '| [EXAMPLE] More | | |', '|---|---|---|', '| Tool Roll | Holds. | 50eb (Costly) |', ''].join('\n');
    expect(names(pass(md).rows)).toEqual(['Widget Probe', 'Tool Roll']);
  });

  it('the same shape for weapons', () => {
    const md = ['| Name | Weapon Skill | Damage | ROF | Cost |', '|---|---|---|---|---|', '| [EXAMPLE] A | Handgun | 2d6 | 2 | 50eb (Costly) |',
      '| [EXAMPLE] More | | | | |', '|---|---|---|---|---|', '| [EXAMPLE] B | Handgun | 3d6 | 1 | 100eb (Premium) |', ''].join('\n');
    expect(names(pass(md, 'weapons').rows)).toEqual(['[EXAMPLE] A', '[EXAMPLE] B']);
  });

  it.each([['priced', RIDE], ['unpriced', '| Sky Taxi Ride | A short hop. | |']])('many headers in one table block are read once (%s)', (_, row) => {
    const block = Array.from({ length: 16000 }, () => `${HEADER}\n|---|---|---|\n${row}`).join('\n');
    const start = Date.now();
    expect(pass(`${SERVICES}\n${block}\n`).rows).toEqual([]);
    expect(pass(`## [EXAMPLE] Tools\n${block.replaceAll(row, '| x | y | |')}\n`).rows).toEqual([]);
    expect(Date.now() - start).toBeLessThan(5000);
  });

  it('a full list never hides a later gear table', () => {
    const many = Array.from({ length: 1200 }, (_, i) => `| Ride ${i} | x | 20eb (Everyday) |`);
    const { rows, services } = pass([SERVICES, table(many), '## [EXAMPLE] Tools', table([PROBE])].join('\n'));
    expect(services.size).toBe(1000);
    expect(names(rows)).toEqual(['Widget Probe']);
  });

  it('long names are cut before they are stored', async () => {
    const many = Array.from({ length: 1000 }, (_, i) => `| ${i} ${'n'.repeat(6000)} | x | 20eb (Everyday) |`);
    const drops = dropsOf(await run([SERVICES, table(many)].join('\n')));
    expect(drops).toHaveLength(1000);
    expect(Math.max(...drops.map(d => Math.max(d.name.length, d.original_item.name.length)))).toBe(200);
  });
});

describe('#665 heading rule', () => {
  it.each(['## Services', '# [EXAMPLE] Services AnD Entertainment', '### ENTERTAINMENT', '## Service: rides'])('%s is a services heading', h => {
    expect(isSectionHeading(h) && hasServicesWord(h)).toBe(true);
  });
  it.each(['## Serviceable Tools', '## Self-servicing Gear', '## Gear'])('%s is not', h => {
    expect(hasServicesWord(h)).toBe(false);
  });
  it('a page marker and a plain line are no section headings', () => {
    expect(isSectionHeading('## Page 12')).toBe(false);
    expect(isSectionHeading('Services')).toBe(false);
  });
  it('a very long line is cut before it is read', () => {
    expect(hasServicesWord('## ' + 'x'.repeat(1_000_000) + ' services')).toBe(false);
  });
});

describe('a table header wider than any real table (epic #675 audit)', () => {
  const wide = (cells: number, rows: string[]) => [`| Item | Description | Cost |${' x |'.repeat(cells)}`, '|---|---|---|', ...rows, ''].join('\n');

  it.each(['gear', 'weapons'])('%s: is skipped, in time that does not grow with rows x cells', (category) => {
    // No named column matches, so every row would scan the whole header for every keyword.
    const md = [`|description${'|'.repeat(16_000)}`, '|---|---|', ...Array.from({ length: 16_000 }, () => '|a|b|'), ''].join('\n');
    const started = performance.now();
    expect(pass(md, category).rows).toEqual([]);
    expect(performance.now() - started).toBeLessThan(500);
  });

  it.each([['gear', 'description'], ['weapons', 'damage rof']])('%s: one very long header cell is skipped too', (category, words) => {
    const md = [`|${words} ${'nam '.repeat(32_000)}|b|`, '|---|---|', ...Array.from({ length: 16_000 }, () => '|a|b|'), ''].join('\n');
    const started = performance.now();
    expect(pass(md, category).rows).toEqual([]);
    expect(performance.now() - started).toBeLessThan(500);
  });

  it('a header just under the limit is searched once per table, not once per row', () => {
    const md = [`|description ${'nam '.repeat(480)}|b|`, '|---|---|', ...Array.from({ length: 200_000 }, () => '|a|b|'), ''].join('\n');
    const started = performance.now();
    expect(pass(md).rows).toEqual([]);
    expect(performance.now() - started).toBeLessThan(600);
  });

  // A header row worded like an "Alt. Fire Modes" row was taken as part of the weapon above it, so the table went on
  // and the same rows were read again under every such header.
  const altHeader = `|| alt fire modes name cost ${'mele '.repeat(380)}|damage|rof|\n|---|---|---|---|`;
  it('weapons: a header worded like an alt-fire row opens its own table, so rows are read once', () => {
    const md = ['', altHeader, ...Array.from({ length: 61 }, () => `||9eb|1d6|1|\n${altHeader}`),
      ...Array.from({ length: 32_000 }, () => '||9eb|'), ''].join('\n');
    const started = performance.now();
    pass(md, 'weapons');
    expect(performance.now() - started).toBeLessThan(1000);
  });

  it('weapons: each row under such headers is listed once', () => {
    const head = '|| Alt Fire Modes Name | Damage | ROF | Cost |\n|---|---|---|---|---|';
    const row = (name: string) => `|| ${name} | 1d6 | 1 | 50eb |`;
    const md = ['', head, row('Probe One'), head, row('Probe Two'), head, row('Probe Three'), ''].join('\n');
    expect(names(pass(md, 'weapons').rows)).toEqual(['Probe One', 'Probe Two', 'Probe Three']);
  });

  it('padding does not count: a header padded with spaces is still read', () => {
    const md = [`| Item | Description${' '.repeat(5000)}| Cost |`, '|---|---|---|', PROBE, ''].join('\n');
    expect(names(pass(md).rows)).toEqual(['Widget Probe']);
  });

  it('a table after it is still read, and a header of under 100 cells still counts', () => {
    expect(names(pass(wide(200, [RIDE]) + '\n' + table([PROBE])).rows)).toEqual(['Widget Probe']);
    expect(names(pass(wide(90, [PROBE])).rows)).toEqual(['Widget Probe']);
  });
});
