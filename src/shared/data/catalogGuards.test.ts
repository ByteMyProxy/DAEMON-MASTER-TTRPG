// #259 Phase 1: validators and key helpers. Expected values come from the Core Rulebook PDF and the plan.
// GameDataService core-override cases live in src/main/services/GameDataService.newCategories.test.ts.
import { describe, it, expect } from 'vitest';
import { CATALOG_VALIDATORS, SKILL_CATEGORIES, AMMO_TYPES, AMMO_COST_UNITS, MELEE_CLASSES, DEMON_STAT_LIMITS, VEHICLE_LIMITS } from './catalogGuards.js';
import { catalogItemKey, precedenceKey, PRECEDENCE_CATEGORIES, CATEGORY_ERROR, CATALOG_CATEGORIES } from '../types/gamedata.js';

const isInjury = CATALOG_VALIDATORS['critical-injuries'];
const isSkill = CATALOG_VALIDATORS.skills;
const isAmmo = CATALOG_VALIDATORS.ammunition;
const isAttachment = CATALOG_VALIDATORS['weapon-attachments'];

// PDF head roll 2.
const LOST_EYE = {
  name: 'Lost Eye',
  location: 'head',
  roll: 2,
  effect: '[EXAMPLE] Vision-based checks suffer a penalty; the base Death Save Penalty rises.',
  quick_fix: 'N/A',
  treatment: 'Surgery DV17',
  death_save_penalty: 1,
};

const SKILL = { name: 'Brawling', stat: 'DEX', category: 'fighting', description: 'Hand-to-hand.' };

const AMMO = { name: 'Basic Bullets', cost: 10, cost_unit: 'per_10_units', availability: 'cheap', compatible_ammo_types: ['bullet'], effect: '' };

const ATTACHMENT = { name: 'Smartgun Link', cost: 500, availability: 'expensive', slot_cost: 1, eligible_weapons: ['all_ranged'], prevents_concealment: false, effect: 'x' };

describe('CATALOG_VALIDATORS["critical-injuries"]', () => {
  it('accepts head roll 2 "Lost Eye" with death_save_penalty 1, quick_fix "N/A", treatment "Surgery DV17"', () => {
    expect(isInjury(LOST_EYE)).toBe(true);
  });

  it('accepts body roll 12 "Dismembered Leg"', () => {
    expect(isInjury({ ...LOST_EYE, name: 'Dismembered Leg', location: 'body', roll: 12 })).toBe(true);
  });

  it('rejects roll 1', () => {
    expect(isInjury({ ...LOST_EYE, roll: 1 })).toBe(false);
  });

  it('rejects roll 13', () => {
    expect(isInjury({ ...LOST_EYE, roll: 13 })).toBe(false);
  });

  it('rejects roll 1.5', () => {
    expect(isInjury({ ...LOST_EYE, roll: 1.5 })).toBe(false);
  });

  it('rejects an unknown location', () => {
    expect(isInjury({ ...LOST_EYE, location: 'arm' })).toBe(false);
  });

  it('rejects a record that carries only numeric treatment_dv (no quick_fix/treatment text)', () => {
    const legacy: Record<string, unknown> = { ...LOST_EYE, treatment_dv: 17 };
    delete legacy.quick_fix;
    delete legacy.treatment;
    expect(isInjury(legacy)).toBe(false);
  });

  it('rejects death_save_penalty -1', () => {
    expect(isInjury({ ...LOST_EYE, death_save_penalty: -1 })).toBe(false);
  });

  it('rejects death_save_penalty 11', () => {
    expect(isInjury({ ...LOST_EYE, death_save_penalty: 11 })).toBe(false);
  });

  it('rejects death_save_penalty 1.5', () => {
    expect(isInjury({ ...LOST_EYE, death_save_penalty: 1.5 })).toBe(false);
  });

  it('accepts death_save_penalty 0 and 10', () => {
    expect(isInjury({ ...LOST_EYE, death_save_penalty: 0 })).toBe(true);
    expect(isInjury({ ...LOST_EYE, death_save_penalty: 10 })).toBe(true);
  });

  it('rejects over-long effect (2001), quick_fix (501) and treatment (501)', () => {
    expect(isInjury({ ...LOST_EYE, effect: 'x'.repeat(2001) })).toBe(false);
    expect(isInjury({ ...LOST_EYE, quick_fix: 'x'.repeat(501) })).toBe(false);
    expect(isInjury({ ...LOST_EYE, treatment: 'x'.repeat(501) })).toBe(false);
  });

  it('rejects empty effect, quick_fix and treatment', () => {
    expect(isInjury({ ...LOST_EYE, effect: '' })).toBe(false);
    expect(isInjury({ ...LOST_EYE, quick_fix: '' })).toBe(false);
    expect(isInjury({ ...LOST_EYE, treatment: '' })).toBe(false);
  });
});

