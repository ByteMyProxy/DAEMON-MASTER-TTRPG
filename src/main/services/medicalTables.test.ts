// #556: the medical tables (Core PDF p.227-232). Invented numbers and texts only, in the shapes Docling prints.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import fs from 'fs/promises';
import path from 'path';
import { GameDataExtractor, MEDICAL_GUARD_ERROR, UPGRADE_VERSION } from './GameDataExtractor.js';
import { CORE_MEDICAL_ROW_COUNT, parseMedicalTables } from './medicalTables.js';
import { chunkHasEvidence } from './extractorRules.js';
import { getDataDir } from '../utils/dataDir.js';
import { upgradeCategories } from '../utils/extractionUpgrade.js';
import { projectStatusMetadata } from '../utils/expansionMetadata.js';
import { CATALOG_VALIDATORS } from '../../shared/data/catalogGuards.js';
import { SYN_MEDICAL } from '../../shared/data/__fixtures__/syntheticCatalog.js';
import { precedenceKey } from '../../shared/types/gamedata.js';

const CAT = 'medical-services';
const sep = (n: number) => `|${'---|'.repeat(n)}`;
const THERAPY = [
  '| Therapy   | Description | Cost | Effect | Medical Tech DV |', sep(5),
  '| Addiction | [EXAMPLE] A rest home. (V. | 910eb Costly) | [EXAMPLE] No more cravings for 1 year. | DV11 Materials are 410eb (Costly) |',
  '| Standard Humanity Loss | [EXAMPLE] Talks. | 420eb (Costly) | [EXAMPLE] Gives back 3d6. Lowers by 2 and 4. | DV12 Materials are 90eb (Cheap) |',
  '| Extreme Humanity Loss | [EXAMPLE] More talks. | 1,930eb (V. Costly) | [EXAMPLE] Gives back 5d6. | DV14: Materials are 1,430eb (Costly) |',
];
const INSTALL = [
  '| Typical Installation | Surgery DV (Medtech only) | Cost to Install at a Hospital |', sep(3),
  '| DV9 |  | Mall 70eb (Cheap) |', '| DV12 |  | Clinic 370eb (Costly) |', '| Hospital | DV15 | 1,670eb (V. Costly) |',
];
const SCULPT = [
  '| Bodysculpting | Installation | Cost | Humanity Loss | Surgery DV (Medtech only) |', sep(5),
  '| Standard | Clinic | 440eb (Costly) | N/A | DV12: Materials are 80eb (Cheap) |',
  '| Exotic | Hospital | 940eb (V. Costly) | 3d6 | DV14: Materials are 440eb (Costly) |',
];
const TRAUMA = [
  '| Type of Trauma | Example of Trauma | Humanity Loss |', sep(3),
  ...[1, 2, 3, 4].map((n) => `| [EXAMPLE] trauma ${n} | [EXAMPLE] a bad day | ${n}d6 |`),
];
const row5 = (about: string, cn = 9, sp = 6, hp = 17, move = 3) => `| ${about} | ${cn} | ${sp} | ${hp} | ${move} |`;
const TEAM = [ // #542; the last Skills are cut off in the book's conversion
  '| Trauma Team Member | Combat Number | SP | HP | MOVE & BODY |', sep(5),
  row5('Trauma Team Doctor A Medtech in [EXAMPLE] clothes, wielding a Cryopump and a Heavy Handgun. Uses their Combat Number for these Skills: First Aid, Paramedic, Surgery, and'),
  row5('Trauma Team Medical Assistant A Medtech in [EXAMPLE] clothes, wielding a Cryopump and an [EXAMPLE] Board. Uses their Combat Number for these Skills: First Aid and Medical Tech.'),
  row5('Trauma Team Pilot An [EXAMPLE] flier, wielding a Handgun. Uses their Combat Number for these Skills: Pilot Air Vehicle.'),
  row5('Trauma Team Security Officer (x3) They are [EXAMPLE], wielding [EXAMPLE] Rifles.', 12, 9, 27, 5),
];
const CALL = 'After [EXAMPLE] calling the Trauma Team, you roll a d6. The result is how many Rounds it takes.';
const md = (...tables: string[][]) => tables.map((t) => `## [EXAMPLE] heading\n\n${t.join('\n')}`).join('\n\n');
const swap = (t: string[], i: number, line: string) => t.map((l, k) => (k === i ? line : l));

