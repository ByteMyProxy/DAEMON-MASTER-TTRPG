// #475 Phase 2: the weapons table pass keeps every printed column, repairs Docling-split ligatures, folds repeated
// rows and is the authority for printed stats on matched rows. Every table below is invented ([EXAMPLE] caption).
// Same harness as GameDataExtractor.counts357.test.ts (fs/promises and the LLM mocked).
import { describe, it, expect, vi, beforeEach } from 'vitest';
import path from 'path';
import { GameDataExtractor } from './GameDataExtractor.js';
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

const byName = (rows: Array<Record<string, unknown>>, name: string) => rows.find(r => r.name === name);
const sep = (header: string) => '|' + header.split('|').slice(1, -1).map(() => '---').join('|') + '|';
const table = (header: string, rows: string[]) => ['', '[EXAMPLE] table', '', header, sep(header), ...rows, ''].join('\n');

const RANGED_HEADER =
  '| Weapon Type | Weapon Skill | Single Shot Damage | Standard Magazine | ROF | Hands Required | Can be Concealed? | Cost |';
const POCKET_PISTOL = '| Pocket Pistol | handgun | 3d4 | 9 (Pocket Pistol) | 2 | 1 | YES | 70eb (Costly) |';
const ALT_ROW = '| Alt. Fire Modes & Special Features: Autofi re (4) • Suppressive Fire |  |  |  |  |  |  |  |';
const SHORT_HEADER = '| Weapon Type | Single Shot Damage | ROF | Cost |';
const MELEE_HEADER = '| Melee Weapon Type | Examples | Hands | Damage | ROF | Concealed | Cost |';

beforeEach(() => {
  vi.mocked(fs.readFile).mockReset();
  vi.mocked(fs.writeFile).mockReset().mockResolvedValue(undefined);
  vi.mocked(fs.mkdir).mockReset().mockResolvedValue(undefined);
  vi.mocked(fs.rename).mockReset().mockResolvedValue(undefined);
  vi.mocked(fs.unlink).mockReset().mockResolvedValue(undefined);
});

describe('#475 ranged table: every printed column is kept', () => {
  it('reads skill, magazine + ammo kind, hands, concealable and the alt-fire row', async () => {
    const md = table(RANGED_HEADER, [
      POCKET_PISTOL,
      ALT_ROW,
      '| Scatter Tube | Shoulder Arms | 4d4 | 3 (Slug) | 1 | 2 | NO | 400eb (Expensive) |',
      '| Reed Bow | Archery | 3d4 | N/A (Arrow) | 1 | 2 | NO | 90eb (Premium) |',
      '| Hand Cannon | Heavy Weapons | 5d4 | 2 | 1 | 2 | NO | 600eb (Expensive) |',
    ]);
    const w = (await run(md)).weapons as Array<Record<string, unknown>>;
    expect(w.map(r => r.name).sort()).toEqual(['Hand Cannon', 'Pocket Pistol', 'Reed Bow', 'Scatter Tube']);
    expect(w.some(r => String(r.name).toLowerCase().startsWith('alt'))).toBe(false);
    expect(byName(w, 'Pocket Pistol')).toMatchObject({
      type: 'ranged', skill: 'Handgun', damage: '3d4', rof: 2, magazine: 9, ammo_type: 'bullet', hands: 1,
      concealable: true, alt_fire: { autofire: 4, suppressive_fire: true }, cost: 70,
    });
    expect(byName(w, 'Scatter Tube')).toMatchObject({ skill: 'Shoulder Arms', magazine: 3, ammo_type: 'slug', hands: 2, concealable: false });
    const bow = byName(w, 'Reed Bow')!;
    expect(bow).toMatchObject({ skill: 'Archery', ammo_type: 'arrow' });
    expect(bow).not.toHaveProperty('magazine');
    const cannon = byName(w, 'Hand Cannon')!;
    expect(cannon).toMatchObject({ skill: 'Heavy Weapons', magazine: 2 });
    expect(cannon).not.toHaveProperty('ammo_type');
    expect(cannon).not.toHaveProperty('alt_fire');
  });

  it('the same alt-fire text merged by Pass 5 as a 9th cell gives the same alt_fire; a split rifle kind is still a rifle', async () => {
    const repeated = Array(8).fill('Alt. Fire Modes & Special Features: Autofi re (4) • Suppressive Fire')
      .map(c => `| ${c} `).join('') + '|';
    const md = table(RANGED_HEADER, [
      '| Pocket Carbine | Shoulder Arms | 4d4 | 12 (Pocket Rif l e) | 1 | 2 | NO | 200eb (Premium) |',
      repeated,
    ]);
    const row = byName((await run(md)).weapons, 'Pocket Carbine')!;
    expect(row).toMatchObject({ ammo_type: 'rifle', magazine: 12, alt_fire: { autofire: 4, suppressive_fire: true } });
  });

  it('a header with Single Shot Damage is not read as the magazine, hands or conceal column (C6)', async () => {
    const md = table('| Weapon Type | Single Shot Damage | ROF | Cost |', ['| Pocket Pistol | 3d4 | 2 | 70eb (Costly) |']);
    const row = (await run(md)).weapons[0];
    expect(row).toMatchObject({ name: 'Pocket Pistol', damage: '3d4', rof: 2 });
    for (const k of ['magazine', 'ammo_type', 'hands', 'concealable', 'skill', 'alt_fire']) expect(row).not.toHaveProperty(k);
  });
});