describe('CATALOG_VALIDATORS.skills', () => {
  it('accepts a plain skill', () => {
    expect(isSkill(SKILL)).toBe(true);
  });

  it('rejects the skill name __proto__', () => {
    expect(isSkill({ ...SKILL, name: '__proto__' })).toBe(false);
  });

  it('rejects the skill name constructor', () => {
    expect(isSkill({ ...SKILL, name: 'constructor' })).toBe(false);
  });

  it('accepts cost_multiplier 1 and 2, rejects 3', () => {
    expect(isSkill({ ...SKILL, cost_multiplier: 1 })).toBe(true);
    expect(isSkill({ ...SKILL, cost_multiplier: 2 })).toBe(true);
    expect(isSkill({ ...SKILL, cost_multiplier: 3 })).toBe(false);
  });
});

describe('array caps', () => {
  it('rejects ammunition with 7 compatible_ammo_types and accepts 6', () => {
    expect(isAmmo({ ...AMMO, compatible_ammo_types: [...AMMO_TYPES] })).toBe(true);
    expect(isAmmo({ ...AMMO, compatible_ammo_types: [...AMMO_TYPES, 'bullet'] })).toBe(false);
  });

  it('clip_sizes: absent, or 1 to 40 types with a size of 1 to 200 (#604)', () => {
    const sizes = (clip_sizes: unknown) => isAttachment({ ...ATTACHMENT, clip_sizes });
    const one = { weapon: 'Pop', size: 7 };
    expect([sizes([one]), sizes(Array(40).fill(one)), sizes([{ ...one, size: 200 }])]).toEqual([true, true, true]);
    for (const bad of [[], Array(41).fill(one), [{ ...one, size: 0 }], [{ ...one, size: 201 }], [{ ...one, size: 1.5 }], [{ weapon: '', size: 7 }], [{ weapon: 'x'.repeat(101), size: 7 }], [null], [7], {}, 'x', null]) expect(sizes(bad), JSON.stringify(bad)?.slice(0, 60)).toBe(false);
  });

  it('rejects a weapon attachment with 51 eligible_weapons and accepts 50', () => {
    expect(isAttachment({ ...ATTACHMENT, eligible_weapons: Array.from({ length: 50 }, (_, i) => `w${i}`) })).toBe(true);
    expect(isAttachment({ ...ATTACHMENT, eligible_weapons: Array.from({ length: 51 }, (_, i) => `w${i}`) })).toBe(false);
  });
});

describe('exported enums', () => {
  it('exports SKILL_CATEGORIES, AMMO_TYPES and AMMO_COST_UNITS', () => {
    expect(SKILL_CATEGORIES).toEqual(['awareness', 'body', 'control', 'education', 'fighting', 'performance', 'ranged_weapon', 'social', 'technique']);
    expect(AMMO_TYPES).toEqual(['bullet', 'slug', 'shell', 'arrow', 'grenade', 'rocket']);
    expect(AMMO_COST_UNITS).toEqual(['per_10_units', 'per_unit']);
  });
});

describe('#475 weapons guard', () => {
  const isWeapon = CATALOG_VALIDATORS.weapons;
  const EXOTIC = { name: '[EXAMPLE] Glow Sling', type: 'exotic', cost: 50, availability: 'premium' };

  it('exports MELEE_CLASSES', () => {
    expect(MELEE_CLASSES).toEqual(['light', 'medium', 'heavy', 'very_heavy']);
  });

  it('damage/rof are optional for an exotic only', () => {
    expect(isWeapon(EXOTIC)).toBe(true);
    expect(isWeapon({ ...EXOTIC, type: 'ranged' })).toBe(false);
    expect(isWeapon({ ...EXOTIC, type: 'melee', damage: '1d6' })).toBe(false);
    expect(isWeapon({ ...EXOTIC, type: 'melee', damage: '1d6', rof: 2 })).toBe(true);
  });

  it('alt_fire accepts allowlisted own keys only', () => {
    const r = { ...EXOTIC, damage: '2d6', rof: 1 };
    expect(isWeapon({ ...r, alt_fire: { autofire: 2, shotgun_shell: true } })).toBe(true);
    expect(isWeapon({ ...r, alt_fire: { constructor: true } })).toBe(false);
    expect(isWeapon({ ...r, alt_fire: { autofire: '3' } })).toBe(false);
    expect(isWeapon({ ...r, alt_fire: null })).toBe(false);
  });
});

