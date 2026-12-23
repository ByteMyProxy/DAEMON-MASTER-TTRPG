// #419: lifepath role-table canonicalisation. Invented [EXAMPLE] rows only, never book text. Expected values come from
// the plan's success criteria (.omc/02_plans/resolved/issue-419.md, incl. "Iteration 3 refinements"), not from the code.
import { describe, it, expect } from 'vitest';
import { canonicaliseRoleTables, ROLE_TABLE_OVERLAP, ROLE_CANON_MAX_PARTS } from './lifepathCanon.js';
import { LIFEPATH_SLUG_RE, mergeLifepathPasses, precedenceKey, type LifepathEntry } from '../types/gamedata.js';

type Row = Record<string, unknown>;

/** Role rows of one table: roll_min = start + i, one face each. */
function tbl(table: string, role: string, results: string[], opts: { die?: number | string; label?: string; start?: number } = {}): Row[] {
  const start = opts.start ?? 1;
  return results.map((result, i) => ({
    table, table_label: opts.label ?? `[EXAMPLE] ${table}`, role, die: opts.die ?? 6,
    roll_min: start + i, roll_max: start + i, result,
  }));
}
const res = (tag: string, n = 6, from = 1) => Array.from({ length: n }, (_, i) => `[EXAMPLE] ${tag} result ${from + i}`);
const tables = (rows: Row[]) => [...new Set(rows.map(r => r.table))];
const countOf = (rows: Row[], t: string) => rows.filter(r => r.table === t).length;

function deepFreeze<T>(v: T): T {
  if (typeof v === 'object' && v !== null) {
    for (const k of Object.keys(v)) deepFreeze((v as Record<string, unknown>)[k]);
    Object.freeze(v);
  }
  return v;
}

const FIXTURES: Record<string, Row[]> = {};
function fixture(name: string, rows: Row[]): Row[] {
  FIXTURES[name] = rows;
  return rows;
}