describe('#475 melee class rows', () => {
  it('a class row gets melee_class, and no hands or skill ("varies by type")', async () => {
    const md = table(MELEE_HEADER, [
      '| Heavy Melee Weapon | [EXAMPLE] pipe | Varies by type | 4d4 | 2 | NO | 90eb (Premium) |',
      '| Very Heavy Melee Weapon | [EXAMPLE] beam | Varies by type | 5d4 | 1 | NO | 120eb (Premium) |',
    ]);
    const w = (await run(md)).weapons as Array<Record<string, unknown>>;
    const heavy = byName(w, 'Heavy Melee Weapon')!;
    expect(heavy).toMatchObject({ type: 'melee', melee_class: 'heavy', damage: '4d4', rof: 2, concealable: false });
    expect(heavy).not.toHaveProperty('hands');
    expect(heavy).not.toHaveProperty('skill');
    expect(byName(w, 'Very Heavy Melee Weapon')).toMatchObject({ type: 'melee', melee_class: 'very_heavy' });
  });
});

describe('#475 ligature dedup', () => {
  it('a table "Pocket Rif l e" and an LLM "Pocket Rifle" are one row with the table stats', async () => {
    const md = table(RANGED_HEADER, ['| Pocket Rif l e | Shoulder Arms | 4d4 | 5 (Pocket Rif l e) | 1 | 2 | NO | 300eb (Expensive) |']);
    const written = await run(md, { weapons: [
      { name: 'Pocket Rifle', type: 'ranged', damage: '9d9', rof: 5, cost: 300, availability: 'expensive', description: 'LLM prose.' },
    ] });
    expect(written.weapons).toHaveLength(1);
    expect(written.weapons[0]).toMatchObject({
      name: 'Pocket Rifle', damage: '4d4', rof: 1, skill: 'Shoulder Arms', magazine: 5, ammo_type: 'rifle', description: 'LLM prose.',
    });
    expect(written.extraction_metadata.weapons.table_only_count).toBeUndefined();
  });
});

