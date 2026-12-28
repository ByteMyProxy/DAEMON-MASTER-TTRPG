// #626: the rule and the readers of Facedowns (Core PDF p.194-195). Invented names.
import { describe, expect, it } from 'vitest';
import {
  addFear, bindRow, facedownForGM, facedownText, fearText, isAfraid, openChoice, facedownView, outcomeOf, readFacedownCall, readFacedowns, signedReputation, withoutFacedownCalls,
  FACEDOWN_LIMITS, type Facedown, type Fear,
} from './facedown.js';

const fear = (more: Partial<Fear> = {}): Fear => ({ id: 'f', by: 'player', name: '[EXAMPLE] Boss', at: '2026-01-02T00:00:00Z', ...more });
const roll = (total: number, more: object = {}) => ({ cool: 5, reputation: 2, modifier: 0, total, applied_modifiers: [], d10Roll: total - 7, ...more });
const lost: Facedown = { id: 'x', name: '[EXAMPLE] Boss', player: roll(10, { reputation: -2 }), opponent: roll(12), outcome: 'npc', at: '2026-01-02T00:00:00Z', fear_id: 'f' };
const fence = (json: string) => `Hello.\n<!--FACEDOWN\n${json}\nFACEDOWN-->`;

describe('the rule', () => {
  it('a tie is nobody\'s; cowardice counts as a negative number', () => {
    expect([outcomeOf(9, 9), outcomeOf(10, 9), outcomeOf(8, 9)]).toEqual(['tie', 'player', 'npc']);
    expect([signedReputation({ base: 4 }), signedReputation({ base: 4, negative: true }), Object.is(signedReputation({ base: 0, negative: true }), 0)]).toEqual([4, -4, true]);
  });

  it('one entry for a pair and direction; at most so many', () => {
    const both = addFear([fear()], fear({ id: 'g', by: 'npc' }));
    expect(both.map((f) => f.id)).toEqual(['f', 'g']);
    expect(addFear(both, fear({ id: 'h', backed_down: true })).map((f) => f.id)).toEqual(['g', 'h']);
    const many = Array.from({ length: 60 }, (_, i) => i).reduce<Fear[]>((list, i) => addFear(list, fear({ id: `${i}`, name: `[EXAMPLE] ${i}` })), []);
    expect([many.length, many[0].id]).toEqual([FACEDOWN_LIMITS.fears, '10']);
  });

  it('in a fight only the row counts; a record wins over a name when somebody comes in', () => {
    const rows = new Set(['r1', 'r2']);
    expect(bindRow([fear({ row: 'old' })], { row: 'r2', name: '[example] boss' }, rows)[0].row).toBe('r2');
    expect(bindRow([fear({ row: 'r1' })], { row: 'r2', name: '[EXAMPLE] Boss' }, rows)[0].row).toBe('r1');
    expect(bindRow([fear({ npc_id: 'n' })], { row: 'r2', npc_id: 'm', name: '[EXAMPLE] Boss' }, rows)[0].row).toBeUndefined();
    // Two of one name: the next of that name gets the second, a record goes before a name
    const two = [fear({ id: 'a', row: 'x' }), fear({ id: 'b', row: 'y', npc_id: 'n' }), fear({ id: 'c', by: 'npc', row: 'y' })];
    const first = bindRow(two, { row: 'r1', name: '[EXAMPLE] Boss' }, rows);
    expect(first.map((f) => f.row)).toEqual(['r1', 'y', 'r1']);
    expect(bindRow(first, { row: 'r1', name: '[EXAMPLE] Boss' }, rows)).toEqual(first);
    expect(bindRow(first, { row: 'r2', name: '[EXAMPLE] Boss' }, rows).map((f) => f.row)).toEqual(['r1', 'r2', 'r1']);
    expect(bindRow(two, { row: 'r1', npc_id: 'n', name: '[EXAMPLE] Boss' }, rows).map((f) => f.row)).toEqual(['x', 'r1', 'r1']);
    expect([isAfraid([{ by: 'a', of: 'b' }], 'a', ['c', 'b']), isAfraid([{ by: 'a', of: 'b' }], 'b', ['a']), isAfraid(undefined, 'a', ['b'])]).toEqual([true, false, false]);
  });
});