describe('canonicaliseRoleTables (#419)', () => {
  it('constants', () => {
    expect(ROLE_TABLE_OVERLAP).toBe(0.8);
    expect(ROLE_CANON_MAX_PARTS).toBe(64);
  });

  it('two slugs, same role and die, same results -> one table (first slug); 5 of 6 collapses; 4 of 6 does not', () => {
    const same = fixture('same', [...tbl('solo_alpha', 'Solo', res('A')), ...tbl('solo_alpha_main', 'Solo', res('A'))]);
    const out = canonicaliseRoleTables(same);
    expect(tables(out)).toEqual(['solo_alpha']);
    expect(out).toHaveLength(6);

    const para = res('A');
    para[3] = '[EXAMPLE] reworded cell';
    const five = fixture('five', [...tbl('solo_alpha', 'Solo', res('A')), ...tbl('solo_beta', 'Solo', para)]);
    expect(tables(canonicaliseRoleTables(five))).toEqual(['solo_alpha']);

    const four = res('A');
    four[1] = '[EXAMPLE] other one';
    four[4] = '[EXAMPLE] other two';
    const distinct = fixture('distinct', [...tbl('solo_alpha', 'Solo', res('A')), ...tbl('solo_beta', 'Solo', four)]);
    const kept = canonicaliseRoleTables(distinct);
    expect(tables(kept)).toEqual(['solo_alpha', 'solo_beta']);
    expect(kept).toHaveLength(12);
  });

  it('raw LLM shape: string die/rolls and a lowercase role split into slug and slug__2, original values kept', () => {
    const raw = (rows: Row[]) => rows.map(r => ({ ...r, die: '6', roll_min: String(r.roll_min), roll_max: String(r.roll_max), role: 'solo' }));
    const input = fixture('raw', raw([...tbl('solo_ex', 'Solo', res('A')), ...tbl('solo_ex', 'Solo', res('B'))]));
    const out = canonicaliseRoleTables(input);
    expect(out.map(r => r.table)).toEqual([...Array(6).fill('solo_ex'), ...Array(6).fill('solo_ex__2')]);
    expect(out[7]).toEqual({ ...input[7], table: 'solo_ex__2' });
    expect(out[7]).toMatchObject({ die: '6', roll_min: '2', roll_max: '2', role: 'solo' });

    const numeric = [...tbl('solo_ex', 'Solo', res('A')), ...tbl('solo_ex', 'Solo', res('B'))];
    expect(canonicaliseRoleTables(numeric).map(r => r.table)).toEqual(out.map(r => r.table));

    // a second slug, role "SOLO", holding table B collapses across role case (later, equally complete -> dropped)
    const withDup = fixture('rawDup', [...input, ...tbl('solo_other', 'SOLO', res('B'))]);
    const dup = canonicaliseRoleTables(withDup);
    expect(tables(dup)).toEqual(['solo_ex', 'solo_ex__2']);
    expect(dup).toHaveLength(12);
  });

  it('one slug, 1..6 then 1..6 with other results -> slug and slug__2, both complete, unique precedence keys', () => {
    const input = fixture('twelve', [...tbl('nomad_x', 'Nomad', res('A')), ...tbl('nomad_x', 'Nomad', res('B'))]);
    const out = canonicaliseRoleTables(input);
    expect(countOf(out, 'nomad_x')).toBe(6);
    expect(countOf(out, 'nomad_x__2')).toBe(6);
    const keys = out.map(r => precedenceKey('lifepath', r));
    expect(new Set(keys).size).toBe(12);
  });

  it('chunk overlap: consistent repeats and same-label majority rejoin; different labels stay two tables', () => {
    const overlap = fixture('overlap', [...tbl('tech_y', 'Tech', res('A', 4)), ...tbl('tech_y', 'Tech', res('A', 4, 3), { start: 3 })]);
    const o1 = canonicaliseRoleTables(overlap);
    expect(tables(o1)).toEqual(['tech_y']);
    expect(o1.map(r => r.roll_min)).toEqual([1, 2, 3, 4, 5, 6]);

    const twice = fixture('twice', [...tbl('tech_y', 'Tech', res('A')), ...tbl('tech_y', 'Tech', res('A'))]);
    expect(canonicaliseRoleTables(twice)).toEqual(twice.slice(0, 6));

    const reworded = res('A');
    reworded[1] = '[EXAMPLE] reworded';
    const majority = fixture('majority', [...tbl('tech_y', 'Tech', res('A', 4), { label: 'Same Label' }), ...tbl('tech_y', 'Tech', reworded, { label: 'same label!' })]);
    const m = canonicaliseRoleTables(majority);
    expect(tables(m)).toEqual(['tech_y']);
    expect(m.map(r => r.roll_min)).toEqual([1, 2, 3, 4, 5, 6]);
    expect(m[1].result).toBe('[EXAMPLE] A result 2'); // first part wins per roll_min

    const labels = fixture('labels', [...tbl('tech_y', 'Tech', res('A', 4), { label: 'Label One' }), ...tbl('tech_y', 'Tech', reworded, { label: 'Label Two' })]);
    const l = canonicaliseRoleTables(labels);
    expect(countOf(l, 'tech_y')).toBe(4);
    expect(countOf(l, 'tech_y__2')).toBe(6);
  });

  it('min-part rule: small fragments survive unless they match a complete table by position; empty results never shared', () => {
    const main = tbl('exec_main', 'Exec', res('M'));
    const frag1 = tbl('exec_frag_one', 'Exec', ['[EXAMPLE] M result 3'], { start: 5 });
    const frag2 = tbl('exec_frag_two', 'Exec', ['[EXAMPLE] M result 1', '[EXAMPLE] M result 2'], { start: 4 });
    const kept = fixture('minKept', [...main, ...frag1, ...frag2]);
    expect(canonicaliseRoleTables(kept)).toEqual(kept);

    const match = fixture('minMatch', [...main, ...tbl('exec_frag_one', 'Exec', ['[EXAMPLE] M result 3'], { start: 3 })]);
    expect(canonicaliseRoleTables(match)).toEqual(main);

    // a complete 2-row table (ranges 1-3, 4-6) whose 2 results sit at other positions of a complete table is kept
    const ranged = [
      { table: 'exec_ranged', table_label: '[EXAMPLE] R', role: 'Exec', die: 6, roll_min: 1, roll_max: 3, result: '[EXAMPLE] M result 5' },
      { table: 'exec_ranged', table_label: '[EXAMPLE] R', role: 'Exec', die: 6, roll_min: 4, roll_max: 6, result: '[EXAMPLE] M result 6' },
    ];
    const rangedIn = fixture('minRanged', [...main, ...ranged]);
    expect(canonicaliseRoleTables(rangedIn)).toEqual(rangedIn);

    const blankMain = tbl('exec_blank', 'Exec', ['--', ...res('Q', 5, 2)]);
    const blankFrag = tbl('exec_blank_frag', 'Exec', ['!!']);
    const blank = fixture('blank', [...blankMain, ...blankFrag]);
    expect(canonicaliseRoleTables(blank)).toEqual(blank);
  });

  it('greedy order: A, B (complete), C mutually overlapping -> only B survives in either input order', () => {
    const a = tbl('media_a', 'Media', res('R', 5));
    const b = tbl('media_b', 'Media', res('R'));
    const c = tbl('media_c', 'Media', res('R', 5, 2), { start: 2 });
    const fwd = fixture('greedyFwd', [...a, ...b, ...c]);
    expect(canonicaliseRoleTables(fwd)).toEqual(b);
    const rev = fixture('greedyRev', [...c, ...b, ...a]);
    expect(canonicaliseRoleTables(rev)).toEqual(b);
    // On a full tie (both complete, same row count) the first-appearing part survives, so which slug name the table
    // keeps follows input order.
    const x = tbl('media_x', 'Media', res('S'));
    const y = tbl('media_y', 'Media', res('S'));
    expect(tables(canonicaliseRoleTables([...x, ...y]))).toEqual(['media_x']);
    expect(tables(canonicaliseRoleTables([...y, ...x]))).toEqual(['media_y']);
  });

  it('a split part duplicating another slug collapses; other role or die keeps both; complete beats incomplete', () => {
    const gun = fixture('gun', [...tbl('solo_you', 'Solo', res('B')), ...tbl('solo_gun', 'Solo', res('A')), ...tbl('solo_gun', 'Solo', res('B'))]);
    const g = canonicaliseRoleTables(gun);
    expect(tables(g)).toEqual(['solo_you', 'solo_gun']);
    expect(g).toHaveLength(12);

    const roles = fixture('roles', [...tbl('solo_t', 'Solo', res('A')), ...tbl('fixer_t', 'Fixer', res('A'))]);
    expect(canonicaliseRoleTables(roles)).toEqual(roles);
    const dice = fixture('dice', [...tbl('solo_t', 'Solo', res('A')), ...tbl('solo_u', 'Solo', res('A', 10), { die: 10 })]);
    expect(canonicaliseRoleTables(dice)).toEqual(dice);

    const partial = tbl('lawman_p', 'Lawman', res('A', 5));
    const full = tbl('lawman_f', 'Lawman', res('A'));
    const pf = fixture('partialFirst', [...partial, ...full]);
    expect(canonicaliseRoleTables(pf)).toEqual(full);
  });

  it('generic and malformed rows stay untouched and in place', () => {
    const generic = { table: 'personality', table_label: '[EXAMPLE] Personality', die: 10, roll_min: 1, roll_max: 1, result: '[EXAMPLE] g' };
    const badRole = { table: 'solo_ex', role: 'Wizard', die: 6, roll_min: 1, roll_max: 1, result: '[EXAMPLE] w' };
    const badDie = { table: 'solo_ex', role: 'Solo', die: 8, roll_min: 1, roll_max: 1, result: '[EXAMPLE] d' };
    const badRoll = { table: 'solo_ex', role: 'Solo', die: 6, roll_min: 'one', roll_max: 1, result: '[EXAMPLE] r' };
    const a = tbl('solo_ex', 'Solo', res('A'));
    const b = tbl('solo_ex', 'Solo', res('B'));
    const input = fixture('mixed', [generic, ...a, badRole, badDie, ...b, badRoll, 'not a row' as unknown as Row, null as unknown as Row]);
    const out = canonicaliseRoleTables(input);
    expect(out).toHaveLength(input.length);
    for (const i of [0, 7, 8, 15, 16, 17]) expect(out[i]).toBe(input[i]);
    expect(out.slice(9, 15).every(r => r.table === 'solo_ex__2')).toBe(true);
    expect(out.slice(1, 7).every((r, i) => r === input[1 + i])).toBe(true);
  });

  it('slug gate: prototype names and invalid slugs are never split or renamed', () => {
    for (const slug of ['constructor', 'toString', '__proto__', 'Bad-Slug']) {
      const input = [...tbl(slug, 'Solo', res('A')), ...tbl(slug, 'Solo', res('B'))];
      const out = canonicaliseRoleTables(input);
      expect(out).toHaveLength(12);
      expect(out.every((r, i) => r === input[i])).toBe(true);
    }
  });

  it('naming: a 64-char slug gets __2 within 64 chars; an existing x__2 makes the new part x__3; every name is valid', () => {
    const long = 'n'.repeat(64);
    const lo = canonicaliseRoleTables([...tbl(long, 'Nomad', res('A')), ...tbl(long, 'Nomad', res('B'))]);
    const second = lo[6].table as string;
    expect(second).toBe(`${'n'.repeat(61)}__2`);
    expect(second.length).toBe(64);

    const genericX2 = { table: 'rocker_x__2', table_label: '[EXAMPLE]', die: 6, roll_min: 1, roll_max: 1, result: '[EXAMPLE] g' };
    const g = fixture('existingGeneric', [genericX2, ...tbl('rocker_x', 'Rockerboy', res('A')), ...tbl('rocker_x', 'Rockerboy', res('B'))]);
    expect(tables(canonicaliseRoleTables(g))).toEqual(['rocker_x__2', 'rocker_x', 'rocker_x__3']);

    const r = fixture('existingRole', [...tbl('rocker_x', 'Rockerboy', res('A')), ...tbl('rocker_x', 'Rockerboy', res('B')), ...tbl('rocker_x__2', 'Medtech', res('C'))]);
    const ro = canonicaliseRoleTables(r);
    expect(tables(ro)).toEqual(['rocker_x', 'rocker_x__3', 'rocker_x__2']);
    for (const f of [lo, ro]) for (const row of f) expect(LIFEPATH_SLUG_RE.test(row.table as string)).toBe(true);
  });

  it('complexity: 1500 single-row parts (one slug, then 1500 slugs) pass through quickly; long results are cut first', () => {
    const one = Array.from({ length: 1500 }, (_, i) => ({ table: 'solo_many', role: 'Solo', die: 6, roll_min: 1, roll_max: 1, result: `[EXAMPLE] ${i}` }));
    let t = performance.now();
    const o1 = canonicaliseRoleTables(one);
    expect(performance.now() - t).toBeLessThan(1000);
    expect(o1.every((r, i) => r === one[i])).toBe(true);
    expect(o1).toHaveLength(1500);

    const many = one.map((r, i) => ({ ...r, table: `solo_s${i}` }));
    t = performance.now();
    const o2 = canonicaliseRoleTables(many);
    expect(performance.now() - t).toBeLessThan(1000);
    expect(o2.every((r, i) => r === many[i])).toBe(true);

    // results equal in their first 500 chars are one result: differing tails after 10 000 chars do not keep two tables
    const prefix = 'k'.repeat(10_000);
    const longA = tbl('netrunner_a', 'Netrunner', res('A').map((_, i) => `${prefix}a${i}`));
    const longB = tbl('netrunner_b', 'Netrunner', res('A').map((_, i) => `${prefix}b${i}`));
    expect(tables(canonicaliseRoleTables([...longA, ...longB]))).toEqual(['netrunner_a']);
  });

  it('iteration 3: a renamed row with an own __proto__ key keeps Object.prototype', () => {
    const rows = [...tbl('solo_p', 'Solo', res('A')), ...tbl('solo_p', 'Solo', res('B'))]
      .map(r => JSON.parse(JSON.stringify(r).replace(/^\{/, '{"__proto__":{"polluted":1},')) as Row);
    expect(Object.hasOwn(rows[6], '__proto__')).toBe(true);
    const out = canonicaliseRoleTables(rows);
    expect(out[6].table).toBe('solo_p__2');
    expect(Object.getPrototypeOf(out[6])).toBe(Object.prototype);
    expect(Object.hasOwn(out[6], '__proto__')).toBe(true);
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
  });

  it('iteration 3: a role change inside a slug splits; a d6 and a d10 part with the same label never rejoin', () => {
    const roles = fixture('roleChange', [...tbl('mix_t', 'Solo', res('A', 3)), ...tbl('mix_t', 'Nomad', res('B', 3, 4), { start: 4 })]);
    expect(canonicaliseRoleTables(roles).map(r => r.table)).toEqual([...Array(3).fill('mix_t'), ...Array(3).fill('mix_t__2')]);

    const dice = fixture('dieChange', [...tbl('tech_z', 'Tech', res('A'), { label: 'Same' }), ...tbl('tech_z', 'Tech', res('A', 10), { die: 10, label: 'Same' })]);
    const d = canonicaliseRoleTables(dice);
    expect(countOf(d, 'tech_z')).toBe(6);
    expect(countOf(d, 'tech_z__2')).toBe(10);
  });

  it('iteration 3: a 3-row incomplete fragment whose results sit at other positions of a distinct table is kept', () => {
    const main = tbl('medtech_m', 'Medtech', res('R'));
    const frag = tbl('medtech_f', 'Medtech', res('R', 3, 4));
    const input = fixture('fragOtherPos', [...main, ...frag]);
    expect(canonicaliseRoleTables(input)).toEqual(input);
  });

  it('iteration 3: a position the larger part lacks counts as not agreeing (2 of 4 is no strict majority)', () => {
    // larger (d10, complete): rolls 1-2, 3-4 printed as ranges, so it has no roll_min 2 or 4. The fragment's 4 results
    // all appear in it; positions 1 and 3 agree, 2 and 4 are lacking -> 2 of 4 agree -> kept (shared-only would collapse).
    const r = (n: number) => `[EXAMPLE] R result ${n}`;
    const row = (roll_min: number, roll_max: number, result: string) =>
      ({ table: 'fixer_l', table_label: '[EXAMPLE] L', role: 'Fixer', die: 10, roll_min, roll_max, result });
    const larger = [row(1, 2, r(1)), row(3, 4, r(3)), row(5, 5, r(2)), row(6, 6, r(4)), row(7, 7, r(7)), row(8, 8, r(8)), row(9, 9, r(9)), row(10, 10, r(10))];
    const frag = tbl('fixer_s', 'Fixer', [r(1), r(2), r(3), r(4)], { die: 10 });
    const input = fixture('lacksPos', [...larger, ...frag]);
    expect(canonicaliseRoleTables(input)).toEqual(input);
  });

  it('iteration 3: rejoin goes into the first earlier part that qualifies', () => {
    // parts of exec_q: A (1..3), B (1..3, agrees with A only at roll 1, other label), C (rolls 1 and 4): C agrees with A
    // and with B at roll 1, so it joins A (the first), adding roll 4; C's roll 1 is dropped.
    const p = (n: number) => `[EXAMPLE] P result ${n}`;
    const input = fixture('firstQualifying', [
      ...tbl('exec_q', 'Exec', [p(1), p(2), p(3)], { label: 'One' }),
      ...tbl('exec_q', 'Exec', [p(1), '[EXAMPLE] Q 2', '[EXAMPLE] Q 3'], { label: 'Two' }),
      ...tbl('exec_q', 'Exec', [p(1)], { label: 'Three' }),
      ...tbl('exec_q', 'Exec', ['[EXAMPLE] Z 4'], { label: 'Three', start: 4 }),
    ]);
    const out = canonicaliseRoleTables(input);
    expect(out).toHaveLength(7);
    expect(out.filter(r => r.table === 'exec_q').map(r => r.roll_min)).toEqual([1, 2, 3, 4]);
    expect(out.filter(r => r.table === 'exec_q__2').map(r => r.result)).toEqual([p(1), '[EXAMPLE] Q 2', '[EXAMPLE] Q 3']);
  });

  it('iteration 3: when the first part of slug x collapses, the next survivor is named x', () => {
    const input = fixture('firstCollapsed', [
      ...tbl('lawman_y', 'Lawman', res('R')),
      ...tbl('lawman_x', 'Lawman', res('R', 5), { label: 'One' }),
      ...tbl('lawman_x', 'Lawman', res('S'), { label: 'Two' }),
    ]);
    const out = canonicaliseRoleTables(input);
    expect(tables(out)).toEqual(['lawman_y', 'lawman_x']);
    expect(out.filter(r => r.table === 'lawman_x').map(r => r.result)).toEqual(res('S'));
  });

  it('iteration 3: string-roll parts are judged complete through coerced views', () => {
    // x: 6 numeric rows but roll 6 spans 6-7 (incomplete); y: the same results with string rolls, complete -> y kept
    const x = tbl('nomad_x', 'Nomad', res('R')).map((r, i) => (i === 5 ? { ...r, roll_max: 7 } : r));
    const y = tbl('nomad_y', 'Nomad', res('R')).map(r => ({ ...r, die: '6', roll_min: String(r.roll_min), roll_max: String(r.roll_max) }));
    const input = fixture('stringComplete', [...x, ...y]);
    expect(canonicaliseRoleTables(input)).toEqual(y);
  });

  it('#408: the retry names the same printed table with another slug and label -> one table after the merge', () => {
    const first = [...tbl('nomad_land', 'Nomad', res('land'), { label: '[EXAMPLE] On Land' }), ...tbl('nomad_air', 'Nomad', res('air'))];
    const retry = [...tbl('nomad_if_on_land', 'Nomad', res('land'), { label: '[EXAMPLE] If on Land' }), ...tbl('nomad_air', 'Nomad', res('air'))];
    const merged = mergeLifepathPasses(first as unknown as LifepathEntry[], retry as unknown as LifepathEntry[]) as unknown as Row[];
    expect(tables(merged)).toEqual(['nomad_land', 'nomad_air', 'nomad_if_on_land']);
    expect(tables(canonicaliseRoleTables(merged))).toEqual(['nomad_land', 'nomad_air']);
  });

  it('idempotence and copy-not-mutate over every fixture (deep-frozen input accepted)', () => {
    expect(Object.keys(FIXTURES).length).toBeGreaterThan(15);
    for (const [name, rows] of Object.entries(FIXTURES)) {
      const once = canonicaliseRoleTables(rows);
      expect(canonicaliseRoleTables(once), name).toEqual(once);
      const clone = structuredClone(rows);
      const frozen = deepFreeze(structuredClone(rows));
      expect(canonicaliseRoleTables(frozen), name).toEqual(once);
      expect(frozen, name).toEqual(clone);
      canonicaliseRoleTables(rows);
      expect(rows, name).toEqual(clone);
    }
  });
});
