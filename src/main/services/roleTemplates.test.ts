// #484, #485: role STAT templates (Core PDF p.74-78) and skill lists (p.87-90). Invented numbers only, never the book's.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import fs from 'fs/promises';
import path from 'path';
import { GameDataExtractor } from './GameDataExtractor.js';
import { parseRoleKitTables, parseRoleSkillTables, parseRoleStatTables } from './roleTemplates.js';
import { chunkHasEvidence } from './extractorRules.js';
import { getDataDir } from '../utils/dataDir.js';
import { upgradeCategories } from '../utils/extractionUpgrade.js';
import { projectStatusMetadata } from '../utils/expansionMetadata.js';
import { CATALOG_VALIDATORS } from '../../shared/data/catalogGuards.js';
import { BASIC_SKILLS } from '../../shared/data/creationRules.js';
import { CYBERPUNK_ROLES } from '../../shared/types/character.js';
import { precedenceKey, ROLE_TEMPLATE_KINDS } from '../../shared/types/gamedata.js';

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

/** Skill n of an invented list: the Basic Skills, then seven [EXAMPLE] names with the notes the book prints. */
const NAMES = [...BASIC_SKILLS.map((s) => s.name), 'Drill A', 'Drill/ B (x2)', 'Science (choose 1)', 'Drill D', 'Drill E', 'Drill F', 'Drill & G'];
const level = (role: number, n: number) => 2 + ((role + n) % 5);
const LIST = CYBERPUNK_ROLES.slice(0, 5);
const line = (cells: readonly (string | number)[]) => `| ${cells.join(' | ')} |`;
const skillRows = (count = LIST.length) => NAMES.map((name, n) => Array.from({ length: count }, (_, r) => [name, level(r, n)]).flat());
const skillTable = (roles: readonly string[] = LIST, rows: (string | number)[][] = skillRows(roles.length)) => [
  line(roles.flatMap((r) => [r, r])), line(roles.flatMap(() => ['---', '---'])), line(roles.flatMap(() => ['Skill', 'Lvl'])), ...rows.map(line),
].join('\n');
const patch = (n: number, change: (row: (string | number)[]) => (string | number)[]) => skillRows().map((r, i) => (i === n ? change(r) : r));

