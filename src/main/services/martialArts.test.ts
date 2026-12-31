// #527: the Martial Arts Special Moves: reading them, the guard and the extraction. Every sentence and number here is invented.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'fs/promises';
import path from 'path';
import { CORE_SPECIAL_MOVE_COUNT, parseSpecialMoves } from './martialArts.js';
import { chunkHasEvidence } from './extractorRules.js';
import { GameDataExtractor, SPECIAL_MOVE_GUARD_ERROR, UPGRADE_VERSION } from './GameDataExtractor.js';
import { upgradeCategories } from '../utils/extractionUpgrade.js';
import { projectStatusMetadata } from '../utils/expansionMetadata.js';
import { getDataDir } from '../utils/dataDir.js';
import { CATALOG_VALIDATORS } from '../../shared/data/catalogGuards.js';
import { precedenceKey } from '../../shared/types/gamedata.js';
import { SYN_SPECIAL_MOVES } from '../../shared/data/__fixtures__/syntheticCatalog.js';

const CAT = 'special-moves';
const TAIL = '[EXAMPLE] beat a DV12. Their hat has all their worn armor ablated by an additional three points.';
const strike = (stat: string, plain: string, head: string) => `[EXAMPLE] Needs ${stat} or higher.\n\nWhoever is hit suffers the ${plain} Critical Injury.\n\nAt the head the target instead suffers the ${head} Critical Injury.`;
/** As the conversion leaves it: the end of one move stands before the first form, and the running title between two pages. */
const BOOK = `## Forms AnD Special moves

[EXAMPLE] Something about forms.

## Page 7

## FRIDAY NIGHT FIREFIGHT

${TAIL}

You may beat a DV9 to stand up.

## ▶ Aikido ◀

## ▶ Twist

[EXAMPLE] beat a DV31.

## ▶ Karate ◀

## ▶ ARmoR Breaking Combination

[EXAMPLE] Try it once to

## ▶ bone Breaking stRike

${strike('WILL 4', 'Bent Shin', 'Loud Ear')}

## ▶ Judo ◀

## ▶ CounteR thRow

[EXAMPLE] beat a DV11, and if you beat your DV they fly.

## ▶ GRAb esCAPe

[EXAMPLE] beat a DV13, and they suffer the Sore Arm Critical Injury.

7

## Page 8

## FRIDAY NIGHT FIREFIGHT

## ▶ Taekwondo ◀

## ▶ Pressure Point stRike

${strike('WILL 5', 'Stiff Back', 'Slow Mind')}

## ▶ FlyinG kiCk

[EXAMPLE] Needs MOVE 6 or higher, having moved at least 3m/yds. The target is up to 2m/yds away.

## ▶ Something Else

[EXAMPLE] MOVE 9 or higher.
`;
const byMove = (md: string) => Object.fromEntries(parseSpecialMoves(md).map((r) => [r.move, r]));

describe('parseSpecialMoves', () => {
  it('reads all six, also the one whose end stands somewhere else', () => {
    const rows = parseSpecialMoves(BOOK);
    expect(rows).toHaveLength(CORE_SPECIAL_MOVE_COUNT);
    expect(byMove(BOOK)).toMatchObject({
      armor_breaking: { form: 'Karate', dv: 12, ablate: 3 },
      bone_breaking: { form: 'Karate', requires: { stat: 'WILL', min: 4 }, injury: 'Bent Shin', head_injury: 'Loud Ear' },
      counter_throw: { form: 'Judo', dv: 11 }, grab_escape: { dv: 13, injury: 'Sore Arm' },
      pressure_point: { requires: { stat: 'WILL', min: 5 }, injury: 'Stiff Back', head_injury: 'Slow Mind' },
      flying_kick: { form: 'Taekwondo', requires: { stat: 'MOVE', min: 6 }, moved: 3, reach: 2 },
    });
    expect(rows.every((r) => CATALOG_VALIDATORS[CAT](r))).toBe(true);
    expect(new Set(rows.map((r) => precedenceKey(CAT, r))).size).toBe(rows.length);
  });

  it.each([
    ['armor_breaking', TAIL, `${TAIL}\n\n${TAIL.replace('DV12', 'DV14')}`], ['armor_breaking', 'three points', 'some points'], ['armor_breaking', 'Try it once to', 'beat a DV10'],
    ['bone_breaking', 'WILL 4', 'WILL'], ['bone_breaking', 'the Loud Ear Critical Injury', 'a headache'], ['counter_throw', 'beat a DV11', 'beat a DV11 or beat a DV12'],
    ['grab_escape', 'the Sore Arm Critical Injury', 'an injury'], ['pressure_point', 'WILL 5 or higher', 'WILL 5 or higher and MOVE 5 or higher'], ['flying_kick', 'at least 3m', 'far'],
    ['armor_breaking', 'Try it once to', 'Try it once to beat a DV10 or beat a DV11'], // it does not break off, so it takes no loose end
    ['counter_throw', '## ▶ Judo ◀', '## ▶ Sumo ◀'], ['flying_kick', '## ▶ Something Else', '## ▶ FlyinG kiCk'],
  ])('leaves %s out when its text is unclear, and only that', (move, from, to) => {
    const broken = BOOK.replace(from, to);
    expect(broken).not.toBe(BOOK);
    expect(byMove(broken)).not.toHaveProperty(move);
    expect(parseSpecialMoves(broken).length).toBeGreaterThanOrEqual(CORE_SPECIAL_MOVE_COUNT - 2);
  });

  it('finds nothing without its heading, and stays linear on long text', () => {
    expect(parseSpecialMoves(BOOK.replace('Forms AnD Special moves', 'Other things'))).toEqual([]);
    const start = Date.now();
    parseSpecialMoves(`${'## Forms and Special Moves\n'.repeat(3000)}${'# '.repeat(200_000)}\n${`${'beat a DV '.repeat(90)}\n`.repeat(5000)}`);
    expect(Date.now() - start).toBeLessThan(3000);
  });
});

