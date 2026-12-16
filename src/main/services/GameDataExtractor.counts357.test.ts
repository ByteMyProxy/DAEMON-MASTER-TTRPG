// #357 (and #345): Core Rulebook count mismatches. Same harness as GameDataExtractor.armor.test.ts (fs/promises and
// the LLM mocked). Fixtures mirror rows seen in the live Core Rulebook extraction (2026-11-27) and the owner's gate
// targets in .omc/reference/baseline-counts.md; expected values come from those, not from running the extractor.
import { describe, it, expect, vi, beforeEach } from 'vitest';
import path from 'path';
import { GameDataExtractor, MAX_TABLE_ROWS_PER_CATEGORY } from './GameDataExtractor.js';
import { getDataDir } from '../utils/dataDir.js';
import { DEDUP_NAME_KEY_MAX_INPUT, meaningNameKey } from '../../shared/types/gamedata.js';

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

function createLlm(rows: LlmRows, prompts?: Map<string, string>) {
  return {
    complete: vi.fn().mockImplementation(async (sys: string) => {
      const category = /Extract only (\S+) items/.exec(sys)?.[1] ?? '';
      prompts?.set(category, sys);
      return { text: JSON.stringify(rows[category] ?? []), provider: 'cli' };
    }),
    parseJSON: vi.fn().mockImplementation((text: string) => JSON.parse(text)),
  };
}

async function run(markdown: string, rows: LlmRows = {}, prompts?: Map<string, string>) {
  vi.mocked(fs.readFile).mockResolvedValue(markdown);
  await new GameDataExtractor(createMockDb() as any, createLlm(rows, prompts) as any).extract(VALID_UUID, STAGING_PATH);
  const calls = vi.mocked(fs.writeFile).mock.calls;
  return JSON.parse(calls[calls.length - 1][1] as string) as Record<string, any>;
}

const names = (rows: unknown): string[] => (rows as Array<{ name: string }>).map(r => r.name);
const table = (header: string, rows: string[]) =>
  ['', header, '|' + header.split('|').slice(1, -1).map(() => '---').join('|') + '|', ...rows, ''].join('\n');

beforeEach(() => {
  vi.mocked(fs.readFile).mockReset();
  vi.mocked(fs.writeFile).mockReset().mockResolvedValue(undefined);
  vi.mocked(fs.mkdir).mockReset().mockResolvedValue(undefined);
  vi.mocked(fs.rename).mockReset().mockResolvedValue(undefined);
  vi.mocked(fs.unlink).mockReset().mockResolvedValue(undefined);
});

describe('meaningNameKey (#357)', () => {
  it.each([
    ['Rope (60m/yd)', 'Rope (60m/yds)'],
    ['Tent and Camping Equipment', 'Tent & Camping Equipment'],
    ['Electric Guitar/ Other Instrument', 'Electric Guitar or another Instrument'],
    ['Low Light/ Infrared/ UV', 'Low Light / Infrared/UV'],
    ['Scrambler Descrambler', 'Scrambler / Descrambler'],
    ['Speedboats', 'Speedboat'],
    ['Superchrome® Covering', 'Superchrome Covering'],
    ['Poor Quality Cyberdeck', 'Cyberdeck (Poor Quality)'],
  ])('folds %s and %s to one key', (a, b) => {
    expect(meaningNameKey(a)).toBe(meaningNameKey(b));
  });

  it.each([
    ['Grenade Launcher', 'Militech "Cowboy" U-56 Grenade Launcher'],
    ['Vial of Biotoxin', 'Vial of Poison'],
    ['Cyberdeck (Poor Quality)', 'Cyberdeck (Excellent Quality)'],
    ['Glow Paint', 'Glow Stick'],
  ])('keeps %s and %s apart', (a, b) => {
    expect(meaningNameKey(a)).not.toBe(meaningNameKey(b));
  });
});

