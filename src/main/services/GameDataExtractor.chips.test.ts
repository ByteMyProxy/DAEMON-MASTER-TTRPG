// #547: the extractor keeps both prices the book prints for a Skill Chip and gives every chip its Chipware Socket
// (Core PDF p.360-361). Real files under the per-file temp DATA_DIR, a mock LLM, invented [EXAMPLE] prices.
import { it, expect, vi, afterEach } from 'vitest';
import Database from 'better-sqlite3';
import fs from 'fs/promises';
import path from 'path';
import { GameDataExtractor } from './GameDataExtractor.js';
import { getDataDir } from '../utils/dataDir.js';

const ID = '12345678-1234-4234-8234-123456789012';
const EXPANSIONS = path.resolve(getDataDir(), 'expansions');
const MD = [
  '## Neuralware', 'Cost: see below.', '| Name | Install | Description | Cost | HL |', '| --- | --- | --- | --- | --- |',
  '| Skill Chip | N/A | Chipware. [EXAMPLE] text, dearer with (x2). | 30eb (Cheap) or 1,200eb (V. Dear) | 1 (1d6) |',
  '| Memory Chip | N/A | Chipware. [EXAMPLE] text. | 5eb (Cheap) | 0 (N/A) |',
].join('\n');
const chip = (name: string, cost: number) => ({ name, type: 'neuralware', humanity_loss: '1d6', cost, description: '[EXAMPLE] text.', install: 'mall' });

afterEach(() => { vi.restoreAllMocks(); });

it('writes one row per printed price, and the socket rule the model left out', async () => {
  vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  const db = new Database(':memory:');
  db.exec(`CREATE TABLE documents (id TEXT PRIMARY KEY, game_data_status TEXT, error_message TEXT,
    extraction_categories_done INTEGER, extraction_categories_total INTEGER, gd_retry_md_hash TEXT, gd_retry_count INTEGER NOT NULL DEFAULT 0)`);
  db.prepare("INSERT INTO documents (id, game_data_status) VALUES (?, 'staged')").run(ID);
  const llm = {
    complete: vi.fn(async (sys: string) => ({
      text: /Extract only cyberware items/.test(sys) ? JSON.stringify([chip('Skill Chip', 30), chip('Memory Chip', 5)]) : '[]', provider: 'cli',
    })),
    parseJSON: vi.fn((text: string) => JSON.parse(text)),
  };
  const staging = path.join(EXPANSIONS, 'staging', 'chips-test.md');
  await fs.mkdir(path.dirname(staging), { recursive: true });
  await fs.writeFile(staging, MD, 'utf-8');
  await new GameDataExtractor({ getDatabase: () => db } as never, llm as never).extract(ID, staging, ['cyberware']);
  const out = JSON.parse(await fs.readFile(path.join(EXPANSIONS, 'chips-test.json'), 'utf-8'));
  expect(out.cyberware.map((r: { name: string; cost: number }) => [r.name, r.cost])).toEqual([['Skill Chip', 30], ['Skill Chip (x2)', 1200], ['Memory Chip', 5]]);
  for (const r of out.cyberware) expect(r).toMatchObject({ chipware: true, requires: 'Chipware Socket' });
  expect(out.extraction_metadata.cyberware.count).toBe(3);
});