describe('parseRoleSkillTables (#485)', () => {
  it('reads a list per role; the notes are dropped and a choose-one skill keeps its base name', () => {
    const rows = parseRoleSkillTables(`Prose.\n\n${skillTable()}\n\nMore.`);
    expect(rows.map((r) => [r.name, r.role, r.kind])).toEqual(LIST.map((r) => [`${r} skill template`, r, 'skills']));
    rows.forEach((row, r) => {
      if (row.kind !== 'skills') throw new Error('kind');
      expect(row.skills.map((s) => s.level)).toEqual(NAMES.map((_, n) => level(r, n)));
      expect(row.skills.slice(13).map((s) => s.name)).toEqual(['Drill A', 'Drill/B', 'Science', 'Drill D', 'Drill E', 'Drill F', 'Drill & G']);
      expect(CATALOG_VALIDATORS[CAT](row)).toBe(true);
      expect(precedenceKey(CAT, row)).toBe(`${row.role}|skills`);
    });
  });

  it('reads the shapes Docling gives: single or empty role cells, shifted pairs, a name split over two cells, bold', () => {
    const clean = parseRoleSkillTables(skillTable());
    const lines = skillTable().split('\n');
    lines[0] = line([LIST[0], '', LIST[1], LIST[1], LIST[2], '', LIST[3], LIST[4], LIST[4], '', '']);
    lines[2] = line(['Skill', 'Lvl', 'Skill', 'Lvl', 'Skill', 'Lvl', 'Skill', 'Lvl', 'Skill', '', 'Lvl']);
    for (let i = 3; i < lines.length; i++) {
      const cells = lines[i].slice(2, -2).split(' | ');
      const last = cells.splice(8);
      lines[i] = line([...cells, ...(i % 2 ? ['', `**${last[0]}**`] : last[0].includes(' (') ? last[0].split(/ (?=\()/) : [last[0], '']), last[1]]);
    }
    expect(parseRoleSkillTables(lines.join('\n'))).toEqual(clean);
  });

  it.each<[string, string]>([
    ['19 skills', skillTable(LIST, skillRows().slice(0, 19))],
    ['21 skills', skillTable(LIST, [...skillRows(), skillRows()[13].map((c) => (typeof c === 'string' ? 'Drill H' : c))])],
    ['a missing level', skillTable(LIST, patch(5, (r) => r.map((c, i) => (i === 3 ? '' : c))))],
    ['a level without a name', skillTable(LIST, patch(5, (r) => r.map((c, i) => (i === 0 ? '' : c))))],
    ['a level as a word', skillTable(LIST, patch(5, (r) => r.map((c, i) => (i === 1 ? 'six' : c))))],
    ['one role too few', skillTable(LIST.slice(0, 4), skillRows(5))],
    ['a word that is no role in the header', skillTable().replace(`| ${LIST[0]} | ${LIST[0]} |`, `| ${LIST[0]} | Dancer |`)],
    ['a role twice', skillTable([LIST[0], LIST[1], LIST[0]])],
    ['no Skill/Lvl row', skillTable().replace('| Skill | Lvl | Skill', '| Skill | Cost | Skill')],
    ['no separator row', skillTable().split('\n').filter((_, i) => i !== 1).join('\n')],
    ['an over-long line', skillTable(LIST, patch(5, (r) => [...r.slice(0, -1), `6${' '.repeat(3000)}`]))],
  ])('leaves out a table with %s', (_label, md) => {
    expect(parseRoleSkillTables(md)).toEqual([]);
  });

  it('leaves out only the role whose list is wrong; a later whole copy fills it, an earlier one is kept', () => {
    const without = (n: number, cell: number, value: string | number) => skillTable(LIST, patch(n, (r) => r.map((c, i) => (i === cell ? value : c))));
    const missing = (md: string) => LIST.filter((r) => !parseRoleSkillTables(md).some((t) => t.role === r));
    expect(missing(without(4, 2, 'Drill X'))).toEqual([LIST[1]]); // a Basic Skill is missing
    expect(missing(without(14, 2, 'Drill A'))).toEqual([LIST[1]]); // a skill twice
    expect(missing(without(14, 3, 7))).toEqual([LIST[1]]); // over the creation maximum
    expect(missing(`${without(4, 2, 'Drill X')}\n\n${skillTable()}`)).toEqual([]);
    expect(parseRoleSkillTables(`${skillTable()}\n\n${without(14, 3, 6)}`)).toEqual(parseRoleSkillTables(skillTable()));
  });

  it('stays linear on a large document (CWE-1333)', () => {
    const md = `${`${skillTable(LIST, skillRows().slice(1))}\n\n`.repeat(2000)}${'|'.repeat(200000)}\n${line(['/'.repeat(900), ' '.repeat(900)])}`;
    const start = performance.now();
    expect(parseRoleSkillTables(md)).toEqual([]);
    expect(performance.now() - start).toBeLessThan(2000);
  });
});

/** An invented kit table of a part, as Docling prints it: padded cells, one text row, and a loss row for cyberware. */
type Part = 'Weapons/ Armor' | 'Outfit' | 'Cyberware';
const PARTS: Part[] = ['Weapons/ Armor', 'Outfit', 'Cyberware'];
const kitTable = (part: Part, roles: readonly string[] = LIST, text = (r: string) => `Drill Blade or Drill Club   Case &amp; Strap x2 ${r}`) => [
  line(roles.map((r) => `${r} ${part}`)), line(roles.map(() => '---')), line(roles.map((r) => `${text(r)}     `)),
  ...(part === 'Cyberware' ? [line(roles.map((_, i) => `${i + 5} Humanity Loss (-1 EMP)`))] : []),
].join('\n');

describe('parseRoleKitTables (#486)', () => {
  it('stores the printed text of each role and part, and the Humanity Loss of the cyberware', () => {
    const rows = parseRoleKitTables(PARTS.map((p) => kitTable(p)).join('\n\nProse.\n\n'));
    expect(rows.map((r) => [r.role, r.kind])).toEqual(['kit-weapons', 'kit-outfit', 'kit-cyberware'].flatMap((k) => LIST.map((r) => [r, k])));
    expect(rows[1]).toEqual({ name: `${LIST[1]} starting weapons`, role: LIST[1], kind: 'kit-weapons', text: `Drill Blade or Drill Club Case & Strap x2 ${LIST[1]}` });
    expect(rows[12]).toMatchObject({ humanity_loss: 7 });
    for (const r of rows) expect(CATALOG_VALIDATORS[CAT](r)).toBe(true);
    expect(precedenceKey(CAT, rows[0])).toBe(`${LIST[0]}|kit-weapons`);
  });

  it.each<[string, string]>([
    ['a header that names no role', kitTable('Outfit').replace(LIST[2], 'Dancer')],
    ['two parts in one table', kitTable('Outfit').replace(`${LIST[2]} Outfit`, `${LIST[2]} Cyberware`)],
    ['no Humanity Loss row', kitTable('Cyberware').split('\n').slice(0, 3).join('\n')],
    ['an extra row', `${kitTable('Outfit')}\n${line(LIST)}`],
    ['a missing cell', kitTable('Outfit').replace(/\| [^|]*\|$/, '|')],
    ['no separator row', kitTable('Outfit').split('\n').filter((_, i) => i !== 1).join('\n')],
    ['an over-long line', kitTable('Outfit', LIST, () => 'x '.repeat(3000))],
  ])('leaves out a table with %s', (_label, md) => {
    expect(parseRoleKitTables(md)).toEqual([]);
  });

  it('leaves out only the role whose text or loss is unusable; the first copy wins', () => {
    const missing = (md: string) => LIST.filter((r) => !parseRoleKitTables(md).some((t) => t.role === r));
    expect(missing(kitTable('Outfit', LIST, (r) => (r === LIST[3] ? '' : 'Drill Kit')))).toEqual([LIST[3]]);
    expect(missing(kitTable('Outfit', LIST, (r) => (r === LIST[3] ? 'x'.repeat(1501) : 'Drill Kit')))).toEqual([LIST[3]]);
    expect(missing(kitTable('Cyberware').replace('6 Humanity Loss (-1 EMP)', 'Some Humanity Loss'))).toEqual([LIST[1]]);
    expect(parseRoleKitTables(`${kitTable('Outfit')}\n\n${kitTable('Outfit', LIST, () => 'Other')}`)).toEqual(parseRoleKitTables(kitTable('Outfit')));
  });

  it('stays linear on a large document (CWE-1333)', () => {
    const md = `${`${kitTable('Cyberware').split('\n').slice(0, 3).join('\n')}\n\n`.repeat(5000)}${'|'.repeat(200000)}\n${' '.repeat(200000)}`;
    const start = performance.now();
    expect(parseRoleKitTables(md)).toEqual([]);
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

  it('refuses a broken skill list, and a mix of the two kinds', () => {
    const guard = CATALOG_VALIDATORS[CAT];
    const list = parseRoleSkillTables(skillTable())[0];
    if (list.kind !== 'skills') throw new Error('kind');
    expect(guard(list)).toBe(true);
    const first = (s: object) => ({ skills: [s, ...list.skills.slice(1)] });
    for (const change of [
      { kind: 'stats' }, { rows: good().rows }, { skills: undefined }, { skills: list.skills.slice(1) }, first({ name: 'Drill Z' }),
      first({ name: 'Drill Z', level: 1 }), first({ name: 'Drill Z', level: 7 }), first({ name: 'Drill Z', level: 2.5 }),
      first({ name: '__proto__', level: 2 }), first({ name: 'x'.repeat(101), level: 2 }), first({ name: 'Drill Z', level: 2, cost: 1 }),
      first({ name: ' drill a ', level: 2 }),
    ]) expect(guard({ ...list, ...change })).toBe(false);
  });
});

describe('role-templates guard: starting kits (#486)', () => {
  it('refuses a kit without text, with a loss in the wrong part, or with another kind\'s fields', () => {
    const guard = CATALOG_VALIDATORS[CAT];
    const [weapons] = parseRoleKitTables(kitTable('Weapons/ Armor'));
    const [cyberware] = parseRoleKitTables(kitTable('Cyberware'));
    for (const change of [{ text: '' }, { text: 5 }, { text: 'x'.repeat(1501) }, { humanity_loss: 7 }, { rows: [] }, { kind: 'kit-other' }]) {
      expect(guard({ ...weapons, ...change })).toBe(false);
    }
    for (const humanity_loss of [undefined, -1, 2.5, 101, '7']) expect(guard({ ...cyberware, humanity_loss })).toBe(false);
  });
});

describe('role-templates extraction', () => {
  const ID = '12345678-1234-4234-8234-123456789012';
  const EXPANSIONS = path.resolve(getDataDir(), 'expansions');
  /** The STAT tables of the first `stats` roles, two skill tables of five roles, of which `skills` stay, and every kit table. */
  const doc = (stats: number, skills = 2) => [
    ...CYBERPUNK_ROLES.slice(0, stats).map((r) => `## ▶ ${r}\n\n${table()}`),
    ...[LIST, CYBERPUNK_ROLES.slice(5)].slice(0, skills).map((roles) => skillTable(roles)),
    ...PARTS.flatMap((p) => [LIST, CYBERPUNK_ROLES.slice(5)].map((roles) => kitTable(p, roles))),
  ].join('\n\n');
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
    const out = await extract('cyberpunk-red', doc(10));
    expect(out[CAT].map((r: { role: string; kind: string }) => `${r.role} ${r.kind}`)).toEqual(
      ROLE_TEMPLATE_KINDS.flatMap((kind) => CYBERPUNK_ROLES.map((r) => `${r} ${kind}`)));
    expect(out.extraction_metadata[CAT]).toMatchObject({ status: 'success', count: 50 });
    expect(asked).toEqual([]);
  });

  it('a missing STAT table, missing skill lists, or none at all: suspicious with fixed public texts, no LLM call', async () => {
    for (const [n, md] of [[49, doc(9)], [45, doc(10, 1)], [0, '# Empty']] as const) {
      const out = await extract('cyberpunk-red', md);
      expect(out[CAT]).toHaveLength(n);
      const shown = (projectStatusMetadata(out.extraction_metadata) as Record<string, any>)[CAT];
      expect(shown.status).toBe('suspicious');
      if (n > 0) {
        expect(shown.suspicious_reason).toBe('Core Rulebook role templates missing or incomplete');
        expect(shown.incomplete_reason).toBe(`${n} of 50 Core Rulebook role templates extracted`);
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

  it('UPGRADE_VERSION 9 to 11 re-extract only this category, for a Core file without its entry, its skill lists or its kits', () => {
        const before = { [CAT]: [{ kind: 'stats' }], extraction_metadata: { lifepath: {}, 'situational-modifiers': {}, 'net-architecture': {}, 'item-repair': {}, 'medical-services': {}, 'range-table': {}, 'special-moves': {}, economy: {}, hazards: {}, 'npc-stat-blocks': {}, encounters: {}, [CAT]: {}, upgrade_version: 9 } };
    expect(upgradeCategories(before, 10, 'cyberpunk-red')).toEqual([CAT]);
    expect(upgradeCategories(before, 10, 'example-supplement')).toEqual([]);
    expect(upgradeCategories({ ...before, [CAT]: [{ kind: 'stats' }, { kind: 'skills' }] }, 11, 'cyberpunk-red')).toEqual([CAT]);
    expect(upgradeCategories({ ...before, [CAT]: [{ kind: 'stats' }, { kind: 'skills' }] }, 11, 'example-supplement')).toEqual([]);
    expect(upgradeCategories({ ...before, [CAT]: [{ kind: 'stats' }, { kind: 'skills' }, { kind: 'kit-weapons' }] }, 11, 'cyberpunk-red')).toEqual([]);
    const meta = { lifepath: {}, 'situational-modifiers': {}, 'net-architecture': {}, 'item-repair': {}, 'medical-services': {}, 'range-table': {}, 'special-moves': {}, economy: {}, hazards: {}, 'npc-stat-blocks': {}, encounters: {}, upgrade_version: 8 };
    expect(upgradeCategories({ extraction_metadata: meta }, 9, 'cyberpunk-red')).toEqual([CAT]);
    expect(upgradeCategories({ extraction_metadata: meta }, 9, 'example-supplement')).toEqual([]);
    expect(upgradeCategories({ extraction_metadata: { ...meta, [CAT]: {} } }, 9, 'cyberpunk-red')).toEqual([]);
  });
});
