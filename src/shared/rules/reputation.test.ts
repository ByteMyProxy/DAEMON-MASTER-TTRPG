// #625: Reputation as the book has it (Core PDF p.194). Invented deeds.
import { describe, it, expect } from 'vitest';
import {
  applyAward, eventText, mayReplace, readAward, readReputation, REPUTATION_ERRORS as E, reputationForGM, settleReputation, type Reputation, type ReputationAward,
} from './reputation.js';

const award = (level: number, over: Partial<ReputationAward> = {}): ReputationAward => ({ level, deed: 'new', negative: false, replace: false, correction: false, ...over });
const good: Reputation = { base: 5, deed: 'old' };
const bad: Reputation = { base: 5, deed: 'old', negative: true };

describe('applyAward', () => {
  it.each<[string, Reputation, ReputationAward, Reputation]>([
    ['a lower good deed changes nothing', good, award(4), good],
    ['nor does an equal one', good, award(5), good],
    ['a higher one replaces', good, award(6), { base: 6, deed: 'new' }],
    ['replace means nothing for a good deed', good, award(4, { replace: true }), good],
    ['a higher shameful deed replaces', good, award(6, { negative: true }), { base: 6, deed: 'new', negative: true }],
    ['a lower one does not by itself', good, award(3, { negative: true }), good],
    ['but does when the GM says so', good, award(3, { negative: true, replace: true }), { base: 3, deed: 'new', negative: true }],
    ['a lower shameful deed never replaces a worse one', bad, award(3, { negative: true, replace: true }), bad],
    ['a higher good deed clears a bad name', bad, award(6), { base: 6, deed: 'new' }],
    ['a lower one does not', bad, award(4), bad],
    ['a correction sets any level', good, award(2, { correction: true, deed: '' }), { base: 2 }],
    ['down to none, without a deed or a flag', bad, award(0, { correction: true, negative: true }), { base: 0 }],
  ])('%s', (_name, before, a, after) => {
    const r = applyAward(before, a);
    expect(r.current).toEqual(after);
    expect(r.replaced).toBe(after !== before);
  });

  it('the choice is offered exactly when it decides', () => {
    for (const before of [{ base: 0 }, good, bad]) {
      for (let level = 1; level <= 10; level += 1) {
        for (const negative of [false, true]) {
          const [no, yes] = [false, true].map((replace) => applyAward(before, award(level, { negative, replace })).replaced);
          expect(mayReplace(before, level, negative)).toBe(no !== yes);
        }
      }
    }
  });
});

describe('readAward', () => {
  it.each<[unknown, string]>([
    [null, E.INVALID], [[], E.INVALID], ['x', E.INVALID],
    [{ amount: 5, reason: 'x' }, E.INVALID], [{ level: 3, deed: 'x', extra: 1 }, E.INVALID],
    [{ level: 3, deed: 'x', negative: 'yes' }, E.INVALID], [{ level: 3, deed: 'x', replace: 1 }, E.INVALID],
    [{ deed: 'x' }, E.LEVEL], [{ level: 0, deed: 'x' }, E.LEVEL], [{ level: 11, deed: 'x' }, E.LEVEL], [{ level: 2.5, deed: 'x' }, E.LEVEL],
    [{ level: '3', deed: 'x' }, E.LEVEL], [{ level: NaN, deed: 'x' }, E.LEVEL], [{ level: -1, deed: 'x', correction: true }, E.LEVEL_CORRECTION],
    [{ level: 3 }, E.DEED], [{ level: 3, deed: '' }, E.DEED], [{ level: 3, deed: ' \u200b\u202e ' }, E.DEED], [{ level: 3, deed: 7 }, E.DEED],
    [{ level: 3, deed: 'x'.repeat(201) }, E.DEED],
    [JSON.parse('{"__proto__":{"level":3,"deed":"x"}}'), E.INVALID],
  ])('refuses %j', (raw, text) => expect(readAward(raw)).toBe(text));

  it('cleans the deed and fills in the flags; null is absent', () => {
    expect(readAward({ level: 3, deed: ' Saved\u202e a\nnomad ', negative: null })).toEqual({ level: 3, deed: 'Saved a nomad', negative: false, replace: false, correction: false });
    expect(readAward({ level: 3, deed: '😀'.repeat(200) })).toMatchObject({ deed: '😀'.repeat(200) });
    expect(readAward({ level: 0, correction: true })).toMatchObject({ level: 0, deed: '', correction: true });
  });
});