describe('repeated tables give one row per item (#357 cyberware, #345 weapons)', () => {
  it('cyberware: a typed table, then the same table without a Type column, gives one correctly typed row per item', async () => {
    const typed = table('| Type | Name | Data | Install | Humanity Loss | Cost |', [
      '| Fashionware | Biomonitor | Subdermal vitals readout. | Mall | 0 | 100eb (Premium) |',
      '| Fashionware | Skinwatch | Subdermally implanted LED watch. | Mall | 0 | 100eb (Premium) |',
    ]);
    const untyped = table('| Name | Data | Install | Humanity Loss | Cost |', [
      '| Biomonitor | | Mall | 0 (N/A) | 100eb (Premium) |',
      '| Skinwatch | | Mall | 0 (N/A) | 100eb (Premium) |',
    ]);
    const llm = ['Biomonitor', 'Skinwatch'].map(name => ({
      name, type: 'fashionware', cost: 100, install: 'mall', humanity_loss: '0', description: `${name} (LLM)`,
    }));
    const written = await run(typed + '\n## Night Market\n' + untyped, { cyberware: llm });
    expect(names(written.cyberware)).toEqual(['Biomonitor', 'Skinwatch']);
    expect((written.cyberware as Array<{ type: string }>).every(r => r.type === 'fashionware')).toBe(true);
    expect(written.extraction_metadata.cyberware.count).toBe(2);
  });

  // #311 / epic #249 audit: the cyberarm Cyberdeck (Core Rulebook p.364, 500eb) under another spelling is one row,
  // whether the alternate spelling comes from the LLM or from a printed table row.
  it('cyberware: "Cyberdeck Cyberarm Option" from a table row and "Cyberdeck" from the LLM give one Cyberdeck row', async () => {
    const md = table('| Type | Name | Data | Install | Humanity Loss | Cost |', [
      '| Cyberarm | Cyberdeck Cyberarm Option | Cyberdeck installed in a Cyberarm. | Clinic | 1d6 | 500eb (Expensive) |',
    ]);
    const llm = [
      { name: 'Cyberdeck', type: 'cyberlimbs', cost: 500, install: 'clinic', humanity_loss: '1d6', description: 'Cyberdeck installed in Cyberarm.' },
      { name: 'Cyberdeck Cyberarm Option', type: 'cyberlimbs', cost: 500, install: 'clinic', humanity_loss: '0', description: 'See pg. 364.' },
    ];
    const written = await run(md, { cyberware: llm });
    expect(names(written.cyberware)).toEqual(['Cyberdeck']);
    expect(written.extraction_metadata.cyberware.count).toBe(1);
  });

  it('weapons: a melee table printed 3 times and a ranged table printed twice give 4 rows', async () => {
    const melee = table('| Melee Weapon Type | Damage | ROF | Cost |', [
      '| Light Melee Weapon | 1d4 | 2 | 40eb (Costly) |',
      '| Medium Melee Weapon | 2d4 | 2 | 60eb (Costly) |',
    ]);
    const ranged = table('| Weapon Type | Single Shot Damage | ROF | Cost |', [
      '| Pocket Pistol | 3d4 | 2 | 70eb (Costly) |',
      '| Heavy Pocket Pistol | 4d4 | 1 | 90eb (Premium) |',
    ]);
    const written = await run([melee, ranged, melee, ranged, melee].join('\n## Again\n'));
    expect(names(written.weapons).sort()).toEqual(['Heavy Pocket Pistol', 'Light Melee Weapon', 'Medium Melee Weapon', 'Pocket Pistol']);
    expect(written.extraction_metadata.weapons.count).toBe(4);
  });
});