describe('parseMedicalTables', () => {
  it('reads the four tables, wherever Docling put a cell', () => {
    const rows = parseMedicalTables(md(TRAUMA, SCULPT, INSTALL, THERAPY, TEAM, [CALL]));
    expect(rows).toHaveLength(CORE_MEDICAL_ROW_COUNT);
    expect(rows.every(CATALOG_VALIDATORS[CAT])).toBe(true);
    expect(rows.slice(0, 3)).toEqual([
      { name: 'Therapy (Addiction)', kind: 'therapy', therapy: 'addiction', cost: 910, dv: 11, materials: 410 },
      { name: 'Therapy (Standard Humanity Loss)', kind: 'therapy', therapy: 'standard', cost: 420, dv: 12, materials: 90, dice: '3d6' },
      { name: 'Therapy (Extreme Humanity Loss)', kind: 'therapy', therapy: 'extreme', cost: 1930, dv: 14, materials: 1430, dice: '5d6' },
    ]);
    expect(rows.slice(3, 6).map((r) => r.kind === 'install' && [r.venue, r.dv, r.cost])).toEqual([['mall', 9, 70], ['clinic', 12, 370], ['hospital', 15, 1670]]);
    expect(rows.slice(6, 8)).toEqual([
      { name: 'Bodysculpting (Standard)', kind: 'bodysculpt', sculpt: 'standard', venue: 'clinic', cost: 440, dv: 12, materials: 80 },
      { name: 'Bodysculpting (Exotic)', kind: 'bodysculpt', sculpt: 'exotic', venue: 'hospital', cost: 940, dv: 14, materials: 440, humanity_loss: '3d6' },
    ]);
    expect(rows[11]).toEqual({ name: '[EXAMPLE] trauma 4', kind: 'trauma', description: '[EXAMPLE] a bad day', humanity_loss: '4d6' });
  });

  it('Trauma Team: who comes, what they carry and are good at, and the die (#542)', () => {
    const rows = parseMedicalTables(md(TEAM, [CALL]));
    expect(rows).toEqual([
      { name: 'Trauma Team Doctor', kind: 'team', count: 1, combat_number: 9, sp: 6, hp: 17, move: 3, body: 3, medtech: true, carries: ['Cryopump', 'Heavy Pistol'], skills: ['First Aid', 'Paramedic', 'Surgery'] },
      { name: 'Trauma Team Medical Assistant', kind: 'team', count: 1, combat_number: 9, sp: 6, hp: 17, move: 3, body: 3, medtech: true, carries: ['Cryopump', '[EXAMPLE] Board'], skills: ['First Aid', 'Medical Tech'] },
      { name: 'Trauma Team Pilot', kind: 'team', count: 1, combat_number: 9, sp: 6, hp: 17, move: 3, body: 3, carries: ['Pistol'], skills: ['Pilot Air Vehicle'] },
      { name: 'Trauma Team Security Officer', kind: 'team', count: 3, combat_number: 12, sp: 9, hp: 27, move: 5, body: 5, carries: ['[EXAMPLE] Rifle'], skills: [] },
      { name: 'Trauma Team Arrival', kind: 'team-call', sides: 6 },
    ]);
    // One unclear row, and nobody is known; two different dice, and none is
    expect(parseMedicalTables(md(swap(TEAM, 4, row5('Trauma Team Pilot An [EXAMPLE] flier.'))))).toEqual([]);
    expect(parseMedicalTables(md([CALL], [CALL.replace('d6', 'd10')]))).toEqual([]);
  });

  it('a second copy is used when the first cannot be read; the other kinds are not touched', () => {
    const rows = parseMedicalTables(md(swap(THERAPY, 3, '| Standard Humanity Loss | x | 420eb | 3d6 | DV12 |'), TRAUMA, THERAPY));
    expect(rows.map((r) => r.kind)).toEqual(['therapy', 'therapy', 'therapy', 'trauma', 'trauma', 'trauma', 'trauma']);
  });

  it.each([
    ['a missing row', THERAPY.slice(0, 4)],
    ['two prices left', swap(THERAPY, 3, '| Standard Humanity Loss | x 5eb | 420eb | 3d6 | DV12 Materials are 90eb |')],
    ['no dice', swap(THERAPY, 3, '| Standard Humanity Loss | x | 420eb | some | DV12 Materials are 90eb |')],
    ['a kind twice', swap(THERAPY, 3, THERAPY[4])],
    ['a venue twice', swap(INSTALL, 2, INSTALL[3])],
    ['no venue', swap(INSTALL, 2, '| DV9 |  | 70eb |')],
    ['neither dice nor N/A', swap(SCULPT, 3, '| Exotic | Hospital | 940eb | some | DV14: Materials are 440eb |')],
    ['a trauma without dice', swap(TRAUMA, 2, '| [EXAMPLE] trauma | x | a lot |')],
    ['another header', swap(TRAUMA, 0, '| Type of Trauma | Example | Humanity Loss |')],
    ['a cell too many', swap(TRAUMA, 2, '| a | b | 1d6 | c |')],
  ])('%s: the table gives nothing', (_what, table) => { expect(parseMedicalTables(md(table))).toEqual([]); });

  it('hostile text stays fast', () => {
    const start = Date.now();
    parseMedicalTables(`${THERAPY[0]}\n${sep(5)}\n${`| Addiction | ${'materials are 1,000'.repeat(90)} | ${'1,'.repeat(90)} | a | b |\n`.repeat(3)}\n`.repeat(400));
    expect(Date.now() - start).toBeLessThan(3000);
  });
});

