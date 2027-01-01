// #551: what cyberoptics add to an attack and what connects a Smartgun (Core PDF p.113, p.116, p.362, p.367). Invented
// numbers; the names are the live ones where the exclusion compares them.
import { describe, it, expect } from 'vitest';
import { attackBonusTerms, bonusesFor, fittingHours, needsConnection, readAttachmentBonus, readAttackBonus, readsSmartgun, type AttackBonusView } from './attackBonus.js';
import { attackGear, isConnected, type Connecting } from './attackGear.js';
import { makeCyberwareLookup, type CyberwareRowInput } from './cyberwareInstall.js';

const AIMED = '+2 to the Check when making an Aimed Shot.';
const far = (value: number, unit = 'm/yds') =>
  `[EXAMPLE] Zoom. When attacking a target 30${unit} or farther: single shot and Aimed Shot, +${value} to your Check.`;

describe('readAttackBonus', () => {
  it('reads an Aimed Shot bonus and a long-range one, which is not only for Aimed Shots', () => {
    expect(readAttackBonus(`[EXAMPLE] Option. ${AIMED} More text.`)).toEqual({ kind: 'aimed', value: 2 });
    expect(readAttackBonus('User gets a +3 to Check when making Aimed Shots')).toEqual({ kind: 'aimed', value: 3 });
    expect(readAttackBonus(far(2))).toEqual({ kind: 'range', min_range: 30, value: 2 });
    expect(readAttackBonus(far(2, 'm/yards'))).toEqual({ kind: 'range', min_range: 30, value: 2 });
  });

  it('reads what it does not stack with, from the text and from the attachment\'s list', () => {
    expect(readAttackBonus(`${far(1)} Does not stack with Sniping Scope Weapon Attachment.`)?.excludes).toEqual(['Sniping Scope Weapon Attachment']);
    expect(readAttackBonus(far(1), ['TeleOptics Cyberware'])?.excludes).toEqual(['TeleOptics Cyberware']);
  });

  it.each([
    ['a condition nobody knows, before', 'While prone, +2 to the Check when making an Aimed Shot.'],
    ['a condition nobody knows, after', '+2 to the Check when making an Aimed Shot with a crossbow.'],
    ['another condition at range', far(2).replace('to your Check.', 'to your Check at night.')],
    ['the other side of the distance', far(2).replace('or farther', 'or closer')],
    ['a bonus for every ranged attack', '[EXAMPLE] +2 to the Check when making a Ranged Attack.'],
    ['no bonus', '[EXAMPLE] Helps with Aimed Shots.'],
    ['zero', AIMED.replace('+2', '+0')],
    ['more than a term can hold', AIMED.replace('+2', '+11')],
    ['no text', undefined],
  ])('gives nothing for %s', (_n, text) => {
    expect(readAttackBonus(text)).toBeUndefined();
  });

  it('stays fast on a long hostile text', () => {
    const t0 = performance.now();
    for (const t of ['When attacking a target 30m/yds or further single shot '.repeat(5000), '. +'.repeat(50_000), 'Does not stack with '.repeat(9000)]) readAttackBonus(t);
    expect(performance.now() - t0).toBeLessThan(200);
  });
});

describe('an attachment (#605)', () => {
  const LINK = 'Installing or uninstalling a [EXAMPLE] Link takes an hour. It must be connected to you with Interface Plugs or a Subdermal Grip in order to operate. Why? Because when making Ranged Attacks with one, you add a +2 to your Check.';
  const item = (effect: unknown, more: object = {}) => ({ name: '[EXAMPLE] Link', effect, ...more });

  it('a Smartgun Link helps every Ranged Attack, needs its connection and takes an hour', () => {
    expect(readAttachmentBonus(item(LINK))).toEqual({ name: '[EXAMPLE] Link', kind: 'ranged', value: 2 });
    expect([needsConnection(item(LINK)), fittingHours(item(LINK))]).toEqual([true, 1]);
  });

  it('a scope says what it does not stack with in a list of its own', () => {
    expect(readAttachmentBonus(item(far(2), { does_not_stack_with: ['TeleOptics Cyberware', 7] }))).toEqual({ name: '[EXAMPLE] Link', kind: 'range', min_range: 30, value: 2, excludes: ['TeleOptics Cyberware'] });
    expect([needsConnection(item(far(2))), fittingHours(item(far(2)))]).toEqual([false, 0]);
  });

  it.each([
    ['a condition after it', LINK.replace('your Check.', 'your Check at night.')],
    ['a condition before it', LINK.replace('Because when', 'While prone and when')],
    ['zero', LINK.replace('+2', '+0')], ['too much', LINK.replace('+2', '+11')], ['no text', undefined],
  ])('no bonus for %s', (_n, effect) => { expect(readAttachmentBonus(item(effect))).toBeUndefined(); });

  it('no hour but the printed one; nothing for what is no row', () => {
    expect(fittingHours(item(LINK.replace('an hour', 'an hour or so')))).toBe(0);
    for (const bad of [undefined, null, 'x', [], {}]) expect([readAttachmentBonus(bad), needsConnection(bad), fittingHours(bad)]).toEqual([undefined, false, 0]);
  });

  it('stays fast on a long hostile text', () => {
    const t0 = performance.now();
    for (const t of ['Installing or uninstalling '.repeat(5000), '. when making Ranged Attacks with one, you add a +'.repeat(5000), 'must be connected to you with '.repeat(5000)]) { readAttachmentBonus(item(t)); needsConnection(item(t)); fittingHours(item(t)); }
    expect(performance.now() - t0).toBeLessThan(200);
  });
});

