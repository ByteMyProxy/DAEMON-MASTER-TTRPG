// #260, #490. RAW (Core Rulebook PDF p.45, p.52-54): roll or choose on every table; friends, enemies and tragic loves
// are 1d10 - 7 (minimum 0) each; every enemy is rolled once on each column and then on Sweet Revenge; dice inside a
// result are rolled. Synthetic rows only (no book text). `dice(...)` yields the given faces in order, then repeats the last.
import { describe, it, expect } from 'vitest';
import {
  chooseOn, EMPTY_LIFEPATH, lifepathTables, rollCount, rollMissing, rollOn, rollResultDice, rowOf, withBranch, withCount, withEntry, withoutEntry,
  type LifepathRow,
} from './lifepathRoller';
import { LIFEPATH_GENERIC_TABLES } from '@shared/types/gamedata';
import { lifepathText, readLifepath, type LifepathRecord } from '@shared/data/lifepath';
import type { CyberpunkRole } from '@shared/types/character';

function table(name: string, label = name, die: 6 | 10 = 10, role?: CyberpunkRole): LifepathRow[] {
  return Array.from({ length: die }, (_, i) => ({ table: name, table_label: label, die, roll_min: i + 1, roll_max: i + 1, result: `${name}-${i + 1}`, ...(role ? { role } : {}) }));
}
function dice(...faces: number[]) {
  let i = 0;
  const rolled: number[] = [];
  return Object.assign((max: number) => { rolled.push(max); return faces[Math.min(i++, faces.length - 1)] - 1; }, { rolled });
}
const ENEMIES = ['enemies_who', 'enemies_cause', 'enemies_power', 'sweet_revenge'].flatMap((t) => table(t));
const roll = (rows: LifepathRow[], role: CyberpunkRole | undefined, ...faces: number[]) =>
  rollMissing(EMPTY_LIFEPATH, lifepathTables(rows, role), dice(...faces));
const results = (r: LifepathRecord) => r.entries.map((e) => `${e.n ?? ''}${e.result}`);

describe('lifepathTables', () => {
  it("the book's order, the role's own tables last, never the cultural origin (#489)", () => {
    const rows = [...table('solo_type', 'Type', 6, 'Solo'), ...table('netrunner_type', 'Type', 6, 'Netrunner'), ...table('clothing_style'), ...table('personality'), ...table('cultural_origins')];
    expect(lifepathTables(rows, 'Solo').map((t) => t.table)).toEqual(['personality', 'clothing_style', 'solo_type']);
    expect(lifepathTables(rows, undefined).map((t) => t.table)).toEqual(['personality', 'clothing_style']);
  });
  it('a role row with a generic slug never merges into the generic table', () => {
    const intruder: LifepathRow = { table: 'personality', table_label: 'x', role: 'Solo', die: 10, roll_min: 3, roll_max: 3, result: 'role row' };
    expect(lifepathTables([...table('personality'), intruder], 'Solo')[0].rows).toHaveLength(10);
    expect(lifepathTables([intruder], 'Solo')).toEqual([]);
  });
  it('a bare column header gives way to the slug, a real heading does not', () => {
    const rows = [...table('fixer_who_are_your_example_pals', 'Who?', 6, 'Fixer'), ...table('fixer_type', 'Type', 6, 'Fixer'), ...table('fixer_place', 'Where Is Your Place?', 6, 'Fixer')];
    expect(lifepathTables(rows, 'Fixer').map((t) => t.label)).toEqual(['Who are your example pals', 'Type', 'Where Is Your Place?']);
  });
  it('leaves out a table with a gap or mixed dice', () => {
    const gap = table('personality').filter((r) => r.roll_min !== 5);
    const mixed = table('hairstyle').map((r) => (r.roll_min === 10 ? { ...r, die: 6 as const } : r));
    expect(lifepathTables([...gap, ...mixed, ...table('life_goals')], undefined).map((t) => t.table)).toEqual(['life_goals']);
  });
});

describe('one table', () => {
  const [t] = lifepathTables(table('clothing_style', 'Clothing').map((r) => ({ ...r, detail: `detail-${r.roll_min}` })), undefined);
  it('rolls: table, label, roll, result, detail', () => {
    expect(rollOn(t, undefined, dice(7))).toEqual({ table: 'clothing_style', label: 'Clothing', roll: 7, result: 'clothing_style-7', detail: 'detail-7', how: 'rolled' });
  });
  it('re-rolling and choosing replace the one entry of the table', () => {
    let r = withEntry(EMPTY_LIFEPATH, rollOn(t, undefined, dice(7)));
    r = withEntry(r, rollOn(t, undefined, dice(2)));
    expect(results(r)).toEqual(['clothing_style-2']);
    r = withEntry(r, chooseOn(t, t.rows[3], undefined, dice(1)));
    expect(r.entries).toEqual([{ table: 'clothing_style', label: 'Clothing', result: 'clothing_style-4', detail: 'detail-4', how: 'chosen' }]);
    expect(rowOf(t, r.entries[0])).toBe(t.rows[3]);
    expect(withoutEntry(r, 'clothing_style:0').entries).toEqual([]);
  });
  it('range rows on a d6', () => {
    const rows: LifepathRow[] = [
      { table: 'hairstyle', table_label: 'H', die: 6, roll_min: 1, roll_max: 2, result: 'low' },
      { table: 'hairstyle', table_label: 'H', die: 6, roll_min: 3, roll_max: 6, result: 'high' },
    ];
    const [h] = lifepathTables(rows, undefined);
    expect([1, 2, 3, 6].map((f) => rollOn(h, undefined, dice(f)).result)).toEqual(['low', 'low', 'high', 'high']);
  });
});