describe('spelling variants and prose mentions (#357)', () => {
  it('gear: the three spelling pairs collapse to the first occurrence', async () => {
    const g = (name: string, cost: number) => ({ name, category: 'Survival', cost, availability: cost >= 500 ? 'expensive' : 'cheap' });
    const written = await run('Gear text.\n', { gear: [
      g('Electric Guitar/ Other Instrument', 500), g('Rope (60m/yd)', 20), g('Tent and Camping Equipment', 50),
      g('Electric Guitar or another Instrument', 500), g('Rope (60m/yds)', 20), g('Tent & Camping Equipment', 50),
    ] });
    expect(names(written.gear)).toEqual(['Electric Guitar/ Other Instrument', 'Rope (60m/yd)', 'Tent and Camping Equipment']);
  });

  it('vehicles: a plural prose row does not add a second Helicopter, and the table price (40,000eb) is kept', async () => {
    const md = table('| Vehicle | SDP | Seats | Speed | Cost |', ['| Helicopter | 60 | 4 | 200 MPH | 40,000eb (Luxury) |']);
    const written = await run(md, { vehicles: [
      { name: 'Helicopter', cost: 40000, availability: 'luxury', seats: 4 },
      { name: 'Helicopters', cost: 50000, availability: 'luxury', description: 'Tilt-rotor aircraft.' },
    ] });
    expect(names(written.vehicles)).toEqual(['Helicopter']);
    expect(written.vehicles[0].cost).toBe(40000);
  });

  it('a table row keeps its printed price and tier when the matching LLM row reports another', async () => {
    const md = table('| Weapon Type | Single Shot Damage | ROF | Cost |', ['| Pocket Pistol | 3d4 | 2 | 70eb (Premium) |']);
    const written = await run(md, { weapons: [
      { name: 'Pocket Pistol', type: 'ranged', damage: '3d4', rof: 2, cost: 500, availability: 'expensive', notes: 'LLM notes' },
    ] });
    expect(written.weapons).toHaveLength(1);
    expect(written.weapons[0]).toMatchObject({ name: 'Pocket Pistol', cost: 70, availability: 'premium', notes: 'LLM notes' });
  });
});

describe('gear rows that share a name with cyberware (#357)', () => {
  const cyber = (name: string, type: string, cost: number) =>
    ({ name, type, cost, install: 'mall', humanity_loss: '2', description: `${name} implant` });

  it('keeps gear Bug Detector (500eb, Electronics) next to cyberaudio Bug Detector (100eb)', async () => {
    const written = await run('Text.\n', {
      gear: [{ name: 'Bug Detector', category: 'Electronics', cost: 500, availability: 'expensive' }],
      cyberware: [cyber('Bug Detector', 'cyberaudio', 100)],
    });
    expect(names(written.gear)).toEqual(['Bug Detector']);
    expect(written.gear[0].cost).toBe(500);
    expect(names(written.cyberware)).toEqual(['Bug Detector']);
  });

  it('#311: drops gear "DNA Lock" claimed by the programs hardware row printed "DNALock"', async () => {
    const written = await run('Text.\n', {
      gear: [{ name: 'DNA Lock', category: 'Netrunning', cost: 100, availability: 'premium' },
        { name: 'Tech Bag', category: 'Tools', cost: 500, availability: 'expensive' }],
      programs: [{ name: 'DNALock', type: 'hardware', cost: 100, availability: 'premium' }],
    });
    expect(names(written.gear)).toEqual(['Tech Bag']);
    expect(written.extraction_metadata.gear.dropped_dedup_items).toEqual([{ name: 'DNA Lock', winning_category: 'programs' }]);
  });

  it('drops gear Cyberdeck (Netrunning) claimed by programs Cyberdeck and cyberware Cyberdeck, winner programs', async () => {
    const written = await run('Text.\n', {
      gear: [{ name: 'Cyberdeck', category: 'Netrunning', cost: 500, availability: 'expensive' }],
      programs: [{ name: 'Cyberdeck', type: 'cyberdeck', cost: 500, slots: 7, availability: 'expensive' }],
      cyberware: [{ ...cyber('Cyberdeck', 'cyberlimbs', 500) }],
    });
    expect(written.gear).toEqual([]);
    expect(written.extraction_metadata.gear.dropped_dedup_items).toEqual([{ name: 'Cyberdeck', winning_category: 'programs' }]);
  });

  it.each([
    ['Kerenzikov', 'Speedware', 'neuralware'],
    ['Image Enhance', 'Cyberoptics Option', 'cyberoptics'],
  ])('drops gear %s labelled %s that cyberware already has', async (name, label, type) => {
    const written = await run('Text.\n', {
      gear: [{ name, category: label, cost: 500, availability: 'expensive' }],
      cyberware: [cyber(name, type, 500)],
    });
    expect(written.gear).toEqual([]);
    expect(names(written.cyberware)).toEqual([name]);
  });

  it.each(['Entertainment', 'Audio', 'Audio Equipment', 'Climbing Gear'])(
    'keeps gear Radio Scanner / Music Player labelled %s next to its cyberaudio namesake at the same price', async label => {
      const written = await run('Text.\n', {
        gear: [{ name: 'Radio Scanner / Music Player', category: label, cost: 50, availability: 'costly' }],
        cyberware: [cyber('Radio Scanner/Music Player', 'cyberaudio', 50)],
      });
      expect(names(written.gear)).toEqual(['Radio Scanner / Music Player']);
      expect(names(written.cyberware)).toEqual(['Radio Scanner/Music Player']);
    });

  it('still drops a gear-pass Biomonitor labelled Fashionware that cyberware already has', async () => {
    const written = await run('Text.\n', {
      gear: [{ name: 'Biomonitor', category: 'Fashionware', cost: 100, availability: 'premium' }],
      cyberware: [cyber('Biomonitor', 'fashionware', 100)],
    });
    expect(written.gear).toEqual([]);
    expect(written.extraction_metadata.gear.dropped_dedup_items).toEqual([{ name: 'Biomonitor', winning_category: 'cyberware' }]);
    expect(names(written.cyberware)).toEqual(['Biomonitor']);
  });
});

