// #504: Charismatic Impact as a rule. Invented [EXAMPLE] data.
import { describe, expect, it } from 'vitest';
import {
  aboutFans, dislikes, impactDvs, impactForGM, impactLabel, impactQuery, impactResult, readGmImpact, readImpact, readImpactBlock,
} from './charismaticImpact.js';
import { SYN_ROLE_ABILITIES } from '../data/__fixtures__/syntheticCatalog.js';

const ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const WON = { act: 'win', audience: 'single' } as const;

it('the DV goes by the audience; with one of the three missing there is none (#252)', () => {
  expect(impactDvs(SYN_ROLE_ABILITIES)).toEqual({ single: { dv: 7 }, small: { dv: 11, up_to: 4 }, huge: { dv: 16 } });
  expect(impactDvs(SYN_ROLE_ABILITIES.filter((r) => r.kind !== 'impact' || r.audience !== 'huge'))).toBeNull();
  expect(impactDvs([])).toBeNull();
});

it('only hostile people and enemies actively dislike the character', () => {
  expect(['hostile', 'enemy', 'neutral', 'friendly', 'allied', undefined].map((relationship) => dislikes({ relationship }))).toEqual([true, true, false, false, false, false]);
});

describe('a request', () => {
  it('takes what, how many and one known person', () => {
    expect(readImpact(WON)).toEqual(WON);
    expect(readImpact({ act: 'favor', audience: 'single', npc_id: ID })).toEqual({ act: 'favor', audience: 'single', npc_id: ID });
    expect(readImpact({ ...WON, npc: '  [EXAMPLE]  Ada ' })).toEqual({ ...WON, npc: '[EXAMPLE] Ada' });
    expect(readImpact({ ...WON, npc: 'x'.repeat(300) })?.npc).toHaveLength(100);
  });
  it.each<[string, unknown]>([
    ['nothing', null], ['a list', [WON]], ['another field', { ...WON, dv: 1 }], ['another act', { ...WON, act: 'charm' }], ['no audience', { act: 'win' }],
    ['an inherited act', Object.assign(Object.create({ act: 'win' }), { audience: 'single' })], ['a person in a crowd', { act: 'win', audience: 'small', npc_id: ID }],
    ['a person by both', { ...WON, npc_id: ID, npc: 'Ada' }], ['a bad id', { ...WON, npc_id: 'ada' }], ['an empty name', { ...WON, npc: ' \u200b ' }], ['a name that is none', { ...WON, npc: 7 }],
  ])('refuses %s', (_what, raw) => { expect(readImpact(raw)).toBeNull(); });

  it('of the GM loses an unusable name, not itself', () => {
    expect(readGmImpact({ act: 'Win', audience: ' SINGLE', npc: 'Ada', extra: 1, npc_id: ID })).toEqual({ ...WON, npc: 'Ada' });
    expect(readGmImpact({ ...WON, npc: {} })).toEqual(WON);
    expect(readGmImpact({ act: 'favor', audience: 'huge', npc: 'Ada' })).toEqual({ act: 'favor', audience: 'huge' });
    for (const bad of [null, 'win', { act: 'win' }, { act: 'x', audience: 'single' }]) expect(readGmImpact(bad)).toBeNull();
  });
});

it('the block in the chat is rebuilt: no free text, and only somebody who was to be won can dislike', () => {
  expect(readImpactBlock({ ...WON, npc_id: ID, dislikes: true, name: '<b>', dv: 3 })).toEqual({ ...WON, npc_id: ID, dislikes: true });
  expect(readImpactBlock({ act: 'favor', audience: 'single', npc_id: 'x', dislikes: true })).toEqual({ act: 'favor', audience: 'single' });
  expect(readImpactBlock({ act: 'win', audience: 'huge', npc_id: ID })).toEqual({ act: 'win', audience: 'huge' });
  for (const bad of [null, [], { act: 'win' }, 'win']) expect(readImpactBlock(bad)).toBeNull();
});

it('the texts say what and how many, and what came of it', () => {
  expect(impactLabel({ act: 'favor', audience: 'small' })).toBe('Charismatic Impact: a favor from a small group');
  expect(impactLabel(WON)).toMatch(/^[a-zA-Z0-9 :+\-(),.!?']{1,80}$/); // the chat route takes it
  expect(impactResult({ act: 'win', dislikes: true }, false, 'Ada')).toBe('Ada dislikes the character and cannot be won over.');
  expect([impactResult(WON, true), impactResult(WON, true, 'Ada'), impactResult(WON, false)]).toEqual(['They are fans now.', 'Ada is a fan now.', 'They are not won over.']);
  expect(impactResult({ act: 'favor' }, false)).toContain('for a week');
});

describe('for the GM', () => {
  const gains = (n: number) => Array.from({ length: n }, () => ({}));
  it('only of somebody who is a Rockerboy too, with the DVs of the book when they are known', () => {
    const two = { role: 'Solo', role_ability_rank: 1, role_ranks: [{ role: 'Rockerboy', gains: gains(5) }, { role: 'Solo', gains: gains(1) }] };
    expect(impactForGM(two, SYN_ROLE_ABILITIES)).toMatchObject({ rank: 5, dv_by_audience: { single: 7, small: 11, huge: 16 } });
    const bare = impactForGM({ role: 'Rockerboy', role_ability_rank: 4 }, [])!;
    expect(bare).not.toHaveProperty('dv_by_audience');
    expect(bare.rules).toContain('with the "dv" from the rulebook');
    expect(impactForGM({ role: 'Solo', role_ability_rank: 4 }, SYN_ROLE_ABILITIES)).toBeUndefined();
    expect(impactForGM({ role: 'Rockerboy' }, SYN_ROLE_ABILITIES)).toBeUndefined();
  });
  it('looks the ranks up when a message is about fans or names one', () => {
    expect(impactQuery(5)).toContain('rank 5');
    for (const m of ['I ask my fans', 'Do me a favour?', 'We play a GIG', 'Charismatic Impact: win over']) expect(aboutFans(m, []), m).toBe(true);
    expect(aboutFans('I ask ada for the good bottle', ['Ada'])).toBe(true);
    for (const m of ['I open the door', 'a fantastic figurine']) expect(aboutFans(m, ['Bo', ' ', '']), m).toBe(false);
  });
});