describe('dice inside a result', () => {
  it.each([
    ['Some (1d6/2) pals', [5], [{ dice: '1d6/2', total: 3 }]], // rounds up
    ['Some (1d6/2) pals', [1], [{ dice: '1d6/2', total: 1 }]],
    ['A crew (at least 1d10 + 5)', [4], [{ dice: '1d10 + 5', total: 9 }]],
    ['2d6 dogs and 1d10 cats', [1, 2, 3], [{ dice: '2d6', total: 3 }, { dice: '1d10', total: 3 }]],
    ['Nobody', [1], undefined], ['A d6 and 0d6 and 1d20', [1], undefined],
  ])('%s', (text, faces, out) => {
    expect(rollResultDice(text, dice(...faces))).toEqual(out);
  });
  it('are rolled for a rolled and for a chosen result', () => {
    const [t] = lifepathTables(table('enemies_power').map((r) => ({ ...r, result: `(1d6/2) of ${r.roll_min}` })), undefined);
    expect(rollOn(t, 1, dice(4, 6)).dice).toEqual([{ dice: '1d6/2', total: 3 }]);
    expect(chooseOn(t, t.rows[0], 1, dice(2)).dice).toEqual([{ dice: '1d6/2', total: 1 }]);
  });
});

describe('friends, enemies and loves', () => {
  it.each([[10, 3], [9, 2], [8, 1], [7, 0], [1, 0]])('1d10 = %i gives %i', (face, count) => {
    expect(rollCount(EMPTY_LIFEPATH, 'friends', dice(face)).counts).toEqual({ friends: { count, roll: face } });
  });
  it('each enemy is rolled on every column, then on Sweet Revenge', () => {
    const r = roll(ENEMIES, undefined, 9, 1, 2, 3, 4, 5, 6, 7, 8);
    expect(results(r)).toEqual([
      '1enemies_who-1', '1enemies_cause-2', '1enemies_power-3', '1sweet_revenge-4',
      '2enemies_who-5', '2enemies_cause-6', '2enemies_power-7', '2sweet_revenge-8',
    ]);
  });
  it('a lower count hides the ones beyond it; only saving drops them', () => {
    const r = withCount(roll([...ENEMIES, ...table('friends')], undefined, 10), 'enemies', 1);
    expect(r.counts).toEqual({ friends: { count: 3, roll: 10 }, enemies: { count: 1 } });
    expect(results(withCount(r, 'enemies', 3))).toHaveLength(15);
    expect(results(readLifepath(r)!)).toEqual(['1friends-10', '2friends-10', '3friends-10', '1enemies_who-10', '1enemies_cause-10', '1enemies_power-10', '1sweet_revenge-10']);
  });
  it('who was wronged stays when the cause is rolled again', () => {
    const tables = lifepathTables(ENEMIES, undefined);
    const cause = tables.find((t) => t.table === 'enemies_cause')!;
    let r = withEntry(EMPTY_LIFEPATH, { ...rollOn(cause, 1, dice(2)), wronged: 'them' });
    r = withEntry(r, rollOn(cause, 1, dice(5)));
    expect(r.entries[0]).toMatchObject({ result: 'enemies_cause-5', wronged: 'them' });
    expect(lifepathText(r.entries[0])).toBe('enemies_cause-5 (they were wronged)');
  });
});

describe('rollMissing', () => {
  it('nothing is rolled twice: a second press changes nothing', () => {
    const tables = lifepathTables([...LIFEPATH_GENERIC_TABLES.flatMap((t) => table(t)), ...table('solo_type', 'Type', 6, 'Solo')], 'Solo');
    const once = rollMissing(EMPTY_LIFEPATH, tables, dice(6));
    expect(once.entries).toHaveLength(13); // 12 single tables (origin and the counted ones apart) and the role's own
    const again = dice(1);
    expect(rollMissing(once, tables, again)).toEqual(once);
    expect(again.rolled).toEqual([]);
  });
  it('keeps what was chosen', () => {
    const tables = lifepathTables([...table('personality'), ...table('life_goals')], undefined);
    const chosen = withEntry(EMPTY_LIFEPATH, chooseOn(tables[1], tables[1].rows[0], undefined, dice(1)));
    expect(results(rollMissing(chosen, tables, dice(9)))).toEqual(['life_goals-1', 'personality-9']);
  });
  it('no tables: nothing', () => expect(roll([], undefined, 1)).toEqual(EMPTY_LIFEPATH));
});

