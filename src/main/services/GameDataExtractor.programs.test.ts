// #261: program stats. PROGRAMS_SCHEMA (Ajv) is as strict as the shared isProgram guard, and the table pass reads
// ATK/DEF/REZ (and PER/SPD for Black ICE) from the program tables. Expected values come from the plan and the
// ralplan milestone (.omc/03_milestones/2026-11-28_issue-261-ralplan-review.md) and the slot rule of the Core
// Rulebook p.371 ("Black ICE takes up 2 Option Slots in a Cyberdeck. All other Programs take 1 Option Slot.").
// Markdown fixtures are synthetic tables in the shape of the Docling output; names and numbers are made up
// except where a test needs a known name.
import { describe, it, expect, vi, beforeEach } from 'vitest';
import path from 'path';
import { GameDataExtractor, splitProgramClassCell } from './GameDataExtractor.js';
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

function createMockDb() {
  const runMock = vi.fn().mockReturnValue({ changes: 1 });
  const prepareMock = vi.fn().mockReturnValue({ run: runMock });
  return { getDatabase: vi.fn().mockReturnValue({ prepare: prepareMock }), _runMock: runMock };
}

function lastWritten(): Record<string, any> {
  const calls = vi.mocked(fs.writeFile).mock.calls;
  return JSON.parse(calls[calls.length - 1][1] as string);
}

async function run(markdown: string, responder: Responder = () => []) {
  const db = createMockDb();
  const llm = createRoutedLlm(responder);
  vi.mocked(fs.readFile).mockResolvedValue(markdown);
  const extractor = new GameDataExtractor(db as any, llm as any);
  await extractor.extract(VALID_UUID, STAGING_PATH);
  return { llm, written: lastWritten() };
}

const programsOf = (written: Record<string, any>) => written.programs as Array<Record<string, any>>;
const byName = (written: Record<string, any>, name: string) => programsOf(written).filter(p => p.name === name);

beforeEach(() => {
  vi.mocked(fs.writeFile).mockReset().mockResolvedValue(undefined);
  vi.mocked(fs.readFile).mockReset();
});

// ── Phase 1: schema (Ajv) as strict as the guard ─────────────────────────────
describe('PROGRAMS_SCHEMA via validateItem (#261 Phase 1)', () => {
  const extractor = new GameDataExtractor(createMockDb() as any, createRoutedLlm(() => []) as any);
  const ICE = { name: 'Synthetic ICE', type: 'black_ice', class: 'Anti-Program Black ICE', cost: 500, availability: 'expensive', slot_cost: 2, stats: { per: 3, spd: 4, atk: 5, def: 2, rez: 12 }, effect: 'e' };
  const ATTACKER = { name: 'Synthetic Attacker', type: 'attacker', class: 'Anti-Program Attacker', cost: 50, availability: 'costly', slot_cost: 1, stats: { atk: 1, def: 0, rez: 0 }, effect: 'e' };
  const valid = (item: Record<string, unknown>) => extractor.validateItem('programs', item).valid;
  const withStats = (base: Record<string, unknown>, stats: Record<string, unknown>) => ({ ...base, stats: { ...(base.stats as object), ...stats } });

  it('accepts a combat program and a Black ICE with stats and slot_cost', () => {
    expect(valid(ATTACKER)).toBe(true);
    expect(valid(ICE)).toBe(true);
    expect(valid({ ...ATTACKER, icon: 'A synthetic icon.' })).toBe(true);
  });

  it('rejects out-of-range, negative, fractional stats and extra stat keys', () => {
    expect(valid(withStats(ATTACKER, { rez: 101 }))).toBe(false);
    expect(valid(withStats(ATTACKER, { atk: 21 }))).toBe(false);
    expect(valid(withStats(ATTACKER, { atk: -1 }))).toBe(false);
    expect(valid(withStats(ATTACKER, { atk: 1.5 }))).toBe(false);
    expect(valid(withStats(ATTACKER, { hp: 3 }))).toBe(false);
  });

  it('rejects a Black ICE without per (or spd) and a Black ICE with rez 0; accepts rez 0 for non-ICE', () => {
    const { per: _p, ...noPer } = ICE.stats;
    const { spd: _s, ...noSpd } = ICE.stats;
    expect(valid({ ...ICE, stats: noPer })).toBe(false);
    expect(valid({ ...ICE, stats: noSpd })).toBe(false);
    expect(valid(withStats(ICE, { rez: 0 }))).toBe(false);
    expect(valid(withStats(ATTACKER, { rez: 0 }))).toBe(true);
  });

  it('rejects a combat type without stats or without slot_cost', () => {
    const { stats: _s, ...noStats } = ATTACKER;
    const { slot_cost: _c, ...noSlot } = ATTACKER;
    expect(valid(noStats)).toBe(false);
    expect(valid(noSlot)).toBe(false);
    const { stats: _i, ...iceNoStats } = ICE;
    expect(valid(iceNoStats)).toBe(false);
  });

  it('requires type (T1 #1)', () => {
    const { type: _t, ...noType } = ATTACKER;
    expect(valid(noType)).toBe(false);
  });

  it('accepts a demon and a hardware row without stats', () => {
    expect(valid({ name: 'Synthetic Demon', type: 'demon', cost: 1000, availability: 'expensive', slot_cost: 0 })).toBe(true);
    expect(valid({ name: 'Synthetic Hardware', type: 'hardware', cost: 100, availability: 'premium', slot_cost: 2 })).toBe(true);
  });

  it('slot_cost and slots are integers 0-20 and name is at most 100 chars (netrun state schema parity)', () => {
    expect(valid({ ...ATTACKER, slot_cost: 20, slots: 0 })).toBe(true);
    expect(valid({ ...ATTACKER, name: 'x'.repeat(100) })).toBe(true);
    for (const v of [21, -1, 1.5, 1e9]) {
      expect(valid({ ...ATTACKER, slot_cost: v })).toBe(false);
      expect(valid({ ...ATTACKER, slots: v })).toBe(false);
    }
    expect(valid({ ...ATTACKER, name: 'x'.repeat(101) })).toBe(false);
  });

  it('a row that passes Ajv but fails the shared guard returns one fixed error (T1 #1)', () => {
    const res = extractor.validateItem('programs', { ...ATTACKER, name: '' });
    expect(res.valid).toBe(false);
    expect(res.errors).toEqual(['/ program fields out of bounds']);
  });
});

