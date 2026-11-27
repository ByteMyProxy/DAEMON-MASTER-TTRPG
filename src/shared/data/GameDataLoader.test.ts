import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { GameDataService } from '../../main/services/GameDataService.js';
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
  getCyberwareOptions,
  getCriticalInjury,
  getSkillCostMultiplier,
  getLifepath
} from './GameDataLoader.js';

// The loader starts empty (#250): seed it from the real base catalog via GameDataService.
// A temp empty expansionsDir keeps a local data/expansions/cyberpunk-red.json from flipping skipBase.
// #255 replaces this seed with fixtures.
let expansionsDir: string;
let baseCatalog: ReturnType<GameDataService['getAll']>;

beforeAll(() => {
  expansionsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gdl-test-expansions-'));
  const svc = new GameDataService(undefined, {
    baseDataDir: path.resolve(__dirname, 'cyberpunk-red'),
    expansionsDir,
  });
  svc.init();
  baseCatalog = svc.getAll();
  setCatalogSnapshot(baseCatalog);
});

afterAll(() => {
  fs.rmSync(expansionsDir, { recursive: true, force: true });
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
    // Base armor.json is intentionally empty and there is no runtime template fill (#353), so with no armor
    // expansion imported armor is empty. The armor item shape is covered by catalogGuards.test.ts.
    it('returns an array (may be empty when expansion data is the source)', () => {
      const armor = getArmor();
      expect(Array.isArray(armor)).toBe(true);
    });

    it('is empty with no armor imported (no runtime template fill, #353)', () => {
      expect(getArmor()).toEqual([]);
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
      expect(programs.length).toBe(40);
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
      expect(boosters.length).toBe(4);
      boosters.forEach(program => {
        expect(program.type).toBe('booster');
      });
    });

    it('returns only defenders', () => {
      const defenders = getProgramsByType('defender');
      expect(defenders.length).toBe(3);
      defenders.forEach(program => {
        expect(program.type).toBe('defender');
      });
    });

    it('returns only attackers', () => {
      const attackers = getProgramsByType('attacker');
      expect(attackers.length).toBe(9);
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
      expect(names).toContain('Kraken');
      expect(names).toContain('Dragon');
      expect(names).toContain('Killer');
      expect(names).toContain('Sabertooth');
    });
  });

  describe('getProgramByName', () => {
    it('finds program by exact name', () => {
      const program = getProgramByName('Eraser');
      expect(program).toBeDefined();
      expect(program?.name).toBe('Eraser');
      expect(program?.type).toBe('booster');
    });

    it('finds Black ICE by name', () => {
      const program = getProgramByName('Kraken');
      expect(program).toBeDefined();
      expect(program?.name).toBe('Kraken');
      expect(program?.type).toBe('black_ice');
    });

    it('returns undefined for non-existent program', () => {
      const program = getProgramByName('NonExistentProgram');
      expect(program).toBeUndefined();
    });

    it('is case-sensitive', () => {
      const program = getProgramByName('eraser');
      expect(program).toBeUndefined();
    });
  });

  describe('getWeaponByName', () => {
    it('finds weapon by exact name', () => {
      const weapon = getWeaponByName('Medium Pistol');
      expect(weapon).toBeDefined();
      expect(weapon?.name).toBe('Medium Pistol');
    });

    it('returns undefined for non-existent weapon', () => {
      const weapon = getWeaponByName('NonExistentWeapon');
      expect(weapon).toBeUndefined();
    });
  });

  describe('getCyberwareByName', () => {
    it('finds cyberware by exact name', () => {
      const cyberware = getCyberwareByName('Neural Link');
      expect(cyberware).toBeDefined();
      expect(cyberware?.name).toBe('Neural Link');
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

  describe('getCyberwareOptions', () => {
    it('returns options for a foundation', () => {
      const options = getCyberwareOptions('Neural Link');
      expect(Array.isArray(options)).toBe(true);
      options.forEach(item => {
        expect(item.requires).toBe('Neural Link');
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
      // PDF: body 2 Dismembered Arm, body 12 Dismembered Leg, head 2 Lost Eye, head 12 Lost Ear
      expect(records.find(r => r.location === 'body' && r.roll === 2)?.name).toBe('Dismembered Arm');
      expect(records.find(r => r.location === 'body' && r.roll === 12)?.name).toBe('Dismembered Leg');
      expect(records.find(r => r.location === 'head' && r.roll === 2)?.name).toBe('Lost Eye');
      expect(records.find(r => r.location === 'head' && r.roll === 12)?.name).toBe('Lost Ear');
    });
  });

  describe('getCriticalInjury', () => {
    it('returns the PDF body roll 7 record with quick_fix and treatment text', () => {
      const injury = getCriticalInjury('body', 7);
      expect(injury.name).toBe('Foreign Object');
      expect(injury.quick_fix).toBe('First Aid or Paramedic DV13');
      expect(injury.treatment).toBe('Quick Fix removes Injury Effect permanently');
      expect(injury.death_save_penalty).toBe(0);
      expect(injury).not.toHaveProperty('treatment_dv');
    });

    it('returns the PDF head roll 9 record (Cracked Skull, penalty 1)', () => {
      const injury = getCriticalInjury('head', 9);
      expect(injury.name).toBe('Cracked Skull');
      expect(injury.quick_fix).toBe('Paramedic DV15');
      expect(injury.treatment).toBe('Paramedic or Surgery DV15');
      expect(injury.death_save_penalty).toBe(1);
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
    it('is 2 for the base-catalog (x2) skills, case-insensitive and for specialisation variants', () => {
      expect(getSkillCostMultiplier('Martial Arts')).toBe(2);
      expect(getSkillCostMultiplier('martial arts')).toBe(2);
      expect(getSkillCostMultiplier('Martial Arts (Karate)')).toBe(2);
      expect(getSkillCostMultiplier('Autofire')).toBe(2);
    });

    it('is 1 for typical and unknown skills', () => {
      expect(getSkillCostMultiplier('Handgun')).toBe(1);
      expect(getSkillCostMultiplier('No Such Skill')).toBe(1);
    });

    it('rebuilds the map after a new snapshot', () => {
      try {
        setCatalogSnapshot({ skills: [
          { name: 'Handgun', stat: 'REF', category: 'ranged_weapon', description: 'x', cost_multiplier: 2 },
          { name: 'Martial Arts', stat: 'DEX', category: 'fighting', description: 'x' },
        ] });
        expect(getSkillCostMultiplier('Handgun')).toBe(2);
        expect(getSkillCostMultiplier('Martial Arts')).toBe(1);
        setCatalogSnapshot({ skills: [] });
        expect(getSkillCostMultiplier('Handgun')).toBe(1);
      } finally {
        setCatalogSnapshot(baseCatalog);
      }
      expect(getSkillCostMultiplier('Martial Arts')).toBe(2);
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