describe('cyberdecks in programs (#357 owner decision)', () => {
  it('collapses the six live deck rows to Cyberdeck (Poor|Standard|Excellent Quality) with 5/7/9 slots', async () => {
    const d = (name: string, cost: number, slots: number, availability: string) => ({ name, type: 'cyberdeck', cost, slots, availability });
    const written = await run('Deck text.\n', { programs: [
      d('Cyberdeck', 500, 7, 'expensive'),
      d('Poor Quality Cyberdeck', 100, 5, 'premium'),
      d('Excellent Quality Cyberdeck', 1000, 9, 'very_expensive'),
      d('Cyberdeck (Excellent Quality)', 1000, 9, 'very_expensive'),
      d('Cyberdeck (Poor Quality)', 100, 5, 'premium'),
      d('Cyberdeck (Standard Quality)', 500, 7, 'expensive'),
    ] });
    const decks = (written.programs as Array<{ name: string; slots: number }>)
      .map(p => `${p.name}:${p.slots}`).sort();
    expect(decks).toEqual(['Cyberdeck (Excellent Quality):9', 'Cyberdeck (Poor Quality):5', 'Cyberdeck (Standard Quality):7']);
  });
});

describe('gear prompt excludes services (#357 owner decision)', () => {
  it('tells the gear pass not to extract paid services, and only the gear pass', async () => {
    const prompts = new Map<string, string>();
    await run('Some text.\n', {}, prompts);
    expect(prompts.get('gear')).toMatch(/paid for but not owned/);
    expect(prompts.get('gear')).toMatch(/Braindance Viewer is gear/);
    // Phase 4 fallback (live run 2026-11-28: "Cyberdeck Cyberarm Option" labelled Netrunning stayed in gear)
    expect(prompts.get('gear')).toMatch(/Cyberdeck installed in a Cyberarm/);
    expect(prompts.get('cyberware')).not.toMatch(/paid for but not owned/);
  });
});

describe('security bounds (#357 security review)', () => {
  it('meaningNameKey output never exceeds DEDUP_NAME_KEY_MAX_INPUT for a hostile 10k-character name', () => {
    for (const unit of ['&', 'a&b ', '\uFDFA', 'x/']) {
      expect(meaningNameKey(unit.repeat(10_000)).length).toBeLessThanOrEqual(DEDUP_NAME_KEY_MAX_INPUT);
    }
  });

  it('the table pass reads at most MAX_TABLE_ROWS_PER_CATEGORY rows for a non-program category', () => {
    const rows = Array.from({ length: MAX_TABLE_ROWS_PER_CATEGORY + 5 }, (_, i) => `| Car ${i} | 30 | 4 | 100 MPH | 1,000eb (Very Expensive) |`);
    const md = table('| Vehicle | SDP | Seats | Speed | Cost |', rows);
    const extractor = new GameDataExtractor(createMockDb() as any, createLlm({}) as any);
    expect((extractor as any).parseTableItems(md, 'vehicles')).toHaveLength(MAX_TABLE_ROWS_PER_CATEGORY);
  });
});
