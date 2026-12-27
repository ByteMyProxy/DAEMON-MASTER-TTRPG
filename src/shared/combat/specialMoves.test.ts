// #527: the rule of the Special Moves and the log it reads. Invented numbers.
import { describe, expect, it } from 'vitest';
import { MOVE_ERRORS, SPECIAL_MOVE_IDS, moveProblem, readTurnLog, turnOver, withFaced, withHit, withUsed, type MoveContext, type SpecialMoveId } from './specialMoves.js';
import { SYN_SPECIAL_MOVES } from '../data/__fixtures__/syntheticCatalog.js';

const empty = readTurnLog(null, 3);
const both = withHit(withHit(empty, 't', 'melee'), 't', 'martial_arts');
const ready: Record<SpecialMoveId, Partial<MoveContext>> = {
  armor_breaking: { log: both }, bone_breaking: {}, pressure_point: {}, flying_kick: { moved: true }, counter_throw: { log: withFaced(empty, 't', true) }, grab_escape: { log: both, heldBy: 't' },
};
const say = (move: SpecialMoveId, more: Partial<MoveContext> = {}) => moveProblem(move, {
  row: SYN_SPECIAL_MOVES.find((r) => r.move === move), level: 1, stat: 9, log: empty, target: { id: 't', defense: false }, heldBy: null, canMove: true, moved: false, ...ready[move], ...more,
});

describe('moveProblem', () => {
  it.each(SPECIAL_MOVE_IDS)('%s: works when everything is there, and needs its row, its form and a Turn that counts', (move) => {
    expect(say(move)).toBeNull();
    expect(say(move, { row: undefined })).toBe(MOVE_ERRORS.NO_ROW);
    expect(say(move, { level: 0 })).toBe(MOVE_ERRORS.NO_FORM);
    const counts = ['armor_breaking', 'counter_throw', 'grab_escape'].includes(move);
    expect(say(move, { log: null })).toBe(counts ? MOVE_ERRORS.NO_TURNS : null);
    expect(say(move, { log: withUsed(ready[move].log ?? empty, move) })).toBe(counts ? MOVE_ERRORS.USED : null);
    expect(say(move, { target: { id: 't', defense: true } })).toBe(['counter_throw', 'grab_escape', 'flying_kick'].includes(move) ? MOVE_ERRORS.DEFENSE : null);
  });

  it('asks for the STAT as it is, and for the hits on this very target', () => {
    expect([say('bone_breaking', { stat: 4 }), say('bone_breaking', { stat: 3 }), say('bone_breaking', { stat: null }), say('flying_kick', { stat: 3 })]).toEqual([null, MOVE_ERRORS.STAT, MOVE_ERRORS.NO_STAT, MOVE_ERRORS.STAT]);
    expect([say('flying_kick', { moved: false }), say('flying_kick', { canMove: false })]).toEqual([MOVE_ERRORS.NOT_MOVED, MOVE_ERRORS.CANNOT_MOVE]);
    expect(say('armor_breaking', { log: withHit(withHit(empty, 't', 'melee'), 'other', 'martial_arts') })).toBe(MOVE_ERRORS.COMBO);
    expect(say('armor_breaking', { log: withHit(withHit(empty, 't', 'martial_arts'), 't', 'brawling') })).toBe(MOVE_ERRORS.COMBO);
    expect(say('grab_escape', { heldBy: 'other' })).toBe(MOVE_ERRORS.NOT_HELD);
    expect(say('grab_escape', { log: withHit(empty, 't', 'melee') })).toBe(MOVE_ERRORS.TWO_HITS);
    expect(say('counter_throw', { log: withFaced(empty, 'other', true) })).toBe(MOVE_ERRORS.NOT_DODGED);
    expect(say('counter_throw', { log: withFaced(withFaced(withFaced(empty, 'other', false), 't', true), 't', true) })).toBe(MOVE_ERRORS.NOT_DODGED);
  });
});

describe('the log of a Turn', () => {
  it('keeps hits and tries for its Round only, and what was faced until the Turn is over', () => {
    const log = withUsed(withFaced(both, 'x', true), 'armor_breaking');
    const stored = JSON.stringify(log);
    expect(readTurnLog(stored, 3)).toEqual(log);
    expect(readTurnLog(stored, 4)).toEqual({ round: 4, hits: [], used: [], faced: { hit: false, dodged: ['x'] } });
    expect(turnOver(log)).toEqual({ ...log, faced: { hit: false, dodged: [] } });
  });

  it('reads anything else as nothing, and never grows', () => {
    for (const bad of [null, 7, '', '[]', '{', '{"round":3,"hits":7,"used":"x","faced":[]}', '{"round":3,"hits":[null,{"target":"a"},{"target":"a","kind":"ranged"},{"target":7,"kind":"melee"}],"used":["moonwalk",null],"faced":{"hit":1,"dodged":[7,""]}}']) {
      expect(readTurnLog(bad, 3), String(bad)).toEqual(empty);
    }
    let log = empty;
    for (let i = 0; i < 60; i++) log = withFaced(withHit(log, 't', 'melee'), `id-${i}`, true);
    expect([log.hits.length, log.faced.dodged.length]).toEqual([8, 30]);
    expect(log.faced.dodged).toContain('id-59');
  });
});