describe('what is stored', () => {
  it.each<[unknown, Reputation]>([
    [{ base: 12.5 }, { base: 10 }], [{ base: -3 }, { base: 0 }], [{ base: 2.5 }, { base: 3 }], [{ base: null }, { base: 0 }], [{ base: Infinity }, { base: 0 }], [null, { base: 0 }],
    [{ base: 4, deed: `a\u202e${'b'.repeat(300)}`, negative: true }, { base: 4, deed: `a${'b'.repeat(199)}`, negative: true }],
    [{ base: 4, deed: ' ', negative: 'true' }, { base: 4 }], [{ base: 0, deed: 'x', negative: true }, { base: 0 }],
  ])('reads %j', (raw, read) => expect(readReputation(raw)).toEqual(read));

  it('is put right in place, the rest left alone, whatever the file holds', () => {
    const state = { reputation: { base: 99, deed: 5, negative: false, faction_modifiers: { X: 2 }, events: [] }, other: 1 };
    settleReputation(state);
    expect(state).toEqual({ reputation: { base: 10, faction_modifiers: { X: 2 }, events: [] }, other: 1 });
    const damaged = (events: unknown) => { const s = { reputation: { base: 1, events } }; settleReputation(s); return s.reputation; };
    const event = { at: 't', reason: 'r', level: 1 };
    expect(damaged([null, event, 3, [event], 'x', { level: 2 }, { at: 1, reason: 'r' }, { ...event, level: 99 }, { ...event, level: 'x' }])).toEqual({ base: 1, events: [event] });
    expect(damaged(Array.from({ length: 60 }, (_, i) => ({ ...event, reason: `${i}` }))).events).toHaveLength(50);
    for (const events of [null, 'x', { 0: event }]) expect(damaged(events)).toEqual({ base: 1 });
    for (const odd of [null, undefined, 3, 'x', [], {}, { reputation: null }, { reputation: [] }, { reputation: 4 }]) {
      const copy = structuredClone(odd);
      settleReputation(odd);
      expect(odd).toEqual(copy);
    }
  });
});

it('the GM reads the newest five awards, no faction change, old delta or correction', () => {
  const events = [
    ...[1, 2, 3, 4, 5, 6].map((level) => ({ at: 't', reason: `deed ${level}`, level, replaced: true })),
    { at: 't', reason: 'f', amount: 2, faction: 'X' }, { at: 't', reason: 'old', amount: 1 },
    { at: 't', reason: '', level: 0, replaced: true, correction: true as const },
  ];
  expect(reputationForGM({ base: 6, events })).toMatchObject({ level: 6, deed: 'unknown', negative: false });
  expect(reputationForGM({ base: 6, events }).awards?.map((a) => a.level)).toEqual([6, 5, 4, 3, 2]);
  expect(reputationForGM({ base: 0, events: [] })).toEqual({ level: 0, negative: false });
});

it('history lines', () => {
  const e = { at: 't', reason: 'x' };
  expect([{ ...e, amount: 2 }, { ...e, amount: -1 }, { ...e, level: 4, negative: true as const, replaced: true }, { ...e, level: 2, replaced: false }, { ...e, level: 0, replaced: true, correction: true as const }].map(eventText))
    .toEqual(['+2', '-1', 'Level 4 (negative)', 'Level 2, no change', 'Level 0, corrected']);
});
