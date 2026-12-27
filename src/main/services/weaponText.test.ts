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
    expect(parsed(BURNS, '## Stick', 'It is a stick.', '## Page 3', SPARES)).toEqual({ '3 page': { no_critical_injury: true } });
  });
  it('the first text that says something counts, and tables and comments say nothing', () => {
    expect(parsed('## Torch', 'It glows.', '## Torch', BURNS, '## Torch', SPARES)).toEqual({ torch: { burns: 5 } });
    expect(parsed('## Torch', `| x | ${BURNS} |`, `<!-- ${SPARES} -->`)).toEqual({});
  });
  it('is bounded', () => {
    expect(parsed(`## ${'x'.repeat(300)}`, BURNS, '## Torch', 'y'.repeat(7000) + BURNS)).toEqual({});
    const start = Date.now();
    parseWeaponFacts(`## Torch\n${'they take 1 damage '.repeat(300_000)}\n${'# a\n'.repeat(200_000)}`);
    expect(Date.now() - start).toBeLessThan(1500);
  });
});

it('only exotics get it', () => {
  const facts = parseWeaponFacts(`## Torch\n${BURNS}`);
  const rows = [{ name: 'Torch', type: 'exotic' }, { name: 'torch', type: 'ranged' }, { name: 'Stick', type: 'exotic' }, null, 7];
  expect(withWeaponFacts(rows, facts)).toEqual([{ name: 'Torch', type: 'exotic', burns: 5 }, ...rows.slice(1)]);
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
