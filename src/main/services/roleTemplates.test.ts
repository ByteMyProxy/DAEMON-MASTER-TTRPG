// #484: role STAT templates (Core PDF p.74-78). Invented numbers only, never the book's.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import fs from 'fs/promises';
import path from 'path';
import { GameDataExtractor, UPGRADE_VERSION } from './GameDataExtractor.js';
import { parseRoleStatTables } from './roleTemplates.js';
import { chunkHasEvidence } from './extractorRules.js';
import { getDataDir } from '../utils/dataDir.js';
import { upgradeCategories } from '../utils/extractionUpgrade.js';
import { projectStatusMetadata } from '../utils/expansionMetadata.js';
import { CATALOG_VALIDATORS } from '../../shared/data/catalogGuards.js';
import { CYBERPUNK_ROLES } from '../../shared/types/character.js';
import { precedenceKey } from '../../shared/types/gamedata.js';

const CAT = 'role-templates';
const HEADER = '| Roll | INT | REF | DEX | TECH | COOL | WILL | LUCK | MOVE | BODY | EMP |';
const SEP = '|---|---|---|---|---|---|---|---|---|---|---|';
const ORDER = ['INT', 'REF', 'DEX', 'TECH', 'COOL', 'WILL', 'LUCK', 'MOVE', 'BODY', 'EMP'];
/** Roll n, STAT i -> 1 + (n + i) % 9. */
const cells = (n: number) => ORDER.map((_, i) => 1 + ((n + i) % 9));
const ROWS = Array.from({ length: 10 }, (_, k) => `| ${k + 1} | ${cells(k + 1).join(' | ')} |`);
const table = (rows = ROWS, header = HEADER, sep = SEP) => [header, sep, ...rows].join('\n');
const roles = (md: string) => parseRoleStatTables(md).map((r) => r.role);
const swap = (n: number, line: string) => ROWS.map((r, i) => (i === n - 1 ? line : r));

describe('parseRoleStatTables', () => {
  it('reads ten rows of ten STATs under a line that names the role', () => {
    const [row, ...rest] = parseRoleStatTables(`## ▶ mEDiA\n\n${table()}\n\nProse.`);
    expect(rest).toEqual([]);
    expect(row).toMatchObject({ name: 'Media STAT template', role: 'Media', kind: 'stats' });
    expect(row.rows).toHaveLength(10);
    expect(row.rows[2]).toEqual({ INT: 4, REF: 5, DEX: 6, TECH: 7, COOL: 8, WILL: 9, LUCK: 1, MOVE: 2, BODY: 3, EMP: 4 });
    expect(CATALOG_VALIDATORS[CAT](row)).toBe(true);
    expect(precedenceKey(CAT, row)).toBe('Media|stats');
  });

  it('takes a plain label line, and columns by their header', () => {
    expect(roles(`▶\nnomAD\n${table()}`)).toEqual(['Nomad']);
    const swapped = HEADER.replace('INT | REF', 'REF | INT');
    expect(parseRoleStatTables(`Solo\n${table(ROWS, swapped)}`)[0].rows[0]).toMatchObject({ REF: 2, INT: 3 });
  });

  it.each<[string, string]>([
    ['no label (a worked example)', table()],
    ['a label with more words', `## The Solo Example\n${table()}`],
    ['prose between the label and the table', `Solo\nYou roll once.\n${table()}`],
    ['a missing row', `Solo\n${table(ROWS.slice(0, 9))}`],
    ['an extra row', `Solo\n${table([...ROWS, ROWS[0].replace('| 1 |', '| 11 |')])}`],
    ['a repeated roll', `Solo\n${table(swap(2, ROWS[0]))}`],
    ['a missing cell', `Solo\n${table(swap(4, '| 4 | 5 | 6 | 7 | 8 | 9 | 1 | 2 | 3 | 4 |'))}`],
    ['an empty cell', `Solo\n${table(swap(4, '| 4 |  | 6 | 7 | 8 | 9 | 1 | 2 | 3 | 4 | 5 |'))}`],
    ['a word in a cell', `Solo\n${table(swap(4, '| 4 | five | 6 | 7 | 8 | 9 | 1 | 2 | 3 | 4 | 5 |'))}`],
    ['a value over 10', `Solo\n${table(swap(4, '| 4 | 11 | 6 | 7 | 8 | 9 | 1 | 2 | 3 | 4 | 5 |'))}`],
    ['a value of 0', `Solo\n${table(swap(4, '| 4 | 0 | 6 | 7 | 8 | 9 | 1 | 2 | 3 | 4 | 5 |'))}`],
    ['a missing STAT column', `Solo\n${table(ROWS, HEADER.replace('EMP', 'INT'))}`],
    ['no separator row', `Solo\n${[HEADER, ...ROWS].join('\n')}`],
    ['an over-long line', `Solo\n${table(swap(4, `${ROWS[3]}${' '.repeat(3000)}|`))}`],
  ])('leaves out a table with %s', (_label, md) => {
    expect(parseRoleStatTables(md)).toEqual([]);
  });

  it('the first complete table of a role wins; a broken copy does not block a later whole one', () => {
    const other = ROWS.map((r) => r.replace(/ \d+ \|$/, ' 7 |'));
    expect(parseRoleStatTables(`Solo\n${table()}\n\nSolo\n${table(other)}`)[0].rows[0].EMP).toBe(2);
    expect(parseRoleStatTables(`Solo\n${table(ROWS.slice(1))}\n\nSolo\n${table(other)}`)[0].rows[0].EMP).toBe(7);
  });

  it('stays linear on a large document (CWE-1333)', () => {
    const md = `${`Solo\n${table(ROWS.slice(1))}\n\n`.repeat(3000)}${'|'.repeat(200000)}\n${' '.repeat(200000)}`;
    const start = performance.now();
    expect(parseRoleStatTables(md)).toEqual([]);
    expect(performance.now() - start).toBeLessThan(2000);
  });
});

