import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import fs from 'fs';
import path from 'path';
import { GameDataService } from '../../main/services/GameDataService.js';
import {
  SYNTHETIC_CORE, SYN_BODY_ARMOR, SYN_HEAD_ARMOR, SYN_SHIELD, SYN_ICE, SYN_PROGRAM_BOOSTER, SYN_WEAPON_PISTOL,
  SYN_CYBER_FOUNDATION, SYN_SKILL_X1, SYN_SKILL_X2, SYN_INJURY_CRACKED_SKULL, synInjury, writeSyntheticCore,
  SYN_ROLE_ABILITIES,
} from './__fixtures__/syntheticCatalog.js';
import type { NetrunnerProgram } from '../types/gamedata.js';
import {
  setCatalogSnapshot,
  getWeapons,
  getArmor,
  getCyberware,
  getCriticalInjuries,
  getSkills,
  getNetrunnerPrograms,
  getProgramsByType,
  getBlackICE,
  getProgramByName,
  getWeaponByName,
  getCyberwareByName,
  getCyberwareByCategory,
  getCriticalInjury,
  getSkillCostMultiplier,
  getLifepath,
  getRoleAbilities, getSituationalModifiers,
} from './GameDataLoader.js';

// The loader starts empty (#250): seed it from the synthetic Core catalog (#255) through GameDataService, in a dir
// under this file's DATA_DIR.
let rootDir: string;
let baseCatalog: ReturnType<GameDataService['getAll']>;

const SYN_PROGRAMS = SYNTHETIC_CORE.programs as NetrunnerProgram[];
const countOfType = (t: NetrunnerProgram['type']) => SYN_PROGRAMS.filter(p => p.type === t).length;

beforeAll(() => {
  rootDir = fs.mkdtempSync(path.join(process.env.DATA_DIR!, 'gdl-test-'));
  const expansionsDir = path.join(rootDir, 'expansions');
  writeSyntheticCore(expansionsDir);
  const svc = new GameDataService(undefined, { expansionsDir });
  svc.init();
  baseCatalog = svc.getAll();
  setCatalogSnapshot(baseCatalog);
});

afterAll(() => {
  fs.rmSync(rootDir, { recursive: true, force: true });
});

