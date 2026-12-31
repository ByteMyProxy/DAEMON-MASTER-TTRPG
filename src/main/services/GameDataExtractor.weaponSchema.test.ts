// #475 Phase 1: WEAPON_SCHEMA (extractor Ajv) and CATALOG_VALIDATORS.weapons (loader guard) agree on every row,
// so the guard is never stricter than the schema and every written row also loads. Invented [EXAMPLE] rows only.
import Ajv from 'ajv';
import { GameDataExtractor, WEAPON_SCHEMA, WEAPONS_GUARD_ERROR } from './GameDataExtractor.js';
import { EXOTIC_FLAGS, EXOTIC_LIMITS, EXOTIC_NUMBERS } from '../../shared/combat/exoticRules.js';
import { CATALOG_VALIDATORS } from '../../shared/data/catalogGuards.js';

const RANGED = {
  name: '[EXAMPLE] Pocket Pistol', type: 'ranged', damage: '3d4', rof: 2, cost: 70, availability: 'costly',
};
const MELEE = { name: '[EXAMPLE] Pipe', type: 'melee', damage: '2d4', rof: 2, cost: 40, availability: 'costly' };
const EXOTIC = { name: '[EXAMPLE] Glow Sling', type: 'exotic', cost: 50, availability: 'premium' };

const RULES = {
  ...Object.fromEntries(EXOTIC_FLAGS.map((k) => [k, true])), ...Object.fromEntries(EXOTIC_NUMBERS.map((k) => [k, EXOTIC_LIMITS[k][1]])),
  battery: { shots: 5, hours: 3, cost: 0 }, loads: { type: 'shell', only: 'named', named: 'glowing' }, check: { dv: 14, skill: 'Resist Torture/Drugs', injury: 'Cracked Example', disables: 3 },
  lowers_sp: { by: 2, with: 'glue' }, shooter: { without: 'eye', injury: 'Cracked Example' }, built_in: 'Example Lamp',
};

/** JSON-parsed, so a `__proto__` key is an own property (as in an LLM answer). */
const protoAltFire = JSON.parse('{"name":"[EXAMPLE] Proto","type":"ranged","damage":"3d4","rof":2,"cost":70,'
  + '"availability":"costly","alt_fire":{"__proto__":true}}') as Record<string, unknown>;

const ACCEPTED: Array<[string, Record<string, unknown>]> = [
  ['plain ranged row', RANGED],
  ['plain melee row', MELEE],
  ['exotic with no damage and no rof', EXOTIC],
  ['exotic with dice damage and rof', { ...EXOTIC, damage: '2d6', rof: 1, counterpart: '[EXAMPLE] Pocket Pistol' }],
  ['hands 2', { ...RANGED, hands: 2 }],
  ['hands 1', { ...RANGED, hands: 1 }],
  ['melee_class very_heavy', { ...MELEE, melee_class: 'very_heavy' }],
  ['ammo_type slug', { ...RANGED, ammo_type: 'slug' }],
  ['alt_fire autofire + suppressive', { ...RANGED, alt_fire: { autofire: 3, suppressive_fire: true } }],
  ['alt_fire every flag', { ...RANGED, alt_fire: { autofire: 10, suppressive_fire: true, shotgun_shell: true, explosive: true } }],
  ['ranged damage "special" (a printed string)', { ...RANGED, damage: 'special' }],
  ['exotic that burns and spares (#773)', { ...EXOTIC, burns: 20, no_critical_injury: true }],
  ['exotic whose text was read (#598)', { ...EXOTIC, exotic_rules: {} }],
  ['exotic with every rule', { ...EXOTIC, exotic_rules: RULES }],
  ['counterpart of 200 characters', { ...EXOTIC, counterpart: 'x'.repeat(200) }],
];

