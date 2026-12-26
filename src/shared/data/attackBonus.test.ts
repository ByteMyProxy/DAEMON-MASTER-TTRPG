// #551: what cyberoptics add to an attack and what connects a Smartgun (Core PDF p.113, p.116, p.362, p.367). Invented
// numbers; the names are the live ones where the exclusion compares them.
import { describe, it, expect } from 'vitest';
import { attackBonusTerms, readAttackBonus, readsSmartgun, type AttackBonusView } from './attackBonus.js';
import { attackGear } from './attackGear.js';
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

describe('attackBonusTerms', () => {
  const scope: AttackBonusView = { name: 'Targeting Scope', kind: 'aimed', value: 2 };
  const tele: AttackBonusView = { name: 'TeleOptics', kind: 'range', min_range: 30, value: 3 };
  const sniping: AttackBonusView = { name: 'Sniping Scope', kind: 'range', min_range: 30, value: 4 };
  const names = (list: AttackBonusView[], attack: Partial<Parameters<typeof attackBonusTerms>[1]>) =>
    attackBonusTerms(list, { kind: 'ranged', aimed: false, ...attack }).map((t) => t.label);

  it('a Targeting Scope on an Aimed Shot only, an aimed Melee Attack included', () => {
    expect(attackBonusTerms([scope], { kind: 'ranged', aimed: true })).toEqual([{ source: 'cyberware', label: 'Targeting Scope', value: 2 }]);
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

  it('at most three', () => {
    expect(names([1, 2, 3, 4].map((n) => ({ ...scope, name: `[EXAMPLE] Lens ${n}`, value: n })), { aimed: true })).toHaveLength(3);
  });
});

describe('attackGear', () => {
  const lookup = makeCyberwareLookup([
    { name: 'Cybereye', foundational: true, slots_provided: 3, max_per_character: 2 },
    { name: 'Targeting Scope', type: 'cyberoptics', requires: 'Cybereye', description: AIMED },
    { name: 'Neural Link', type: 'neuralware', foundational: true, slots_provided: 5 },
    { name: 'Interface Plugs', type: 'neuralware', requires: 'Neural Link', description: '[EXAMPLE] Plugs to make use of Smartguns.' },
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

  it('a Smartgun works with Interface Plugs or a Subdermal Grip, and both need the Neural Link', () => {
    const link = row('Neural Link');
    expect(gear(link, row('Interface Plugs')).smartgun).toBe(true);
    expect(gear(link, row('Subdermal Grip', 'left')).smartgun).toBe(true);
    expect(gear(row('Interface Plugs')).smartgun).toBe(false);
    expect(gear(row('Subdermal Grip', 'left')).smartgun).toBe(false);
    expect(gear(link, row('[EXAMPLE] Popup Gun')).smartgun).toBe(false);
    expect(gear().smartgun).toBe(false);
    expect(readsSmartgun(7)).toBe(false);
  });
});
