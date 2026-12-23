// #260 Phase 4 (plan .omc/02_plans/issue-260.md). RAW (Core Rulebook PDF p.52 Friends and Enemies, p.53 Sweet Revenge
// and Tragic Love Affairs): "roll 1d10 and subtract 7 (minimum 0)" for how many friends, enemies and love affairs; each
// enemy rolls once on each enemy column and then on Sweet Revenge (1d10).
// Synthetic table rows only (no book text). rng() returns values in [0,1); a d10 roll is floor(rng*10)+1.
import { describe, it, expect } from 'vitest';
import { rollLifepath } from './lifepathRoller';
import { LIFEPATH_GENERIC_TABLES } from '@shared/types/gamedata';

type Row = { table: string; table_label: string; role?: string; die: 6 | 10; roll_min: number; roll_max: number; result: string; detail?: string };

function table(name: string, label: string, die: 6 | 10 = 10, role?: string): Row[] {
  return Array.from({ length: die }, (_, i) => ({ table: name, table_label: label, die, roll_min: i + 1, roll_max: i + 1, result: `${name}-${i + 1}`, ...(role ? { role } : {}) }));
}

/** rng that yields the given d10 faces in order (face f -> (f-1)/10 + 0.05), then repeats the last. */
function faces(...f: number[]) {
  let i = 0;
  return () => (f[Math.min(i++, f.length - 1)] - 1) / 10 + 0.05;
}