describe('attackBonusTerms', () => {
  const scope: AttackBonusView = { name: 'Targeting Scope', kind: 'aimed', value: 2 };
  const tele: AttackBonusView = { name: 'TeleOptics', kind: 'range', min_range: 30, value: 3 };
  const sniping: AttackBonusView = { name: 'Sniping Scope', kind: 'range', min_range: 30, value: 4 };
  const names = (list: AttackBonusView[], attack: Partial<Parameters<typeof attackBonusTerms>[1]>) =>
    attackBonusTerms(list, { kind: 'ranged', aimed: false, mode: 'single', ...attack }).map((t) => t.label);

  it('a Targeting Scope on an Aimed Shot only, an aimed Melee Attack included', () => {
    expect(attackBonusTerms([scope], { kind: 'ranged', aimed: true, mode: 'single' })).toEqual([{ source: 'cyberware', label: 'Targeting Scope', value: 2 }]);
    expect(names([scope], { kind: 'melee', aimed: true })).toEqual(['Targeting Scope']);
    expect(names([scope], { distance: 100 })).toEqual([]);
  });

  it('TeleOptics from the printed distance on, single shot or aimed; never without a distance or in melee', () => {
    expect(names([tele], { distance: 29 })).toEqual([]);
    expect(names([tele], { distance: 30 })).toEqual(['TeleOptics']);
    expect(names([tele, scope], { distance: 30, aimed: true })).toEqual(['TeleOptics', 'Targeting Scope']);
    expect(names([tele], {})).toEqual([]);
    expect(names([tele], { kind: 'melee', distance: 100 })).toEqual([]);
  });

  it('copies count once', () => {
    expect(names([tele, tele, scope, scope], { distance: 40, aimed: true })).toEqual(['TeleOptics', 'Targeting Scope']);
  });

  it('TeleOptics and a Sniping Scope give one term, the higher, whichever of the two says so', () => {
    const teleSays = { ...tele, excludes: ['Sniping Scope Weapon Attachment'] };
    const scopeSays = { ...sniping, excludes: ['TeleOptics Cyberware'] };
    for (const list of [[teleSays, sniping], [sniping, teleSays], [tele, scopeSays], [scopeSays, tele], [teleSays, scopeSays]]) {
      expect(names(list, { distance: 40 })).toEqual(['Sniping Scope']);
    }
    expect(names([tele, sniping], { distance: 40 })).toEqual(['Sniping Scope', 'TeleOptics']); // neither says so
  });

  it('by the way the weapon is fired: a scope for single shots only, a link for all but Suppressive Fire (#605)', () => {
    const link: AttackBonusView = { name: 'Smartgun Link', kind: 'ranged', value: 1 };
    const all = [scope, tele, link];
    expect(names(all, { distance: 40, aimed: true })).toEqual(['TeleOptics', 'Targeting Scope', 'Smartgun Link']);
    for (const mode of ['autofire', 'shell'] as const) expect(names(all, { distance: 40, mode })).toEqual(['Smartgun Link']);
    expect(names(all, { distance: 40, mode: 'suppressive' })).toEqual([]);
    expect(bonusesFor(all, 'autofire')).toEqual([link]);
    for (const kind of ['melee', 'thrown', 'brawling'] as const) expect(names([link], { kind })).toEqual([]);
  });

  it('at most three', () => {
    expect(names([1, 2, 3, 4].map((n) => ({ ...scope, name: `[EXAMPLE] Lens ${n}`, value: n })), { aimed: true })).toHaveLength(3);
  });
});

