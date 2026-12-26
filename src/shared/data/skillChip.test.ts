// #550: reading Skill Chips and the Pain Editor (Core PDF p.113, p.361). Invented [EXAMPLE] names, Skills and numbers.
import { describe, it, expect } from 'vitest';
import type { Cyberware } from '../types/gamedata.js';
import { buildSkillCatalogMap } from '../rules/improvement.js';
import { chipGear, withChipSkills } from './chipGear.js';
import { makeCyberwareLookup } from './cyberwareInstall.js';
import { CHIP_ERRORS, attackChipTerm, chipSkillOf, chipTerm, readChipLevel, readChipSkill, readPainEditor } from './skillChip.js';

const MAP = buildSkillCatalogMap([
  { name: 'Humming', stat: 'COOL' }, { name: 'Juggle', stat: 'DEX', cost_multiplier: 2 }, { name: 'Science', stat: 'INT' }, { name: 'Martial Arts', stat: 'DEX', cost_multiplier: 2 },
]);

describe('what a chip does', () => {
  it('reads the level of both wordings', () => {
    expect(readChipLevel('Chipware. User has the one Skill this chip is for at Level 5, unless it is higher.')).toBe(5);
    expect(readChipLevel('User gets the Skill it was made for at +4.')).toBe(4);
  });
  it.each([undefined, 7, '', 'Adds +2 to Humming Skill.', 'Skill at Level 0.', 'Skill at Level 11.', 'A Skill. Sold at Level 5 shops.', `Skill ${'x '.repeat(100)} at Level 5`])(
    'gives none for %j', (text) => expect(readChipLevel(text)).toBeUndefined());
  it('knows a Pain Editor by its sentence', () => {
    expect(readPainEditor('User ignores the effects of the Seriously Wounded state.')).toBe(true);
    for (const text of [undefined, 'Useful when Seriously Wounded.', 'Ignores noise. Sold to the Seriously Wounded.']) expect(readPainEditor(text)).toBe(false);
  });
  it('is quick for a long text', () => {
    const start = Date.now();
    readChipLevel('Skill '.repeat(200_000)); readPainEditor('ignores '.repeat(200_000));
    expect(Date.now() - start).toBeLessThan(200);
  });
});

describe('the Skill it is made for', () => {
  it('is stored as the catalog writes it, a specialty with its own name', () => {
    expect(readChipSkill(' humming ', 'Skill Chip', MAP)).toEqual({ skill: 'Humming' });
    expect(readChipSkill('Science (Tides)', 'Skill Chip', MAP)).toEqual({ skill: 'Science (Tides)' });
    expect(readChipSkill('Martial Arts (Drift)', 'Skill Chip (x2)', MAP)).toEqual({ skill: 'Martial Arts (Drift)' });
  });
  it.each([
    [7, 'Skill Chip', CHIP_ERRORS.INVALID], ['', 'Skill Chip', CHIP_ERRORS.INVALID], ['x'.repeat(60), 'Skill Chip', CHIP_ERRORS.INVALID],
    ['Science', 'Skill Chip', CHIP_ERRORS.SPECIALTY], ['Kazoo', 'Skill Chip', CHIP_ERRORS.UNKNOWN], ['__proto__', 'Skill Chip', CHIP_ERRORS.INVALID], ['constructor', 'Skill Chip', CHIP_ERRORS.UNKNOWN],
    ['Juggle', 'Skill Chip', CHIP_ERRORS.NEEDS_X2], ['Humming', 'Skill Chip (x2)', CHIP_ERRORS.ONLY_X2],
  ])('refuses %j on a %s', (raw, chip, error) => expect(readChipSkill(raw, chip, MAP)).toEqual({ error }));
  it('is read back only from a valid own key', () => {
    expect(chipSkillOf('{"chip_skill":"Humming"}')).toBe('Humming');
    for (const data of ['{}', 'no json', '{"chip_skill":7}', '{"chip_skill":""}', null]) expect(chipSkillOf(data)).toBeUndefined();
  });
});