describe('rollLifepath (#260)', () => {
  it('empty entries -> empty string', () => {
    expect(rollLifepath([], undefined, faces(1))).toBe('');
  });

  it('one line per single-roll generic table, label from table_label', () => {
    const out = rollLifepath([...table('clothing_style', 'Clothing Style'), ...table('personality', 'Personality')], undefined, faces(7, 3));
    expect(out.split('\n')).toEqual(['Personality: personality-7', 'Clothing Style: clothing_style-3']);
  });

  it('includes detail in parentheses when present', () => {
    const rows = table('clothing_style', 'Clothing Style').map(r => ({ ...r, detail: `lang-${r.roll_min}` }));
    expect(rollLifepath(rows, undefined, faces(2))).toBe('Clothing Style: clothing_style-2 (lang-2)');
  });

  it('the cultural origin has its own field and is never rolled into the text (#489)', () => {
    const out = rollLifepath([...table('cultural_origins', 'Cultural Origins'), ...table('personality', 'Personality')], undefined, faces(7));
    expect(out).toBe('Personality: personality-7');
  });

  it('enemies: d10=9 -> 2 enemies, each rolled on who/cause/power', () => {
    const rows = [...table('enemies_who', 'Enemy'), ...table('enemies_cause', 'What Caused It'), ...table('enemies_power', 'What Can They Throw at You')];
    // count roll 9 -> 2; enemy 1: 1,2,3; enemy 2: 4,5,6
    const out = rollLifepath(rows, undefined, faces(9, 1, 2, 3, 4, 5, 6));
    expect(out).toContain('enemies_who-1');
    expect(out).toContain('enemies_cause-2');
    expect(out).toContain('enemies_power-3');
    expect(out).toContain('enemies_who-4');
    expect(out).toContain('enemies_power-6');
  });

  it('enemies: d10=5 -> none', () => {
    const rows = [...table('enemies_who', 'Enemy'), ...table('enemies_cause', 'What Caused It'), ...table('enemies_power', 'What Can They Throw at You')];
    expect(rollLifepath(rows, undefined, faces(5))).toBe('Enemies: none');
  });

  it('tragic love affairs: d10=8 -> 1 roll; d10=7 -> none', () => {
    const rows = table('tragic_love_affairs', 'Tragic Love Affairs');
    expect(rollLifepath(rows, undefined, faces(8, 4))).toBe('Tragic Love Affairs: tragic_love_affairs-4');
    expect(rollLifepath(rows, undefined, faces(7))).toBe('Tragic Love Affairs: none');
  });

  it('role tables only for the chosen role', () => {
    const rows = [...table('solo_type', 'What Kind of Solo', 10, 'Solo'), ...table('netrunner_type', 'What Kind of Netrunner', 10, 'Netrunner')];
    const out = rollLifepath(rows, 'Solo', faces(2));
    expect(out).toContain('solo_type-2');
    expect(out).not.toContain('netrunner_type');
    expect(rollLifepath(rows, undefined, faces(2))).toBe('');
  });

  it('a role-tagged row with a generic slug never merges into the generic table', () => {
    const generic = table('personality', 'Personality');
    const intruder: Row = { table: 'personality', table_label: 'Personality', role: 'Solo', die: 10, roll_min: 3, roll_max: 3, result: 'role row' };
    // with the intruder merged the table would overlap at 3 and be skipped; kept apart, the generic table rolls normally
    expect(rollLifepath([...generic, intruder], 'Solo', faces(3))).toBe('Personality: personality-3');
    expect(rollLifepath([intruder], 'Solo', faces(3))).toBe('');
  });

  it('matches range rows on a d6', () => {
    // T1-A4: Sweet Revenge is rolled per enemy (RAW p.52), so this single-roll case uses another generic slug.
    const rows: Row[] = [
      { table: 'hairstyle', table_label: 'Hairstyle', die: 6, roll_min: 1, roll_max: 2, result: 'low' },
      { table: 'hairstyle', table_label: 'Hairstyle', die: 6, roll_min: 3, roll_max: 6, result: 'high' },
    ];
    // d6 from rng: floor(rng*6)+1; faces(2) -> rng 0.15 -> d6 = 1
    expect(rollLifepath(rows, undefined, faces(2))).toBe('Hairstyle: low');
  });

  it('friends: d10=9 -> 2 friends (RAW p.52); d10=7 -> Friends: none', () => {
    const rows = table('friends', "Friend's Relationship");
    expect(rollLifepath(rows, undefined, faces(9, 3, 4)).split('\n')).toEqual(["Friend's Relationship: friends-3", "Friend's Relationship: friends-4"]);
    expect(rollLifepath(rows, undefined, faces(7))).toBe('Friends: none');
  });

  it('enemies: each enemy also rolls Sweet Revenge, after enemies_power', () => {
    const rows = [...table('enemies_who', 'Enemy'), ...table('enemies_cause', 'Cause'), ...table('enemies_power', 'Power'),
      ...table('sweet_revenge', 'Sweet Revenge')];
    // count roll 8 -> 1 enemy: who 1, cause 2, power 3, revenge 4
    expect(rollLifepath(rows, undefined, faces(8, 1, 2, 3, 4)).split('\n')).toEqual([
      'Enemy: enemies_who-1', 'Cause: enemies_cause-2', 'Power: enemies_power-3', 'Sweet Revenge: sweet_revenge-4',
    ]);
  });

  it('skips a table with a gap or mixed dice: no line and no roll (T1-A3)', () => {
    const gap = table('personality', 'Personality').filter(r => r.roll_min !== 5);
    const mixed = table('hairstyle', 'Hairstyle').map(r => (r.roll_min === 10 ? { ...r, die: 6 as const } : r));
    const rng = faces(4);
    expect(rollLifepath([...gap, ...mixed, ...table('life_goals', 'Life Goals')], undefined, rng)).toBe('Life Goals: life_goals-4');
  });

  it('a roll that matches no row prints the fixed not-in-catalog line (T1-A3)', () => {
    // an rng returning 1 gives roll die+1, which no row covers
    expect(rollLifepath(table('personality', 'Personality'), undefined, () => 1)).toBe('Personality: (roll 11 not in catalog)');
  });

  it('all 19 generic tables with long results: <= 5000 characters, cut at a whole line', () => {
    const rows = LIFEPATH_GENERIC_TABLES.flatMap(t => table(t, `Label ${t}`).map(r => ({ ...r, result: 'x'.repeat(499) })));
    const out = rollLifepath(rows, undefined, faces(1));
    expect(out.length).toBeLessThanOrEqual(5000);
    expect(out.length).toBeGreaterThan(4000);
    for (const line of out.split('\n')) expect(line).toMatch(/^(Label [a-z_]+: x{499}|Friends: none|Enemies: none|Tragic Love Affairs: none)$/);
  });

  it('never exceeds 5000 characters', () => {
    const rows = table('personality', 'P').map(r => ({ ...r, result: 'x'.repeat(499) }));
    const many = Array.from({ length: 20 }, (_, k) => rows.map(r => ({ ...r, table: `t${k}`, table_label: `T${k}` }))).flat();
    expect(rollLifepath(many, undefined, faces(1)).length).toBeLessThanOrEqual(5000);
  });
});
