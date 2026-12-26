// #559: options of cyberarms and cyberlegs, coverings and the EMP shielding (Core PDF p.116-117, p.365-368). Rows are
// shaped like the live catalog with invented [EXAMPLE] names and texts.
import { describe, it, expect } from 'vitest';
import { hasNoPlace, makeCyberwareLookup, readChosenCyberware, readCyberware, validateInstall, type CyberwareRowInput } from './cyberwareInstall.js';
import { readEmpShield } from './cyberwareCondition.js';
import { skillBonusTerms, skillBonusViews } from './skillBonus.js';

const limb = (name: string, more: object) => ({ name, type: 'cyberlimbs', ...more });
const HOOK = '[EXAMPLE] Hook Hand';
const LENS = '[EXAMPLE] Shoulder Lens';
const SOLE = '[EXAMPLE] Sticky Sole';
const GLOSS = '[EXAMPLE] Gloss Covering';
const WEAVE = '[EXAMPLE] Hardened Weave';
const BRACE = '[EXAMPLE] Shoulder Brace';
const SHIELD_TEXT = '[EXAMPLE] Cyberlimb and installed options cannot be made inoperable by EMP bursts. Requires Cyberarm or Cyberleg.';
const lookup = makeCyberwareLookup([
  limb('Cyberarm', { foundational: true, slots_provided: 4, limb_type: 'arm' }),
  limb('Cyberleg', { foundational: true, limb_type: 'leg' }),
  limb(HOOK, { requires: 'Cyberarm', limb_type: 'arm' }),
  limb(LENS, { requires: 'Cyberarm', limb_type: 'arm', slot_cost: 2 }),
  limb(SOLE, { requires: 'two Cyberlegs', paired: true, limb_type: 'leg' }),
  limb(GLOSS, { requires: 'Cyberarm or Cyberleg', limb_type: 'covering', slot_cost: 0, description: '[EXAMPLE] Very shiny. +2 to Tidying and Polish. This bonus only applies once .' }),
  limb(WEAVE, { requires: 'Cyberarm or Cyberleg', limb_type: 'both', description: SHIELD_TEXT }),
  { name: 'Neural Link', type: 'neuralware', foundational: true, slots_provided: 5 },
  limb('[EXAMPLE] Odd Weave', { requires: 'Cyberarm or Neural Link', description: SHIELD_TEXT }),
  { name: BRACE, type: 'borgware', description: '[EXAMPLE] Whoever wears it can mount up to 2 additional Cyberarms.' },
]);
const row = (id: string, item_name: string, slot: string | null, data: object = {}, equipped = 1): CyberwareRowInput =>
  ({ id, item_name, item_data: JSON.stringify(data), equipped, slot, acquired_at: `2026-01-01T00:00:00.${id.padStart(3, '0')}Z` });
const read = (...rows: CyberwareRowInput[]) => readCyberware(rows, lookup);
const at = (states: ReturnType<typeof read>, id: string) => states.find((s) => s.id === id)!;
const arm = (id: string, side = 'left', data = {}) => row(id, 'Cyberarm', side, data);

