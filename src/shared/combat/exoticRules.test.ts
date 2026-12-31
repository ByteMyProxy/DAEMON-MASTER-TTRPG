// #598: what an exotic weapon's own text says. Invented [EXAMPLE] texts in the wording the reader knows; no book text.
import { describe, expect, it } from 'vitest';
import { weaponEffect } from './ammoEffects.js';
import { weaponRowFacts } from './derivedStats.js';
import { attachmentProblem, BIOMETRIC_KEY, EXOTIC_ATTACHMENT, EXOTIC_ERRORS, exoticRuleLines, exoticRulesOf, isExoticRules, limitProblem, readExoticText, shotLimits, tooWeakText } from './exoticRules.js';

const rules = (text: string) => readExoticText(`An Exotic Example. ${text}`)?.rules;

describe('readExoticText', () => {
  it('a text that calls itself exotic was read, also when it says nothing special', () => {
    expect(readExoticText('Cost : 7eb (Cheap) An Exotic Example.')).toEqual({ rules: {}, quality: 'average' });
    expect(readExoticText('A stick.')).toBeNull();
    expect(readExoticText('')).toBeNull();
  });
  it('quality only as it describes the weapon itself', () => {
    expect(readExoticText('Cost : 7eb An Excellent Quality Two-Handed Exotic Example.')?.quality).toBe('excellent');
    expect(readExoticText('A Poor Quality Exotic Example.')?.quality).toBe('poor');
    expect(readExoticText('An Exotic Example. It beats an Excellent Quality one.')?.quality).toBe('average');
  });
  it.each([
    ['Its drum holds 13 shots.', { magazine: 13 }],
    ['It has a clip of 6 Non-Basic Arrows.', { magazine: 6 }],
    ['Its magazine holds three grenades.', { magazine: 3 }],
    ['Its magazine is a secret.', { feed_unclear: true }],
    ['Its magazine holds 999 shots.', { feed_unclear: true }],
    ['It runs off rechargeable (3 hour) battery packs that need to be replaced after 5 shots. Extra battery packs are 1,070eb.', { battery: { shots: 5, hours: 3, cost: 1070 } }],
    ['It can only load Non-Basic Arrow Ammunition.', { loads: { type: 'arrow', only: 'non_basic' } }],
    ['It can only fire glowing shotgun shells.', { loads: { type: 'shell', only: 'named', named: 'glowing' } }],
    ['It is capable of firing all forms of Rocket Ammunition.', { loads: { type: 'rocket', only: 'any' } }],
    ['It can only fire things.', { feed_unclear: true }],
    ['Reloading this weapon requires using three Actions.', { reload_actions: 3 }],
    ['Firing this weapon requires BODY 1 2 or higher unless it is mounted.', { min_body: 12, mountable: true }],
    ['Firing this weapon requires BODY 9 or higher.', { min_body: 9 }],
    ['It cannot make Aimed Shots.', { no_aimed: true }],
    ['It is incapable of Autofire and Aimed Shots.', { no_aimed: true, no_autofire: true }],
    ['It can only be fired using Autofire. It consumes 30 bullets with every attack, up to a maximum of 7.', { autofire_only: true, autofire_rounds: 30, autofire_max: 7 }],
    ["Its damage ignores the target's armor entirely if it is lower than SP1 3.", { ignores_sp_below: 13 }],
    ['With the correct biometric key, damage dealt by it ignores the target’s armor entirely if it is lower than SP9.', { ignores_sp_below: 9, needs_key: true }],
    ['Instead of dealing damage, it forces the target to try to beat a DV14 Cybertech Check. If they fail, the GM chooses three pieces of their cyberware.', { no_damage: true, check: { dv: 14, skill: 'Cybertech', disables: 3 } }],
    ['It forces the target to try to beat a DV12 Resist Torture/Drugs Check. If they fail, they suffer the Cracked Example Critical Injury.', { check: { dv: 12, skill: 'Resist Torture/Drugs', injury: 'Cracked Example' } }],
    ["Each ball lowers the SP of the target's armor (worn there) by two.", { lowers_sp: { by: 2 } }],
    ["If you filled the balls with glue, a hit lowers the SP of the target's armor by two.", { lowers_sp: { by: 2, with: 'glue' } }],
    ['It has 3 Attachment Slots.', { attachment_slots: 3 }],
    ['It holds plenty.', { feed_unclear: true }],
    ["If it would reduce a target to under 1 HP, they are instead Unconscious at 1 HP. It doesn't ablate armor.", { leaves_at_one: true, no_ablation: true }],
    ['Whenever a user fires this weapon without some form of eye protection, they suffer the Cracked Example Critical Injury.', { shooter: { without: 'eye', injury: 'Cracked Example' } }],
    ['It comes permanently installed with the Example Lamp weapon attachment which must be connected.', { built_in: 'Example Lamp', needs_connection: true }],
    ['Contains four option slots for Cyberarm options.', { option_slots: 4 }],
  ])('%s', (text, expected) => { expect(rules(text)).toEqual(expected); });
  it('the Skill it is fired with, as printed', () => {
    expect(readExoticText('An Exotic Example fired with the Archery Skill instead of the Handgun Skill.')?.skill).toBe('Archery');
    expect(readExoticText('An Exotic Example.')).not.toHaveProperty('skill');
  });
  it('numbers of another matter, and wording nobody knows, give nothing', () => {
    expect(rules('It weighs BODY and soul, costs up to a maximum of 9 and needs 4 hours.')).toEqual({});
  });
  it('hands, Rate of Fire and dice of its own', () => {
    expect(readExoticText('A Two-Handed Exotic 2 ROF Example that deals 4D6 damage with a single shot.')).toEqual({ rules: {}, hands: 2, rof: 2, damage: '4d6', quality: 'average' });
    expect(readExoticText('A One-Handed Tiny Exotic Example.')).toEqual({ rules: {}, hands: 1, quality: 'average' });
  });
  it('is bounded', () => {
    const start = Date.now();
    for (const piece of ['holds ', 'can only load ', 'BODY 1 ', "lowers the SP of the target's armor ", 'forces the target to try to beat a DV1 A', 'An Excellent Quality A ', ' ']) readExoticText(piece.repeat(200_000));
    expect(Date.now() - start).toBeLessThan(500);
    expect(rules(`${'x '.repeat(1500)} It cannot make Aimed Shots.`)).toEqual({});
  });
});

