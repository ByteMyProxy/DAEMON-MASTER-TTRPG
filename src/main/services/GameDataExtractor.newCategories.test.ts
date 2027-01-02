// #259 Phase 3: extraction of skills, critical-injuries, ammunition and weapon-attachments through extract()
// with fs/promises and the LLM mocked (same harness as GameDataExtractor.test.ts). Real-fs targeted
// re-extract cases live in GameDataExtractor.targeted.test.ts.
// Fixtures are synthetic rows shaped like the Core Rulebook's Docling output (Critical Injury tables at
// md :7417-7483 / :8529-8567, skill list "Name ....... STAT" lines); they are not RTG prose. Expected
// values (11 rows per location, 2d6 rolls 2-12, 66 core skills, 7 (x2) skills) come from the PDF.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import path from 'path';
import { GameDataExtractor, VALID_CATEGORIES } from './GameDataExtractor.js';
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
const CORE_STAGING_PATH = path.resolve(`${getDataDir()}/expansions/staging/cyberpunk-red.md`);

type Responder = (category: string, userText: string) => unknown;

function categoryOf(systemPrompt: string): string {
  return /Extract only (\S+) items/.exec(systemPrompt)?.[1] ?? '?';
}

function createRoutedLlm(responder: Responder) {
  return {
    complete: vi.fn().mockImplementation(async (sys: string, user: string) => {
      const out = responder(categoryOf(sys), user);
      return { text: JSON.stringify(out ?? []), provider: 'cli' };
    }),
    parseJSON: vi.fn().mockImplementation((text: string) => JSON.parse(text)),
  };
}

function callsFor(llm: ReturnType<typeof createRoutedLlm>, category: string): string[] {
  return (llm.complete.mock.calls as [string, string][])
    .filter(([sys]) => categoryOf(sys) === category)
    .map(([, user]) => user);
}

function createMockDb() {
  const runMock = vi.fn().mockReturnValue({ changes: 1 });
  const prepareMock = vi.fn().mockReturnValue({ run: runMock });
  return { getDatabase: vi.fn().mockReturnValue({ prepare: prepareMock }), _runMock: runMock };
}

function lastWritten(): Record<string, any> {
  const calls = vi.mocked(fs.writeFile).mock.calls;
  return JSON.parse(calls[calls.length - 1][1] as string);
}

async function run(markdown: string, responder: Responder = () => [], stagingPath = STAGING_PATH) {
  const db = createMockDb();
  const llm = createRoutedLlm(responder);
  vi.mocked(fs.readFile).mockResolvedValue(markdown);
  const extractor = new GameDataExtractor(db as any, llm as any);
  await extractor.extract(VALID_UUID, stagingPath);
  return { llm, db, written: lastWritten(), extractor };
}

// ── Synthetic injury table fixtures ───────────────────────────────────────────
const HEADER = '|   Roll (2d6) | Injury           | Injury Effect | Quick Fix | Treatment |';
const SEP = '|--------------|------------------|---------------|-----------|-----------|';
const ALL_ROLLS = [2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12];
const injuryRow = (roll: number, name: string, effect = `Synthetic effect ${roll}.`) =>
  `|            ${roll} | ${name} | ${effect} | Paramedic DV13 | Surgery DV15 |`;
const injuryTable = (heading: string, rolls: number[], prefix: string, effect?: (r: number) => string) =>
  [heading, '', HEADER, SEP, ...rolls.map(r => injuryRow(r, `${prefix} ${r}`, effect?.(r))), ''].join('\n');
const BODY_HEADING = '## ▶ Critical Injuries to the boDy';
const HEAD_HEADING = '## ▶ Critical Injuries to the heAD';
const BOTH_TABLES = injuryTable(BODY_HEADING, ALL_ROLLS, 'Body') + '\n## FRIDAY NIGHT FIREFIGHT\n\n' + injuryTable(HEAD_HEADING, ALL_ROLLS, 'Head');

