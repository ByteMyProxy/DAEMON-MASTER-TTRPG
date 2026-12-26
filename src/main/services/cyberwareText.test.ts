// #549: each piece's own text from the item tables, and the extractor that uses it. Invented [EXAMPLE] rows only.
import { afterEach, describe, it, expect, vi } from 'vitest';
import Database from 'better-sqlite3';
import fs from 'fs/promises';
import path from 'path';
import { CYBERWARE_TEXT_MAX_CHARS, parseCyberwareTexts } from './cyberwareText.js';
import { GameDataExtractor } from './GameDataExtractor.js';
import { getDataDir } from '../utils/dataDir.js';

const HEAD = '| Name | Install | Description & Data | Cost | HL |\n| --- | --- | --- | --- | --- |';
const row = (name: string, text: string) => `| ${name} | Mall | ${text} | 10eb | 2 (1d6/2) |`;
const LONG = '[EXAMPLE] A tuner. User adds +2 to Humming Skill for Checks which include a crowd.';
const parsed = (...lines: string[]) => Object.fromEntries(parseCyberwareTexts(lines.join('\n')));

describe('parseCyberwareTexts', () => {
  it('the longest text of a name wins, whatever the order', () => {
    const short = '+2 to Humming.';
    expect(parsed(HEAD, row('Tuner', LONG), '', HEAD, row('Tuner', short))).toEqual({ tuner: LONG });
    expect(parsed(HEAD, row('Tuner', short), '', HEAD, row('Tuner', LONG))).toEqual({ tuner: LONG });
  });

  it('only tables with these columns, rows with every cell, and no recovered block', () => {
    expect(parsed('| Name | Description | Cost |', '| --- | --- | --- |', '| Tuner | text | 10eb |')).toEqual({});
    expect(parsed('| Name | Install | Cost |', '| --- | --- | --- |', '| Tuner | Mall | 10eb |')).toEqual({});
    expect(parsed(HEAD, '| Tuner | Mall | text | 10eb |', row('Reed', 'A &amp; B  c'))).toEqual({ reed: 'A & B c' });
    expect(parsed(HEAD, 'prose', row('Tuner', LONG))).toEqual({});
    expect(parsed('<!-- dm:block n r -->', HEAD, row('Tuner', LONG), '<!-- /dm:block n r -->', '', HEAD, row('Reed', 'text'))).toEqual({ reed: 'text' });
  });

  it('is bounded: text, name, line and cells', () => {
    const over = 'x'.repeat(CYBERWARE_TEXT_MAX_CHARS + 1);
    expect(parsed(HEAD, row('Tuner', over), row('n'.repeat(201), 'text'), row('', 'text'), row('Reed', 'y'.repeat(7000)))).toEqual({});
    const start = Date.now();
    parseCyberwareTexts(`${HEAD}\n${'|'.repeat(2_000_000)}\n${'| a '.repeat(1200)}\n`.repeat(3));
    expect(Date.now() - start).toBeLessThan(1000);
  });
});

describe('extraction', () => {
  afterEach(() => { vi.restoreAllMocks(); });

  it('a row takes the book\'s own text; one without keeps the model\'s', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const id = '12345678-1234-4234-8234-123456789013';
    const db = new Database(':memory:');
    db.exec(`CREATE TABLE documents (id TEXT PRIMARY KEY, game_data_status TEXT, error_message TEXT,
      extraction_categories_done INTEGER, extraction_categories_total INTEGER, gd_retry_md_hash TEXT, gd_retry_count INTEGER NOT NULL DEFAULT 0)`);
    db.prepare("INSERT INTO documents (id, game_data_status) VALUES (?, 'staged')").run(id);
    const item = (name: string) => ({ name, type: 'fashionware', humanity_loss: '2', cost: 10, description: '+2 to Humming.', install: 'mall' });
    const llm = {
      complete: vi.fn(async (sys: string) => ({ text: /Extract only cyberware items/.test(sys) ? JSON.stringify([item('Tuner'), item('Reed')]) : '[]', provider: 'cli' })),
      parseJSON: vi.fn((text: string) => JSON.parse(text)),
    };
    const expansions = path.resolve(getDataDir(), 'expansions');
    const staging = path.join(expansions, 'staging', 'texts-test.md');
    await fs.mkdir(path.dirname(staging), { recursive: true });
    await fs.writeFile(staging, ['## Fashionware', HEAD, row('Tuner', LONG), 'Reed is described elsewhere.'].join('\n'), 'utf-8');
    await new GameDataExtractor({ getDatabase: () => db } as never, llm as never).extract(id, staging, ['cyberware']);
    const out = JSON.parse(await fs.readFile(path.join(expansions, 'texts-test.json'), 'utf-8'));
    expect(out.cyberware.map((r: { name: string; description: string }) => [r.name, r.description])).toEqual([['Tuner', LONG], ['Reed', '+2 to Humming.']]);
  });
});
