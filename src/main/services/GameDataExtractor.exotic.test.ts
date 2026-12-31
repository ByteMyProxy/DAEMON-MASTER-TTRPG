// #475 Phase 3: LLM weapon facts are never stored, exotics take their counterpart's missing stats (Core PDF p.96,
// p.348), quality is read as printed, and the routed (gear -> weapons) path does the same. Every row and table here is
// invented ([EXAMPLE] caption). Same harness as GameDataExtractor.weaponTable.test.ts (fs/promises and the LLM mocked).
import { describe, it, expect, vi, beforeEach } from 'vitest';
import path from 'path';
import { GameDataExtractor, WEAPONS_GUARD_ERROR } from './GameDataExtractor.js';
import { MAX_METADATA_NAMES } from './extractorRules.js';
import { getDataDir } from '../utils/dataDir.js';
import { CATALOG_CATEGORIES, CORE_SLUG } from '../../shared/types/gamedata.js';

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
/** The staging file name is the source slug: a supplement, not Core. */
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

function catalogService(weapons: unknown[]) {
  const all = Object.fromEntries(CATALOG_CATEGORIES.map(c => [c, [] as unknown[]]));
  all.weapons = weapons;
  return { getAll: () => all };
}

async function run(markdown: string, rows: LlmRows = {}, weaponCatalog?: unknown[]) {
  vi.mocked(fs.readFile).mockResolvedValue(markdown);
  const gds = weaponCatalog ? catalogService(weaponCatalog) : undefined;
  await new GameDataExtractor(createMockDb() as any, createLlm(rows) as any, undefined, gds as any).extract(VALID_UUID, STAGING_PATH);
  const calls = vi.mocked(fs.writeFile).mock.calls;
  return JSON.parse(calls[calls.length - 1][1] as string) as Record<string, any>;
}

const byName = (rows: Array<Record<string, unknown>>, name: string) => rows.find(r => r.name === name);
const sep = (header: string) => '|' + header.split('|').slice(1, -1).map(() => '---').join('|') + '|';
const table = (header: string, rows: string[]) => ['', '[EXAMPLE] table', '', header, sep(header), ...rows, ''].join('\n');

const RANGED_HEADER =
  '| Weapon Type | Weapon Skill | Single Shot Damage | Standard Magazine | ROF | Hands Required | Can be Concealed? | Cost |';
/** Candidates: Pocket Pistol 3d4 Handgun rof 2 mag 9 bullet hands 1 (with alt fire), Heavy Pocket Pistol 4d4 Handgun
 *  rof 1, Scatter Tube 4d4 Shoulder Arms. */
const CANDIDATES_MD = table(RANGED_HEADER, [
  '| Pocket Pistol | Handgun | 3d4 | 9 (Pocket Pistol) | 2 | 1 | YES | 70eb (Costly) |',
  '| Alt. Fire Modes & Special Features: Autofire (3) |  |  |  |  |  |  |  |',
  '| Heavy Pocket Pistol | Handgun | 4d4 | 8 (Heavy Pocket Pistol) | 1 | 1 | YES | 100eb (Premium) |',
  '| Scatter Tube | Shoulder Arms | 4d4 | 3 (Slug) | 1 | 2 | NO | 400eb (Expensive) |',
]);

const exotic = (name: string, extra: Record<string, unknown> = {}) =>
  ({ name, type: 'exotic', cost: 500, availability: 'luxury', ...extra });

/** Every stored weapon row and the metadata: no `special`, no LLM hint key, anywhere. */
function expectNoHints(out: Record<string, any>) {
  for (const r of out.weapons as Array<Record<string, unknown>>) {
    expect(r.damage).not.toBe('special');
    expect(Object.hasOwn(r, 'counterpart_hint')).toBe(false);
    expect(Object.hasOwn(r, 'deals_no_damage')).toBe(false);
  }
}

beforeEach(() => {
  vi.mocked(fs.readFile).mockReset();
  vi.mocked(fs.writeFile).mockReset().mockResolvedValue(undefined);
  vi.mocked(fs.mkdir).mockReset().mockResolvedValue(undefined);
  vi.mocked(fs.rename).mockReset().mockResolvedValue(undefined);
  vi.mocked(fs.unlink).mockReset().mockResolvedValue(undefined);
});