// ── Phase 2: table pass, collapse, merge ─────────────────────────────────────
const ICE_HEADER = '| Name | Class | PER | SPD | ATK | DEF | REZ | Effect | Cost |';
const ICE_SEP = '|---|---|---|---|---|---|---|---|---|';
const COMBAT_HEADER = '| Name | Class | ATK | DEF | REZ | Effect | Cost |';
const COMBAT_SEP = '|---|---|---|---|---|---|---|';
const NONCE = '0123456789abcdef';
const REGION = 'a'.repeat(64);
const blockOpen = `<!-- dm:block ${NONCE} ${REGION} -->`;
const blockClose = `<!-- /dm:block ${NONCE} -->`;
/** A Docling repeated-cell Icon row (9 equal cells), merged into the previous row by normalisation. */
const iconRow = (text: string, width = 9) => Array(width).fill(`Icon : ${text}`).map(c => `| ${c} `).join('') + '|';
const iceRow = (name: string, cls: string, [per, spd, atk, def, rez]: Array<string | number>, cost = '500eb (Expensive)') =>
  `| ${name} | ${cls} | ${per} | ${spd} | ${atk} | ${def} | ${rez} | Synthetic effect of ${name}. | ${cost} |`;
const combatRow = (name: string, cls: string, [atk, def, rez]: Array<string | number>, cost = '50eb (Costly)') =>
  `| ${name} | ${cls} | ${atk} | ${def} | ${rez} | Synthetic effect of ${name}. | ${cost} |`;
const doc = (...parts: string[]) => ['# Synthetic Netrunning', '', ...parts, ''].join('\n');
const table = (header: string, sep: string, rows: string[]) => ['', header, sep, ...rows, ''].join('\n');
const llmProgram = (name: string, extra: Record<string, unknown> = {}) =>
  ({ name, cost: 50, availability: 'costly', description: `LLM description of ${name}.`, ...extra });