describe('special-moves guard', () => {
  const [combo, bone] = SYN_SPECIAL_MOVES;
  it('takes the synthetic rows', () => { expect(SYN_SPECIAL_MOVES.every((r) => CATALOG_VALIDATORS[CAT](r))).toBe(true); });
  it.each([
    [{ ...combo, move: 'moonwalk' }], [{ ...combo, form: 'Judo' }], [{ ...combo, dv: 0 }], [{ ...combo, dv: 51 }], [{ ...combo, ablate: undefined }], [{ ...combo, injury: 'Extra' }],
    [{ ...bone, requires: { stat: 'LUCK', min: 3 } }], [{ ...bone, requires: { stat: 'WILL', min: 3, more: 1 } }], [{ ...bone, injury: '' }], [{ ...bone, injury: '__proto__' }], [{ ...bone, name: 'constructor' }],
  ])('refuses %j', (bad) => { expect(CATALOG_VALIDATORS[CAT](bad)).toBe(false); });
});

describe('special-moves extraction', () => {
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

  it('no LLM call; the Core without all six is suspicious with fixed public texts, another book is not', async () => {
    expect(chunkHasEvidence(CAT, '## Forms AnD Special moves')).toBe(true);
    expect(chunkHasEvidence(CAT, 'Forms and Special Moves')).toBe(false);
    const out = await extract('cyberpunk-red', BOOK);
    expect(out[CAT]).toHaveLength(CORE_SPECIAL_MOVE_COUNT);
    expect(out.extraction_metadata[CAT]).toMatchObject({ status: 'success', count: CORE_SPECIAL_MOVE_COUNT });
    const part = await extract('cyberpunk-red', BOOK.replace('MOVE 6', 'MOVE'));
    const shown = (projectStatusMetadata(part.extraction_metadata) as Record<string, any>)[CAT];
    expect(shown).toMatchObject({ status: 'suspicious', count: CORE_SPECIAL_MOVE_COUNT - 1 });
    expect([shown.suspicious_reason, shown.incomplete_reason]).toEqual([part.extraction_metadata[CAT].suspicious_reason, part.extraction_metadata[CAT].incomplete_reason]);
    expect((await extract('example-supplement', '# Empty')).extraction_metadata[CAT]).toMatchObject({ status: 'success', count: 0 });
    expect(complete).not.toHaveBeenCalled();
  });

  it('an admin row the guard refuses gets a fixed text', () => {
    const v = extractor();
    const row = SYN_SPECIAL_MOVES[0];
    expect(v.validateItem(CAT, row).valid).toBe(true);
    expect(v.validateItem(CAT, { ...row, form: 'Judo' }).errors).toEqual([SPECIAL_MOVE_GUARD_ERROR]);
  });

  it('UPGRADE_VERSION 21 re-extracts only this category, for a Core file without its entry', () => {
    expect(UPGRADE_VERSION).toBeGreaterThanOrEqual(21);
    const meta = { lifepath: {}, 'situational-modifiers': {}, 'role-templates': {}, 'net-architecture': {}, 'item-repair': {}, 'medical-services': {}, 'range-table': {}, economy: {}, hazards: {}, 'npc-stat-blocks': {}, encounters: {}, upgrade_version: 20 };
    expect(upgradeCategories({ extraction_metadata: meta }, 21, 'cyberpunk-red')).toEqual([CAT]);
    expect(upgradeCategories({ extraction_metadata: meta }, 21, 'example-supplement')).toEqual([]);
    expect(upgradeCategories({ extraction_metadata: { ...meta, [CAT]: {} } }, 21, 'cyberpunk-red')).toEqual([]);
  });
});