const llmInjury = (location: string, roll: unknown, name: string, extra: Record<string, unknown> = {}) => ({
  name, location, roll, effect: `LLM effect ${name}.`, quick_fix: 'First Aid or Paramedic DV13', treatment: 'Quick Fix removes Injury Effect permanently', ...extra,
});

const skill = (name: string, stat = 'DEX', category = 'fighting', extra: Record<string, unknown> = {}) => ({
  name, stat, category, description: `Synthetic description of ${name}.`, ...extra,
});

const VALID_AMMO = { name: 'Synthetic Smoke', cost: 50, availability: 'costly', compatible_ammo_types: ['grenade'], effect: 'Creates smoke.' };
const VALID_ATTACHMENT = {
  name: 'Synthetic Scope', cost: 100, availability: 'premium', slot_cost: 1,
  eligible_weapons: ['All Non-Exotic Ranged Weapons'], prevents_concealment: false, effect: '+1 at range.',
};

beforeEach(() => {
  vi.mocked(fs.readFile).mockReset();
  vi.mocked(fs.writeFile).mockReset().mockResolvedValue(undefined);
  vi.mocked(fs.mkdir).mockReset().mockResolvedValue(undefined);
  vi.mocked(fs.rename).mockReset().mockResolvedValue(undefined);
  vi.mocked(fs.unlink).mockReset().mockResolvedValue(undefined);
});

describe('atomic expansion writes (#259 security review)', () => {
  it('a failed rename removes the temp file and never writes the final path directly', async () => {
    vi.mocked(fs.rename).mockRejectedValue(new Error('EXDEV'));
    const db = createMockDb();
    vi.mocked(fs.readFile).mockResolvedValue(BOTH_TABLES);
    // the final write fails: extract() rethrows (the document is marked errored), after cleaning up its temp file
    await expect(new GameDataExtractor(db as any, createRoutedLlm(() => []) as any).extract(VALID_UUID, STAGING_PATH)).rejects.toThrow('EXDEV');
    const outputPath = path.resolve(`${getDataDir()}/expansions/test-book.json`);
    const targets = vi.mocked(fs.writeFile).mock.calls.map(c => String(c[0]));
    expect(targets.length).toBeGreaterThan(0);
    expect(targets.every(t => t.startsWith(`${outputPath}.tmp.`))).toBe(true);
    const unlinked = vi.mocked(fs.unlink).mock.calls.map(c => String(c[0]));
    expect(unlinked.length).toBeGreaterThan(0);
    expect(unlinked.every(t => t.startsWith(`${outputPath}.tmp.`))).toBe(true);
  });
});