const FULL = {
  magazine: 6, battery: { shots: 5, hours: 3, cost: 70 }, loads: { type: 'shell', only: 'named', named: 'glowing' }, reload_actions: 3, min_body: 9, mountable: true, no_aimed: true,
  ignores_sp_below: 9, needs_key: true, check: { dv: 14, skill: 'Cybertech', disables: 3 }, lowers_sp: { by: 2, with: 'glue' }, shooter: { without: 'eye', injury: 'Cracked Example' }, built_in: 'Example Lamp',
};

describe('the stored rules', () => {
  it('only known keys within their limits, at every level', () => {
    for (const ok of [{}, FULL]) expect(isExoticRules(ok)).toBe(true);
    for (const bad of [null, [], 'x', { other: 1 }, { magazine: 0 }, { magazine: 1.5 }, { no_aimed: false }, { battery: {} }, { battery: { shots: 5, more: 1 } }, { loads: { type: 'bullet', only: 'any' } },
      { check: { dv: 14 } }, { lowers_sp: 2 }, { built_in: '<b>' }, { built_in: 'a\nb' }, JSON.parse('{"__proto__": 1}'), { constructor: 1 }]) expect(isExoticRules(bad), JSON.stringify(bad)).toBe(false);
  });
  it('count for an exotic only, and never when one of them is wrong', () => {
    expect(exoticRulesOf({ type: 'exotic', exotic_rules: { magazine: 6 } })).toEqual({ magazine: 6 });
    for (const w of [{ type: 'ranged', exotic_rules: {} }, { type: 'exotic' }, { type: 'exotic', exotic_rules: { magazine: 0 } }, Object.create({ type: 'exotic', exotic_rules: {} }), null]) expect(exoticRulesOf(w)).toBeUndefined();
  });
  it('are said in plain words', () => {
    const lines = exoticRuleLines({ type: 'exotic', exotic_rules: FULL, burns: 3, no_critical_injury: true });
    expect(lines).toEqual(expect.arrayContaining([
      'Holds 6 rounds', 'Runs on a battery pack: 5 shots, recharged in 3 h, a spare costs 70eb', 'Fires only glowing shotgun shells', 'Reloading takes 3 Actions, one per Turn',
      'Firing it takes BODY 9 unless it is mounted', 'Ignores armor below SP 9, with the right biometric key', 'Takes 2 SP off the armor it hits when filled with glue', 'Causes no Critical Injury', 'No attachments',
    ]));
    expect(exoticRuleLines({ type: 'exotic', ammo_type: 'rifle', exotic_rules: {} })).toEqual(['Basic Ammunition only', 'No attachments']);
    for (const w of [{ type: 'exotic' }, { type: 'ranged', exotic_rules: {} }, null]) expect(exoticRuleLines(w)).toEqual([]);
  });
  it('an exotic takes attachments only when it says so', () => {
    expect(attachmentProblem({ type: 'ranged' })).toBeNull();
    expect(attachmentProblem({ type: 'exotic' })).toBe(EXOTIC_ATTACHMENT);
    expect(attachmentProblem({ type: 'exotic', exotic_rules: { attachment_slots: 2 } })).toBeNull();
  });
});