describe('#476 vehicle and Demon fields guard', () => {
  const isVehicle = CATALOG_VALIDATORS.vehicles;
  const isProgram = CATALOG_VALIDATORS.programs;
  const SLED = { name: '[EXAMPLE] Hover Sled', cost: 30000, availability: 'super_luxury' };
  const DEMON = { name: '[EXAMPLE] Gremlin', type: 'demon', cost: 1000, availability: 'very_expensive' };
  const STATS = { rez: 9, interface: 2, net_actions: 1, combat_number: 11 };

  it('exports the invented caps the extractor schema shares', () => {
    expect(VEHICLE_LIMITS).toEqual({
      sdp: { min: 1, max: 1000 }, combat_move: { min: 0, max: 100 },
      narrative_mph: { min: 0, max: 10000 }, narrative_kph: { min: 0, max: 10000 }, rooms: { min: 1, max: 50 },
    });
    expect(DEMON_STAT_LIMITS).toEqual({
      rez: { min: 1, max: 100 }, interface: { min: 0, max: 20 }, net_actions: { min: 0, max: 10 }, combat_number: { min: 0, max: 30 },
    });
  });

  it('vehicle numbers are optional integers in range; per_room is exactly true', () => {
    expect(isVehicle({ ...SLED, sdp: 40, combat_move: 0, narrative_mph: 10000, narrative_kph: 0, per_room: true })).toBe(true);
    expect(isVehicle({ ...SLED, narrative_mph: -1 })).toBe(false);
    expect(isVehicle({ ...SLED, sdp: Number.NaN })).toBe(false);
    expect(isVehicle({ ...SLED, per_room: 'true' })).toBe(false);
  });

  it('demon_stats needs exactly the four own keys; an inherited key does not count', () => {
    expect(isProgram({ ...DEMON, demon_stats: STATS })).toBe(true);
    const inherited = Object.create({ combat_number: 11 }) as Record<string, unknown>;
    Object.assign(inherited, { rez: 9, interface: 2, net_actions: 1 });
    expect(isProgram({ ...DEMON, demon_stats: inherited })).toBe(false);
    expect(isProgram({ ...DEMON, demon_stats: { ...STATS, constructor: 1 } })).toBe(false);
    expect(isProgram({ ...DEMON, demon_stats: { ...STATS, combat_number: undefined } })).toBe(false);
    expect(isProgram({ ...DEMON, demon_stats: null })).toBe(false);
  });

  it('demon_stats is refused on every non-Demon type', () => {
    expect(isProgram({ ...DEMON, type: 'hardware', demon_stats: STATS })).toBe(false);
    expect(isProgram({ ...DEMON, type: 'attacker', slot_cost: 1, stats: { atk: 1, def: 1, rez: 1 }, demon_stats: STATS })).toBe(false);
  });
});