describe('programs table pass (#261 Phase 2)', () => {
  it('a plain Black ICE row with a separate Icon row gives per/spd/atk/def/rez, a clean class and slot_cost 2', async () => {
    const md = doc(table(ICE_HEADER, ICE_SEP, [iceRow('Synthetic Wolf', 'Anti-Personnel Black ICE', [3, 4, 5, 2, 12]), iconRow('A synthetic metal wolf.')]));
    const { written } = await run(md);
    const [p] = byName(written, 'Synthetic Wolf');
    expect(p).toBeDefined();
    expect(p.stats).toEqual({ per: 3, spd: 4, atk: 5, def: 2, rez: 12 });
    expect(p.class).toBe('Anti-Personnel Black ICE');
    expect(p.type).toBe('black_ice');
    expect(p.slot_cost).toBe(2);
    expect(p.cost).toBe(500);
  });

  it('a recovered row with "Icon:" in the Class cell gives class, icon and type black_ice', async () => {
    const md = doc(blockOpen, table(ICE_HEADER, ICE_SEP, [
      iceRow('Synthetic Samurai', 'Anti-Program Black ICE Icon: Robotic synthetic samurai.', [4, 4, 6, 3, 15], '1,000eb (V. Expensive)'),
    ]), blockClose);
    const { written } = await run(md);
    const [p] = byName(written, 'Synthetic Samurai');
    expect(p).toBeDefined();
    expect(p.class).toBe('Anti-Program Black ICE');
    expect(p.icon).toBe('Robotic synthetic samurai.');
    expect(p.type).toBe('black_ice');
    expect(p.stats).toEqual({ per: 4, spd: 4, atk: 6, def: 3, rez: 15 });
    expect(p.cost).toBe(1000);
  });

  it('combat programs give atk/def/rez and slot_cost 1; an attacker 1|0|0 keeps REZ 0', async () => {
    const md = doc(table(COMBAT_HEADER, COMBAT_SEP, [
      combatRow('Synthetic Eraser', 'Booster', [0, 0, 7], '20eb (Everyday)'),
      combatRow('Synthetic Shield', 'Defender', [0, 0, 7]),
      combatRow('Synthetic Blade', 'Anti-Program Attacker', [1, 0, 0]),
    ]));
    const { written } = await run(md);
    expect(byName(written, 'Synthetic Eraser')[0]).toMatchObject({ type: 'booster', stats: { atk: 0, def: 0, rez: 7 }, slot_cost: 1, class: 'Booster' });
    expect(byName(written, 'Synthetic Shield')[0]).toMatchObject({ type: 'defender', stats: { atk: 0, def: 0, rez: 7 }, slot_cost: 1 });
    expect(byName(written, 'Synthetic Blade')[0]).toMatchObject({ type: 'attacker', stats: { atk: 1, def: 0, rez: 0 }, slot_cost: 1 });
  });

  it('a table row whose name exceeds the 100-char schema cap is skipped before keying (security run-3)', async () => {
    const { PROGRAM_TABLE_NAME_MAX } = await import('./GameDataExtractor.js');
    expect(PROGRAM_TABLE_NAME_MAX).toBe(100);
    const longName = 'ﷺ'.repeat(101);
    const md = doc(table(COMBAT_HEADER, COMBAT_SEP, [
      combatRow(longName, 'Anti-Program Attacker', [1, 0, 0]),
      combatRow('Synthetic Blade', 'Anti-Program Attacker', [1, 0, 0]),
    ]));
    const { written } = await run(md);
    expect(byName(written, longName)).toHaveLength(0);
    expect(byName(written, 'Synthetic Blade')[0]).toMatchObject({ type: 'attacker', stats: { atk: 1, def: 0, rez: 0 } });
  });

  it('reads at most MAX_PROGRAM_TABLE_ROWS program table rows from one book (security run-4)', async () => {
    const { MAX_PROGRAM_TABLE_ROWS } = await import('./GameDataExtractor.js');
    const n = MAX_PROGRAM_TABLE_ROWS + 25;
    const rows = Array.from({ length: n }, (_, i) => combatRow(`Synthetic P${String(i).padStart(5, '0')}`, 'Anti-Program Attacker', [1, 0, 0]));
    // Raise the per-category write cap above the row cap, so only MAX_PROGRAM_TABLE_ROWS can cut the table.
    vi.mocked(fs.readFile).mockResolvedValue(doc(table(COMBAT_HEADER, COMBAT_SEP, rows)));
    const extractor = new GameDataExtractor(createMockDb() as any, createRoutedLlm(() => []) as any);
    await extractor.extract(VALID_UUID, STAGING_PATH, undefined, undefined, { maxItemsPerCategory: 10_000 });
    const programs = (lastWritten() as { programs?: Array<{ name: string }> }).programs ?? [];
    expect(programs.length).toBe(MAX_PROGRAM_TABLE_ROWS);
    expect(programs.length).toBeLessThanOrEqual(MAX_PROGRAM_TABLE_ROWS);
    expect(programs.some(p => p.name === `Synthetic P${String(n - 1).padStart(5, '0')}`)).toBe(false);
    expect(programs.some(p => p.name === 'Synthetic P00000')).toBe(true);
    // The last row inside the cap is kept, so the cut is made by this cap and not by another limit.
    expect(programs.some(p => p.name === `Synthetic P${String(MAX_PROGRAM_TABLE_ROWS - 1).padStart(5, '0')}`)).toBe(true);
  });

  it('a header column whose name merely contains "def" (Default) never feeds DEF', async () => {
    const md = doc(table('| Name | Class | Default | ATK | DEF | REZ | Effect | Cost |', '|---|---|---|---|---|---|---|---|', [
      '| Synthetic Guard | Defender | 9 | 0 | 1 | 7 | Synthetic effect. | 50eb (Costly) |',
    ]));
    const { written } = await run(md);
    expect(byName(written, 'Synthetic Guard')[0].stats).toEqual({ atk: 0, def: 1, rez: 7 });
  });

  it('the table wins on stats and a combat type over the LLM; the LLM description survives', async () => {
    const md = doc(table(COMBAT_HEADER, COMBAT_SEP, [combatRow('Synthetic Blade', 'Anti-Program Attacker', [1, 0, 0])]));
    const { written } = await run(md, cat => (cat === 'programs'
      ? [llmProgram('Synthetic Blade', { type: 'booster', class: 'Booster', stats: { atk: 9, def: 0, rez: 0 } })]
      : []));
    const [p] = byName(written, 'Synthetic Blade');
    expect(p.stats).toEqual({ atk: 1, def: 0, rez: 0 });
    expect(p.type).toBe('attacker');
    expect(p.class).toBe('Anti-Program Attacker');
    expect(p.description).toBe('LLM description of Synthetic Blade.');
    expect(written.extraction_metadata.programs.unverified_stats_names).toBeUndefined();
  });

  it('T1 #2: an unknown Class keeps the LLM type (demon); a table-only unknown Class is utility without stats', async () => {
    const md = doc(table(COMBAT_HEADER, COMBAT_SEP, [
      combatRow('Synthetic Imp', 'Strange Class', [0, 0, 7], '1,000eb (V. Expensive)'),
      combatRow('Synthetic Oddity', 'Strange Class', [0, 0, 7]),
    ]));
    const { written } = await run(md, cat => (cat === 'programs'
      ? [llmProgram('Synthetic Imp', { type: 'demon', cost: 1000, availability: 'very_expensive' })]
      : []));
    const [imp] = byName(written, 'Synthetic Imp');
    expect(imp.type).toBe('demon');
    expect(imp.stats).toBeUndefined();
    const [odd] = byName(written, 'Synthetic Oddity');
    expect(odd.type).toBe('utility');
    expect(odd.stats).toBeUndefined();
  });

  it('LOW (A08): a table row whose stat cells do not parse (—) removes the LLM stats, so the row is dropped and counted', async () => {
    const md = doc(table(COMBAT_HEADER, COMBAT_SEP, [combatRow('Synthetic Broken', 'Booster', ['—', '—', '—'])]));
    const { written } = await run(md, cat => (cat === 'programs'
      ? [llmProgram('Synthetic Broken', { type: 'booster', stats: { atk: 0, def: 0, rez: 7 } })]
      : []));
    expect(byName(written, 'Synthetic Broken')).toHaveLength(0);
    expect(written.extraction_metadata.programs.dropped_count).toBeGreaterThanOrEqual(1);
  });

  it('the same name in a recovered block and a plain copy with equal stats gives exactly one row', async () => {
    const md = doc(
      blockOpen, table(ICE_HEADER, ICE_SEP, [iceRow('Synthetic Hound', 'Anti-Personnel Black ICE Icon: A synthetic hound.', [5, 5, 5, 2, 18])]), blockClose,
      table(ICE_HEADER, ICE_SEP, [iceRow('Synthetic Hound', 'Anti-Personnel Black ICE', [5, 5, 5, 2, 18]), iconRow('A synthetic hound.')]),
    );
    const { written } = await run(md);
    expect(byName(written, 'Synthetic Hound')).toHaveLength(1);
    expect(written.extraction_metadata.programs.table_conflict_names).toBeUndefined();
  });

  it('a first copy without stats loses to a later copy with stats', async () => {
    const md = doc(
      table(COMBAT_HEADER, COMBAT_SEP, [combatRow('Synthetic Booster', 'Booster', ['—', '0', '7'])]),
      table(COMBAT_HEADER, COMBAT_SEP, [combatRow('Synthetic Booster', 'Booster', [0, 0, 7])]),
    );
    const { written } = await run(md);
    const rows = byName(written, 'Synthetic Booster');
    expect(rows).toHaveLength(1);
    expect(rows[0].stats).toEqual({ atk: 0, def: 0, rez: 7 });
  });

  it('copies with different stats give a table_conflict_names entry; the first copy with stats wins', async () => {
    const md = doc(
      table(COMBAT_HEADER, COMBAT_SEP, [combatRow('Synthetic Blade', 'Anti-Program Attacker', [1, 0, 0])]),
      table(COMBAT_HEADER, COMBAT_SEP, [combatRow('Synthetic Blade', 'Anti-Program Attacker', [2, 0, 0])]),
    );
    const { written } = await run(md);
    const rows = byName(written, 'Synthetic Blade');
    expect(rows).toHaveLength(1);
    expect(rows[0].stats.atk).toBe(1);
    expect(written.extraction_metadata.programs.table_conflict_names).toEqual(['Synthetic Blade']);
  });

  it('T1 #4: a plain copy outside a dm:block wins over a recovered copy, even when the recovered one comes first', async () => {
    const md = doc(
      blockOpen, table(ICE_HEADER, ICE_SEP, [iceRow('Synthetic Hound', 'Anti-Personnel Black ICE Icon: A synthetic hound.', [5, 5, 9, 2, 18])]), blockClose,
      table(ICE_HEADER, ICE_SEP, [iceRow('Synthetic Hound', 'Anti-Personnel Black ICE', [5, 5, 5, 2, 18])]),
    );
    const { written } = await run(md);
    const rows = byName(written, 'Synthetic Hound');
    expect(rows).toHaveLength(1);
    expect(rows[0].stats.atk).toBe(5);
    expect(written.extraction_metadata.programs.table_conflict_names).toEqual(['Synthetic Hound']);
  });

  it('names differing only by a trademark sign or case collapse into one row (dedupNameKey)', async () => {
    const md = doc(
      table(COMBAT_HEADER, COMBAT_SEP, [combatRow('Synthetic Vrizzbolt', 'Anti-Personnel Attacker', [1, 0, 0])]),
      table(COMBAT_HEADER, COMBAT_SEP, [combatRow('Synthetic VRIZZBOLT®', 'Anti-Personnel Attacker', [1, 0, 0])]),
    );
    const { written } = await run(md);
    expect(programsOf(written).filter(p => /vrizzbolt/i.test(p.name))).toHaveLength(1);
  });

  it('LOW (A08): names whose stats came only from the LLM are listed in unverified_stats_names (capped at 50)', async () => {
    const md = doc(table(COMBAT_HEADER, COMBAT_SEP, [combatRow('Synthetic Blade', 'Anti-Program Attacker', [1, 0, 0])]));
    const llmOnly = Array.from({ length: 60 }, (_, i) => llmProgram(`Synthetic LLM ${i}`, { type: 'attacker', stats: { atk: 1, def: 0, rez: 0 } }));
    const { written } = await run(md, cat => (cat === 'programs'
      ? [llmProgram('Synthetic Blade', { type: 'attacker', stats: { atk: 1, def: 0, rez: 0 } }), ...llmOnly,
        llmProgram('Synthetic Deck', { type: 'cyberdeck' })]
      : []));
    const names = written.extraction_metadata.programs.unverified_stats_names as string[];
    expect(names).toHaveLength(50);
    expect(names[0]).toBe('Synthetic LLM 0');
    expect(names).not.toContain('Synthetic Blade');
    expect(names).not.toContain('Synthetic Deck');
    expect(byName(written, 'Synthetic LLM 59')[0].slot_cost).toBe(1);
  });
});