describe('#475 exotic counterparts in the extractor', () => {
  it('an exotic naming an ordinary type gets its damage, skill and ROF; counterpart, average quality, derived_fields', async () => {
    const out = await run(CANDIDATES_MD, {
      weapons: [exotic('[EXAMPLE] Glow Repeater', { damage: 'special', description: 'Works like a heavy pocket pistol but glows.' })],
    });
    expect(byName(out.weapons, '[EXAMPLE] Glow Repeater')).toMatchObject({
      type: 'exotic', damage: '4d4', skill: 'Handgun', rof: 1, counterpart: 'Heavy Pocket Pistol', quality: 'average',
    });
    expect(out.extraction_metadata.weapons.derived_fields).toEqual(expect.arrayContaining(['counterpart', 'quality']));
    expectNoHints(out);
  });

  it('leftmost-longest (A6): "pocket pistol" before "scatter tube" wins', async () => {
    const out = await run(CANDIDATES_MD, {
      weapons: [exotic('[EXAMPLE] Odd Gun', { description: 'Built like a pocket pistol, stocked like a scatter tube.' })],
    });
    expect(byName(out.weapons, '[EXAMPLE] Odd Gun')).toMatchObject({ counterpart: 'Pocket Pistol', damage: '3d4' });
  });

  it('own dice damage is kept and the rest inherited; "2d6+2" is kept, inherits no damage and is listed (A5)', async () => {
    const out = await run(CANDIDATES_MD, {
      weapons: [
        exotic('[EXAMPLE] Big Glow', { damage: '5d4', description: 'A heavy pocket pistol.' }),
        exotic('[EXAMPLE] Plus Glow', { damage: '2d6+2', description: 'A heavy pocket pistol.' }),
      ],
    });
    expect(byName(out.weapons, '[EXAMPLE] Big Glow')).toMatchObject({ damage: '5d4', skill: 'Handgun', rof: 1 });
    expect(byName(out.weapons, '[EXAMPLE] Plus Glow')).toMatchObject({ damage: '2d6+2', skill: 'Handgun' });
    expect(out.extraction_metadata.weapons.unresolved_counterpart_names).toEqual(['[EXAMPLE] Plus Glow']);
  });

  it('a resolving counterpart_hint wins; the hint keys are absent from the stored row', async () => {
    const out = await run(CANDIDATES_MD, {
      weapons: [exotic('[EXAMPLE] Hinted', { counterpart_hint: 'pocket pistol', description: 'Nothing like a scatter tube.' })],
    });
    const row = byName(out.weapons, '[EXAMPLE] Hinted')!;
    expect(row).toMatchObject({ counterpart: 'Pocket Pistol', damage: '3d4' });
    expectNoHints(out);
  });

  it('no counterpart: no damage or skill is invented and the row is listed; deals_no_damage keeps no damage', async () => {
    const out = await run(CANDIDATES_MD, {
      weapons: [
        exotic('[EXAMPLE] Spark Glove', { damage: 'special', description: 'Holds tools.' }),
        exotic('[EXAMPLE] Stun Pocket', { deals_no_damage: true, description: 'Shaped like a pocket pistol.' }),
      ],
    });
    const glove = byName(out.weapons, '[EXAMPLE] Spark Glove')!;
    expect(glove).toBeDefined();
    expect(glove).not.toHaveProperty('damage');
    expect(glove).not.toHaveProperty('skill');
    const stun = byName(out.weapons, '[EXAMPLE] Stun Pocket')!;
    expect(stun).not.toHaveProperty('damage');
    expect(stun).toMatchObject({ skill: 'Handgun', counterpart: 'Pocket Pistol' });
    expect(out.extraction_metadata.weapons.unresolved_counterpart_names)
      .toEqual(['[EXAMPLE] Spark Glove', '[EXAMPLE] Stun Pocket']);
    expectNoHints(out);
  });

  // The phrase past character 4000 is covered in extractorRules.test.ts: a schema-valid description + notes is at
  // most 3000 characters, so only the pure function can see a longer text.
  it('quality as printed wins over the LLM; an invalid LLM value is average; ordinary rows get none', async () => {
    const out = await run(CANDIDATES_MD, {
      weapons: [
        exotic('[EXAMPLE] Fine Glow', { quality: 'average', description: 'Works as an Excellent Quality pocket pistol.' }),
        exotic('[EXAMPLE] Odd Glow', { quality: 'standard', description: 'A pocket pistol.' }),
      ],
    });
    expect(byName(out.weapons, '[EXAMPLE] Fine Glow')).toMatchObject({ quality: 'excellent' });
    expect(byName(out.weapons, '[EXAMPLE] Odd Glow')).toMatchObject({ quality: 'average', counterpart: 'Pocket Pistol' });
    const plain = await run(CANDIDATES_MD, {
      weapons: [{ name: 'Scatter Tube', type: 'ranged', damage: '4d4', rof: 1, cost: 400, availability: 'expensive', quality: 'excellent' },
        { name: '[EXAMPLE] Lone Rifle', type: 'ranged', damage: '3d6', rof: 1, cost: 300, availability: 'premium', quality: 'excellent' }],
    });
    expect(byName(plain.weapons, 'Scatter Tube')).not.toHaveProperty('quality');
    expect(byName(plain.weapons, '[EXAMPLE] Lone Rifle')).not.toHaveProperty('quality');
    for (const name of ['Pocket Pistol', 'Heavy Pocket Pistol', 'Scatter Tube']) {
      expect(byName(out.weapons, name)).not.toHaveProperty('quality');
    }
  });

  it('LLM alt_fire/ammo_type/melee_class/counterpart are never stored (A8/S1); an exotic inherits no alt_fire', async () => {
    const out = await run(CANDIDATES_MD, {
      weapons: [
        { name: '[EXAMPLE] Lone Carbine', type: 'ranged', damage: '3d4', rof: 1, cost: 300, availability: 'premium',
          alt_fire: { autofire: 3 }, ammo_type: 'rocket', melee_class: 'light', counterpart: 'X' },
        exotic('[EXAMPLE] Glow Copy', { description: 'A pocket pistol that glows.' }),
      ],
    });
    const lone = byName(out.weapons, '[EXAMPLE] Lone Carbine')!;
    expect(lone).toBeDefined();
    for (const k of ['alt_fire', 'ammo_type', 'melee_class', 'counterpart']) expect(lone).not.toHaveProperty(k);
    expect(byName(out.weapons, 'Pocket Pistol')).toMatchObject({ alt_fire: { autofire: 3 } });
    const copy = byName(out.weapons, '[EXAMPLE] Glow Copy')!;
    expect(copy).toMatchObject({ ammo_type: 'bullet', hands: 1, counterpart: 'Pocket Pistol' });
    expect(copy).not.toHaveProperty('alt_fire');
  });

  it('no exotic ROF default (C1): the rules give rof 1 only to non-exotic improvised weapons; an exotic inherits rof 2', async () => {
    const extractor = new GameDataExtractor(createMockDb() as any, createLlm({}) as any);
    const prompt = (extractor as any).buildSystemPrompt('weapons') as string;
    expect(prompt).not.toContain('"special"');
    expect(prompt).not.toMatch(/use "special"/i);
    expect(prompt).not.toMatch(/For improvised weapons with no listed ROF, use rof: 1/);
    expect(prompt).toContain('An exotic with no stated ROF omits rof');
    expect(prompt).toContain('rof: 1 is only for a non-exotic improvised weapon');
    expect(prompt).toContain('counterpart_hint');
    const out = await run(CANDIDATES_MD, { weapons: [exotic('[EXAMPLE] Slow Glow', { description: 'A pocket pistol.' })] });
    expect(byName(out.weapons, '[EXAMPLE] Slow Glow')).toMatchObject({ rof: 2 });
  });

  it('a this-run candidate failing the weapons guard lends nothing: the exotic is listed unresolved, not dropped', async () => {
    const out = await run('[EXAMPLE] text only\n', {
      weapons: [
        { name: 'Bent Pistol', type: 'ranged', damage: '3d4', skill: 'Handgun', rof: 1, hands: 3, cost: 10, availability: 'cheap' },
        exotic('[EXAMPLE] Glow Bent', { description: 'Works like a bent pistol.' }),
      ],
    });
    expect(byName(out.weapons, 'Bent Pistol')).toBeUndefined();
    const glow = byName(out.weapons, '[EXAMPLE] Glow Bent')!;
    expect(glow).toBeDefined();
    for (const k of ['counterpart', 'damage', 'skill', 'hands']) expect(glow).not.toHaveProperty(k);
    expect(out.extraction_metadata.weapons.unresolved_counterpart_names).toEqual(['[EXAMPLE] Glow Bent']);
  });

  it('cross-book: Core catalog rows resolve a supplement exotic; a third source is ignored', async () => {
    const core = { name: 'Core Blaster', type: 'ranged', damage: '3d6', skill: 'Handgun', rof: 1, cost: 100, availability: 'premium', source: CORE_SLUG };
    const third = { name: 'Other Cannon', type: 'ranged', damage: '5d6', skill: 'Heavy Weapons', rof: 1, cost: 900, availability: 'luxury', source: 'third-book' };
    const out = await run('[EXAMPLE] text only\n', {
      weapons: [
        exotic('[EXAMPLE] Glow Blaster', { description: 'Works like a core blaster.' }),
        exotic('[EXAMPLE] Glow Cannon', { description: 'Works like an other cannon.' }),
      ],
    }, [third, core]);
    expect(byName(out.weapons, '[EXAMPLE] Glow Blaster')).toMatchObject({ damage: '3d6', skill: 'Handgun', counterpart: 'Core Blaster' });
    const cannon = byName(out.weapons, '[EXAMPLE] Glow Cannon')!;
    expect(cannon).not.toHaveProperty('damage');
    expect(cannon).not.toHaveProperty('counterpart');
  });

  it('routed (A3): a gear "Weapon" exotic resolves against this run\'s weapons; a guard-only failure is listed with WEAPONS_GUARD_ERROR', async () => {
    const out = await run(CANDIDATES_MD, {
      gear: [
        { name: '[EXAMPLE] Glow Sling', category: 'Weapon', type: 'exotic', description: 'Fires like a pocket pistol.', cost: 50, availability: 'premium' },
        // Ajv counts maxLength in code points, the guard in UTF-16 units: this name passes Ajv, fails only the guard.
        { name: '\u{1F600}'.repeat(150), category: 'Weapon', type: 'exotic', description: 'Holds tools.', cost: 5, availability: 'cheap' },
      ],
    });
    expect(byName(out.weapons, '[EXAMPLE] Glow Sling')).toMatchObject({
      type: 'exotic', damage: '3d4', skill: 'Handgun', counterpart: 'Pocket Pistol', quality: 'average',
    });
    expect(out.extraction_metadata.weapons.derived_fields).toEqual(expect.arrayContaining(['counterpart', 'quality']));
    const drops = out.extraction_metadata.gear.dropped_routing_items as Array<Record<string, unknown>>;
    expect(drops.find(d => d.target === 'weapons')).toMatchObject({ ajv_errors: WEAPONS_GUARD_ERROR });
    expectNoHints(out);
  });

  it('the own text of an exotic goes before what it takes from its counterpart, extracted or routed (#598)', async () => {
    const text = '\n## [EXAMPLE] Glow Sling\n\nA Two-Handed Exotic Example. Its drum holds 5 shots.\n\n## [EXAMPLE] Glow Bow\n\nAn Exotic Example. It cannot make Aimed Shots.\n';
    const out = await run(CANDIDATES_MD + text, {
      weapons: [exotic('[EXAMPLE] Glow Bow', { description: 'Fires like a pocket pistol.', exotic_rules: { magazine: 99 } })],
      gear: [{ name: '[EXAMPLE] Glow Sling', category: 'Weapon', type: 'exotic', description: 'Fires like a pocket pistol.', cost: 50, availability: 'premium' }],
    });
    expect(byName(out.weapons, '[EXAMPLE] Glow Bow')).toMatchObject({ exotic_rules: { no_aimed: true }, damage: '3d4' });
    expect(byName(out.weapons, '[EXAMPLE] Glow Sling')).toMatchObject({ exotic_rules: { magazine: 5 }, magazine: 5, hands: 2, damage: '3d4' });
  });

  it('bounds (S4): 60 unresolved names across extracted and routed rows are capped at 50', async () => {
    const out = await run(CANDIDATES_MD, {
      weapons: Array.from({ length: 40 }, (_, i) => exotic(`[EXAMPLE] Extracted Oddity ${i}`, { description: 'Holds tools.' })),
      gear: Array.from({ length: 20 }, (_, i) => ({
        name: `[EXAMPLE] Routed Oddity ${i}`, category: 'Weapon', type: 'exotic', description: 'Holds tools.', cost: 5, availability: 'cheap',
      })),
    });
    const names = out.extraction_metadata.weapons.unresolved_counterpart_names as string[];
    expect(out.weapons.filter((r: Record<string, unknown>) => String(r.name).includes('Oddity'))).toHaveLength(60);
    expect(names).toHaveLength(MAX_METADATA_NAMES);
    expect(names.slice(0, 40).every(n => n.startsWith('[EXAMPLE] Extracted'))).toBe(true);
    expect(names.slice(40).every(n => n.startsWith('[EXAMPLE] Routed'))).toBe(true);
    expect(names.every(n => typeof n === 'string' && n.length <= 200)).toBe(true);
  });
});
