// #358: startup Phase C re-extracts, for a file current by normalization_version, only the categories its data shows
// are affected (lifepath missing #260, stat-less combat programs #261, same-meaning duplicates #357), once per
// UPGRADE_VERSION. Expected values are hand-written from the plan; real SQLite (in memory) and real temp files.
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import Database from 'better-sqlite3';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { claimForRenorm, upgradeCategories } from './startupExtraction.js';
import { gearNeedsTextsOnly, UPGRADE_SCAN_MAX_ROWS, UPGRADE_MAX_ATTEMPTS, readUpgradeAttempts } from './extractionUpgrade.js';
import { MAX_EXPANSION_FILE_BYTES } from '../../shared/data/expansionLimits.js';

const CORE = 'cyberpunk-red';

// The 9 costed categories in CATALOG_CATEGORIES order (skills and critical-injuries are not costed).
const COSTED = ['weapons', 'armor', 'cyberware', 'gear', 'fashion', 'programs', 'vehicles', 'ammunition', 'weapon-attachments'];
const UPGRADE = 1;
const NORM = 2;
const FULL = '[EXAMPLE] At a Base 10 a. At a Base 14 b. At a Base 18 c.';

/**
 * A file written after #357 except for the stamp: lifepath present, programs with stats, no duplicate names, and a
 * situational-modifiers (#468) a role-templates (#484) and a net-architecture (#573) entry: a Core file without one needs that category.
 */
function cleanFile(meta: Record<string, unknown> = {}, extra: Record<string, unknown> = {}) {
  return {
    extraction_metadata: {
      weapons: { status: 'success', count: 1 }, lifepath: { status: 'success', count: 0 },
      'situational-modifiers': { status: 'success', count: 0 }, 'role-templates': { status: 'success', count: 0 }, 'net-architecture': { status: 'success', count: 0 }, 'item-repair': { status: 'success', count: 0 }, 'medical-services': { status: 'success', count: 0 }, 'range-table': { status: 'success', count: 0 }, 'special-moves': { status: 'success', count: 0 }, economy: { status: 'success', count: 0 }, hazards: { status: 'success', count: 0 }, 'npc-stat-blocks': { status: 'success', count: 0 }, encounters: { status: 'success', count: 0 }, 'role-abilities': { status: 'success', count: 0 },
      extracted_at: '2026-11-28T00:00:00.000Z', normalization_version: NORM, ...meta,
    },
    weapons: [{ name: 'Heavy Pistol', cost: 100 }],
    programs: [{ name: 'Sword', type: 'attacker', stats: { atk: 3, def: 0, rez: 0 } }, { name: 'Backup Drive', type: 'hardware' }],
    ...extra,
  };
}
const withoutLifepath = () => {
  const f = cleanFile();
  delete (f.extraction_metadata as Record<string, unknown>).lifepath;
  return f;
};