describe('program names that differ only by spaces (#257 gate run 2: "DNALock" and "DNA Lock")', () => {
  it('an LLM name matches the table row with spaces ignored and keeps the table spelling', async () => {
    const md = doc(table(COMBAT_HEADER, COMBAT_SEP, [combatRow('SynthBlade', 'Anti-Program Attacker', [1, 0, 0])]));
    const { written, llm } = await run(md, cat => (cat === 'programs'
      ? [llmProgram('Synth Blade', { type: 'attacker', stats: { atk: 9, def: 9, rez: 9 } })]
      : []));
    expect(programsOf(written).map(p => p.name)).toEqual(['SynthBlade']);
    // #257 gate run 2: a stat block printed under another item's heading is not output under that heading
    const prompts = llm.complete.mock.calls.map(([sys]: [string]) => sys);
    const ruleIn = (c: string) => prompts.filter((s: string) => s.includes(`Extract only ${c} items`)).every((s: string) => s.includes('do not output a row for that heading'));
    expect(ruleIn('programs') && ruleIn('vehicles')).toBe(true);
    expect(prompts.some((s: string) => s.includes('Extract only skills items') && s.includes('do not output a row for that heading'))).toBe(false);
    expect(byName(written, 'SynthBlade')[0]).toMatchObject({ description: 'LLM description of Synth Blade.', stats: { atk: 1, def: 0, rez: 0 } });
  });

  it('two LLM rows that differ only by spaces are one row (first wins); other names stay apart', async () => {
    const { written } = await run(doc('Synthetic hardware list. Cost: 100eb.'), cat => (cat === 'programs'
      ? [llmProgram('Synth Lock', { type: 'hardware' }), llmProgram('SynthLock', { type: 'hardware' }),
        llmProgram('Synth Locker', { type: 'hardware' })]
      : []));
    expect(programsOf(written).map(p => p.name)).toEqual(['Synth Lock', 'Synth Locker']);
  });
});

