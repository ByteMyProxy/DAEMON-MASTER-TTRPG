// #555 (Core PDF p.345, p.348, FAQ p.6): cyberware an EMP put out of order for a minute. Invented [EXAMPLE] rows under the
// structural names.
import { describe, it, expect } from 'vitest';
import { ROUNDS_PER_MINUTE } from '../combat/rules.js';
import { inventoryBodyEffects } from './bodyEffects.js';
import { catalogItemJson } from './catalogItemJson.js';
import { readShorted, settledShorted } from './cyberwareCondition.js';
import { foundationSlotSummary, makeCyberwareLookup, readCyberware, type CyberwareRowInput } from './cyberwareInstall.js';

const lookup = makeCyberwareLookup([
  { name: 'Cyberarm', type: 'cyberlimbs', foundational: true, slots_provided: 4, limb_type: 'arm' },
  { name: 'Cybereye', type: 'cyberoptics', foundational: true, slots_provided: 3 },
  { name: 'MultiOptic Mount', type: 'borgware', description: '[EXAMPLE] The wearer can mount up to 5 additional Cybereyes on it.' },
  { name: '[EXAMPLE] Paired Lens', type: 'cyberoptics', requires: 'Cybereye', paired: true },
  { name: '[EXAMPLE] Tool', type: 'cyberlimbs', requires: 'Cyberarm', limb_type: 'arm' },
  { name: '[EXAMPLE] Graft', type: 'internal', description: '[EXAMPLE] Increases BODY by 2. This changes the HP and Death Save.' },
  { name: '[EXAMPLE] Frame', type: 'borgware', requires: '[EXAMPLE] Graft', description: '[EXAMPLE] Increases BODY to 12. This changes the HP and Death Save.' },
]);
const out = { shorted: {} };
let n = 0;
const row = (id: string, item_name: string, slot: string | null, data: object = {}): CyberwareRowInput => ({
  id, item_name, item_data: JSON.stringify(data), equipped: 1, slot, acquired_at: `2026-01-01T00:00:${String(n++ % 60).padStart(2, '0')}.000Z`,
});
const reasons = (...rows: CyberwareRowInput[]) => Object.fromEntries(readCyberware(rows, lookup).map((s) => [s.id, s.working ? 'works' : s.inactiveReason]));

describe('readCyberware', () => {
  it('options in a shorted arm stop with it and keep their slots', () => {
    const rows = [row('a', 'Cyberarm', 'left', out), row('t', '[EXAMPLE] Tool', 'left')];
    expect(reasons(...rows)).toEqual({ a: 'shorted', t: 'parent_not_working' });
    expect(foundationSlotSummary(readCyberware(rows, lookup), 'Cyberarm', lookup).find((s) => s.side === 'left')).toMatchObject({ used: 1, capacity: 4 });
  });
  it('destroyed wins over shorted', () => {
    expect(reasons(row('a', 'Cyberarm', 'left', { destroyed: true, ...out }))).toEqual({ a: 'destroyed' });
  });
  it('a shorted graft does not take the frame that needs it down', () => {
    expect(reasons(row('g', '[EXAMPLE] Graft', null, out), row('f', '[EXAMPLE] Frame', null))).toEqual({ g: 'shorted', f: 'works' });
  });
  it.each([
    ['its partner', { r: {}, pr: out, m: {} }],
    ["the partner's eye", { r: out, pr: {}, m: {} }],
    ["the mount the partner's eye is on", { r: {}, pr: {}, m: out }],
  ])('a paired option stops with %s', (_what, data) => {
    const rows = [
      row('m', 'MultiOptic Mount', null, data.m), row('l', 'Cybereye', 'left'), row('r', 'Cybereye', 'mount-1', data.r),
      row('pl', '[EXAMPLE] Paired Lens', 'left'), row('pr', '[EXAMPLE] Paired Lens', 'mount-1', data.pr),
    ];
    expect(reasons(...rows)).toMatchObject({ l: 'works', pl: 'needs_pair' });
  });
});

it('a shorted implant counts for the HP only', () => {
  const effects = inventoryBodyEffects([row('g', '[EXAMPLE] Graft', null, { destroyed: true, ...out }), row('f', '[EXAMPLE] Frame', null, out)], lookup);
  expect([effects.hp.length, effects.working.length]).toEqual([2, 0]);
});

describe('the stored outage', () => {
  const until = { encounter: 'e', round: 9 };
  it.each([
    [undefined, null], [{ shorted: true }, null], [{ shorted: [1] }, null], [{ shorted: {} }, {}], [{ shorted: { until } }, { until }],
    [{ shorted: { until: { encounter: 'e' } } }, { until: { encounter: 'e' } }], [{ shorted: { until: { encounter: 1, round: 9 } } }, {}], [{ shorted: { until: { encounter: 'e', round: 1.5 } } }, {}],
    [JSON.parse('{"__proto__":{"shorted":{}}}'), null],
  ])('%j reads as %j', (data, want) => { expect(readShorted(data)).toEqual(want); });

  it('gets its Rounds once there are Rounds, and ends with them or with the fight', () => {
    const open = {};
    expect(settledShorted(open, null)).toBe(open);
    const waiting = settledShorted(open, { id: 'e', round: null })!; // before Initiative it belongs to the fight already
    expect(waiting).toEqual({ until: { encounter: 'e' } });
    expect(settledShorted(waiting, { id: 'e', round: null })).toBe(waiting);
    expect(settledShorted(waiting, { id: 'e', round: 1 })).toEqual({ until: { encounter: 'e', round: 1 + ROUNDS_PER_MINUTE } });
    expect([settledShorted(waiting, null), settledShorted(waiting, { id: 'x', round: null })]).toEqual([null, null]);
    expect(settledShorted(open, { id: 'e', round: 4 })).toEqual({ until: { encounter: 'e', round: 4 + ROUNDS_PER_MINUTE } });
    const dated = { until };
    expect(settledShorted(dated, { id: 'e', round: 8 })).toBe(dated);
    expect([settledShorted(dated, { id: 'e', round: 9 }), settledShorted(dated, { id: 'x', round: 1 }), settledShorted(dated, null)]).toEqual([null, null, null]);
  });
  it('is never taken from a catalog or client item', () => {
    expect(JSON.parse(catalogItemJson({ name: 'x', ...out }))).toEqual({ name: 'x' });
  });
});
