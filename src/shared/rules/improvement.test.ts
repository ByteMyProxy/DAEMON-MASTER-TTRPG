import { describe, it, expect } from 'vitest';
import {
  MAX_IMPROVEMENT_LEVEL,
  SPECIALISATION_BASES,
  skillIpCost,
  roleIpCost,
  skillIpCostOrNull,
  roleIpCostOrNull,
  normSkillName,
  characterSkillName,
  BASIC_SKILL_MAP,
  buildSkillCatalogMap,
  resolveCatalogSkill,
  skillMultiplier,
  parseSpecialised,
  isSpecialisationBase,
  buildSpecialisedName,
} from './improvement.js';

// Synthetic base-like catalog rows (names/stats/x2 flags as in the core skill list).
const CATALOG = [
  { name: 'Brawling', stat: 'DEX', category: 'fighting', description: 'x' },
  { name: 'Martial Arts', stat: 'DEX', category: 'fighting', description: 'x', cost_multiplier: 2 },
  { name: 'Language', stat: 'INT', category: 'education', description: 'x' },
  { name: 'Local Expert', stat: 'INT', category: 'education', description: 'x' },
  { name: 'Science', stat: 'INT', category: 'education', description: 'x' },
  { name: 'Play Instrument', stat: 'TECH', category: 'technique', description: 'x' },
  { name: 'Handgun', stat: 'REF', category: 'ranged_weapon', description: 'x' },
];