describe('catalog key helpers', () => {
  it('catalogItemKey is location:name for injuries and the name otherwise', () => {
    expect(catalogItemKey('critical-injuries', LOST_EYE)).toBe('head:Lost Eye');
    expect(catalogItemKey('skills', SKILL)).toBe('Brawling');
    expect(catalogItemKey('weapons', { name: 'Very Heavy Pistol' })).toBe('Very Heavy Pistol');
  });

  it('precedenceKey is location|roll for injuries, the lowercase name for skills, table|roll_min for lifepath, undefined otherwise', () => {
    expect(precedenceKey('critical-injuries', LOST_EYE)).toBe('head|2');
    expect(precedenceKey('skills', { name: 'Martial Arts' })).toBe('martial arts');
    expect(precedenceKey('weapons', { name: 'Very Heavy Pistol' })).toBeUndefined();
    expect(PRECEDENCE_CATEGORIES).toEqual(['critical-injuries', 'skills', 'lifepath', 'programs', 'situational-modifiers', 'role-templates', 'net-architecture', 'item-repair', 'medical-services', 'range-table', 'special-moves', 'economy', 'hazards', 'npc-stat-blocks', 'encounters', 'role-abilities']);
    // #468: situational modifiers use dedupNameKey(name)
    expect(precedenceKey('situational-modifiers', { name: '  [EXAMPLE]   Thick FOG ' })).toBe('[example] thick fog');
  });

  it('#261 S1a: precedenceKey for programs is programNameKey(name) (trademark signs, NFKC, case folded, whitespace removed: #257)', () => {
    expect(precedenceKey('programs', { name: '  Hell\u00aehound ' })).toBe('hellhound');
    expect(precedenceKey('programs', { name: 'Hellhound' })).toBe(precedenceKey('programs', { name: 'HELLHOUND' }));
    expect(precedenceKey('programs', { name: 'Black  ICE\u2122' })).toBe('blackice');
    expect(precedenceKey('programs', { name: 'DNA Lock' })).toBe(precedenceKey('programs', { name: 'DNALock' }));
    expect(precedenceKey('programs', { name: 5 })).toBeUndefined();
    expect(precedenceKey('programs', { name: {} })).toBeUndefined();
  });

  it('returns undefined for {location:{toString:1}, roll:[7]} (never stringifies objects)', () => {
    const bad = { name: 'X', location: { toString: 1 }, roll: [7] };
    expect(catalogItemKey('critical-injuries', bad)).toBeUndefined();
    expect(precedenceKey('critical-injuries', bad)).toBeUndefined();
  });

  it('returns undefined for {name:{}}', () => {
    expect(catalogItemKey('weapons', { name: {} })).toBeUndefined();
    expect(catalogItemKey('critical-injuries', { name: {}, location: 'body', roll: 7 })).toBeUndefined();
    expect(precedenceKey('skills', { name: {} })).toBeUndefined();
  });

  it('returns undefined for roll NaN', () => {
    expect(precedenceKey('critical-injuries', { ...LOST_EYE, roll: NaN })).toBeUndefined();
  });

  it('returns undefined for non-object items', () => {
    expect(catalogItemKey('weapons', null)).toBeUndefined();
    expect(precedenceKey('skills', 'Brawling')).toBeUndefined();
  });

  it('CATEGORY_ERROR lists all categories', () => {
    expect(CATEGORY_ERROR).toBe(`category must be one of: ${CATALOG_CATEGORIES.join(', ')}`);
  });
});

// #282: a gear row may carry shield hit points; the load-time guard enforces the same bound as GEAR_SCHEMA.hp and
// isShield (integer 0-100, final epic review: the old 0-200 any-number bound let rows through that isShield rejects).
describe('CATALOG_VALIDATORS.gear hp', () => {
  const isGear = CATALOG_VALIDATORS.gear;
  const GEAR = { name: 'Riot Plate', category: 'Armor', cost: 100, availability: 'everyday' };

  it('accepts a row without hp and hp 0, 10 and 100', () => {
    expect(isGear(GEAR)).toBe(true);
    for (const hp of [0, 10, 100]) expect(isGear({ ...GEAR, hp }), `hp ${hp}`).toBe(true);
  });

  it('rejects negative, over-limit, non-integer, string and NaN hp', () => {
    for (const hp of [-1, 101, 150, 200, 12.5, '10', Number.NaN]) expect(isGear({ ...GEAR, hp }), `hp ${String(hp)}`).toBe(false);
  });
});

// Final epic review (L1): an armor row is either standard armor (sp) or a shield (integer hp 0-100, no sp), the same
// rule as ARMOR_SCHEMA (`not: { required: ['sp','hp'] }`) and isShield, so a loaded shield is always shown as a shield.
describe('CATALOG_VALIDATORS.armor sp/hp', () => {
  const isArmor = CATALOG_VALIDATORS.armor;
  const ARMOR = { name: 'Bulletproof Shield', penalty: 0, covers: ['body'], cost: 100, availability: 'premium' };

  it('accepts standard armor with sp and a shield with hp 0, 10 and 100', () => {
    expect(isArmor({ ...ARMOR, sp: 11 })).toBe(true);
    for (const hp of [0, 10, 100]) expect(isArmor({ ...ARMOR, hp }), `hp ${hp}`).toBe(true);
  });

  it('rejects a shield hp of 101, 150 or 12.5', () => {
    for (const hp of [101, 150, 12.5]) expect(isArmor({ ...ARMOR, hp }), `hp ${hp}`).toBe(false);
  });

  it('rejects a row carrying both sp and hp (sp 0 included)', () => {
    expect(isArmor({ ...ARMOR, sp: 0, hp: 10 })).toBe(false);
    expect(isArmor({ ...ARMOR, sp: 11, hp: 10 })).toBe(false);
  });

  it('rejects a row with neither sp nor hp', () => {
    expect(isArmor(ARMOR)).toBe(false);
  });
});