describe('critical-injuries: deterministic table parser', () => {
  it('parses both tables under the real Docling heading form: 22 rows, no LLM call', async () => {
    const { llm, written } = await run(BOTH_TABLES);
    expect(written['critical-injuries']).toHaveLength(22);
    expect(callsFor(llm, 'critical-injuries')).toHaveLength(0);
    const meta = written.extraction_metadata['critical-injuries'];
    expect(meta).toMatchObject({ status: 'success', count: 22 });
    expect(meta.incomplete_reason).toBeUndefined();
    const head12 = written['critical-injuries'].find((r: any) => r.location === 'head' && r.roll === 12);
    expect(head12).toEqual({
      name: 'Head 12', location: 'head', roll: 12, effect: 'Synthetic effect 12.',
      quick_fix: 'Paramedic DV13', treatment: 'Surgery DV15', death_save_penalty: 0,
    });
  });

  it('deduplicates the two printed copies of each table by location+roll (first wins)', async () => {
    const second = injuryTable(BODY_HEADING, ALL_ROLLS, 'Copy') + injuryTable(HEAD_HEADING, ALL_ROLLS, 'Copy');
    const { written } = await run(BOTH_TABLES + '\n## Page 21\n\n' + second);
    expect(written['critical-injuries']).toHaveLength(22);
    expect(written['critical-injuries'].some((r: any) => r.name.startsWith('Copy'))).toBe(false);
  });

  it('derives death_save_penalty: "increased by 1 ." => 1, no phrase => 0', async () => {
    const md = injuryTable(BODY_HEADING, ALL_ROLLS, 'Body', r => (r === 4 ? '-2 to MOVE (minimum 1) Base Death Save Penalty is increased by 1.' : `Synthetic effect ${r}.`))
      + injuryTable(HEAD_HEADING, ALL_ROLLS, 'Head', r => (r === 2 ? 'The eye is gone. Base Death Save Penalty is increased by 1 .' : `Synthetic effect ${r}.`));
    const { written } = await run(md);
    const rows = written['critical-injuries'] as any[];
    expect(rows.find(r => r.location === 'body' && r.roll === 4).death_save_penalty).toBe(1);
    expect(rows.find(r => r.location === 'head' && r.roll === 2).death_save_penalty).toBe(1);
    expect(rows.find(r => r.location === 'body' && r.roll === 8).death_save_penalty).toBe(0);
  });

  it('keeps location head for the p.873 continuation rows 7-12 under ## TRAUMA TEAM', async () => {
    const md = injuryTable(BODY_HEADING, ALL_ROLLS, 'Body') + injuryTable(HEAD_HEADING, [2, 3, 4, 5, 6], 'Head')
      + '\n## Page 22\n\n## TRAUMA TEAM\n\n' + [HEADER, SEP, ...[7, 8, 9, 10, 11, 12].map(r => injuryRow(r, `Head ${r}`))].join('\n');
    const { llm, written } = await run(md);
    const head = (written['critical-injuries'] as any[]).filter(r => r.location === 'head');
    expect(head.map(r => r.roll)).toEqual(ALL_ROLLS);
    expect(callsFor(llm, 'critical-injuries')).toHaveLength(0);
  });

  it('selects a continuation-only chunk via Signal 1 (table header) for the LLM fallback', async () => {
    // ~18 KB per page: each page becomes its own chunk (MAX_CHUNK_BYTES 25 KB).
    const pad = (tag: string) => Array.from({ length: 1000 }, (_, i) => `${tag} filler line ${i}`).join('\n');
    const md = [
      `## Page 1\n${HEAD_HEADING}\n\n${HEADER}\n${SEP}\n${[2, 3, 4, 5, 6].map(r => injuryRow(r, `Head ${r}`)).join('\n')}\n\n${pad('A')}`,
      `## Page 2\n## TRAUMA TEAM\n\n${HEADER}\n${SEP}\n${[7, 8].map(r => injuryRow(r, `Head ${r}`)).join('\n')}\n\n${pad('B')}`,
      `## Page 3\n## Unrelated rules\n\n${pad('C')}`,
    ].join('\n');
    const { llm } = await run(md);
    const chunks = callsFor(llm, 'critical-injuries');
    expect(chunks.length).toBe(2);
    expect(chunks.some(c => c.includes('TRAUMA TEAM'))).toBe(true);
    expect(chunks.some(c => c.includes('C filler line'))).toBe(false);
  });

  it('drops an over-long table row and an LLM row with an extra key (dropped_count)', async () => {
    const md = injuryTable(BODY_HEADING, [2, 3], 'Body').replace(
      injuryRow(3, 'Body 3'),
      `|            3 | Body 3 | Effect. | ${'q'.repeat(600)} | Surgery DV15 |`,
    );
    const { written } = await run(md, cat => (cat === 'critical-injuries' ? [llmInjury('body', 9, 'Extra', { injected: 'x' })] : []));
    const rows = written['critical-injuries'] as any[];
    expect(rows.map(r => r.name)).toEqual(['Body 2']);
    expect(written.extraction_metadata['critical-injuries'].dropped_count).toBe(2);
  });

  it('prose and table-cell mentions of the heading are not evidence: count 0, success, no LLM call', async () => {
    const md = 'roll on the Critical Injuries to the Body Table.\n\n| ## Critical Injuries to the heAD | x |\n|---|---|\n| a | b |\nItem Cost: 50eb';
    const { llm, written } = await run(md);
    expect(callsFor(llm, 'critical-injuries')).toHaveLength(0);
    expect(written.extraction_metadata['critical-injuries']).toEqual({ status: 'success', count: 0 });
  });
});