describe('role-templates guard', () => {
  const good = () => parseRoleStatTables(`Solo\n${table()}`)[0] as unknown as Record<string, unknown> & { rows: Record<string, unknown>[] };
  it('refuses another shape', () => {
    const guard = CATALOG_VALIDATORS[CAT];
    expect(guard(good())).toBe(true);
    for (const change of [
      { role: 'Wizard' }, { role: '__proto__' }, { kind: 'other' }, { name: '' }, { extra: 1 }, { rows: [] }, { rows: 'x' },
      { rows: good().rows.slice(1) }, { rows: [...good().rows.slice(1), null] },
      { rows: [...good().rows.slice(1), { ...good().rows[0], INT: 11 }] },
      { rows: [...good().rows.slice(1), { ...good().rows[0], INT: 4.5 }] },
      { rows: [...good().rows.slice(1), { ...good().rows[0], LUK: 4 }] },
    ]) expect(guard({ ...good(), ...change })).toBe(false);
  });
});

describe('role-templates extraction', () => {
  const ID = '12345678-1234-4234-8234-123456789012';
  const EXPANSIONS = path.resolve(getDataDir(), 'expansions');
  const doc = (names: readonly string[]) => names.map((r) => `## ▶ ${r}\n\n${table()}`).join('\n\n');
  const asked: string[] = [];

  async function extract(slug: string, md: string): Promise<Record<string, any>> {
    const staging = path.join(EXPANSIONS, 'staging', `${slug}.md`);
    const output = path.join(EXPANSIONS, `${slug}.json`);
    await fs.mkdir(path.dirname(staging), { recursive: true });
    await fs.writeFile(staging, md, 'utf-8');
    const stmt = { run: vi.fn(() => ({ changes: 1 })), get: vi.fn(() => undefined), all: vi.fn(() => []) };
    const db = { getDatabase: () => ({ prepare: () => stmt }) };
    const llm = {
      complete: vi.fn(async (sys: string) => {
        asked.push(/Extract only (\S+) items/.exec(sys)?.[1] ?? 'validation');
        return { text: '[]', provider: 'cli' };
      }),
      parseJSON: (t: string) => JSON.parse(t),
    };
    await new GameDataExtractor(db as never, llm as never).extract(ID, staging, [CAT]);
    const out = JSON.parse(await fs.readFile(output, 'utf-8'));
    await fs.rm(staging, { force: true });
    await fs.rm(output, { force: true });
    return out;
  }

  beforeEach(() => {
    asked.length = 0;
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});
  });
  afterEach(() => { vi.restoreAllMocks(); });

  it('ten Core roles: success, no LLM call', async () => {
    const out = await extract('cyberpunk-red', doc(CYBERPUNK_ROLES));
    expect(out[CAT].map((r: { role: string }) => r.role)).toEqual([...CYBERPUNK_ROLES]);
    expect(out.extraction_metadata[CAT]).toMatchObject({ status: 'success', count: 10 });
    expect(asked).toEqual([]);
  });

  it('nine Core roles, or none: suspicious with fixed public texts, no LLM call', async () => {
    for (const n of [9, 0]) {
      const out = await extract('cyberpunk-red', doc(CYBERPUNK_ROLES.slice(0, n)) || '# Empty');
      expect(out[CAT]).toHaveLength(n);
      const shown = (projectStatusMetadata(out.extraction_metadata) as Record<string, any>)[CAT];
      expect(shown.status).toBe('suspicious');
      if (n > 0) {
        expect(shown.suspicious_reason).toBe('Core Rulebook role templates missing or incomplete');
        expect(shown.incomplete_reason).toBe('9 of 10 Core Rulebook role templates extracted');
      }
    }
    expect(asked).toEqual([]);
  });

  it('another book without templates is a plain success', async () => {
    const out = await extract('example-supplement', table());
    expect(out[CAT]).toEqual([]);
    expect(out.extraction_metadata[CAT]).toMatchObject({ status: 'success', count: 0 });
    expect(chunkHasEvidence(CAT, table())).toBe(true);
    expect(chunkHasEvidence(CAT, '| Roll | Result |')).toBe(false);
  });

  it('UPGRADE_VERSION 9 re-extracts only this category, for a Core file without its entry', () => {
    expect(UPGRADE_VERSION).toBe(9);
    const meta = { lifepath: {}, 'situational-modifiers': {}, upgrade_version: 8 };
    expect(upgradeCategories({ extraction_metadata: meta }, 9, 'cyberpunk-red')).toEqual([CAT]);
    expect(upgradeCategories({ extraction_metadata: meta }, 9, 'example-supplement')).toEqual([]);
    expect(upgradeCategories({ extraction_metadata: { ...meta, [CAT]: {} } }, 9, 'cyberpunk-red')).toEqual([]);
  });
});