describe('upgradeCategories (#358)', () => {
  it('a pre-#260 file (no lifepath metadata) needs lifepath only', () => {
    expect(upgradeCategories(withoutLifepath(), UPGRADE, CORE)).toEqual(['lifepath']);
  });

  it('a pre-#261 file (an attacker without stats) needs programs only', () => {
    const f = cleanFile({}, { programs: [{ name: 'Sword', type: 'attacker' }] });
    expect(upgradeCategories(f, UPGRADE, CORE)).toEqual(['programs']);
  });

  it('a pre-#357 file (Heavy Pistol twice by meaning) needs every costed category, in catalog order', () => {
    const f = cleanFile({}, { weapons: [{ name: 'Heavy Pistol' }, { name: 'heavy  pistol' }] });
    expect(upgradeCategories(f, UPGRADE, CORE)).toEqual(COSTED);
  });

  it('(#547) a Core Skill Chip with one price needs cyberware; not when the dearer row or its price is there', () => {
    const chip = { name: 'Skill Chip', type: 'neuralware', cost: 30 };
    const needs = (cyberware: unknown[], book = CORE) => upgradeCategories(cleanFile({}, { cyberware }), UPGRADE, book);
    expect(needs([chip])).toEqual(['cyberware']);
    expect(needs([chip], 'black-chrome')).toEqual([]);
    expect(needs([chip, { ...chip, name: 'Skill Chip (x2)', cost: 90 }])).toEqual([]);
    expect(needs([{ ...chip, notes: '30eb (Cheap) or 90eb (Dear), dearer with (x2)' }, { ...chip, name: 'Skill Chip (x2 Skills)', cost: 90 }])).toEqual([]);
    expect(needs([{ ...chip, notes: '30eb (Cheap) or 90eb (Dear), dearer with (x2)' }])).toEqual([]);
    expect(needs([{ ...chip, name: 'Neural Link' }])).toEqual([]);
  });

  it('(#549) Core cyberware is needed while a text gives a bonus to Skills without naming them', () => {
    const needs = (description: string, book = CORE) => upgradeCategories(cleanFile({}, { cyberware: [{ name: '[EXAMPLE] Tuner', description }] }), UPGRADE, book);
    expect(needs('[EXAMPLE] Adds +2 to multiple Skills.')).toEqual(['cyberware']);
    expect(needs('[EXAMPLE] Adds +2 to multiple Skills.', 'black-chrome')).toEqual([]);
    expect(needs('[EXAMPLE] Adds +2 to Humming and Whistling Skills.')).toEqual([]);
  });

  it('(#608) Core gear is needed while a text gives a bonus to Skills without naming them, and for its text alone', () => {
    const needs = (description: string, book = CORE) => upgradeCategories(cleanFile({}, { gear: [{ name: '[EXAMPLE] Horn', description }] }), UPGRADE, book);
    expect(needs('[EXAMPLE] Adds +2 to multiple Skills.')).toEqual(['gear']);
    expect(needs('[EXAMPLE] Adds +2 to multiple Skills.', 'black-chrome')).toEqual([]);
    expect(needs('[EXAMPLE] Adds +2 to Humming and Whistling Skills.')).toEqual([]);
    expect(gearNeedsTextsOnly(['gear'])).toBe(true);
    expect(gearNeedsTextsOnly(['gear', 'economy'])).toBe(true);
    expect(gearNeedsTextsOnly(['economy'])).toBe(false);
    expect(gearNeedsTextsOnly(COSTED as never)).toBe(false); // duplicates: a real extraction
  });

  it('(#311) the cyberarm Cyberdeck under two spellings is a duplicate; in another category it is not', () => {
    const f = cleanFile({}, { cyberware: [{ name: 'Cyberdeck' }, { name: 'Cyberdeck Cyberarm Option' }] });
    expect(upgradeCategories(f, UPGRADE, CORE)).toEqual(COSTED);
    const g = cleanFile({}, { gear: [{ name: 'Cyberdeck' }, { name: 'Cyberdeck Cyberarm Option' }] });
    expect(upgradeCategories(g, UPGRADE, CORE)).toEqual([]);
  });

  it('all three signals give the costed categories plus lifepath, each once', () => {
    const f = withoutLifepath() as Record<string, unknown>;
    f.programs = [{ name: 'Sword', type: 'attacker' }];
    f.gear = [{ name: 'Rope (60m/yd)' }, { name: 'Rope (60m/yds)' }];
    expect(upgradeCategories(f, UPGRADE, CORE)).toEqual([...COSTED, 'lifepath']);
  });

  it('(#379) a Bodyweight Suit without is_set needs armor only; one with is_set true needs nothing', () => {
    const suit = { name: 'Bodyweight Suit', sp: 11, covers: ['body'] };
    expect(upgradeCategories(cleanFile({}, { armor: [suit] }), UPGRADE, CORE)).toEqual(['armor']);
    expect(upgradeCategories(cleanFile({}, { armor: [{ ...suit, is_set: 'true' }] }), UPGRADE, CORE)).toEqual(['armor']);
    expect(upgradeCategories(cleanFile({}, { armor: [{ ...suit, covers: ['head', 'body'], is_set: true }] }), UPGRADE, CORE)).toEqual([]);
    // a supplement suit by its printed type (Black Chrome p.161), any book
    const netsuit = { name: 'Lotos Netsuit', sp: 13, covers: ['body'], notes: 'Bodyweight Suit (Body & Head)' };
    expect(upgradeCategories(cleanFile({}, { armor: [netsuit] }), UPGRADE, 'black-chrome')).toEqual(['armor']);
    expect(upgradeCategories(cleanFile({}, { armor: [{ name: 'Kevlar', sp: 7, covers: ['body'] }] }), UPGRADE, CORE)).toEqual([]);
  });

  it('(#419) lifepath is needed for a duplicate role table and a 12-row slug, not for a canonical file', () => {
    const role = (table: string, tag: string) => Array.from({ length: 6 }, (_, i) =>
      ({ table, table_label: `[EXAMPLE] ${table}`, role: 'Nomad', die: 6, roll_min: i + 1, roll_max: i + 1, result: `[EXAMPLE] ${tag} ${i + 1}` }));
    const generic = { table: 'personality', table_label: '[EXAMPLE]', die: 10, roll_min: 1, roll_max: 10, result: '[EXAMPLE] g' };
    expect(upgradeCategories(cleanFile({}, { lifepath: [generic, ...role('nomad_a', 'A'), ...role('nomad_b', 'A')] }), UPGRADE, CORE)).toEqual(['lifepath']);
    expect(upgradeCategories(cleanFile({}, { lifepath: [...role('nomad_a', 'A'), ...role('nomad_a', 'B')] }), UPGRADE, 'some-book')).toEqual(['lifepath']);
    expect(upgradeCategories(cleanFile({}, { lifepath: [generic, ...role('nomad_a', 'A'), ...role('nomad_a__2', 'B')] }), UPGRADE, CORE)).toEqual([]);
  });

  it('(#362) a Core file with a fashion style outside the 10 Core styles needs fashion; a supplement does not', () => {
    const row = (style: string) => ({ name: `${style} Hats`, category: 'Hats', style, cost: 10, availability: 'cheap', style_descriptors: ['Shiny'] });
    expect(upgradeCategories(cleanFile({}, { fashion: [row('Gang Colors'), row('Feral')] }), UPGRADE, CORE)).toEqual(['fashion']);
    expect(upgradeCategories(cleanFile({}, { fashion: [row('Gang Colors'), row('High Fashion')] }), UPGRADE, CORE)).toEqual([]);
    expect(upgradeCategories(cleanFile({}, { fashion: [row('Corporate Island')] }), UPGRADE, 'black-chrome')).toEqual([]);
  });

  it('a file stamped with the current upgrade_version needs nothing, whatever it holds', () => {
    const f = withoutLifepath() as Record<string, unknown>;
    (f.extraction_metadata as Record<string, unknown>).upgrade_version = UPGRADE;
    f.programs = [{ name: 'Sword', type: 'attacker' }];
    expect(upgradeCategories(f, UPGRADE, CORE)).toEqual([]);
  });

  it('(C3) the attempt cap for the current UPGRADE_VERSION ends automatic upgrades; another version does not count', () => {
    expect(UPGRADE_MAX_ATTEMPTS).toBe(3);
    const withAttempts = (attempts: unknown) => {
      const f = withoutLifepath();
      (f.extraction_metadata as Record<string, unknown>).upgrade_attempts = attempts;
      return f;
    };
    expect(upgradeCategories(withAttempts({ version: UPGRADE, count: 2 }), UPGRADE, CORE)).toEqual(['lifepath']);
    expect(upgradeCategories(withAttempts({ version: UPGRADE, count: 3 }), UPGRADE, CORE)).toEqual([]);
    expect(upgradeCategories(withAttempts({ version: UPGRADE - 1, count: 3 }), UPGRADE, CORE)).toEqual(['lifepath']);
    expect(upgradeCategories(withAttempts('3'), UPGRADE, CORE)).toEqual(['lifepath']);
  });

  it('#395: readUpgradeAttempts accepts non-negative safe integers only', () => {
    const read = (a: unknown) => readUpgradeAttempts({ upgrade_attempts: a });
    for (const bad of [
      { version: 5, count: -1 }, { version: 5, count: 1.5 }, { version: 5, count: 1e300 }, { version: 5, count: '2' },
      { version: 5.5, count: 1 }, { version: -1, count: 1 },
    ]) expect(read(bad), JSON.stringify(bad)).toBeUndefined();
    expect(read({ version: 5, count: 0 })).toEqual({ version: 5, count: 0 });
    expect(read({ version: 5, count: 3 })).toEqual({ version: 5, count: 3 });
  });

  it('#395: a huge attempt count is not a permanent cap (treated as absent)', () => {
    const f = withoutLifepath();
    (f.extraction_metadata as Record<string, unknown>).upgrade_attempts = { version: UPGRADE, count: 1e300 };
    expect(upgradeCategories(f, UPGRADE, CORE)).toEqual(['lifepath']);
  });

  it('#376: ignoreAttemptCap skips only the attempt cap (the stamp decision), never the stamp check', () => {
    const f = withoutLifepath();
    (f.extraction_metadata as Record<string, unknown>).upgrade_attempts = { version: UPGRADE, count: 3 };
    expect(upgradeCategories(f, UPGRADE, CORE, { ignoreAttemptCap: true })).toEqual(['lifepath']);
    (f.extraction_metadata as Record<string, unknown>).upgrade_version = UPGRADE;
    expect(upgradeCategories(f, UPGRADE, CORE, { ignoreAttemptCap: true })).toEqual([]);
  });

  it('(#598, before it #773) weapons: a Core file whose exotics have no rules of their own', () => {
    const exotic = { name: '[EXAMPLE] Glow Repeater', type: 'exotic', damage: '2d6', cost: 500 };
    const v21 = (weapons: unknown[], upgrade_version = 21) => cleanFile({ upgrade_version }, { weapons });
    expect(upgradeCategories(v21([exotic]), 34, CORE)).toEqual(['weapons']);
    expect(upgradeCategories(v21([exotic]), 34, 'some-book')).toEqual([]);
    expect(upgradeCategories(v21([exotic], 34), 34, CORE)).toEqual([]);
    expect(upgradeCategories(v21([exotic, { ...exotic, name: 'x', exotic_rules: {} }]), 34, CORE)).toEqual([]);
    expect(upgradeCategories(v21([{ ...exotic, burns: 3 }]), 34, CORE)).toEqual(['weapons']);
    expect(upgradeCategories(v21([{ name: 'Club', type: 'melee', damage: '2d6', rof: 2, melee_class: 'medium' }]), 34, CORE)).toEqual([]);
  });

  it('(#604) weapon-attachments: a Core file whose magazines have no sizes', () => {
    const clip = { name: '[EXAMPLE] Clip', cost: 5, slot_cost: 1 };
    const v34 = (attachments: unknown[], upgrade_version = 34) => cleanFile({ upgrade_version }, { 'weapon-attachments': attachments });
    expect(upgradeCategories(v34([clip]), 35, CORE)).toEqual(['weapon-attachments']);
    expect(upgradeCategories(v34([clip]), 35, 'some-book')).toEqual([]);
    expect(upgradeCategories(v34([clip], 35), 35, CORE)).toEqual([]);
    expect(upgradeCategories(v34([clip, { ...clip, name: 'x', clip_sizes: [{ weapon: 'Pop', size: 7 }] }]), 35, CORE)).toEqual([]);
  });

  it('(#597) weapons: a file whose guns fire plain bullets and that names no calibre, whatever the book', () => {
    const gun = (ammo_type: string, type = 'ranged') => ({ name: `[EXAMPLE] ${ammo_type} ${type}`, type, damage: '2d6', hands: 1, ammo_type });
    const v32 = (weapons: unknown[], upgrade_version = 32) => cleanFile({ upgrade_version }, { weapons });
    expect(upgradeCategories(v32([gun('bullet'), gun('slug')]), 33, 'some-book')).toEqual(['weapons']);
    expect(upgradeCategories(v32([gun('bullet'), gun('rifle')]), 33, 'some-book')).toEqual([]);
    expect(upgradeCategories(v32([gun('slug'), gun('arrow')]), 33, 'some-book')).toEqual([]);
    expect(upgradeCategories(v32([gun('bullet', 'exotic')]), 33, 'some-book')).toEqual([]);
    expect(upgradeCategories(v32([gun('bullet')], 33), 33, 'some-book')).toEqual([]);
  });

  it('(#475) weapons: a typed row with no table-column field, or non-dice damage, needs weapons only', () => {
    const pistol = { name: 'Pocket Pistol', type: 'ranged', damage: '3d4', rof: 2, cost: 70, availability: 'costly' };
    const v6 = (weapons: unknown[], meta: Record<string, unknown> = {}) => cleanFile({ upgrade_version: 6, ...meta }, { weapons });
    // fires
    expect(upgradeCategories(v6([pistol]), 7, CORE)).toEqual(['weapons']);
    expect(upgradeCategories(v6([{ name: '[EXAMPLE] Glow Repeater', type: 'exotic', damage: 'special', cost: 500 }]), 7, CORE)).toEqual(['weapons']);
    expect(upgradeCategories(v6([{ ...pistol, hands: 1 }, { ...pistol, name: 'Odd Gun', damage: '3d4+1' }]), 7, 'some-book')).toEqual(['weapons']);
    // does not fire
    expect(upgradeCategories(v6([pistol], { upgrade_version: 7 }), 7, CORE)).toEqual([]);
    expect(upgradeCategories(v6([{ ...pistol, hands: 1 }]), 7, CORE)).toEqual([]);
    expect(upgradeCategories(v6([pistol, { name: 'Club', type: 'melee', damage: '2d6', rof: 2, melee_class: 'medium' }]), 7, CORE)).toEqual([]);
    expect(upgradeCategories(v6([{ name: '[EXAMPLE] Glow Repeater', type: 'exotic', damage: '2d6', cost: 500 }]), 7, 'some-book')).toEqual([]);
    expect(upgradeCategories(v6([pistol], { upgrade_attempts: { version: 7, count: 3 } }), 7, CORE)).toEqual([]);
    // own properties only
    const inherited = Object.assign(Object.create({ hands: 1 }), pistol);
    expect(upgradeCategories(v6([inherited]), 7, CORE)).toEqual(['weapons']);
  });

  it('(#587) vehicles: a Core craft without its smallest number of rooms, once', () => {
    const file = (rows: object[], meta: Record<string, unknown> = {}) => cleanFile({ upgrade_version: 37, ...meta }, { vehicles: [{ name: '[EXAMPLE] Sled', sdp: 4 }, ...rows] });
    const craft = { name: '[EXAMPLE] Barge', sdp: 9, per_room: true };
    expect(upgradeCategories(file([craft]), 38, CORE)).toEqual(['vehicles']);
    expect(upgradeCategories(file([{ ...craft, min_rooms: 2 }]), 38, CORE)).toEqual([]);
    expect(upgradeCategories(file([craft]), 38, 'black-chrome')).toEqual([]);
    expect(upgradeCategories(file([craft], { upgrade_version: 38 }), 38, CORE)).toEqual([]); // read, and the cell said nothing
  });

  describe('(#476) Core fashion descriptors, vehicle stats and Demon stats (UPGRADE_VERSION 8)', () => {
    const v7 = (extra: Record<string, unknown>, meta: Record<string, unknown> = {}) =>
      cleanFile({ upgrade_version: 7, ...meta }, extra);
    const hat = (style: string, more: Record<string, unknown> = {}) =>
      ({ name: `${style} Hats`, category: 'Hats', style, cost: 10, availability: 'cheap', ...more });
    const sled = (more: Record<string, unknown> = {}) =>
      ({ name: '[EXAMPLE] Hover Sled', seats: 2, cost: 30000, availability: 'super_luxury', ...more });
    const gremlin = (more: Record<string, unknown> = {}) =>
      ({ name: '[EXAMPLE] Gremlin', type: 'demon', cost: 1000, availability: 'very_expensive', ...more });
    const stats = { rez: 9, interface: 2, net_actions: 1, combat_number: 11 };
    const programs = (...extra: unknown[]) => [{ name: 'Sword', type: 'attacker', stats: { atk: 3, def: 0, rez: 0 } }, ...extra];

    it('fires, each alone, on a Core file stamped 7', () => {
      expect(upgradeCategories(v7({ fashion: [hat('Gang Colors'), hat('High Fashion')] }), 8, CORE)).toEqual(['fashion']);
      expect(upgradeCategories(v7({ vehicles: [sled()] }), 8, CORE)).toEqual(['vehicles']);
      expect(upgradeCategories(v7({ programs: programs(gremlin()) }), 8, CORE)).toEqual(['programs']);
      expect(upgradeCategories(v7({ fashion: [hat('Gang Colors')], vehicles: [sled()], programs: programs(gremlin()) }), 8, CORE))
        .toEqual(['fashion', 'programs', 'vehicles']);
    });

    it('fires when a vehicle row\'s only sdp is inherited (own properties only)', () => {
      const inherited = Object.assign(Object.create({ sdp: 40 }), sled());
      expect(upgradeCategories(v7({ vehicles: [inherited] }), 8, CORE)).toEqual(['vehicles']);
    });

    it('does not fire with one row carrying the own field, under a supplement slug, for empty arrays, or when stamped/capped', () => {
      expect(upgradeCategories(v7({ fashion: [hat('Gang Colors'), hat('High Fashion', { style_descriptors: ['Shiny'] })] }), 8, CORE)).toEqual([]);
      expect(upgradeCategories(v7({ vehicles: [sled(), sled({ name: '[EXAMPLE] Barge', sdp: 20 })] }), 8, CORE)).toEqual([]);
      expect(upgradeCategories(v7({ programs: programs(gremlin(), gremlin({ name: '[EXAMPLE] Imp', demon_stats: stats })) }), 8, CORE)).toEqual([]);
      const all = { fashion: [hat('Gang Colors')], vehicles: [sled()], programs: programs(gremlin()) };
      expect(upgradeCategories(v7(all), 8, 'black-chrome')).toEqual([]);
      expect(upgradeCategories(v7({ fashion: [], vehicles: [], programs: [] }), 8, CORE)).toEqual([]);
      expect(upgradeCategories(v7(all, { upgrade_version: 8 }), 8, CORE)).toEqual([]);
      expect(upgradeCategories(v7(all, { upgrade_attempts: { version: 8, count: 3 } }), 8, CORE)).toEqual([]);
    });
  });

  it('a clean unstamped file needs nothing; precedence categories may repeat a meaning key', () => {
    expect(upgradeCategories(cleanFile(), UPGRADE, CORE)).toEqual([]);
    // skills are a precedence category (#357 leaves them alone)
    expect(upgradeCategories(cleanFile({}, { skills: [{ name: 'Brawling', description: FULL }, { name: 'brawling', description: FULL }] }), UPGRADE, CORE)).toEqual([]);
  });

  it('(#499) Core skills are needed while fewer than half of the rows say what each Base level can do', () => {
    const skills = (whole: number) => cleanFile({}, { skills: Array.from({ length: 4 }, (_, i) => ({ name: `S${i}`, description: i < whole ? FULL : 'Short.' })) });
    expect([0, 1, 2, 4].map(n => upgradeCategories(skills(n), UPGRADE, CORE))).toEqual([['skills'], ['skills'], [], []]);
    expect(upgradeCategories(skills(0), UPGRADE, 'black-chrome')).toEqual([]);
    expect(upgradeCategories(cleanFile({}, { skills: [{ name: 'S', description: 5 }, null] }), UPGRADE, CORE)).toEqual(['skills']);
  });

  it('garbage input and prototype-named keys never produce work', () => {
    for (const bad of [null, 42, 'x', [], { extraction_metadata: [] }]) expect(upgradeCategories(bad, UPGRADE, CORE)).toEqual([]);
    // the only lifepath-like key sits under __proto__ (an own data property after JSON.parse): it must not count
    const proto = JSON.parse('{"extraction_metadata": {"__proto__": {"lifepath": {"status":"success","count":0}}}, "weapons": []}');
    // (#468: a Core file with no own situational-modifiers entry needs that category too)
    expect(upgradeCategories(proto, UPGRADE, CORE)).toEqual(['lifepath', 'situational-modifiers', 'role-templates', 'net-architecture', 'item-repair', 'medical-services', 'range-table', 'special-moves', 'economy', 'hazards', 'npc-stat-blocks', 'encounters', 'role-abilities']);
    // a category that is not an array is a shape readExpansionSnapshot rejects: never work
    expect(upgradeCategories({ ...withoutLifepath(), weapons: { name: 'x' } }, UPGRADE, CORE)).toEqual([]);
  });
  it('the programs signal is Core Rulebook only (supplements keep stat-less rows by design)', () => {
    const f = cleanFile({}, { programs: [{ name: 'Sword', type: 'attacker' }] });
    expect(upgradeCategories(f, UPGRADE, 'interface-red-vol-3')).toEqual([]);
  });

  it('fresh #357-style output (distinct names, spelling variants already folded) gives no signal', () => {
    const f = cleanFile({}, {
      weapons: [{ name: 'Light Melee Weapon' }, { name: 'Heavy Pistol' }, { name: 'Grenade Launcher' }, { name: 'Militech "Cowboy" U-56 Grenade Launcher' }],
      gear: [{ name: 'Bug Detector' }, { name: 'Rope (60m/yd)' }, { name: 'Tent and Camping Equipment' }],
      cyberware: [{ name: 'Bug Detector' }, { name: 'Low Light / Infrared/UV' }],
      programs: [{ name: 'Cyberdeck (Poor Quality)', type: 'cyberdeck' }, { name: 'Cyberdeck (Excellent Quality)', type: 'cyberdeck' }],
    });
    expect(upgradeCategories(f, UPGRADE, CORE)).toEqual([]);
  });

  it(`scans at most UPGRADE_SCAN_MAX_ROWS rows per category`, () => {
    const many = Array.from({ length: UPGRADE_SCAN_MAX_ROWS }, (_, i) => ({ name: `Gun ${i}` }));
    expect(upgradeCategories(cleanFile({}, { weapons: [...many, { name: 'Gun 0' }] }), UPGRADE, CORE)).toEqual([]);
    expect(upgradeCategories(cleanFile({}, { weapons: [...many.slice(1), { name: 'Gun 1' }] }), UPGRADE, CORE)).toEqual(COSTED);
  });
});