describe('#261 programs guard: stats ranges (iceStats.ts)', () => {
  const P = { name: 'Synthetic Blade', type: 'attacker', cost: 50, availability: 'costly', slot_cost: 1, stats: { atk: 1, def: 0, rez: 0 } };
  const ok = (stats: Record<string, unknown>) => CATALOG_VALIDATORS.programs({ ...P, stats });
  it('accepts stats in range', () => {
    expect(ok({ atk: 20, def: 0, rez: 100 })).toBe(true);
    expect(ok({ per: 0, spd: 20, atk: 1, def: 2, rez: 7 })).toBe(true);
  });
  it('rejects out-of-range, negative or non-finite stats', () => {
    expect(ok({ atk: 21, def: 0, rez: 0 })).toBe(false);
    expect(ok({ atk: -1, def: 0, rez: 0 })).toBe(false);
    expect(ok({ atk: 1, def: 0, rez: 101 })).toBe(false);
    expect(ok({ atk: 1, def: 0, rez: -1 })).toBe(false);
    expect(ok({ atk: 1, def: 0, rez: 0, per: 21 })).toBe(false);
    expect(ok({ atk: 1, def: 0, rez: 0, spd: Infinity })).toBe(false);
  });
  it('rejects non-integer stats and Black ICE REZ 0 (schema parity, security run-2)', () => {
    expect(ok({ atk: 1.5, def: 0, rez: 0 })).toBe(false);
    expect(ok({ atk: 1, def: 0, rez: 7.5 })).toBe(false);
    expect(ok({ atk: 1, def: 0, rez: 0, per: 2.5 })).toBe(false);
    const ice = { ...P, type: 'black_ice', slot_cost: 2 };
    expect(CATALOG_VALIDATORS.programs({ ...ice, stats: { per: 4, spd: 6, atk: 2, def: 2, rez: 0 } })).toBe(false);
    expect(CATALOG_VALIDATORS.programs({ ...ice, stats: { per: 4, spd: 6, atk: 2, def: 2, rez: 15 } })).toBe(true);
  });
});

describe('programs guard: slot and name bounds (netrun state schema, epic #249 hardening)', () => {
  const P = { name: 'Synthetic Blade', type: 'attacker', cost: 50, availability: 'costly', slot_cost: 1, stats: { atk: 1, def: 0, rez: 0 } };
  const ok = (extra: Record<string, unknown>) => CATALOG_VALIDATORS.programs({ ...P, ...extra });
  it('accepts slot_cost and slots 0-20 and a 100-char name', () => {
    expect(ok({ slot_cost: 0, slots: 0 })).toBe(true);
    expect(ok({ slot_cost: 20, slots: 20 })).toBe(true);
    expect(ok({ name: 'x'.repeat(100) })).toBe(true);
  });
  it('rejects slot_cost or slots above 20, negative, fractional or non-finite', () => {
    for (const v of [21, -1, 1.5, Infinity, NaN, 1e9]) {
      expect(ok({ slot_cost: v })).toBe(false);
      expect(ok({ slots: v })).toBe(false);
    }
  });
  it('rejects a name over 100 characters', () => {
    expect(ok({ name: 'x'.repeat(101) })).toBe(false);
  });
});

describe('dedupNameKey input cap (#261 security run-2)', () => {
  it('caps the input before NFKC so a hostile name cannot expand without bound', async () => {
    const { dedupNameKey, DEDUP_NAME_KEY_MAX_INPUT } = await import('../types/gamedata.js');
    const key = dedupNameKey('ﷺ'.repeat(1_000_000));
    // U+FDFA expands to 18 code units under NFKC; the key is bounded by the cap, not the input.
    expect(key.length).toBeLessThanOrEqual(DEDUP_NAME_KEY_MAX_INPUT);
    expect(dedupNameKey('Kevlar ®')).toBe(dedupNameKey('kevlar®'));
  });
  it('neither cut leaves half a character (#889)', async () => {
    const { dedupNameKey, meaningNameKey } = await import('../types/gamedata.js');
    // After NFKC (U+2057 becomes four marks) the smiley sits on the cut; no letter or digit, so the meaning key is this key.
    const marks = '\u2057'.repeat(127) + '***';
    expect(dedupNameKey(`${marks}\u{1F600}`)).toBe(dedupNameKey(marks));
    expect(meaningNameKey(`${marks}\u{1F600}`)).toBe(dedupNameKey(marks));
    expect(dedupNameKey(`${'x'.repeat(511)}\u{1F600}`)).toBe('x'.repeat(511)); // the cut before NFKC
  });
});

