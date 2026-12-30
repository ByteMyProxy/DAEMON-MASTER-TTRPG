// #315 (Core PDF p.111, p.227): an untreated Critical Injury keeps related cyberware out. Literal [EXAMPLE] options.
import { describe, it, expect } from 'vitest';
import { makeCyberwareLookup, readCyberware, validateInstall, type CyberwareRowInput, type InstallOptions, type Side } from './cyberwareInstall.js';

const lookup = makeCyberwareLookup([
  { name: 'Neural Link', type: 'neuralware', foundational: true, slots_provided: 5 },
  { name: 'Cybereye', type: 'cyberoptics', foundational: true, slots_provided: 3 },
  { name: 'Cyberaudio Suite', type: 'cyberaudio', foundational: true, slots_provided: 3 },
  { name: 'Cyberarm', type: 'cyberlimbs', foundational: true, slots_provided: 4 },
  { name: 'Cyberleg', type: 'cyberlimbs', foundational: true, slots_provided: 3 },
  { name: '[EXAMPLE] Iris', type: 'cyberoptics', requires: 'Cybereye' },
  { name: '[EXAMPLE] Claw', type: 'cyberlimbs', meat_limb: true, limb_type: 'arm' },
  { name: '[EXAMPLE] Skin', type: 'cyberlimbs', requires: 'Cyberarm or Cyberleg', limb_type: 'covering', slot_cost: 0 },
  { name: '[EXAMPLE] Either', type: 'cyberlimbs', requires: 'Cyberarm or Cyberleg', meat_limb: true, limb_type: 'arm' },
  { name: '[EXAMPLE] Link Ear', type: 'neuralware', requires: 'Neural Link', cross_slots: ['Cyberaudio Suite'] },
  { name: '[EXAMPLE] Gland', type: 'internal' },
]);
const row = (id: string, name: string, equipped = 0, slot: Side | null = null): CyberwareRowInput =>
  ({ id, item_name: name, item_data: null, equipped, slot, acquired_at: id });
const check = (rows: CyberwareRowInput[], id: string, injuries: unknown, side?: Side, opts: InstallOptions = {}) => {
  const r = validateInstall(readCyberware(rows, lookup), id, side, { ...opts, injuries });
  return r.ok ? 'ok' : r.reason;
};
const has = (name: string, more: object = {}) => [{ name, treated: false, ...more }];

describe('validateInstall with a Critical Injury', () => {
  it.each([
    ['Lost Eye', 'Cybereye', 'left'], ['Damaged Eye', 'Cybereye', 'right'], ['Lost Ear', 'Cyberaudio Suite', undefined],
    ['Damaged Ear', 'Cyberaudio Suite', undefined], ['Dismembered Arm', 'Cyberarm', 'left'], ['Dismembered Hand', 'Cyberarm', 'right'],
    ['Broken Arm', 'Cyberarm', 'left'], ['Crushed Fingers', 'Cyberarm', 'left'], ['Broken Leg', 'Cyberleg', 'left'],
    ['Dismembered Leg', 'Cyberleg', 'right'],
  ] as const)('%s keeps out a %s until it is treated', (injury, name, side) => {
    const rows = [row('x', name)];
    expect(check(rows, 'x', has(injury), side)).toBe('injury_active');
    expect(check(rows, 'x', has(injury, { quick_fixed: true }), side)).toBe('injury_active');
    expect(check(rows, 'x', has(injury, { treated: true }), side)).toBe('ok');
  });

  it('goes by the side it is on (#533); one that nobody noted, and an ear, count for both', () => {
    const eye = has('Lost Eye', { side: 'left' });
    expect([check([row('x', 'Cybereye')], 'x', eye, 'left'), check([row('x', 'Cybereye')], 'x', eye, 'right')]).toEqual(['injury_active', 'ok']);
    expect([check([row('c', '[EXAMPLE] Claw')], 'c', has('Broken Arm', { side: 'right' }), 'left'), check([row('c', '[EXAMPLE] Claw')], 'c', has('Broken Arm', { side: 'right' }), 'right')]).toEqual(['ok', 'injury_active']);
    expect(check([row('x', 'Cyberaudio Suite')], 'x', has('Lost Ear', { side: 'left' }))).toBe('injury_active');
    expect(check([row('x', 'Cybereye')], 'x', eye)).toBe('side_required');
  });

  it('says so before the missing foundation', () => {
    expect(check([row('o', '[EXAMPLE] Iris')], 'o', has('Lost Eye'), 'left')).toBe('injury_active');
    expect(check([row('o', '[EXAMPLE] Iris')], 'o', [], 'left')).toBe('parent_missing');
  });

  it('keeps an option out of an installed foundation and a piece out of a natural limb', () => {
    expect(check([row('e', 'Cybereye', 1, 'left'), row('o', '[EXAMPLE] Iris')], 'o', has('Damaged Eye'), 'left')).toBe('injury_active');
    expect(check([row('c', '[EXAMPLE] Claw')], 'c', has('Broken Arm'), 'left')).toBe('injury_active');
    expect(check([row('c', '[EXAMPLE] Claw')], 'c', has('Broken Leg'), 'left')).toBe('ok');
  });

  it('a two-host piece does not land in the injured natural limb', () => {
    expect(check([row('p', '[EXAMPLE] Either')], 'p', has('Broken Arm'), 'left')).toBe('injury_active');
    expect(check([row('p', '[EXAMPLE] Either')], 'p', has('Broken Leg'), 'left')).toBe('ok');
  });

  it('an option that also takes a slot in an injured foundation is refused', () => {
    const rows = [row('n', 'Neural Link', 1), row('e', 'Cyberaudio Suite', 1), row('k', '[EXAMPLE] Link Ear')];
    expect(check(rows, 'k', [])).toBe('ok');
    expect(check(rows, 'k', has('Lost Ear'))).toBe('injury_active');
  });

  it('with two possible hosts only the injured one is refused', () => {
    const arm = row('a', 'Cyberarm', 1, 'left'); const leg = row('l', 'Cyberleg', 1, 'left'); const skin = row('s', '[EXAMPLE] Skin');
    expect(check([arm, leg, skin], 's', has('Broken Arm'), 'left', { host: 'Cyberarm' })).toBe('injury_active');
    expect(check([arm, leg, skin], 's', has('Broken Arm'), 'left', { host: 'Cyberleg' })).toBe('ok');
    expect(check([arm, skin], 's', has('Broken Arm'), 'left')).toBe('injury_active');
    expect(check([leg, skin], 's', has('Broken Arm'), 'left')).toBe('ok');
  });

  it('other injuries, other body parts and junk do not block', () => {
    const rows = [row('e', 'Cybereye'), row('g', '[EXAMPLE] Gland'), row('n', 'Neural Link')];
    expect(check(rows, 'e', has('Broken Arm'), 'left')).toBe('ok');
    expect(check(rows, 'n', has('Brain Injury'))).toBe('ok');
    expect(check(rows, 'g', has('Lost Eye'))).toBe('ok');
    for (const junk of [undefined, null, 'Lost Eye', { name: 'Lost Eye' }, [null, 3, 'Lost Eye', { name: 4 }, { name: '__proto__' }]]) {
      expect(check(rows, 'e', junk, 'left')).toBe('ok');
    }
  });
});