it('two rows with the same text: the rolled one is shown', () => {
  const rows = table('personality').map((r) => (r.roll_min >= 9 ? { ...r, result: 'same' } : r));
  const [t] = lifepathTables(rows, undefined);
  expect(rowOf(t, rollOn(t, undefined, dice(10)))?.roll_min).toBe(10);
  expect(rowOf(t, chooseOn(t, t.rows[9], undefined, dice(1)))?.result).toBe('same');
});

// #491 (Core PDF p.55-70). Slugs shaped like an import writes them, invented results.
describe('branches of the role lifepaths', () => {
  const role = (r: CyberpunkRole, ...names: string[]) => names.flatMap((n) => table(`${r.toLowerCase()}_${n}`, n, 6, r));
  /** Tables rolled when every question and table rolls these faces. */
  const rolled = (rows: LifepathRow[], r: CyberpunkRole, ...faces: number[]) => {
    const out = roll(rows, r, ...faces);
    return { branches: out.branches, tables: out.entries.map((e) => e.table.replace(`${r.toLowerCase()}_`, '')) };
  };
  it.each(['Netrunner', 'Tech', 'Medtech', 'Fixer'] as const)('%s: alone means no partner table', (r) => {
    for (const slug of ['if_you_have_a_partner_who', 'about_your_partners', 'partner']) {
      const rows = role(r, 'type', slug);
      expect(rolled(rows, r, 1)).toEqual({ branches: { partner: 'partner' }, tables: ['type', slug] });
      expect(rolled(rows, r, 2)).toEqual({ branches: { partner: 'alone' }, tables: ['type'] });
    }
  });
  it('Rockerboy: the reason for leaving only for a solo act that was once in a group', () => {
    expect(rolled(role('Rockerboy', 'leaving_reason'), 'Rockerboy', 1).tables).toEqual([]);
    const rows = role('Rockerboy', 'type', 'why_did_you_leave');
    expect(rolled(rows, 'Rockerboy', 1)).toEqual({ branches: { act: 'group' }, tables: ['type'] });
    expect(rolled(rows, 'Rockerboy', 2, 1)).toEqual({ branches: { act: 'solo', once_in_group: 'yes' }, tables: ['type', 'why_did_you_leave'] });
    expect(rolled(rows, 'Rockerboy', 2)).toEqual({ branches: { act: 'solo', once_in_group: 'no' }, tables: ['type'] });
  });
  it.each([[1, 'land', 'if_on_land_what'], [2, 'air', 'if_in_air_what'], [3, 'sea', 'if_at_sea_what']])('Nomad: answer %i is a %s pack with only its own activity', (face, pack, slug) => {
    expect(rolled(role('Nomad', 'pack_size', 'if_in_air_what', 'if_at_sea_what', 'if_on_land_what'), 'Nomad', face)).toEqual({ branches: { pack }, tables: ['pack_size', slug] });
  });
  it('a role table no question names is still rolled, and a role without questions has none', () => {
    expect(rolled(role('Tech', 'from_another_book'), 'Tech', 2).tables).toEqual(['from_another_book']);
    expect(rolled(role('Solo', 'type', 'your_partner'), 'Solo', 1)).toEqual({ branches: undefined, tables: ['type', 'your_partner'] });
  });
  it('an answer already given stays; another one hides the result until it is saved', () => {
    const tables = lifepathTables(role('Tech', 'type', 'your_partner'), 'Tech');
    const alone = rollMissing(withBranch(EMPTY_LIFEPATH, 'partner', 'alone'), tables, dice(1));
    expect(results(alone)).toEqual(['tech_type-1']);
    const both = rollMissing(withBranch(alone, 'partner', 'partner'), tables, dice(4));
    expect(results(both)).toEqual(['tech_type-1', 'tech_your_partner-4']);
    const back = withBranch(both, 'partner', 'alone');
    expect(results(back)).toHaveLength(2);
    expect(results(readLifepath(back)!)).toEqual(['tech_type-1']);
  });
  it('a stored result that waits for an answer is never rolled away', () => {
    const tables = lifepathTables(role('Tech', 'type', 'your_partner'), 'Tech');
    const old = withEntry(EMPTY_LIFEPATH, chooseOn(tables[1], tables[1].rows[0], undefined, dice(1)));
    const r = rollMissing(old, tables, dice(2));
    expect(r.branches).toBeUndefined();
    expect(results(r)).toEqual(['tech_your_partner-1', 'tech_type-2']);
  });
});