// #359 Phase 3 (decision 3): the guards enforce the numeric ranges the extractor schemas (GameDataExtractor.ts Ajv)
// enforce. One reject (negative / out of range) and one boundary accept per field.
describe('numeric bounds match the extractor schemas (#359)', () => {
  const WEAPON = { name: 'Gun', type: 'ranged', damage: '2d6', rof: 2, cost: 50, availability: 'costly' };
  const ARMOR = { name: 'Jacket', sp: 11, penalty: 0, covers: ['body'], cost: 100, availability: 'costly' };
  const SHIELD = { name: 'Shield', hp: 20, penalty: 0, covers: ['body'], cost: 100, availability: 'costly' };
  const WARE = { name: 'Ware', type: 'neuralware', humanity_loss: '1d6', cost: 500, install: 'clinic' };
  const GEAR = { name: 'Agent', category: 'Electronics', cost: 100, availability: 'costly' };
  const VEHICLE = { name: 'Car', cost: 20000, availability: 'luxury' };
  const v = CATALOG_VALIDATORS;

  it.each([
    ['weapons', 'rof', -1, 0, WEAPON],
    ['weapons', 'magazine', -1, 0, WEAPON],
    ['cyberware', 'slots_provided', -1, 0, WARE],
    ['cyberware', 'slot_cost', -1, 0, WARE],
    ['cyberware', 'max_per_character', -1, 0, WARE],
    ['gear', 'sp', -1, 0, GEAR],
    ['gear', 'rof', -1, 0, GEAR],
    ['gear', 'magazine', -1, 0, GEAR],
    ['gear', 'slot_cost', -1, 0, GEAR],
    ['gear', 'seats', -1, 0, GEAR],
    ['gear', 'penalty', 1, -10, GEAR],
    ['gear', 'penalty', -11, 0, GEAR],
    ['vehicles', 'seats', -1, 0, VEHICLE],
    ['weapon-attachments', 'slot_cost', -1, 0, ATTACHMENT],
    ['armor', 'sp', 51, 50, ARMOR],
    ['armor', 'sp', -1, 0, ARMOR],
    ['armor', 'penalty', 1, -10, ARMOR],
    ['armor', 'penalty', -11, 0, ARMOR],
  ] as const)('%s.%s: %s rejected, %s accepted', (category, field, bad, good, fixture) => {
    const guard = v[category as keyof typeof v] as (i: unknown) => boolean;
    expect(guard(fixture)).toBe(true);
    expect(guard({ ...fixture, [field]: bad })).toBe(false);
    expect(guard({ ...fixture, [field]: good })).toBe(true);
  });

  it('armor {sp: 51} rejected, {sp: 50, penalty: -10} accepted, {penalty: 1} rejected', () => {
    expect(v.armor({ ...ARMOR, sp: 51 })).toBe(false);
    expect(v.armor({ ...ARMOR, sp: 50, penalty: -10 })).toBe(true);
    expect(v.armor({ ...ARMOR, penalty: 1 })).toBe(false);
  });

  it('a shield {hp: 20} with no sp is accepted; a shield with sp is still rejected (sp XOR hp)', () => {
    expect(v.armor(SHIELD)).toBe(true);
    expect(v.armor({ ...SHIELD, sp: 0 })).toBe(false);
  });

  it('weapon {rof: -1} rejected', () => {
    expect(v.weapons({ ...WEAPON, rof: -1 })).toBe(false);
  });

  it('gear skill_bonus.bonus stays unbounded, as in the schema', () => {
    expect(v.gear({ ...GEAR, skill_bonus: { skills: ['Stealth'], bonus: -3 } })).toBe(true);
  });

  it('a combat program with a negative slot_cost is rejected', () => {
    const P = { name: 'Sword', type: 'attacker', class: 'Attacker', cost: 100, availability: 'premium', slot_cost: 1, stats: { atk: 1, def: 0, rez: 0 } };
    expect(v.programs(P)).toBe(true);
    expect(v.programs({ ...P, slot_cost: -1 })).toBe(false);
  });
});