describe('critical-injuries: LLM fallback', () => {
  it('9 table rows => LLM pass, incomplete_reason, table row wins on a key collision', async () => {
    const md = injuryTable(BODY_HEADING, [2, 3, 4, 5, 6, 7, 8, 9, 10], 'Body');
    const { llm, written } = await run(md, cat => (cat === 'critical-injuries'
      ? [llmInjury('body', 2, 'LLM Two'), llmInjury('body', 11, 'Crushed Fingers')]
      : []));
    expect(callsFor(llm, 'critical-injuries').length).toBeGreaterThan(0);
    const rows = written['critical-injuries'] as any[];
    expect(rows).toHaveLength(10);
    expect(rows.find(r => r.roll === 2).name).toBe('Body 2');
    expect(rows.find(r => r.roll === 11).name).toBe('Crushed Fingers');
    expect(written.extraction_metadata['critical-injuries'].incomplete_reason).toEqual(expect.any(String));
  });

  it('keeps body 7 and head 7 Foreign Object (key is location+roll); LLM rows without derived fields pass', async () => {
    const md = injuryTable(BODY_HEADING, [2], 'Body');
    const { written } = await run(md, cat => (cat === 'critical-injuries'
      ? [llmInjury('body', 7, 'Foreign Object'), llmInjury('head', 7, 'Foreign Object')]
      : []));
    const fo = (written['critical-injuries'] as any[]).filter(r => r.name === 'Foreign Object');
    expect(fo.map(r => r.location).sort()).toEqual(['body', 'head']);
    expect(fo.every(r => r.death_save_penalty === 0)).toBe(true);
  });

  it('coerces roll "7" to 7', async () => {
    const { written } = await run(injuryTable(BODY_HEADING, [2], 'Body'), cat => (cat === 'critical-injuries' ? [llmInjury('head', '7', 'Whiplash')] : []));
    expect((written['critical-injuries'] as any[]).find(r => r.name === 'Whiplash').roll).toBe(7);
  });

  it('drops an LLM injury row with object-valued key parts', async () => {
    const { written } = await run(injuryTable(BODY_HEADING, [2], 'Body'), cat => (cat === 'critical-injuries'
      ? [llmInjury({ toString: () => 'head' } as any, [7], 'Odd'), llmInjury('head', 8, 'Whiplash')]
      : []));
    expect((written['critical-injuries'] as any[]).map(r => r.name).sort()).toEqual(['Body 2', 'Whiplash']);
  });
});