describe('what it adds', () => {
  const chips = [{ skill: 'Humming', level: 3 }, { skill: 'Martial Arts (Drift)', level: 3 }, { skill: 'Handgun', level: 5 }];
  const term = (value: number) => ({ source: 'cyberware', label: 'Skill Chip', value });
  it('the difference to a lower own level, nothing at or above it, only for its Skill', () => {
    expect([0, 2, 3, 6].map((own) => chipTerm(chips, 'humming', own))).toEqual([term(3), term(1), null, null]);
    expect(chipTerm(chips, 'Martial Arts (Other)', 0)).toBeNull();
    expect(chipTerm([], 'Humming', 0)).toBeNull();
    expect(chipTerm([...chips, { skill: 'Humming', level: 4 }], 'Humming', 0)).toEqual(term(4));
  });
  it('an attack with the weapon\'s Skill, or with any Martial Arts form', () => {
    expect(attackChipTerm(chips, 'ranged', 'Handgun', 2)).toEqual(term(3));
    expect(attackChipTerm(chips, 'ranged', undefined, 2)).toBeNull();
    expect(attackChipTerm(chips, 'martial_arts', undefined, 1)).toEqual(term(2));
    expect(attackChipTerm(chips, 'brawling', undefined, 0)).toBeNull();
    expect(attackChipTerm([{ skill: 'Melee Weapon', level: 3 }], 'melee', 'Handgun', 0)).toEqual(term(3));
    expect(attackChipTerm([{ skill: 'Athletics', level: 3 }], 'thrown', undefined, 1)).toEqual(term(2));
  });
  it('chip Skills missing on a sheet are added once', () => {
    const sheet = [{ name: 'humming', level: 2 }];
    expect(withChipSkills(sheet, [...chips, chips[2]], (name) => ({ name, level: 0 }))).toEqual([
      ...sheet, { name: 'Martial Arts (Drift)', level: 0 }, { name: 'Handgun', level: 0 },
    ]);
  });
});

describe('chipGear', () => {
  const cw = (name: string, more: object) => ({ name, type: 'neuralware', humanity_loss: '0', cost: 10, install: 'clinic', description: '[EXAMPLE]', ...more }) as unknown as Cyberware;
  const LEVEL = 'User has one Skill at Level 4.';
  const lookup = makeCyberwareLookup([
    cw('Neural Link', { foundational: true, slots_provided: 5 }), cw('Chipware Socket', { requires: 'Neural Link', chipware_socket: true }),
    cw('Skill Chip', { requires: 'Chipware Socket', chipware: true, description: LEVEL }),
    cw('Pain Editor', { requires: 'Chipware Socket', chipware: true, description: 'User ignores the Seriously Wounded state.' }),
    cw('[EXAMPLE] Manual', { requires: 'Neural Link', description: LEVEL }),
  ]);
  let n = 0;
  const row = (item_name: string, over: object = {}) => ({ id: String(++n).padStart(3, '0'), item_name, item_category: 'cyberware', item_data: '{}', equipped: 1, slot: null, ...over });
  const chip = (over: object = {}) => row('Skill Chip', { item_data: '{"chip_skill":"Humming"}', ...over });
  const base = () => [row('Neural Link'), row('Chipware Socket')];
  it('reads working, named chips only', () => {
    expect(chipGear([...base(), chip()], lookup)).toEqual({ chips: [{ skill: 'Humming', level: 4 }], painless: false });
    expect(chipGear([...base(), row('Pain Editor')], lookup)).toEqual({ chips: [], painless: true });
    const none = [
      [...base(), row('Skill Chip')], [...base(), chip({ equipped: 0 })], [chip()], [chip({ item_category: 'gear' })], [],
      [...base(), chip({ item_data: '{"chip_skill":"Humming","destroyed":true}' })], [...base(), row('Pain Editor', { equipped: 0 })],
      [row('Neural Link'), row('[EXAMPLE] Manual', { item_data: '{"chip_skill":"Humming"}' })],
    ];
    for (const rows of none) expect(chipGear(rows, lookup)).toEqual({ chips: [], painless: false });
  });
});
