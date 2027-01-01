// #610 (Core PDF p.355, p.360): external Linear Frames. Invented [EXAMPLE] numbers and names; the foundations are structural names.
import { describe, expect, it } from 'vitest';
import { makeCyberwareLookup, type CyberwareRowInput } from './cyberwareInstall.js';
import { effectiveBody } from '../rules/derived.js';
import { FRAME_ERRORS, frameEffect, frameLine, readFrame, wornFrames } from './linearFrame.js';

const text = (o: { raise?: string; cap?: string; vitals?: string; plugs?: string } = {}) => [
  '[EXAMPLE] A tin suit', o.raise ?? "User increases their BODY to 9 while plugged into the frame", o.cap ?? "This cannot increase the user's BODY to 10 or higher",
  o.vitals ?? "This increase in BODY does not increase the user's HP or change their Death Save", o.plugs ?? 'Requires 2 installation of Interface Plugs to operate'].filter((s) => s !== '').join('.\n') + '.';

describe('readFrame', () => {
  it('reads BODY and the sets of plugs', () => {
    expect(readFrame(text())).toEqual({ body: 9, plugs: 2 });
    expect(readFrame(text({ plugs: 'Requires one installation of Interface Plugs to operate', cap: '' }))).toEqual({ body: 9, plugs: 1 });
    expect(readFrame(text({ cap: "This cannot raise the user\u2019s BODY above 9" }))).toEqual({ body: 9, plugs: 2 });
  });
  it.each([
    ['no raise', { raise: '' }], ['no plugs', { plugs: '' }], ['nothing of HP', { vitals: '' }], ['an implant', { vitals: "This increase in BODY changes a Character's HP and Death Save" }],
    ['not plugged in', { raise: 'User increases their BODY to 9' }], ['a negated raise', { raise: 'User never increases their BODY to 9 while plugged into the frame' }],
    ['two raises', { raise: 'User increases their BODY to 9 while plugged in. User increases their BODY to 7 while plugged in' }],
    ['two counts of plugs', { plugs: 'Requires 1 installation of Interface Plugs. Requires 2 installations of Interface Plugs' }],
    ['a cap below the value', { cap: "This cannot increase the user's BODY to 9 or higher" }], ['an unclear cap', { cap: "This cannot increase the user's BODY to 10" }],
    ['too much BODY', { raise: 'User increases their BODY to 21 while plugged in', cap: '' }], ['a word that is no number', { plugs: 'Requires many installations of Interface Plugs' }], ['no sets', { plugs: 'Requires 0 installations of Interface Plugs' }],
  ])('%s is no frame', (_, o) => expect(readFrame(text(o))).toBeNull());
  it('takes any value and stays quick on a hostile text', () => {
    for (const v of [undefined, null, 5, {}, '']) expect(readFrame(v)).toBeNull();
    const start = performance.now();
    for (const s of ['BODY to 9 while ', "increases their BODY to ", 'requires 1 installation of ', 'cannot increase ']) expect(readFrame(s.repeat(5000))).toBeNull();
    expect(performance.now() - start).toBeLessThan(200);
  });
});

const lookup = makeCyberwareLookup([
  { name: 'Neural Link', type: 'neuralware', foundational: true, slots_provided: 5 },
  { name: 'Interface Plugs', type: 'neuralware', requires: 'Neural Link', description: 'Multiple installations allow user to be plugged into multiple things at the same time.' },
]);
const row = (id: string, item_name: string, more: Partial<CyberwareRowInput> = {}): CyberwareRowInput => ({ id, item_name, item_data: '{}', equipped: 1, slot: null, acquired_at: '2026-01-01T00:00:00.000Z', item_category: 'cyberware', ...more });
const suit = (id: string, more: Partial<CyberwareRowInput> = {}, name = 'Suit 2') => row(id, name, { item_category: 'gear', ...more });
const body = (sets: number, out = false) => [row('k', 'Neural Link', out ? { item_data: '{"shorted":{}}' } : {}), ...Array.from({ length: sets }, (_, i) => row(`p${i}`, 'Interface Plugs'))];
const textOf = (r: CyberwareRowInput) => text({ plugs: `Requires ${r.item_name.slice(-1)} installations of Interface Plugs`, raise: `User increases their BODY to ${r.item_name.endsWith('1') ? 7 : 9} while plugged in` });
const worn = (rows: CyberwareRowInput[], inUse = 0) => wornFrames(rows, lookup, textOf, inUse).map((f) => [f.id, f.working ? f.body : f.problem]);

describe('wornFrames', () => {
  it('works with enough working sets of plugs', () => {
    expect(worn([...body(2), suit('f')])).toEqual([['f', 9]]);
    expect(worn([...body(1), suit('f')])).toEqual([['f', FRAME_ERRORS.NO_PLUGS]]);
    expect(worn([...body(2, true), suit('f')])).toEqual([['f', FRAME_ERRORS.NO_PLUGS]]);
    expect(worn([suit('f')])).toEqual([['f', FRAME_ERRORS.NO_PLUGS]]);
  });
  it('a cyberdeck in a run takes a set; the reason is the one that helps', () => {
    expect(worn([...body(2), suit('f')], 1)).toEqual([['f', FRAME_ERRORS.PLUGS_IN_USE]]);
    expect(worn([...body(3), suit('f')], 1)).toEqual([['f', 9]]);
    expect(worn([...body(1), suit('f')], 1)).toEqual([['f', FRAME_ERRORS.NO_PLUGS]]);
    expect(worn([...body(1), suit('f', { item_data: '{"shorted":{}}' })], 1)).toEqual([['f', FRAME_ERRORS.SHORTED]]);
  });
  it('only what is worn, and of two the older one', () => {
    expect(worn([...body(2), suit('f', { equipped: 0 })])).toEqual([]);
    expect(worn([...body(2), suit('f', { item_category: 'weapons' })])).toEqual([]);
    const two = [...body(1), suit('b', {}, 'Suit 1'), suit('a')];
    expect(worn(two)).toEqual([['a', FRAME_ERRORS.NO_PLUGS], ['b', FRAME_ERRORS.ONE]]);
    expect(worn(two.slice(0, -1))).toEqual([['b', 7]]);
    expect(worn([...body(2), suit('a', { acquired_at: '2026-02-01T00:00:00.000Z' }), suit('b', {}, 'Suit 1')])).toEqual([['b', 7], ['a', FRAME_ERRORS.ONE]]);
  });
  it('the highest BODY counts, and the own one is never lowered', () => {
    const effect = frameEffect(wornFrames([...body(2), suit('f')], lookup, textOf, 0)[0]);
    expect([effectiveBody(4, effect), effectiveBody(12, effect), effectiveBody(4, [{ kind: 'set', value: 11 }, ...effect]), effectiveBody(4, [{ kind: 'add', value: 2 }, ...effect])]).toEqual([9, 12, 11, 9]);
    expect([frameEffect(null), frameEffect(wornFrames([suit('f')], lookup, textOf, 0)[0])]).toEqual([[], []]);
  });
  it('says what it takes', () => {
    expect(frameLine(wornFrames([...body(2), suit('f')], lookup, textOf, 0)[0])).toContain('BODY 9. It takes 2 sets of Interface Plugs');
    expect(frameLine(wornFrames([suit('f')], lookup, textOf, 0)[0])).toContain(FRAME_ERRORS.NO_PLUGS);
  });
});
