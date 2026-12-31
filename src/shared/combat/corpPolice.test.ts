// #640: the Corporate police of a fight (Core Rulebook PDF p.418). Every row here is invented; only the title they are found by is the book's.
import { describe, expect, it } from 'vitest';
import {
  NOBODY_READY, POLICE_GM_BYTES, POLICE_LIMITS, policeCall, policeDue, policeForGM, policeGroups, policeHere, policeRow, policeView, readPolice, type PoliceCall,
} from './corpPolice.js';
import type { EncounterCatalog } from './encounters.js';
import { fitsPrompt } from '../utils/promptBytes.js';
import { SYN_ENCOUNTERS, SYN_MEDICAL, SYN_NET_ARCHITECTURE, SYN_STAT_BLOCKS, SYNTHETIC_CORE } from '../data/__fixtures__/syntheticCatalog.js';
import type { EncounterRow } from '../types/gamedata.js';

const CATALOG = {
  blocks: SYN_STAT_BLOCKS, medical: SYN_MEDICAL, defenses: SYN_NET_ARCHITECTURE,
  weapons: SYNTHETIC_CORE.weapons, armor: SYNTHETIC_CORE.armor, cyberware: SYNTHETIC_CORE.cyberware, skills: SYNTHETIC_CORE.skills,
} as unknown as EncounterCatalog;
const row = (table: EncounterRow['table'], more: Partial<EncounterRow> = {}): EncounterRow => ({
  name: `${table} 6-11: Corporate Guards`, table, from: 6, to: 11, title: 'Corporate Guards', text: '[EXAMPLE] Two guards with whistles.', groups: [{ block: 'Dock Rowdys', size: { count: 2 } }], ...more,
});
const ID = '11111111-1111-4111-8111-111111111111';

describe('the count', () => {
  it.each([[1, 2], [10, 11]])('%i whole Rounds after the fight broke out is Round %i', (roll, round) => { expect(policeCall(roll)).toEqual({ round }); });
  it('runs from Round 1 on, and out once', () => {
    const call = policeCall(2);
    expect([null, 1, 2, 3, 4].map((r) => policeDue(call, r))).toEqual([false, false, false, true, true]);
    expect(policeDue(policeHere(call, 3, [ID], []), 4)).toBe(false);
    expect(policeDue(null, 5)).toBe(false);
  });
});

describe('who they are', () => {
  it('is the entry of the table with their title, however it is written', () => {
    const [day, night] = [row('daytime'), row('midnight', { title: 'corporate  GUARDS', text: '[EXAMPLE] Night.' })];
    const rows = [...SYN_ENCOUNTERS, day, night];
    expect([policeRow(rows, 'daytime'), policeRow(rows, 'midnight'), policeRow(rows, 'evening')]).toEqual([day, night, undefined]);
  });
  it('takes the name of the entry when a group has none of its own', () => {
    const { specs, left } = policeGroups(row('daytime', { groups: [{ block: 'Dock Rowdys', size: { count: 2 } }, { block: 'Rust Captain', name: 'Chief', size: { count: 1 } }, { block: 'Nobody Known', size: { count: 1 } }] }), CATALOG);
    expect(specs.map((s) => s.name)).toEqual(['Corporate Guards', 'Chief']);
    expect(left).toEqual(['Nobody Known (not in the catalog): 1']);
  });
  it('is nobody the app knows without the entry', () => { expect(policeGroups(undefined, CATALOG)).toEqual({ specs: [], left: [] }); });
});

describe('what is stored', () => {
  const here = (more: object = {}) => ({ round: 3, here: { round: 3, ids: [ID], left: [], ...more } });
  it('reads back', () => {
    for (const c of [{ round: 2 }, { round: 11 }, here(), here({ round: 7, left: ['x'] })]) expect(readPolice(JSON.stringify(c))).toEqual(c);
    expect(readPolice(JSON.stringify({ ...here(), evil: 1, here: { ...here().here, evil: 1 } }))).toEqual(here());
  });
  it.each<[string, unknown]>([
    ['nothing', null], ['no JSON', '{'], ['a list', '[]'], ['Round 1', { round: 1 }], ['Round 12', { round: 12 }], ['half a Round', { round: 2.5 }], ['text', { round: '3' }],
    ['a Round before', here({ round: 2 })], ['an unsafe Round', here({ round: 2 ** 60 })], ['no list', here({ left: 'x' })], ['no id', here({ ids: [1] })], ['too many', here({ ids: Array(31).fill(ID) })],
    ['too many lines', here({ left: Array(POLICE_LIMITS.lines + 1).fill('x') })], ['a long line', here({ left: ['x'.repeat(POLICE_LIMITS.line + 1)] })], ['an empty line', here({ left: [''] })], ['here as text', { round: 3, here: 'x' }],
    ['an inherited key', '{"__proto__":{"round":3}}'],
  ])('is nothing with %s', (_what, value) => { expect(readPolice(typeof value === 'string' || value === null ? value : JSON.stringify(value))).toBeNull(); });
  it('is never more than can be read', () => {
    const call = policeHere(policeCall(1), 2, Array.from({ length: 30 }, () => ID), Array.from({ length: 40 }, () => '𝄞'.repeat(1000)));
    expect(readPolice(JSON.stringify(call))).toEqual(call);
    expect(call.here!.left).toHaveLength(POLICE_LIMITS.lines);
  });
  it('always has somebody: on the board, or named', () => {
    expect(policeHere(policeCall(1), 2, [], []).here!.left).toEqual([NOBODY_READY]);
    expect(policeHere(policeCall(1), 2, [], ['']).here!.left).toEqual([NOBODY_READY]);
    expect(policeHere(policeCall(1), 2, [ID], []).here!.left).toEqual([]);
  });
});

describe('what is told', () => {
  it('is nothing to the player before they are here, and never the number', () => {
    expect([policeView(null), policeView({ round: 7 })]).toEqual([undefined, undefined]);
    expect(policeView(policeHere({ round: 7 }, 8, [ID], ['a chief']))).toEqual({ since: 8, left: ['a chief'] });
  });
  it('is to the GM that they are on their way, not when', () => {
    expect(policeForGM(null)).toBeUndefined();
    const told = JSON.stringify(policeForGM({ round: 7 }));
    expect(told).toContain('on their way');
    expect(told).not.toMatch(/\d/);
  });
  it('is then since when, what they want, and whom the player has to add', () => {
    expect(policeForGM(policeHere({ round: 3 }, 3, [ID], []))).toEqual({ here_since_round: 3, they_want: expect.stringContaining('weapon') as unknown });
    expect(policeForGM(policeHere({ round: 3 }, 3, [], ['a chief']))).toMatchObject({ not_on_the_board: ['a chief'] });
  });
  it('has no markup and nothing invisible in its lines', () => {
    expect(policeHere({ round: 3 }, 3, [], ['a <b>\u200bchief\n: 1', ' \u200b']).here!.left).toEqual(['a  b chief : 1']);
  });
  it('keeps its size', () => {
    const full: PoliceCall = policeHere({ round: 3 }, 3, [], Array.from({ length: 24 }, () => '"'.repeat(400)));
    const told = policeForGM(full);
    expect(fitsPrompt(told, POLICE_GM_BYTES)).toBe(true);
    expect(told).toMatchObject({ here_since_round: 3, more: true });
    const some = policeForGM(policeHere({ round: 3 }, 3, [], Array.from({ length: 24 }, () => 'x'.repeat(300)))) as { not_on_the_board: string[] };
    expect(some.not_on_the_board.length).toBeGreaterThan(3);
  });
});