const REJECTED: Array<[string, Record<string, unknown>]> = [
  ['ranged row with no damage', (({ damage: _d, ...r }) => r)(RANGED)],
  ['melee row with no rof', (({ rof: _r, ...r }) => r)(MELEE)],
  ['ranged damage ""', { ...RANGED, damage: '' }],
  ['exotic damage ""', { ...EXOTIC, damage: '' }],
  ['name ""', { ...RANGED, name: '' }],
  ['hands 3', { ...RANGED, hands: 3 }],
  ['hands "1"', { ...RANGED, hands: '1' }],
  ['melee_class huge', { ...MELEE, melee_class: 'huge' }],
  ['ammo_type laser', { ...RANGED, ammo_type: 'laser' }],
  ['ammo_type __proto__', { ...RANGED, ammo_type: '__proto__' }],
  ['alt_fire {}', { ...RANGED, alt_fire: {} }],
  ['alt_fire autofire 11', { ...RANGED, alt_fire: { autofire: 11 } }],
  ['alt_fire autofire 1', { ...RANGED, alt_fire: { autofire: 1 } }],
  ['alt_fire autofire 2.5', { ...RANGED, alt_fire: { autofire: 2.5 } }],
  ['alt_fire explosive false', { ...RANGED, alt_fire: { explosive: false } }],
  ['alt_fire unknown key burst', { ...RANGED, alt_fire: { burst: true } }],
  ['alt_fire an array', { ...RANGED, alt_fire: [] }],
  ['alt_fire JSON __proto__ key', protoAltFire],
  ['burns 0', { ...EXOTIC, burns: 0 }],
  ['burns 21', { ...EXOTIC, burns: 21 }],
  ['burns 1.5', { ...EXOTIC, burns: 1.5 }],
  ['no_critical_injury false', { ...EXOTIC, no_critical_injury: false }],
  ...[
    { other: 1 }, { magazine: 0 }, { magazine: 201 }, { magazine: 1.5 }, { magazine: '6' }, { no_aimed: false }, { battery: {} }, { battery: { shots: 5, more: 1 } }, { battery: [] }, { loads: { type: 'bullet', only: 'any' } },
    { loads: { type: 'shell' } }, { check: { dv: 14 } }, { check: { dv: 31, skill: 'Cybertech' } }, { lowers_sp: 2 }, { lowers_sp: { by: 2, with: '<b>' } }, { shooter: { without: 'nose', injury: 'Cracked Example' } },
    { built_in: 'a\nb' }, { built_in: 'x'.repeat(61) }, JSON.parse('{"__proto__": {"magazine": 6}}'), [], null, 'x',
  ].map((exotic_rules): [string, Record<string, unknown>] => [`exotic_rules ${JSON.stringify(exotic_rules).slice(0, 80)}`, { ...EXOTIC, exotic_rules }]),
  ['counterpart of 201 characters', { ...EXOTIC, counterpart: 'x'.repeat(201) }],
  ['counterpart ""', { ...EXOTIC, counterpart: '' }],
  ['exotic rof -1', { ...EXOTIC, rof: -1 }],
];

describe('#475 WEAPON_SCHEMA / CATALOG_VALIDATORS.weapons parity', () => {
  // A fresh default (strict) Ajv: compiling pins that the if/then/else form is valid in strict mode.
  const schema = new Ajv().compile(WEAPON_SCHEMA);
  const guard = CATALOG_VALIDATORS.weapons;

  it('compiles under default (strict) Ajv', () => {
    expect(typeof schema).toBe('function');
  });

  it.each(ACCEPTED)('both accept: %s', (_label, row) => {
    expect(schema(row)).toBe(true);
    expect(guard(row)).toBe(true);
  });

  it.each(REJECTED)('both reject: %s', (_label, row) => {
    expect(schema(row)).toBe(false);
    expect(guard(row)).toBe(false);
  });

  it('the JSON __proto__ alt_fire fixture really carries an own __proto__ key', () => {
    expect(Object.keys(protoAltFire.alt_fire as object)).toEqual(['__proto__']);
  });
});

describe('#475 validateItem weapons guard error', () => {
  const extractor = new GameDataExtractor({} as never, {} as never);

  it('accepts a valid exotic with no damage', () => {
    expect(extractor.validateItem('weapons', EXOTIC)).toEqual({ valid: true, errors: [] });
  });

  it('a row that passes Ajv but fails only the guard gives exactly WEAPONS_GUARD_ERROR', () => {
    // Ajv counts maxLength in code points, the guard in UTF-16 units: 150 astral characters are 300 units.
    const row = { ...RANGED, name: '\u{1F600}'.repeat(150) };
    expect(new Ajv().compile(WEAPON_SCHEMA)(row)).toBe(true);
    expect(CATALOG_VALIDATORS.weapons(row)).toBe(false);
    expect(extractor.validateItem('weapons', row)).toEqual({ valid: false, errors: [WEAPONS_GUARD_ERROR] });
    expect(WEAPONS_GUARD_ERROR).toBe('/ weapon fields out of bounds');
  });

  it('an Ajv failure still reports the Ajv message, not the guard text', () => {
    const r = extractor.validateItem('weapons', { ...RANGED, hands: 3 });
    expect(r.valid).toBe(false);
    expect(r.errors).not.toContain(WEAPONS_GUARD_ERROR);
  });
});