// ── Security audit run-1 (#261) ──────────────────────────────────────────────
describe('splitProgramClassCell (audit item 2: no quadratic backtracking)', () => {
  it('splits a normal "X Icon: Y" cell and leaves a plain class alone', () => {
    expect(splitProgramClassCell('Anti-Program Black ICE Icon: Robotic synthetic samurai.'))
      .toEqual({ cls: 'Anti-Program Black ICE', icon: 'Robotic synthetic samurai.' });
    expect(splitProgramClassCell('  Booster  ')).toEqual({ cls: 'Booster', icon: '' });
    expect(splitProgramClassCell('Attacker icon : x')).toEqual({ cls: 'Attacker', icon: 'x' });
  });

  it('a 200k-char whitespace-heavy cell completes quickly', () => {
    const cell = ' '.repeat(100_000) + 'Icon' + ' \t'.repeat(50_000) + 'x';
    const t0 = performance.now();
    const r = splitProgramClassCell(cell);
    expect(performance.now() - t0).toBeLessThan(200);
    expect(r.icon).toBe('');
  });
});

describe('gear-routed programs and table authority (audit item 1)', () => {
  it('a gear row labelled Black ICE never re-introduces stats for a name whose table row did not parse', async () => {
    const md = doc(table(ICE_HEADER, ICE_SEP, [iceRow('Synthetic Wolf', 'Anti-Personnel Black ICE', ['—', '—', '—', '—', '—'])]));
    const { written } = await run(md, cat => (cat === 'gear'
      ? [{ name: 'Synthetic Wolf', category: 'Black ICE', type: 'black_ice', cost: 500, availability: 'expensive', stats: { per: 9, spd: 9, atk: 9, def: 9, rez: 30 } }]
      : []));
    expect(byName(written, 'Synthetic Wolf')).toHaveLength(0);
    expect(written.gear.filter((g: { name: string }) => g.name === 'Synthetic Wolf')).toHaveLength(0);
    const drops = written.extraction_metadata.gear.dropped_routing_items as Array<Record<string, unknown>>;
    expect(drops).toEqual([expect.objectContaining({ name: 'Synthetic Wolf', target: 'programs', ajv_errors: 'program owned by its table row' })]);
  });

  it('a routed LLM-only combat program with stats is listed in unverified_stats_names', async () => {
    const md = doc(table(COMBAT_HEADER, COMBAT_SEP, [combatRow('Synthetic Blade', 'Anti-Program Attacker', [1, 0, 0])]));
    const { written } = await run(md, cat => (cat === 'gear'
      ? [{ name: 'Synthetic Routed', category: 'Programs', type: 'attacker', cost: 50, availability: 'costly', stats: { atk: 1, def: 0, rez: 0 } }]
      : []));
    expect(byName(written, 'Synthetic Routed')[0]).toMatchObject({ slot_cost: 1, stats: { atk: 1, def: 0, rez: 0 } });
    expect(written.extraction_metadata.programs.unverified_stats_names).toEqual(['Synthetic Routed']);
  });
});