describe('GameDataLoader', () => {
  describe('getWeapons', () => {
    it('returns an array of weapons', () => {
      const weapons = getWeapons();
      expect(Array.isArray(weapons)).toBe(true);
      expect(weapons.length).toBeGreaterThan(0);
    });

    it('validates weapon structure', () => {
      const weapons = getWeapons();
      const weapon = weapons[0];
      expect(weapon).toHaveProperty('name');
      expect(weapon).toHaveProperty('type');
      expect(weapon).toHaveProperty('damage');
      expect(weapon).toHaveProperty('cost');
      expect(weapon).toHaveProperty('availability');
    });
  });

  describe('getArmor', () => {
    it('returns the imported Core armor rows', () => {
      expect(getArmor().map(a => a.name)).toEqual([SYN_BODY_ARMOR.name, SYN_HEAD_ARMOR.name, SYN_SHIELD.name]);
    });

    it('is empty with no armor in the snapshot (no runtime template fill, #353)', () => {
      try {
        setCatalogSnapshot({ ...baseCatalog, armor: [] });
        expect(getArmor()).toEqual([]);
      } finally {
        setCatalogSnapshot(baseCatalog);
      }
    });
  });

  describe('getCyberware', () => {
    it('returns an array of cyberware', () => {
      const cyberware = getCyberware();
      expect(Array.isArray(cyberware)).toBe(true);
      expect(cyberware.length).toBeGreaterThan(0);
    });
  });

  describe('getSkills', () => {
    it('returns an array of skills', () => {
      const skills = getSkills();
      expect(Array.isArray(skills)).toBe(true);
      expect(skills.length).toBeGreaterThan(0);
    });
  });

  describe('getNetrunnerPrograms', () => {
    it('returns an array of programs', () => {
      const programs = getNetrunnerPrograms();
      expect(Array.isArray(programs)).toBe(true);
      expect(programs.length).toBe(SYN_PROGRAMS.length);
    });

    it('validates program structure', () => {
      const programs = getNetrunnerPrograms();
      const program = programs[0];
      expect(program).toHaveProperty('name');
      expect(program).toHaveProperty('type');
      expect(program).toHaveProperty('class');
      expect(program).toHaveProperty('cost');
      expect(program).toHaveProperty('availability');
      expect(program).toHaveProperty('slot_cost');
      expect(program).toHaveProperty('stats');
      expect(program).toHaveProperty('effect');
    });

    it('validates stats object structure', () => {
      const programs = getNetrunnerPrograms();
      const program = programs[0];
      expect(program.stats).toHaveProperty('atk');
      expect(program.stats).toHaveProperty('def');
      expect(program.stats).toHaveProperty('rez');
      expect(typeof program.stats.atk).toBe('number');
      expect(typeof program.stats.def).toBe('number');
      expect(typeof program.stats.rez).toBe('number');
    });

    it('validates type enum values', () => {
      const programs = getNetrunnerPrograms();
      const validTypes = ['booster', 'defender', 'attacker', 'black_ice', 'demon', 'cyberdeck', 'hardware'];
      programs.forEach(program => {
        expect(validTypes).toContain(program.type);
      });
    });

    it('validates availability enum values', () => {
      const programs = getNetrunnerPrograms();
      const validAvailability = ['cheap', 'everyday', 'costly', 'premium', 'expensive', 'very_expensive', 'luxury', 'super_luxury'];
      programs.forEach(program => {
        expect(validAvailability).toContain(program.availability);
      });
    });

    it('validates slot_cost values', () => {
      const programs = getNetrunnerPrograms();
      programs.forEach(program => {
        expect([0, 1, 2]).toContain(program.slot_cost);
      });
    });

    it('validates Black ICE have 2 slot cost', () => {
      const programs = getNetrunnerPrograms();
      const blackICE = programs.filter(p => p.type === 'black_ice');
      blackICE.forEach(ice => {
        expect(ice.slot_cost).toBe(2);
      });
    });

    it('validates regular programs have 1 slot cost', () => {
      const programs = getNetrunnerPrograms();
      const regularPrograms = programs.filter(p => ['booster', 'defender', 'attacker'].includes(p.type));
      regularPrograms.forEach(program => {
        expect(program.slot_cost).toBe(1);
      });
    });

    it('validates Black ICE have PER and SPD stats', () => {
      const programs = getNetrunnerPrograms();
      const blackICE = programs.filter(p => p.type === 'black_ice');
      blackICE.forEach(ice => {
        expect(ice.stats.per).toBeDefined();
        expect(ice.stats.spd).toBeDefined();
        expect(typeof ice.stats.per).toBe('number');
        expect(typeof ice.stats.spd).toBe('number');
      });
    });

    it('validates regular programs do not have PER and SPD', () => {
      const programs = getNetrunnerPrograms();
      const regularPrograms = programs.filter(p => ['booster', 'defender', 'attacker'].includes(p.type));
      regularPrograms.forEach(program => {
        expect(program.stats.per).toBeUndefined();
        expect(program.stats.spd).toBeUndefined();
      });
    });
  });

  describe('getProgramsByType', () => {
    it('returns only boosters', () => {
      const boosters = getProgramsByType('booster');
      expect(boosters.length).toBe(countOfType('booster'));
      boosters.forEach(program => {
        expect(program.type).toBe('booster');
      });
    });

    it('returns only defenders', () => {
      const defenders = getProgramsByType('defender');
      expect(defenders.length).toBe(countOfType('defender'));
      defenders.forEach(program => {
        expect(program.type).toBe('defender');
      });
    });

    it('returns only attackers', () => {
      const attackers = getProgramsByType('attacker');
      expect(attackers.length).toBe(countOfType('attacker'));
      attackers.forEach(program => {
        expect(program.type).toBe('attacker');
      });
    });

    it('returns only black_ice', () => {
      const blackICE = getProgramsByType('black_ice');
      expect(blackICE.length).toBe(12);
      blackICE.forEach(program => {
        expect(program.type).toBe('black_ice');
      });
    });
  });

  describe('getBlackICE', () => {
    it('returns all Black ICE programs', () => {
      const blackICE = getBlackICE();
      expect(blackICE.length).toBe(12);
      blackICE.forEach(ice => {
        expect(ice.type).toBe('black_ice');
      });
    });

    it('returns correct Black ICE names', () => {
      const blackICE = getBlackICE();
      const names = blackICE.map(ice => ice.name);
      expect(names).toContain(SYN_ICE.kraken.name);
      expect(names).toContain(SYN_ICE.dragon.name);
      expect(names).toContain(SYN_ICE.killer.name);
      expect(names).toContain(SYN_ICE.sabertooth.name);
    });
  });

  describe('getProgramByName', () => {
    it('finds program by exact name', () => {
      const program = getProgramByName(SYN_PROGRAM_BOOSTER.name);
      expect(program).toBeDefined();
      expect(program?.name).toBe(SYN_PROGRAM_BOOSTER.name);
      expect(program?.type).toBe('booster');
    });

    it('finds Black ICE by name', () => {
      const program = getProgramByName(SYN_ICE.kraken.name);
      expect(program).toBeDefined();
      expect(program?.name).toBe(SYN_ICE.kraken.name);
      expect(program?.type).toBe('black_ice');
    });

    it('returns undefined for non-existent program', () => {
      const program = getProgramByName('NonExistentProgram');
      expect(program).toBeUndefined();
    });

    it('is case-sensitive', () => {
      const program = getProgramByName(SYN_PROGRAM_BOOSTER.name.toLowerCase());
      expect(program).toBeUndefined();
    });
  });

  describe('getWeaponByName', () => {
    it('finds weapon by exact name', () => {
      const weapon = getWeaponByName(SYN_WEAPON_PISTOL.name);
      expect(weapon).toBeDefined();
      expect(weapon?.name).toBe(SYN_WEAPON_PISTOL.name);
    });

    it('returns undefined for non-existent weapon', () => {
      const weapon = getWeaponByName('NonExistentWeapon');
      expect(weapon).toBeUndefined();
    });
  });

  describe('getCyberwareByName', () => {
    it('finds cyberware by exact name', () => {
      const cyberware = getCyberwareByName(SYN_CYBER_FOUNDATION.name);
      expect(cyberware).toBeDefined();
      expect(cyberware?.name).toBe(SYN_CYBER_FOUNDATION.name);
    });
  });

  describe('getCyberwareByCategory', () => {
    it('filters cyberware by category', () => {
      const neuralware = getCyberwareByCategory('neuralware');
      expect(Array.isArray(neuralware)).toBe(true);
      neuralware.forEach(item => {
        expect(item.type).toBe('neuralware');
      });
    });
  });

  describe('getCriticalInjuries', () => {
    it('returns a flat array of 22 records (11 body + 11 head, 2d6 rolls 2-12)', () => {
      const records = getCriticalInjuries();
      expect(Array.isArray(records)).toBe(true);
      expect(records).toHaveLength(22);
      for (const location of ['body', 'head'] as const) {
        expect(records.filter(r => r.location === location).map(r => r.roll).sort((a, b) => a - b))
          .toEqual([2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]);
      }
      expect(records.find(r => r.location === 'body' && r.roll === 2)?.name).toBe(synInjury('body', 2).name);
      expect(records.find(r => r.location === 'body' && r.roll === 12)?.name).toBe(synInjury('body', 12).name);
      expect(records.find(r => r.location === 'head' && r.roll === 2)?.name).toBe(synInjury('head', 2).name);
      expect(records.find(r => r.location === 'head' && r.roll === 12)?.name).toBe(synInjury('head', 12).name);
    });
  });

  describe('getCriticalInjury', () => {
    it('returns the body roll 7 record with quick_fix and treatment text', () => {
      const injury = getCriticalInjury('body', 7);
      const row = synInjury('body', 7);
      expect(injury.name).toBe(row.name);
      expect(injury.quick_fix).toBe(row.quick_fix);
      expect(injury.treatment).toBe(row.treatment);
      expect(injury.death_save_penalty).toBe(row.death_save_penalty);
      expect(injury).not.toHaveProperty('treatment_dv');
    });

    it('returns the head roll 9 record (Cracked Skull)', () => {
      const injury = getCriticalInjury('head', 9);
      expect(injury.name).toBe('Cracked Skull');
      expect(injury.quick_fix).toBe(SYN_INJURY_CRACKED_SKULL.quick_fix);
      expect(injury.treatment).toBe(SYN_INJURY_CRACKED_SKULL.treatment);
      expect(injury.death_save_penalty).toBe(SYN_INJURY_CRACKED_SKULL.death_save_penalty);
    });

    it('clamps roll to the 2-12 range', () => {
      expect(getCriticalInjury('body', 1)).toEqual(getCriticalInjury('body', 2));
      expect(getCriticalInjury('body', 0)).toEqual(getCriticalInjury('body', 2));
      expect(getCriticalInjury('head', 13)).toEqual(getCriticalInjury('head', 12));
    });

    it('does not throw for any roll 2-12 on the base table', () => {
      for (let r = 2; r <= 12; r++) {
        expect(() => getCriticalInjury('body', r)).not.toThrow();
        expect(() => getCriticalInjury('head', r)).not.toThrow();
      }
    });
  });

  describe('getSkillCostMultiplier (catalog-driven (x2))', () => {
    it('is 2 for the catalog (x2) skills, case-insensitive and for specialisation variants', () => {
      expect(getSkillCostMultiplier(SYN_SKILL_X2.name)).toBe(2);
      expect(getSkillCostMultiplier(SYN_SKILL_X2.name.toLowerCase())).toBe(2);
    });

    it('a specialisation variant takes its base skill multiplier (base names are SPECIALISATION_BASES)', () => {
      try {
        setCatalogSnapshot({ skills: [{ name: 'Language', stat: 'INT', category: 'education', description: 'x', cost_multiplier: 2 }] });
        expect(getSkillCostMultiplier('Language (Synthetic)')).toBe(2);
      } finally {
        setCatalogSnapshot(baseCatalog);
      }
    });

    it('is 1 for typical and unknown skills', () => {
      expect(getSkillCostMultiplier(SYN_SKILL_X1.name)).toBe(1);
      expect(getSkillCostMultiplier('No Such Skill')).toBe(1);
    });

    it('rebuilds the map after a new snapshot', () => {
      try {
        setCatalogSnapshot({ skills: [
          { ...SYN_SKILL_X1, cost_multiplier: 2 },
          { ...SYN_SKILL_X2, cost_multiplier: undefined },
        ] });
        expect(getSkillCostMultiplier(SYN_SKILL_X1.name)).toBe(2);
        expect(getSkillCostMultiplier(SYN_SKILL_X2.name)).toBe(1);
        setCatalogSnapshot({ skills: [] });
        expect(getSkillCostMultiplier(SYN_SKILL_X1.name)).toBe(1);
      } finally {
        setCatalogSnapshot(baseCatalog);
      }
      expect(getSkillCostMultiplier(SYN_SKILL_X2.name)).toBe(2);
    });
  });

  describe('Data Integrity', () => {
    it('has consistent program count across all types', () => {
      const all = getNetrunnerPrograms();
      const boosters = getProgramsByType('booster');
      const defenders = getProgramsByType('defender');
      const attackers = getProgramsByType('attacker');
      const blackICE = getProgramsByType('black_ice');
      const demons = getProgramsByType('demon');
      const cyberdecks = getProgramsByType('cyberdeck');
      const hardware = getProgramsByType('hardware');

      expect(all.length).toBe(
        boosters.length + defenders.length + attackers.length + blackICE.length +
        demons.length + cyberdecks.length + hardware.length
      );
    });

    it('has no duplicate program names', () => {
      const programs = getNetrunnerPrograms();
      const names = programs.map(p => p.name);
      const uniqueNames = new Set(names);
      expect(names.length).toBe(uniqueNames.size);
    });

    it('all programs have valid costs', () => {
      const programs = getNetrunnerPrograms();
      programs.forEach(program => {
        expect(program.cost).toBeGreaterThan(0);
        expect(Number.isFinite(program.cost)).toBe(true);
      });
    });

    it('all programs have non-empty effects', () => {
      const programs = getNetrunnerPrograms();
      programs.forEach(program => {
        expect(program.effect).toBeTruthy();
        expect(program.effect.length).toBeGreaterThan(0);
      });
    });

    it('all programs have non-empty class', () => {
      const programs = getNetrunnerPrograms();
      programs.forEach(program => {
        expect(program.class).toBeTruthy();
        expect(program.class.length).toBeGreaterThan(0);
      });
    });
  });
});