describe('attackGear', () => {
  const lookup = makeCyberwareLookup([
    { name: 'Cybereye', foundational: true, slots_provided: 3, max_per_character: 2 },
    { name: 'Targeting Scope', type: 'cyberoptics', requires: 'Cybereye', description: AIMED },
    { name: 'Neural Link', type: 'neuralware', foundational: true, slots_provided: 5 },
    { name: 'Interface Plugs', type: 'neuralware', requires: 'Neural Link', description: '[EXAMPLE] Plugs to make use of Smartguns. Multiple installations work.' },
    { name: 'Subdermal Grip', type: 'cyberlimbs', requires: 'Neural Link', meat_limb: true, limb_type: 'arm', description: '[EXAMPLE] Lets user make use of Smartguns.' },
    { name: '[EXAMPLE] Popup Gun', type: 'cyberlimbs', description: 'Takes no Weapon Attachments except Smartgun Link.' },
  ]);
  const row = (item_name: string, slot: string | null = null, equipped: 0 | 1 = 1, item_data: string | null = null): CyberwareRowInput & { item_category: string } =>
    ({ id: `${item_name}/${slot}`, item_name, item_data, equipped, slot, acquired_at: '2026-01-01T00:00:00.000Z', item_category: 'cyberware' });
  const gear = (...rows: ReturnType<typeof row>[]) => attackGear(rows, lookup);

  it('counts working pieces only', () => {
    const [eye, scope] = [row('Cybereye', 'left'), row('Targeting Scope', 'left')];
    expect(gear(eye, scope).bonuses).toEqual([{ name: 'Targeting Scope', kind: 'aimed', value: 2 }]);
    expect(gear(scope).bonuses).toEqual([]); // no eye
    expect(gear(eye, row('Targeting Scope', null, 0)).bonuses).toEqual([]);
    expect(gear(eye, row('Targeting Scope', 'left', 1, JSON.stringify({ destroyed: true }))).bonuses).toEqual([]);
    expect(gear(eye, { ...scope, item_category: 'gear' }).bonuses).toEqual([]);
  });

  it('counts sets of Interface Plugs and Subdermal Grips, which both need the Neural Link', () => {
    const link = row('Neural Link');
    const found = (...rows: ReturnType<typeof row>[]) => { const g = gear(...rows); return [g.plugs, g.grips.map((x) => x.side)]; };
    expect(found(link, row('Interface Plugs'), { ...row('Interface Plugs'), id: 'second' })).toEqual([2, []]);
    expect(found(link, row('Subdermal Grip', 'left'))).toEqual([0, ['left']]);
    for (const alone of ['Interface Plugs', 'Subdermal Grip']) expect(found(row(alone, 'left'))).toEqual([0, []]);
    const out = row('Neural Link', null, 1, JSON.stringify({ shorted: {} }));
    expect(found(out, row('Interface Plugs'), row('Subdermal Grip', 'left'))).toEqual([0, []]);
    expect(found(link, row('[EXAMPLE] Popup Gun'))).toEqual([0, []]);
    expect(found()).toEqual([0, []]);
    expect(readsSmartgun(7)).toBe(false);
  });

  it('isConnected', () => {
    const now: Connecting = { plugsInUse: 0, implant: false, dead: new Set(), lost: 0, shieldArm: null };
    const on = (plugs: number, sides: ('left' | 'right')[], more: Partial<Connecting> = {}) => isConnected({ bonuses: [], plugs, grips: sides.map((side) => ({ side, parentKey: `arm:${side}` })) }, { ...now, ...more });
    expect([on(0, []), on(1, []), on(1, [], { plugsInUse: 1 }), on(2, [], { plugsInUse: 1, implant: true })]).toEqual([false, true, false, true]);
    expect([on(0, ['left']), on(0, ['left'], { implant: true }), on(0, ['left'], { dead: new Set(['left']) }), on(0, ['left'], { dead: new Set(['right']) })]).toEqual([true, false, false, true]);
    expect([on(0, ['left'], { shieldArm: 'arm:left' }), on(0, ['left'], { lost: 1 }), on(0, ['left', 'right'], { lost: 1 })]).toEqual([false, false, true]);
  });
});