describe('skills', () => {
  const SKILL_DOC = '## Fighting Skills\n## Brawling ............ DEX\nSkill text.\n## Martial Arts (x2) ........ DEX\nSkill text.';

  it('"Martial Arts" and "Martial Arts (x2)" collapse to one row with multiplier 2 in either order', async () => {
    for (const order of [['Martial Arts', 'Martial Arts (x2)'], ['Martial Arts (x2)', 'Martial Arts']]) {
      vi.mocked(fs.writeFile).mockClear();
      const { written } = await run(SKILL_DOC, cat => (cat === 'skills' ? order.map(n => skill(n)) : []));
      const ma = (written.skills as any[]).filter(s => s.name.toLowerCase() === 'martial arts');
      expect(ma).toHaveLength(1);
      expect(ma[0].name).toBe('Martial Arts');
      expect(ma[0].cost_multiplier).toBe(2);
    }
  });

  it('an LLM cost_multiplier 2 without (x2) becomes 1', async () => {
    const { written } = await run(SKILL_DOC, cat => (cat === 'skills' ? [skill('Brawling', 'DEX', 'fighting', { cost_multiplier: 2 })] : []));
    expect(written.skills[0].cost_multiplier).toBe(1);
  });

  it('malformed LLM output array never throws; only the valid skill survives, with multiplier 2', async () => {
    const { written } = await run(SKILL_DOC, cat => (cat === 'skills'
      ? [null, 5, 'Brawling', [skill('Nested')], { name: {} }, { name: ['x'] }, skill('Martial Arts (x2)')]
      : []));
    expect(written.skills).toHaveLength(1);
    expect(written.skills[0]).toMatchObject({ name: 'Martial Arts', cost_multiplier: 2 });
  });

  it('fixture with every Basic Skill and the 7 (x2) skills keeps all of them, exactly the 7 at multiplier 2', async () => {
    // Basic Skills (md :3231; catalog names "Language", "Local Expert") and the 7 (x2) skills (md :5018-5418).
    const basics = ['Athletics', 'Brawling', 'Concentration', 'Conversation', 'Education', 'Evasion', 'First Aid',
      'Human Perception', 'Language', 'Local Expert', 'Perception', 'Persuasion', 'Stealth'];
    const x2 = ['Pilot Air Vehicle', 'Martial Arts', 'Autofire', 'Heavy Weapons', 'Demolitions', 'Electronics/Security Tech', 'Paramedic'];
    const { written } = await run(SKILL_DOC, cat => (cat === 'skills'
      ? [...basics.map(n => skill(n)), ...x2.map(n => skill(`${n} (x2)`))]
      : []));
    const names = (written.skills as any[]).map(s => s.name);
    for (const n of [...basics, ...x2]) expect(names).toContain(n);
    expect((written.skills as any[]).filter(s => s.cost_multiplier === 2).map(s => s.name).sort()).toEqual([...x2].sort());
    expect((written.skills as any[]).filter(s => s.cost_multiplier === 1)).toHaveLength(basics.length);
  });

  it('"Concentration ..... WILL" under Awareness Skills is sent to the LLM; the row keeps stat WILL, category awareness', async () => {
    const md = '## Awareness skills\n## Concentration ..... WILL\nSkill of focus.';
    const { llm, written } = await run(md, cat => (cat === 'skills' ? [skill('Concentration', 'WILL', 'awareness')] : []));
    expect(callsFor(llm, 'skills')[0]).toContain('Concentration ..... WILL');
    expect(written.skills[0]).toMatchObject({ name: 'Concentration', stat: 'WILL', category: 'awareness', cost_multiplier: 1 });
  });

  describe('descriptions (#499)', () => {
    const FOUR = [['Glow Reading', 'INT', 'awareness'], ['Lift', 'BODY', 'body'], ['Old Songs', 'INT', 'education'], ['Small Talk', 'EMP', 'social']];
    const full = (n: string) => `[EXAMPLE] ${n} covers sample work. At a Base 10 it is new. At a Base 14 it is good. At a Base 18 it is a legend.`;
    const doc = (cut?: string) => FOUR.map(([n, stat, cat]) => `## ${cat} Skills\n## ${n} ..... ${stat}\n${n === cut ? full(n).slice(0, 90) : full(n)}`).join('\n');
    const short = () => FOUR.map(([n, stat, cat]) => skill(n, stat, cat, { description: `Short ${n}.` }));

    it('Awareness, Body, Education and Social rows keep category, STAT and the printed description', async () => {
      const { written } = await run(doc(), cat => (cat === 'skills' ? short() : []));
      expect((written.skills as any[]).map(s => [s.name, s.stat, s.category, s.description])).toEqual(FOUR.map(([n, stat, cat]) => [n, stat, cat, full(n)]));
    });

    it('an entry that is not whole in the book keeps the extracted text', async () => {
      const { written } = await run(doc('Lift'), cat => (cat === 'skills' ? short() : []));
      expect((written.skills as any[]).map(s => s.description)).toEqual([full('Glow Reading'), 'Short Lift.', full('Old Songs'), full('Small Talk')]);
    });

    it('the printed text also saves a row whose extracted description is missing or over the limit', async () => {
      const rows = [undefined, '', 'x'.repeat(2001), 5].map((description, i) => skill(FOUR[i][0], FOUR[i][1], FOUR[i][2], { description }));
      const { written } = await run(doc(), cat => (cat === 'skills' ? rows : []));
      expect((written.skills as any[]).map(s => s.description)).toEqual(FOUR.map(([n]) => full(n)));
    });

    it('a retry uses the texts of the whole book, not of the parts it is sent', async () => {
      // the text sits further from its heading than the lines a retry is sent
      const far = doc().split('\n').flatMap(l => (l.includes('.....') ? [l, ...Array(60).fill('BY A. SAMPLE')] : [l])).join('\n');
      let calls = 0;
      const { written } = await run(far, cat => (cat === 'skills' && calls++ > 0 ? short() : []));
      expect(written.extraction_metadata.skills).toMatchObject({ status: 'success', auto_retried: true });
      expect((written.skills as any[]).map(s => s.description)).toEqual(FOUR.map(([n]) => full(n)));
    });

    it('of two extracted copies the longer description is kept, never one over the limit; the first row decides the rest', async () => {
      const twice = (first: string, second: string) => run(SKILL_DOC, cat => (cat === 'skills'
        ? [skill('Brawling', 'DEX', 'fighting', { description: first }), skill('Brawling', 'BODY', 'body', { description: second })] : []));
      expect((await twice('Short.', 'A longer text.')).written.skills).toMatchObject([{ stat: 'DEX', category: 'fighting', description: 'A longer text.' }]);
      expect((await twice('Short.', 'x'.repeat(2001))).written.skills).toMatchObject([{ description: 'Short.' }]);
      expect((await twice('x'.repeat(2001), 'Short.')).written.skills).toMatchObject([{ description: 'Short.' }]);
    });
  });

  it('Core Rulebook with fewer than 66 skills gets incomplete_reason; a supplement does not', async () => {
    const core = await run(SKILL_DOC, cat => (cat === 'skills' ? [skill('Brawling')] : []), CORE_STAGING_PATH);
    expect(core.written.extraction_metadata.skills.incomplete_reason).toEqual(expect.any(String));
    vi.mocked(fs.writeFile).mockClear();
    const supp = await run(SKILL_DOC, cat => (cat === 'skills' ? [skill('Brawling')] : []));
    expect(supp.written.extraction_metadata.skills.incomplete_reason).toBeUndefined();
  });
});