describe('GameDataLoader lifepath (#260)', () => {
  afterAll(() => { setCatalogSnapshot(baseCatalog); });

  it('the empty snapshot has a lifepath key: [] before any lifepath rows, never undefined', () => {
    setCatalogSnapshot({});
    expect(getLifepath()).toEqual([]);
  });

  it('keeps valid lifepath rows and drops invalid ones', () => {
    const row = { table: 'friends', table_label: 'Friends', die: 10, roll_min: 2, roll_max: 2, result: 'Synthetic' };
    setCatalogSnapshot({ lifepath: [row, { ...row, die: 6, roll_min: 7, roll_max: 7 }] });
    expect(getLifepath()).toEqual([row]);
  });
});

describe('GameDataLoader situational modifiers (#468)', () => {
  afterAll(() => { setCatalogSnapshot(baseCatalog); });

  it('keeps valid rows, drops invalid ones and filters template rows', () => {
    const row = { name: '[EXAMPLE] Synthetic Haze', value: -1 };
    setCatalogSnapshot({ 'situational-modifiers': [
      row, { name: '[EXAMPLE] Big', value: 11 }, { name: '[EXAMPLE] Template', value: -2, source: 'template' },
    ] });
    expect(getSituationalModifiers()).toEqual([row]);
    setCatalogSnapshot({});
    expect(getSituationalModifiers()).toEqual([]);
  });
});

describe('GameDataLoader Role Ability tables (#502)', () => {
  afterAll(() => { setCatalogSnapshot(baseCatalog); });

  it('keeps valid rows, drops invalid ones and filters template rows', () => {
    setCatalogSnapshot({ 'role-abilities': [...SYN_ROLE_ABILITIES, { ...SYN_ROLE_ABILITIES[2], from: 11 }, { ...SYN_ROLE_ABILITIES[0], source: 'template' }] });
    expect(getRoleAbilities()).toEqual(SYN_ROLE_ABILITIES);
  });
});