describe('arm and leg options', () => {
  it('a Cyberarm takes options up to its slots by their cost', () => {
    const full = read(arm('1'), row('2', HOOK, 'left'), row('3', LENS, 'left'), row('4', WEAVE, 'left'), row('5', LENS, null, {}, 0));
    expect(full.slice(0, 4).map((s) => s.working)).toEqual([true, true, true, true]);
    expect(validateInstall(full, '5', 'left')).toEqual({ ok: false, reason: 'no_free_slots' });
    expect(validateInstall(read(arm('1'), row('2', HOOK, 'left'), row('5', LENS, null, {}, 0)), '5', 'left')).toMatchObject({ ok: true, side: 'left' });
  });
  it('a movement option needs both legs', () => {
    const one = read(row('1', 'Cyberleg', 'left'), row('2', SOLE, null, {}, 0));
    expect(validateInstall(one, '2', 'left')).toEqual({ ok: false, reason: 'pair_needs_two' });
    const two = read(row('1', 'Cyberleg', 'left'), row('2', 'Cyberleg', 'right'), row('3', SOLE, null, {}, 0), row('4', SOLE, null, {}, 0));
    expect(validateInstall(two, '3', 'left')).toMatchObject({ ok: true });
    const both = read(row('1', 'Cyberleg', 'left'), row('2', 'Cyberleg', 'right'), row('3', SOLE, 'left'), row('4', SOLE, 'right'));
    expect(both.map((s) => s.working)).toEqual([true, true, true, true]);
  });
  it('a covering on two limbs gives its Skill bonus once', () => {
    const covered = read(arm('1'), arm('2', 'right'), row('3', GLOSS, 'left', { installed_in: 'Cyberarm:left' }), row('4', GLOSS, 'right', { installed_in: 'Cyberarm:right' }));
    expect(covered.every((s) => s.working)).toBe(true);
    const views = skillBonusViews(covered, ['Tidying & Polish', 'Polish']);
    expect(views).toEqual([{ name: GLOSS, value: 2, skills: ['Tidying & Polish'] }]);
    expect(skillBonusTerms(views, 'Tidying & Polish')).toEqual([{ source: 'cyberware', label: GLOSS, value: 2 }]);
  });
  it('in a creation build a piece without its foundation or its partner has no place', () => {
    const places = (...build: { name: string; location?: string; installed_in?: string }[]) => readChosenCyberware(build, lookup).map(hasNoPlace);
    expect(places({ name: HOOK, installed_in: 'Cyberarm:left' })).toEqual([true]);
    expect(places({ name: 'Cyberleg', location: 'left' }, { name: SOLE, installed_in: 'Cyberleg:left' })).toEqual([false, true]);
    expect(places({ name: 'Cyberarm', location: 'left' }, { name: HOOK, installed_in: 'Cyberarm:left' })).toEqual([false, false]);
  });
});

describe('EMP shielding', () => {
  const out = { shorted: {} };
  it('protects its limb, the options there and itself, and no other limb', () => {
    const states = read(arm('1', 'left', out), row('2', HOOK, 'left', out), row('3', WEAVE, 'left', out), arm('4', 'right', out), row('5', HOOK, 'right'));
    expect(states.map((s) => [s.id, s.shielded, s.shorted, s.working])).toEqual([
      ['1', true, false, true], ['2', true, false, true], ['3', true, false, true], ['4', false, true, false], ['5', false, false, false],
    ]);
  });
  it('a destroyed or uninstalled one protects nothing', () => {
    expect(at(read(arm('1', 'left', out), row('3', WEAVE, 'left', { destroyed: true })), '1')).toMatchObject({ shielded: false, shorted: true });
    expect(at(read(arm('1', 'left', out), row('3', WEAVE, null, {}, 0)), '1')).toMatchObject({ shielded: false, shorted: true });
  });
  it('protects a limb only, never another foundation', () => {
    const [link, weave] = read(row('1', 'Neural Link', null, out), row('2', '[EXAMPLE] Odd Weave', 'left'));
    expect(weave.parentKey).toBe('Neural Link');
    expect([link.shielded, link.shorted]).toEqual([false, true]);
  });
  it('a shielded arm goes on working on a mount that is shorted out, not on a destroyed one', () => {
    const scene = (mount: object, ...more: CyberwareRowInput[]) => at(read(row('1', BRACE, null, mount), arm('2', 'lower-left'), ...more), '2');
    const weave = row('3', WEAVE, 'lower-left');
    expect(scene(out, weave).working).toBe(true);
    expect(scene(out)).toMatchObject({ working: false, inactiveReason: 'parent_not_working' });
    expect(scene({ destroyed: true }, weave)).toMatchObject({ working: false, inactiveReason: 'parent_not_working' });
  });
  it('is read from the text only (#252)', () => {
    expect(readEmpShield(SHIELD_TEXT)).toBe(true);
    expect(readEmpShield(SHIELD_TEXT.replace('installed options', 'installed\n options'))).toBe(true);
    for (const text of [undefined, 7, '', '[EXAMPLE] People think it protects you from EMP effects.', '[EXAMPLE] Cyberlimb can be made inoperable by EMP bursts.',
      '[EXAMPLE] This deck cannot be made inoperable by EMP bursts.', `${' x'.repeat(4000)} ${SHIELD_TEXT}`]) expect(readEmpShield(text)).toBe(false);
  });
});
