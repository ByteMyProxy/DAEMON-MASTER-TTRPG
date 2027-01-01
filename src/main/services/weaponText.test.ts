// #773: what an exotic weapon's own text says of its damage, and the extractor that keeps it. Invented [EXAMPLE] data only.
import { afterEach, describe, it, expect, vi } from 'vitest';
import Database from 'better-sqlite3';
import fs from 'fs/promises';
import path from 'path';
import { parseWeaponFacts, withWeaponFacts } from './weaponText.js';
import { GameDataExtractor } from './GameDataExtractor.js';
import { getDataDir } from '../utils/dataDir.js';

const BURNS = 'Invented: until an Action helps, they take 5 damage to their HP at the end of their turns.';
const SPARES = 'Damage dealt by this weapon cannot cause a Critical Injury.';
const parsed = (...lines: string[]) => Object.fromEntries(parseWeaponFacts(lines.join('\n')));

describe('parseWeaponFacts', () => {
  it('reads the text under the heading of a name, up to the next heading, however it is broken into lines', () => {
    expect(parsed('## ▶ Glow TORch', '', 'Cost', ': 10eb', '', BURNS, '', SPARES, '## Other', 'It is a stick.')).toEqual({ 'glow torch': { burns: 5, no_critical_injury: true } });
    expect(parsed(BURNS, '## Stick', 'It is a stick.', '## Page 3', SPARES)).toEqual({ stick: { no_critical_injury: true } });
  });
  it('the first text that says something counts, and tables and comments say nothing', () => {
    expect(parsed('## Torch', 'It glows.', '## Torch', BURNS, '## Torch', SPARES)).toEqual({ torch: { burns: 5 } });
    expect(parsed('## Torch', `| x | ${BURNS} |`, `<!-- ${SPARES} -->`)).toEqual({});
  });
  it('goes on over one page break and the running header behind it, never over two or another heading (#598)', () => {
    const pages = [1, 2, 3].flatMap((n) => [`## Page ${n}`, '', '## STREET NEWS', 'Text.']);
    expect(parsed(...pages, '## Torch', 'It glows.', '## Page 4', '', '## STREET NEWS', BURNS)).toEqual({ torch: { burns: 5 } });
    expect(parsed(...pages, '## Torch', 'It glows.', '## Page 4', '## Page 5', BURNS)).toEqual({});
    expect(parsed('## Torch', 'It glows.', '## Page 4', '## STREET NEWS', BURNS)).toEqual({ 'new street': { burns: 5 } }); // once is a heading
    expect(parsed(...pages, '## Torch', 'It glows.', '## STREET NEWS', BURNS)).toEqual({ 'new street': { burns: 5 } }); // not at the top of a page
  });
  it('the rules of an exotic, also of one that never says so (#598)', () => {
    expect(parsed('## Torch', 'An Exotic Example. It cannot make Aimed Shots.')).toEqual({ torch: { exotic: { rules: { no_aimed: true }, quality: 'average' } } });
    expect(parsed('## Glove', 'Contains four option slots for Cyberarm options.')).toEqual({ glove: { exotic: { rules: { option_slots: 4 }, quality: 'average' } } });
    expect(parsed('## Stick', 'It cannot make Aimed Shots.')).toEqual({});
  });
  it('is bounded', () => {
    expect(parsed(`## ${'x'.repeat(300)}`, BURNS, '## Torch', 'y'.repeat(7000) + BURNS)).toEqual({});
    const start = Date.now();
    parseWeaponFacts(`## Torch\n${'they take 1 damage '.repeat(300_000)}\n${'# a\n'.repeat(200_000)}`);
    parseWeaponFacts('## Example\nAn Exotic thing that holds 3 BODY 9 \n## Page 1\n'.repeat(100_000));
    expect(Date.now() - start).toBeLessThan(3000);
  });
});

it('only exotics get it', () => {
  const facts = parseWeaponFacts(`## Torch\n${BURNS}`);
  const rows = [{ name: 'Torch', type: 'exotic' }, { name: 'torch', type: 'ranged' }, { name: 'Stick', type: 'exotic' }, null, 7];
  expect(withWeaponFacts(rows, facts)).toEqual([{ name: 'Torch', type: 'exotic', burns: 5 }, ...rows.slice(1)]);
});