describe('medical-services guard', () => {
  it('takes one kind\'s fields only, within bounds', () => {
    const ok = CATALOG_VALIDATORS[CAT];
    expect(SYN_MEDICAL.every(ok)).toBe(true);
    const [addiction, standard] = SYN_MEDICAL;
    for (const bad of [
      { ...addiction, dice: '2d6' }, { ...standard, dice: undefined }, { ...standard, dice: '0d6' }, { ...standard, dice: '99d6' }, { ...standard, venue: 'mall' },
      { ...standard, cost: 0 }, { ...standard, dv: 41 }, { ...standard, materials: 1.5 }, { ...standard, kind: 'constructor' }, { ...standard, therapy: 'constructor' }, null, [],
    ]) expect(ok(bad)).toBe(false);
  });

  it('the first source of a row wins', () => {
    expect(precedenceKey(CAT, SYN_MEDICAL[0])).toBe(precedenceKey(CAT, { ...SYN_MEDICAL[0], cost: 1 }));
    expect(new Set(SYN_MEDICAL.map((r) => precedenceKey(CAT, r))).size).toBe(SYN_MEDICAL.length);
  });
});

describe('medical-services extraction', () => {
  const EXPANSIONS = path.resolve(getDataDir(), 'expansions');
  const complete = vi.fn(async () => ({ text: '[]', provider: 'cli' }));
  const extractor = () => {
    const stmt = { run: vi.fn(() => ({ changes: 1 })), get: vi.fn(() => undefined), all: vi.fn(() => []) };
    return new GameDataExtractor({ getDatabase: () => ({ prepare: () => stmt }) } as never, { complete, parseJSON: (t: string) => JSON.parse(t) } as never);
  };
  async function extract(slug: string, text: string): Promise<Record<string, any>> {
    const staging = path.join(EXPANSIONS, 'staging', `${slug}.md`);
    const output = path.join(EXPANSIONS, `${slug}.json`);
    await fs.mkdir(path.dirname(staging), { recursive: true });
    await fs.writeFile(staging, text, 'utf-8');
    await extractor().extract('12345678-1234-4234-8234-123456789012', staging, [CAT]);
    const out = JSON.parse(await fs.readFile(output, 'utf-8'));
    await fs.rm(staging, { force: true });
    await fs.rm(output, { force: true });
    return out;
  }
  beforeEach(() => {
    complete.mockClear();
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});
  });
  afterEach(() => { vi.restoreAllMocks(); });

  it('no LLM call; the Core without all four tables is suspicious with fixed public texts, another book is not', async () => {
    const all = md(THERAPY, INSTALL, SCULPT, TRAUMA, TEAM, [CALL]);
    for (const table of [THERAPY, INSTALL, SCULPT, TRAUMA, TEAM]) expect(chunkHasEvidence(CAT, table[0])).toBe(true);
    expect(chunkHasEvidence(CAT, '| Therapy (Addiction) | 910eb |')).toBe(false);
    const out = await extract('cyberpunk-red', all);
    expect(out[CAT]).toHaveLength(CORE_MEDICAL_ROW_COUNT);
    expect(out.extraction_metadata[CAT]).toMatchObject({ status: 'success', count: CORE_MEDICAL_ROW_COUNT });
    const part = await extract('cyberpunk-red', md(THERAPY, TRAUMA));
    const shown = (projectStatusMetadata(part.extraction_metadata) as Record<string, any>)[CAT];
    expect(shown).toMatchObject({ status: 'suspicious', count: 7 });
    expect([shown.suspicious_reason, shown.incomplete_reason]).toEqual([part.extraction_metadata[CAT].suspicious_reason, part.extraction_metadata[CAT].incomplete_reason]);
    expect((await extract('example-supplement', '# Empty')).extraction_metadata[CAT]).toMatchObject({ status: 'success', count: 0 });
    expect(complete).not.toHaveBeenCalled();
  });

  it('an admin row the guard refuses gets a fixed text', () => {
    const v = extractor();
    expect(SYN_MEDICAL.every((r) => v.validateItem(CAT, r).valid)).toBe(true);
    expect(v.validateItem(CAT, { ...SYN_MEDICAL[0], dice: '2d6' }).errors).toEqual([MEDICAL_GUARD_ERROR]);
  });

  it('UPGRADE_VERSION 30 re-extracts it for a Core file from before the Trauma Team rows (#542)', () => {
    const file = (rows: unknown[]) => ({ [CAT]: rows, extraction_metadata: { lifepath: {}, 'situational-modifiers': {}, 'role-templates': {}, 'net-architecture': {}, 'item-repair': {}, 'range-table': {}, 'special-moves': {}, economy: {}, hazards: {}, 'npc-stat-blocks': {}, encounters: {}, [CAT]: {}, upgrade_version: 29 } });
    expect(upgradeCategories(file([SYN_MEDICAL[0]]), 30, 'cyberpunk-red')).toEqual([CAT]);
    expect(upgradeCategories(file([...SYN_MEDICAL]), 30, 'cyberpunk-red')).toEqual([]);
    expect(upgradeCategories(file([SYN_MEDICAL[0]]), 30, 'example-supplement')).toEqual([]);
  });

  it('UPGRADE_VERSION 19 re-extracts only this category, for a Core file without its entry', () => {
    expect(UPGRADE_VERSION).toBeGreaterThanOrEqual(19);
    const meta = { lifepath: {}, 'situational-modifiers': {}, 'role-templates': {}, 'net-architecture': {}, 'item-repair': {}, 'range-table': {}, 'special-moves': {}, economy: {}, hazards: {}, 'npc-stat-blocks': {}, encounters: {}, upgrade_version: 18 };
    expect(upgradeCategories({ extraction_metadata: meta }, 19, 'cyberpunk-red')).toEqual([CAT]);
    expect(upgradeCategories({ extraction_metadata: meta }, 19, 'example-supplement')).toEqual([]);
    expect(upgradeCategories({ extraction_metadata: { ...meta, [CAT]: {} } }, 19, 'cyberpunk-red')).toEqual([]);
  });
});