describe('limitProblem (#602)', () => {
  const at = (limits: Parameters<typeof limitProblem>[0], o: Partial<Parameters<typeof limitProblem>[1]> = {}) => limitProblem(limits, { mode: 'single', aimed: false, body: 6, mounted: false, ...o });
  it('an ordinary weapon has no limits', () => {
    expect(shotLimits(undefined)).toBeUndefined();
    expect(shotLimits({ magazine: 4 })).toBeUndefined();
    expect(at(undefined, { aimed: true, body: null })).toBeNull();
  });
  it('BODY: the minimum is enough; a mount takes its place only when the text says so', () => {
    const heavy = shotLimits({ min_body: 7, mountable: true })!;
    expect([7, 8, 6].map((body) => at(heavy, { body }))).toEqual([null, null, tooWeakText(heavy)]);
    expect(tooWeakText(heavy)).toContain('BODY 7 unless it is mounted');
    expect([at(heavy, { mounted: true }), at(heavy, { body: null, mounted: true }), at(heavy, { body: null })]).toEqual([null, null, EXOTIC_ERRORS.BODY_UNKNOWN]);
    expect(at({ min_body: 7 }, { mounted: true })).toBe('Firing this weapon takes BODY 7');
  });
  it('how it is fired', () => {
    expect([at({ no_aimed: true }), at({ no_aimed: true }, { aimed: true })]).toEqual([null, EXOTIC_ERRORS.AIMED]);
    expect((['single', 'area', 'autofire'] as const).map((mode) => at({ autofire_only: true }, { mode }))).toEqual([EXOTIC_ERRORS.AUTOFIRE_ONLY, EXOTIC_ERRORS.AUTOFIRE_ONLY, null]);
  });
});

describe('what a catalog row gives an attack (#602)', () => {
  const facts = (exotic_rules: object, more: object = {}, data: object | null = null) => weaponRowFacts(data, { type: 'exotic', skill: 'Heavy Weapons', damage: '4d6', exotic_rules, ...more });
  it('Autofire: its own rounds and maximum, taken away, or unreadable', () => {
    expect(facts({ autofire_only: true, autofire_rounds: 7, autofire_max: 6 })).toMatchObject({ autofire: 6, burst: 7, limits: { autofire_only: true } });
    expect(facts({ autofire_only: true }, { alt_fire: { autofire: 3, suppressive_fire: true, shotgun_shell: true } })).toEqual({ quality: 'standard', own: { read: true }, damage: '4d6', skill: 'Heavy Weapons', kind: 'ranged', limits: { autofire_only: true } });
    const off = facts({ no_autofire: true }, { alt_fire: { autofire: 3, suppressive_fire: true, shotgun_shell: true } });
    expect([off.autofire, off.suppressive, off.shells]).toEqual([undefined, undefined, true]);
  });
  it('the key counts only as the server wrote it, and the weapon says when it is needed', () => {
    const blade = { type: 'exotic', melee_class: 'heavy', damage: '3d6', exotic_rules: { ignores_sp_below: 6, needs_key: true } };
    expect([true, 1, 'yes', false].map((v) => weaponRowFacts({ [BIOMETRIC_KEY]: v }, blade).keyed)).toEqual([true, undefined, undefined, undefined]);
    const { own } = weaponRowFacts(null, blade);
    expect(own).toEqual({ read: true, ignoresBelow: 6, needsKey: true });
    expect([weaponEffect({}, own), weaponEffect({}, own, true)]).toEqual([{}, { ignoresBelow: 6 }]);
    expect(weaponEffect({ ablate: 2 }, weaponRowFacts(null, { ...blade, exotic_rules: { ignores_sp_below: 6 } }).own)).toEqual({ ablate: 2, ignoresBelow: 6 });
  });
});