describe('withWeaponFacts (#598)', () => {
  const row = { name: 'Torch', type: 'exotic', damage: '2d6', skill: 'Handgun', rof: 1, magazine: 12, ammo_type: 'slug', quality: 'average', counterpart: 'Boomer' };
  const boomer = { name: 'Boomer', type: 'ranged', alt_fire: { shotgun_shell: true, autofire: 3 } };
  const read = (text: string, others: unknown[] = [boomer]) => withWeaponFacts([row], parseWeaponFacts(`## Torch\nAn Exotic Example. ${text}`), others)[0] as Record<string, unknown>;
  it('what the text says goes before what the weapon it is like has', () => {
    expect(read('')).toEqual({ ...row, exotic_rules: {}, alt_fire: { shotgun_shell: true } });
    expect(read('', [])).toEqual({ ...row, exotic_rules: {} });
    expect(read('Its drum holds 5 shots. It can only load Non-Basic Arrow Ammunition.')).toEqual({ ...row, magazine: 5, ammo_type: 'arrow', exotic_rules: { magazine: 5, loads: { type: 'arrow', only: 'non_basic' } } });
    expect(read('A Poor Quality Two-Handed Exotic 2 ROF Example, fired with the Heavy Weapons Skill instead of the Handgun Skill, deals 4d6 damage with a single shot.'))
      .toMatchObject({ quality: 'poor', hands: 2, rof: 2, skill: 'Heavy Weapons', damage: '4d6' });
    expect(read('It is fired with the Cooking Skill instead of the Handgun Skill.').skill).toBe('Handgun');
  });
  it('#614: dice no weapon rolls do not take the place of good ones', () => {
    for (const dice of ['0d6', '21d6', '4d1', '4d99']) expect(read(`It deals ${dice} damage with a single shot.`).damage, dice).toBe('2d6');
  });
  it('a magazine or dice that would be wrong go', () => {
    const battery = read('It has battery packs that need to be replaced after 5 shots. Instead of dealing damage, it forces the target to try to beat a DV14 Cybertech Check.');
    for (const key of ['magazine', 'ammo_type', 'damage', 'alt_fire']) expect(battery).not.toHaveProperty(key);
    expect(read('Its magazine is a secret.')).not.toHaveProperty('magazine');
    const [blade] = withWeaponFacts([{ name: 'Blade', type: 'exotic', skill: 'Melee Weapon' }], parseWeaponFacts('## Blade\nAn Exotic Example. It glows when somebody holds it.')) as { exotic_rules: object }[];
    expect(blade.exotic_rules).toEqual({});
    const [maul] = withWeaponFacts([{ name: 'Maul', type: 'exotic', melee_class: 'heavy' }], parseWeaponFacts('## Maul\nAn Exotic Example. The hilt holds a vial.')) as { exotic_rules: object }[];
    expect(maul.exotic_rules).toEqual({});
  });
});

describe('extraction', () => {
  afterEach(() => { vi.restoreAllMocks(); });
  it('an exotic keeps what the book says, never what the model does', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const id = '12345678-1234-4234-8234-123456789014';
    const db = new Database(':memory:');
    db.exec(`CREATE TABLE documents (id TEXT PRIMARY KEY, game_data_status TEXT, error_message TEXT,
      extraction_categories_done INTEGER, extraction_categories_total INTEGER, gd_retry_md_hash TEXT, gd_retry_count INTEGER NOT NULL DEFAULT 0)`);
    db.prepare("INSERT INTO documents (id, game_data_status) VALUES (?, 'staged')").run(id);
    const item = (name: string) => ({ name, type: 'exotic', cost: 500, availability: 'expensive', damage: '2d6', rof: 1, burns: 9, no_critical_injury: true });
    const llm = {
      complete: vi.fn(async (sys: string) => ({ text: /Extract only weapons items/i.test(sys) ? JSON.stringify([item('Torch'), item('Stick')]) : '[]', provider: 'cli' })),
      parseJSON: vi.fn((text: string) => JSON.parse(text)),
    };
    const expansions = path.resolve(getDataDir(), 'expansions');
    const staging = path.join(expansions, 'staging', 'weapon-texts-test.md');
    await fs.mkdir(path.dirname(staging), { recursive: true });
    await fs.writeFile(staging, ['## Exotic Weapons', '## ▶ Torch', BURNS, '## ▶ Stick', 'It is a stick.'].join('\n'), 'utf-8');
    await new GameDataExtractor({ getDatabase: () => db } as never, llm as never).extract(id, staging, ['weapons']);
    const out = JSON.parse(await fs.readFile(path.join(expansions, 'weapon-texts-test.json'), 'utf-8'));
    expect(out.weapons.map((r: Record<string, unknown>) => [r.name, r.burns, r.no_critical_injury])).toEqual([['Torch', 5, undefined], ['Stick', undefined, undefined]]);
  });
});