describe('Improvement Point costs (Core Rulebook IP tables)', () => {
  it('Typical skills cost 20 x next level (printed p.411: 20..200)', () => {
    expect([1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map(n => skillIpCost(n, 1)))
      .toEqual([20, 40, 60, 80, 100, 120, 140, 160, 180, 200]);
  });

  it('Difficult (x2) skills cost 40 x next level (md :15708: 40..400)', () => {
    expect([1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map(n => skillIpCost(n, 2)))
      .toEqual([40, 80, 120, 160, 200, 240, 280, 320, 360, 400]);
  });

  it('Role Ability costs 60 x next rank (md :15716: 60..600)', () => {
    expect([1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map(n => roleIpCost(n)))
      .toEqual([60, 120, 180, 240, 300, 360, 420, 480, 540, 600]);
  });

  it('throwing versions reject level 0, 11, 1.5, NaN and multiplier 3', () => {
    for (const bad of [0, 11, 1.5, NaN]) {
      expect(() => skillIpCost(bad, 1)).toThrow(RangeError);
      expect(() => roleIpCost(bad)).toThrow(RangeError);
    }
    expect(() => skillIpCost(3, 3)).toThrow(RangeError);
  });

  it('OrNull versions return null at 0, 11, 2.5, NaN', () => {
    for (const bad of [0, 11, 2.5, NaN]) {
      expect(skillIpCostOrNull(bad, 1)).toBeNull();
      expect(roleIpCostOrNull(bad)).toBeNull();
    }
    expect(skillIpCostOrNull(3, 3)).toBeNull();
  });

  it('OrNull versions match the throwing versions on valid levels', () => {
    for (let n = 1; n <= 10; n++) {
      expect(skillIpCostOrNull(n, 1)).toBe(skillIpCost(n, 1));
      expect(skillIpCostOrNull(n, 2)).toBe(skillIpCost(n, 2));
      expect(roleIpCostOrNull(n)).toBe(roleIpCost(n));
    }
  });

  it('MAX_IMPROVEMENT_LEVEL is 10', () => {
    expect(MAX_IMPROVEMENT_LEVEL).toBe(10);
  });
});

describe('skill naming helpers', () => {
  it('normSkillName trims and lowercases but keeps the inner double space', () => {
    expect(normSkillName(' Martial  Arts ')).toBe('martial  arts');
  });

  it('characterSkillName maps Local Expert and Language to the stored-style names', () => {
    expect(characterSkillName('Local Expert')).toBe('Local Expert (Your Home)');
    expect(characterSkillName('Language')).toBe('Language (Streetslang)');
    expect(characterSkillName('Brawling')).toBe('Brawling');
  });

  it('characterSkillName("__proto__") is unchanged (no prototype hit)', () => {
    expect(characterSkillName('__proto__')).toBe('__proto__');
    expect(characterSkillName('hasOwnProperty')).toBe('hasOwnProperty');
    expect(Object.hasOwn(BASIC_SKILL_MAP, '__proto__')).toBe(false);
  });
});

describe('buildSkillCatalogMap / resolveCatalogSkill / skillMultiplier', () => {
  const map = buildSkillCatalogMap(CATALOG);

  it('Martial Arts has mult 2, Brawling 1', () => {
    expect(map.get('martial arts')?.mult).toBe(2);
    expect(map.get('brawling')?.mult).toBe(1);
  });

  it('"martial arts " resolves the same entry', () => {
    expect(resolveCatalogSkill(map, 'martial arts ')).toBe(map.get('martial arts'));
  });

  it('unknown names resolve to undefined', () => {
    expect(resolveCatalogSkill(map, 'Underwater Basket Weaving')).toBeUndefined();
  });

  it('skips {name:{}} and null rows; a __proto__ name is harmless', () => {
    const m = buildSkillCatalogMap([null, { name: {} }, 'Brawling', { name: '__proto__', stat: 'INT' }, ...CATALOG]);
    expect(m.get('brawling')?.name).toBe('Brawling');
    expect(m.get('__proto__')?.name).toBe('__proto__');
    expect(({} as Record<string, unknown>).stat).toBeUndefined();
    expect(buildSkillCatalogMap('nope').size).toBe(0);
  });

  it('resolveCatalogSkill(map, "brawling") returns the catalog casing and stat', () => {
    expect(resolveCatalogSkill(map, 'brawling')).toEqual({ name: 'Brawling', stat: 'DEX', mult: 1 });
  });

  it('a specialisation variant resolves to its base entry', () => {
    expect(resolveCatalogSkill(map, 'Language (Streetslang)')).toBe(map.get('language'));
  });

  it('"Martial Arts  (judo)" (two spaces) is undefined', () => {
    expect(resolveCatalogSkill(map, 'Martial Arts  (judo)')).toBeUndefined();
  });

  it('skillMultiplier follows the resolved base', () => {
    expect(skillMultiplier(map, 'Martial Arts (Karate)')).toBe(2);
    expect(skillMultiplier(map, 'martial arts (karate)')).toBe(2);
    expect(skillMultiplier(map, 'Language (Japanese)')).toBe(1);
    expect(skillMultiplier(map, 'Handgun (Glock)')).toBe(1);
  });
});

describe('parseSpecialised', () => {
  it('accepts the 5 PDF bases only', () => {
    expect(SPECIALISATION_BASES).toEqual(['Language', 'Local Expert', 'Science', 'Martial Arts', 'Play Instrument']);
    for (const base of SPECIALISATION_BASES) {
      expect(parseSpecialised(`${base} (Something)`)).toEqual({ base, spec: 'Something' });
    }
    expect(parseSpecialised('Handgun (Glock)')).toBeNull();
    expect(parseSpecialised('Brawling')).toBeNull();
  });

  it('matches the base case-insensitively and returns the canonical base', () => {
    expect(parseSpecialised('martial arts (judo)')).toEqual({ base: 'Martial Arts', spec: 'judo' });
  });

  it('rejects nested parentheses', () => {
    expect(parseSpecialised('Language (Ja(pa)n)')).toBeNull();
    expect(parseSpecialised('Language ((x))')).toBeNull();
  });

  it('rejects outer spaces in the specialisation and an empty one', () => {
    expect(parseSpecialised('Language ( x)')).toBeNull();
    expect(parseSpecialised('Language (x )')).toBeNull();
    expect(parseSpecialised('Language ()')).toBeNull();
  });

  it('rejects a specialisation over 100 chars and accepts exactly 100', () => {
    expect(parseSpecialised(`Language (${'a'.repeat(101)})`)).toBeNull();
    expect(parseSpecialised(`Language (${'a'.repeat(100)})`)).toEqual({ base: 'Language', spec: 'a'.repeat(100) });
  });

  it('rejects an untrimmed base ("Martial Arts  (judo)")', () => {
    expect(parseSpecialised('Martial Arts  (judo)')).toBeNull();
  });

  it('returns null for a 201-char name without running the regex', () => {
    const name = `Language (${'a'.repeat(190)})`;
    expect(name.length).toBe(201);
    const original = RegExp.prototype.exec;
    let calls = 0;
    RegExp.prototype.exec = function (this: RegExp, s: string) { calls++; return original.call(this, s); };
    try {
      expect(parseSpecialised(name)).toBeNull();
    } finally {
      RegExp.prototype.exec = original;
    }
    expect(calls).toBe(0);
  });

  it('runs < 10 ms on a 200-char adversarial name', () => {
    const adversarial = `${'a '.repeat(10)}(${'a '.repeat(88)}a(`.slice(0, 200);
    const start = performance.now();
    for (let i = 0; i < 10; i++) parseSpecialised(adversarial);
    expect((performance.now() - start) / 10).toBeLessThan(10);
  });

  it('non-strings return null', () => {
    expect(parseSpecialised(undefined)).toBeNull();
    expect(parseSpecialised({})).toBeNull();
  });

  it('isSpecialisationBase is case-insensitive over trimmed names', () => {
    expect(isSpecialisationBase(' martial arts ')).toBe(true);
    expect(isSpecialisationBase('Language (Japanese)')).toBe(false);
    expect(isSpecialisationBase('Brawling')).toBe(false);
  });
});

describe('buildSpecialisedName', () => {
  it('builds a valid name', () => {
    expect(buildSpecialisedName('Language', 'Japanese', [])).toBe('Language (Japanese)');
  });

  it('rejects other bases, empty / malformed / over-long specs and held names', () => {
    expect(buildSpecialisedName('Handgun', 'x', [])).toBeNull();
    expect(buildSpecialisedName('Language', '', [])).toBeNull();
    expect(buildSpecialisedName('Language', 'a(b)', [])).toBeNull();
    expect(buildSpecialisedName('Language', 'a'.repeat(101), [])).toBeNull();
    expect(buildSpecialisedName('Language', 'japanese', [{ name: 'Language (Japanese)' }])).toBeNull();
  });

  it('skips malformed stored entries', () => {
    expect(buildSpecialisedName('Science', 'Physics', [null, { name: 5 }, 'x'])).toBe('Science (Physics)');
  });
});