describe('ammunition and weapon-attachments', () => {
  it('ammunition cost_unit: description "for 10" => per_10_units, grenade => per_unit, default per_10_units; derived_fields', async () => {
    const { written } = await run('# Ammo\nCost: 50eb', cat => (cat === 'ammunition'
      ? [
          { ...VALID_AMMO, name: 'Boxed Grenade Ammo', description: 'Sold for 10 grenades.' },
          { ...VALID_AMMO, name: 'Synthetic Smoke' },
          { ...VALID_AMMO, name: 'Synthetic Rubber', compatible_ammo_types: ['bullet', 'slug'] },
        ]
      : []));
    expect((written.ammunition as any[]).map(a => a.cost_unit)).toEqual(['per_10_units', 'per_unit', 'per_10_units']);
    expect(written.extraction_metadata.ammunition.derived_fields).toEqual(['cost_unit']);
  });

  it('attachment slot_cost "2" is coerced to 2; weapon cost "50" is not coerced (dropped by Ajv)', async () => {
    const { written } = await run('# Gear\nCost: 50eb', cat => {
      if (cat === 'weapon-attachments') return [{ ...VALID_ATTACHMENT, slot_cost: '2' }];
      if (cat === 'weapons') return [{ name: 'P', type: 'ranged', damage: '2d6', rof: 2, cost: '50', availability: 'everyday' }];
      return [];
    });
    expect(written['weapon-attachments'][0].slot_cost).toBe(2);
    expect(written.weapons).toHaveLength(0);
    expect(written.extraction_metadata.weapons.dropped_count).toBe(1);
  });

  it('the sizes of a magazine come from the Clip Chart, never from the model (#604)', async () => {
    const clip = (name: string, column: string) => ({ ...VALID_ATTACHMENT, name, effect: `[EXAMPLE] equal to its ${column} entry on the Clip Chart.`, clip_sizes: [{ weapon: 'Pop', size: 99 }] });
    const rows = (cat: string) => (cat === 'weapon-attachments' ? [clip('Long Clip', 'Extended'), clip('Round Clip', 'Drum'), { ...VALID_ATTACHMENT, clip_sizes: 'lots' }] : []);
    const text = '# Attachments\nCost: 100eb Eligible';
    const { written } = await run(`${text}\n\n| Type | Standard | Extended | Drum |\n|---|---|---|---|\n| Pop | 3 | 7 | 9 |\n`, rows);
    expect((written['weapon-attachments'] as any[]).map((a) => a.clip_sizes)).toEqual([[{ weapon: 'Pop', size: 7 }], [{ weapon: 'Pop', size: 9 }], undefined]);
    const without = (await run(text, rows)).written;
    expect((without['weapon-attachments'] as any[]).map((a) => 'clip_sizes' in a)).toEqual([false, false, false]);
  });

  it('gear claim pass drops gear names already claimed by ammunition and weapon-attachments', async () => {
    const { written } = await run('# Gear\nCost: 50eb', cat => {
      if (cat === 'ammunition') return [VALID_AMMO];
      if (cat === 'weapon-attachments') return [VALID_ATTACHMENT];
      if (cat === 'gear') return [
        { name: 'Synthetic Smoke', category: 'Gear', cost: 50, availability: 'costly' },
        { name: 'Synthetic Scope', category: 'Gear', cost: 100, availability: 'premium' },
        { name: 'Flashlight', category: 'Gear', cost: 10, availability: 'cheap' },
      ];
      return [];
    });
    expect((written.gear as any[]).map(g => g.name)).toEqual(['Flashlight']);
    const winners = (written.extraction_metadata.gear.dropped_dedup_items as any[]).map(d => d.winning_category).sort();
    expect(winners).toEqual(['ammunition', 'weapon-attachments']);
  });
});