describe('the readers', () => {
  it('take the call of the GM apart and leave out what is no number of the book', () => {
    expect(readFacedownCall(fence('{"opponent":"[EXAMPLE]\\u202e Boss","cool":6,"reputation":-4,"total":99}'))).toEqual({ opponent: '[EXAMPLE] Boss', cool: 6, reputation: -4 });
    expect(readFacedownCall(fence('{"opponent":"B","cool":21,"reputation":"3"}'))).toEqual({ opponent: 'B' });
    for (const bad of ['{}', '{"opponent":5}', '{"opponent":" "}', '[]', 'x']) expect(readFacedownCall(fence(bad))).toBeNull();
    expect(withoutFacedownCalls(fence('{"opponent":"B"}'))).not.toContain('FACEDOWN');
  });

  it('what is stored is read back; anything else is nothing', () => {
    const state = { fears: [fear({ row: 'r', npc_id: 'n', backed_down: true })], last: lost, done: { message_id: 'm', at: 'x' }, decided: ['r'] };
    expect(readFacedowns(JSON.stringify(state))).toEqual(state);
    for (const bad of [null, undefined, '', 'x', '[]', '5', '{"fears":{},"last":[],"done":5,"decided":"r"}', '{"fears":[{"id":"f"}],"last":{"id":"x","outcome":"player"}}']) expect(readFacedowns(bad)).toEqual({ fears: [] });
    const odd = { ...lost, name: 'x'.repeat(500), extra: 1, player: { ...lost.player, applied_modifiers: [null, { source: 'fear', label: 'Fear', value: -2 }, { source: 'x', label: 'y', value: 1 }] } };
    const { last } = readFacedowns(JSON.stringify({ last: odd }));
    expect(last).toMatchObject({ name: 'x'.repeat(100), player: { applied_modifiers: [{ source: 'fear', label: 'Fear', value: -2 }] } });
    expect(last).not.toHaveProperty('extra');
    expect(facedownText(last!)).toContain('Fear -2');
    const many = Array.from({ length: 51 }, (_, i) => `r${i}`);
    expect(readFacedowns(JSON.stringify({ decided: many })).decided).toEqual(many.slice(1)); // the newest stay decided
  });
});

describe('the words', () => {
  it('say both rolls and what holds the loser back', () => {
    expect(facedownText(lost)).toBe('Facedown: You 10 (COOL 5 - 2 Reputation, die 3) vs [EXAMPLE] Boss 12 (COOL 5 + 2 Reputation, die 5). [EXAMPLE] Boss wins');
    expect(facedownText({ ...lost, outcome: 'tie' })).toContain('A tie: nothing happens');
    expect(fearText(fear())).toBe('You lost a Facedown to [EXAMPLE] Boss: -2 on your Actions against them until you have defeated them once.');
    expect(fearText(fear({ by: 'npc' }))).toBe('[EXAMPLE] Boss lost a Facedown to you: -2 on their Actions against you until they have defeated you once.');
    expect(fearText(fear({ backed_down: true }))).toContain('You backed down from [EXAMPLE] Boss.');
  });

  it('the choice is open for a player who lost and has said nothing; the GM hears of a late choice too', () => {
    const view = (last: Facedown, fears = [fear()]) => facedownView({ fears, last });
    expect(openChoice(view(lost, []))).toBeNull(); // they defeated them meanwhile
    expect([openChoice(view(lost)), openChoice(view({ ...lost, choice: 'stand' })), openChoice(view({ ...lost, outcome: 'player' })), openChoice(undefined)]).toEqual([lost, null, null, null]);
    const since = '2026-01-03T00:00:00Z';
    expect(facedownForGM({ fears: [], last: lost }, since)).toBeUndefined();
    expect(facedownForGM({ fears: [], last: { ...lost, choice: 'back_down', chosen_at: '2026-01-04T00:00:00Z' } }, since)).toEqual({
      last: { opponent: '[EXAMPLE] Boss', player_total: 10, opponent_total: 12, winner: 'opponent', loser: 'character', choice: 'back_down' },
    });
    const won: Facedown = { ...lost, outcome: 'player' };
    expect(facedownForGM({ fears: [fear({ by: 'npc' })], last: won }, undefined)).toMatchObject({ last: { loser: '[EXAMPLE] Boss', choice: 'yours to say' } });
    expect(facedownForGM({ fears: [], last: won }, undefined)).toMatchObject({ last: { choice: 'not said: stands firm' } });
    // The GM's own choice is no news to the GM
    expect(facedownForGM({ fears: [], last: { ...won, choice: 'stand', chosen_at: '2026-01-04T00:00:00Z' } }, since)).toBeUndefined();
  });
});