describe('#475 table authority (A1)', () => {
  const llm = (over: Record<string, unknown>) => ({
    name: 'Pocket Pistol', type: 'ranged', damage: '3d4', rof: 2, cost: 70, availability: 'costly', description: 'LLM prose.', ...over,
  });

  it('printed dice, skill and ROF win over the LLM; the LLM description is kept', async () => {
    const written = await run(table(RANGED_HEADER, [POCKET_PISTOL]), { weapons: [llm({ damage: '9d9', skill: 'Archery', rof: 5 })] });
    expect(written.weapons).toHaveLength(1);
    expect(written.weapons[0]).toMatchObject({ damage: '3d4', skill: 'Handgun', rof: 2, description: 'LLM prose.' });
  });

  it('a table damage cell "see text" keeps the LLM dice', async () => {
    const md = table(RANGED_HEADER, ['| Pocket Pistol | handgun | see text | 9 (Pocket Pistol) | 2 | 1 | YES | 70eb (Costly) |']);
    const written = await run(md, { weapons: [llm({ damage: '3d4' })] });
    expect(written.weapons[0]).toMatchObject({ damage: '3d4', skill: 'Handgun' });
  });

  it('a table row with no parsed skill and no class leaves the LLM type exotic', async () => {
    const md = table(SHORT_HEADER, ['| Pocket Pistol | 3d4 | 2 | 70eb (Costly) |']);
    const written = await run(md, { weapons: [llm({ type: 'exotic' })] });
    expect(written.weapons[0]).toMatchObject({ type: 'exotic', damage: '3d4' });
  });

  it('a table row with a skill makes the type ranged; one with a melee class makes it melee', async () => {
    const ranged = await run(table(RANGED_HEADER, [POCKET_PISTOL]), { weapons: [llm({ type: 'exotic' })] });
    expect(ranged.weapons[0]).toMatchObject({ type: 'ranged', skill: 'Handgun' });

    const md = table(MELEE_HEADER, ['| Heavy Melee Weapon | [EXAMPLE] pipe | Varies by type | 4d4 | 2 | NO | 90eb (Premium) |']);
    const melee = await run(md, { weapons: [llm({ name: 'Heavy Melee Weapon', type: 'exotic', damage: '4d4', cost: 90, availability: 'premium' })] });
    expect(melee.weapons[0]).toMatchObject({ type: 'melee', melee_class: 'heavy' });
  });
});

describe('#475 repeated rows (A7)', () => {
  it('a later copy carrying the alt-fire line fills the first copy; table_only_count is unchanged', async () => {
    const plain = await run([table(RANGED_HEADER, [POCKET_PISTOL]), table(RANGED_HEADER, [POCKET_PISTOL])].join('\n## Again\n'));
    const md = [table(RANGED_HEADER, [POCKET_PISTOL]), table(RANGED_HEADER, [POCKET_PISTOL, ALT_ROW])].join('\n## Again\n');
    const written = await run(md);
    expect(written.weapons).toHaveLength(1);
    expect(written.weapons[0]).toMatchObject({ name: 'Pocket Pistol', alt_fire: { autofire: 4, suppressive_fire: true } });
    expect(written.extraction_metadata.weapons.table_only_count).toBe(1);
    expect(written.extraction_metadata.weapons.table_only_count).toBe(plain.extraction_metadata.weapons.table_only_count);
  });
});

describe('#475 no default (AS11)', () => {
  it('a ROF cell "—" with no LLM twin is dropped and counted; (Plasma) and hands 3 leave their fields out', async () => {
    const md = table(RANGED_HEADER, [
      '| Pocket Pistol | Handgun | 3d4 | 9 (Pocket Pistol) | — | 1 | YES | 70eb (Costly) |',
      '| Glow Caster | Heavy Weapons | 4d4 | 4 (Plasma) | 1 | 3 | NO | 500eb (Expensive) |',
    ]);
    const written = await run(md);
    expect(written.weapons.map((r: { name: string }) => r.name)).toEqual(['Glow Caster']);
    expect(written.extraction_metadata.weapons.dropped_count).toBe(1);
    const caster = written.weapons[0];
    expect(caster).toMatchObject({ magazine: 4, rof: 1 });
    expect(caster).not.toHaveProperty('ammo_type');
    expect(caster).not.toHaveProperty('hands');
  });
});