describe('per-category Cost: rule, evidence gating and retries', () => {
  it('system prompt for skills and critical-injuries has no Cost: rule; ammunition and attachments do', () => {
    const ex = new GameDataExtractor(createMockDb() as any, createRoutedLlm(() => []) as any) as any;
    for (const cat of ['skills', 'critical-injuries']) expect(ex.buildSystemPrompt(cat)).not.toContain('Cost:');
    for (const cat of ['ammunition', 'weapon-attachments', 'weapons']) expect(ex.buildSystemPrompt(cat)).toContain('"Cost:" line');
    for (const cat of ['skills', 'critical-injuries', 'ammunition']) {
      const p = ex.buildSystemPrompt(cat) as string;
      expect(p).not.toContain('cost_unit');
      expect(p).not.toContain('cost_multiplier');
      expect(p).not.toContain('death_save_penalty');
    }
  });

  it('a supplement without evidence makes 0 skills/critical-injuries LLM calls and is not suspicious despite Cost: lines', async () => {
    const { llm, written } = await run('# Gear\nWidget Cost: 10eb\nDescription.');
    expect(callsFor(llm, 'skills')).toHaveLength(0);
    expect(callsFor(llm, 'critical-injuries')).toHaveLength(0);
    expect(written.extraction_metadata.skills).toEqual({ status: 'success', count: 0 });
    expect(written.extraction_metadata['critical-injuries']).toEqual({ status: 'success', count: 0 });
  });

  it('a supplement with Cost: lines and no ammunition is suspicious and retried', async () => {
    const { llm, written } = await run('# Gear\nWidget Cost: 10eb\nDescription.');
    expect(written.extraction_metadata.ammunition).toMatchObject({ status: 'suspicious', auto_retried: true });
    expect(callsFor(llm, 'ammunition')).toHaveLength(2);
  });

  it('skills with evidence but 0 items are retried even with no Cost: lines', async () => {
    const { llm, written } = await run('## Stealth ......... DEX\nSkill of hiding.');
    expect(written.extraction_metadata.skills).toMatchObject({ status: 'suspicious', auto_retried: true });
    expect(callsFor(llm, 'skills')).toHaveLength(2);
  });

  it('a throwing retry keeps the first pass, sets auto_retried and later categories are still retried', async () => {
    const proto = GameDataExtractor.prototype as any;
    const original = proto.extractCategory;
    let calls = 0;
    const spy = vi.spyOn(proto, 'extractCategory').mockImplementation(function (this: unknown, ...args: unknown[]) {
      calls++;
      if (calls > VALID_CATEGORIES.length && args[0] === 'weapons') throw new Error('retry boom');
      return original.apply(this, args);
    });
    try {
      const { written, db } = await run('# Gear\nWidget Cost: 10eb\nDescription.');
      expect(written.extraction_metadata.weapons).toMatchObject({ status: 'suspicious', auto_retried: true });
      expect(written.extraction_metadata.vehicles.auto_retried).toBe(true);
      expect(written.extraction_metadata['weapon-attachments'].auto_retried).toBe(true);
      const runs = db._runMock.mock.calls as unknown[][];
      expect(runs[runs.length - 1][0]).toBe('extraction_failed');
    } finally {
      spy.mockRestore();
    }
  });

  it('extract() writes every category array and extraction_metadata entry (hyphenated keys, lifepath, situational-modifiers, role-templates last)', async () => {
    const { written } = await run('# Test');
    expect(VALID_CATEGORIES).toEqual(['weapons', 'cyberware', 'gear', 'armor', 'fashion', 'programs', 'vehicles',
      'skills', 'critical-injuries', 'ammunition', 'weapon-attachments', 'lifepath', 'situational-modifiers', 'role-templates', 'net-architecture', 'item-repair', 'medical-services', 'range-table', 'special-moves', 'economy', 'hazards', 'npc-stat-blocks', 'encounters', 'role-abilities']);
    for (const cat of VALID_CATEGORIES) {
      expect(Array.isArray(written[cat])).toBe(true);
      expect(written.extraction_metadata[cat]).toMatchObject({ status: expect.any(String), count: expect.any(Number) });
    }
  });

  it('writes compact JSON (no pretty-print indentation)', async () => {
    await run('# Test');
    const calls = vi.mocked(fs.writeFile).mock.calls;
    expect(calls[calls.length - 1][1] as string).not.toContain('\n');
  });
});