describe('claimForRenorm targeted upgrade (#358)', () => {
  let raw: Database.Database;
  let root: string;
  let expansionDir: string;
  let stagingDir: string;
  const statusOf = (id: string) =>
    (raw.prepare('SELECT game_data_status AS s FROM documents WHERE id = ?').get(id) as { s: string }).s;
  const write = (source: string, body: unknown) =>
    // source is a literal fixture name in a temp dir.
    // nosemgrep: javascript.lang.security.audit.path-traversal.path-join-resolve-traversal.path-join-resolve-traversal
    fs.writeFileSync(path.join(expansionDir, `${source}.json`), JSON.stringify(body));
  const dirs = () => ({ expansionDir, stagingDir });

  beforeEach(() => {
    raw = new Database(':memory:');
    raw.exec('CREATE TABLE documents (id TEXT PRIMARY KEY, scope TEXT, source_name TEXT, game_data_status TEXT)');
    raw.prepare("INSERT INTO documents VALUES ('1', 'global', 'book-a', 'extraction_complete')").run();
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'startup-upgrade-'));
    expansionDir = path.join(root, 'expansions');
    stagingDir = path.join(expansionDir, 'staging');
    fs.mkdirSync(stagingDir, { recursive: true });
    fs.writeFileSync(path.join(stagingDir, 'book-a.md'), '# Book A\n');
  });
  afterEach(() => {
    raw.close();
    fs.rmSync(root, { recursive: true, force: true });
  });

  it('a current-normalization pre-#260 file is claimed for lifepath only', async () => {
    write('book-a', withoutLifepath());
    const job = await claimForRenorm(raw, { id: '1', source_name: 'book-a', game_data_status: 'extraction_complete' }, dirs(), NORM, UPGRADE);
    expect(job?.categories).toEqual(['lifepath']);
    expect(statusOf('1')).toBe('extracting');
  });

  it('a stamped file is skipped and keeps its own status', async () => {
    write('book-a', cleanFile({ upgrade_version: UPGRADE }, { programs: [{ name: 'Sword', type: 'attacker' }] }));
    const job = await claimForRenorm(raw, { id: '1', source_name: 'book-a', game_data_status: 'extraction_complete' }, dirs(), NORM, UPGRADE);
    expect(job).toBeNull();
    expect(statusOf('1')).toBe('extraction_complete');
  });

  it('a missing staging file skips the upgrade and keeps the status (never error at boot)', async () => {
    write('book-a', withoutLifepath());
    fs.rmSync(path.join(stagingDir, 'book-a.md'));
    const job = await claimForRenorm(raw, { id: '1', source_name: 'book-a', game_data_status: 'extraction_complete' }, dirs(), NORM, UPGRADE);
    expect(job).toBeNull();
    expect(statusOf('1')).toBe('extraction_complete');
  });

  it('a file over MAX_EXPANSION_FILE_BYTES is skipped and keeps its status (never error at boot)', async () => {
    const big = withoutLifepath() as Record<string, unknown>;
    big.padding = 'x'.repeat(MAX_EXPANSION_FILE_BYTES);
    write('book-a', big);
    const job = await claimForRenorm(raw, { id: '1', source_name: 'book-a', game_data_status: 'extraction_complete' }, dirs(), NORM, UPGRADE);
    expect(job).toBeNull();
    expect(statusOf('1')).toBe('extraction_complete');
  });

  it('an oversize old-normalization file still gets its full re-extract (the size check is upgrade-only)', async () => {
    const big = withoutLifepath() as Record<string, unknown>;
    big.padding = 'x'.repeat(MAX_EXPANSION_FILE_BYTES);
    write('book-a', big);
    const job = await claimForRenorm(raw, { id: '1', source_name: 'book-a', game_data_status: 'extraction_complete' }, dirs(), NORM + 1, UPGRADE);
    expect(job).not.toBeNull();
    expect(job?.categories).toBeUndefined();
  });

  it('invalid UTF-8 that only exceeds the cap once decoded is skipped for an upgrade (same measure as the snapshot)', async () => {
    const json = Buffer.from(JSON.stringify({ ...withoutLifepath(), padding: '' }));
    const pad = Math.floor((MAX_EXPANSION_FILE_BYTES - json.length) / 2) + 10; // raw bytes under the cap, decoded over it
    const at = json.indexOf('"padding":"') + '"padding":"'.length;
    const bytes = Buffer.concat([json.subarray(0, at), Buffer.alloc(pad, 0xff), json.subarray(at)]);
    expect(bytes.length).toBeLessThanOrEqual(MAX_EXPANSION_FILE_BYTES);
    fs.writeFileSync(path.join(expansionDir, 'book-a.json'), bytes);
    const job = await claimForRenorm(raw, { id: '1', source_name: 'book-a', game_data_status: 'extraction_complete' }, dirs(), NORM, UPGRADE);
    expect(job).toBeNull();
    expect(statusOf('1')).toBe('extraction_complete');
  });

  it('an old-normalization file still gets a full re-extract (no category list)', async () => {
    write('book-a', withoutLifepath());
    const job = await claimForRenorm(raw, { id: '1', source_name: 'book-a', game_data_status: 'extraction_complete' }, dirs(), NORM + 1, UPGRADE);
    expect(job).not.toBeNull();
    expect(job?.categories).toBeUndefined();
  });
});