describe('mergeTableAndLlmItems and filter bounds', () => {
  it('cap 5 with keyFn/prefer options => at most 5 rows, table rows win', () => {
    const ex = new GameDataExtractor(createMockDb() as any, createRoutedLlm(() => []) as any) as any;
    const table = [2, 3, 4, 5].map(r => ({ name: `T${r}`, location: 'body', roll: r }));
    const llm = [2, 6, 7, 8, 9].map(r => ({ name: `L${r}`, location: 'body', roll: r }));
    const keyFn = (i: any) => `${i.location}|${i.roll}`;
    const { merged, truncatedCount } = ex.mergeTableAndLlmItems(table, llm, 5, { keyFn, prefer: 'table' });
    expect(merged.length).toBeLessThanOrEqual(5);
    expect(merged[0].name).toBe('T2');
    expect(truncatedCount).toBe(3);
  });

  it('ReDoS: filtering 1 MB chunks of "." / ". . ." for evidence categories takes < 100 ms', () => {
    const ex = new GameDataExtractor(createMockDb() as any, createRoutedLlm(() => []) as any) as any;
    for (const chunk of ['.'.repeat(1_000_000), ('. '.repeat(999) + '\n').repeat(500)]) {
      for (const cat of ['skills', 'critical-injuries']) {
        const t0 = performance.now();
        expect(ex.filterChunksForCategory([chunk], cat)).toEqual([]);
        expect(performance.now() - t0).toBeLessThan(100);
      }
    }
  });
});

afterEach(() => {
  vi.mocked(fs.readFile).mockReset();
});
