// Issue #259 2b-12: server-enforced Improvement Point costs and skill naming rules.
// Expected costs come from the Core Rulebook IP tables (Typical 20 x next level, printed p.411;
// (x2) 40 x, md :15708; Role Ability 60 x, md :15716), never from running the code.
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { ROLE_RANK_ERRORS } from '../../shared/rules/roleRanks.js';
import { randomUUID } from 'crypto';
import { DatabaseService } from './database/sqlite.js';
import { IpService, SPECIALTY_ERRORS } from './IpService.js';
import type { IpSpendInput } from './IpService.js';
import { updateJson } from '../utils/json.js';
import { ConflictError, ValidationError } from '../../shared/errors.js';
import { SKILL_PRICE_UNKNOWN, buildSkillCatalogMap, resolveCatalogSkill } from '../../shared/rules/improvement.js';

// Synthetic base-like catalog (names, stats and the x2 flag as in the core skill list).
const CATALOG = [
  { name: 'Brawling', stat: 'DEX', category: 'fighting', description: 'x' },
  { name: 'Martial Arts', stat: 'DEX', category: 'fighting', description: 'x', cost_multiplier: 2 },
  { name: 'Language', stat: 'INT', category: 'education', description: 'x' },
  { name: 'Local Expert', stat: 'INT', category: 'education', description: 'x' },
  { name: 'Science', stat: 'INT', category: 'education', description: 'x' },
  { name: 'Play Instrument', stat: 'TECH', category: 'technique', description: 'x' },
  { name: 'Handgun', stat: 'REF', category: 'ranged_weapon', description: 'x' },
];
const MAP = buildSkillCatalogMap(CATALOG);
const resolveSkill = (n: string) => resolveCatalogSkill(MAP, n);

let root: string;
let db: DatabaseService;
let service: IpService;
let campaignId: string;

interface StoredChar { ip?: number; skills?: unknown; role_ability_rank?: number; [k: string]: unknown }

function insertCharacter(data: StoredChar): void {
  const now = new Date().toISOString();
  db.getDatabase().prepare(
    'INSERT INTO characters (id, name, role, data, campaign_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)'
  ).run(randomUUID(), 'Test Runner', 'Solo', JSON.stringify({ role: 'Solo', ...data }), campaignId, now, now);
}

function readCharacter(): StoredChar {
  const row = db.getDatabase().prepare('SELECT data FROM characters WHERE campaign_id = ?').get(campaignId) as { data: string };
  return JSON.parse(row.data) as StoredChar;
}

function worldStatePath(): string {
  return path.join(root, 'campaigns', campaignId, 'world-state.json');
}

function writeWorldState(character: unknown): void {
  fs.mkdirSync(path.dirname(worldStatePath()), { recursive: true });
  fs.writeFileSync(worldStatePath(), JSON.stringify({
    character, npcs: [], locations: [], facts: [],
    reputation: { base: 0, faction_modifiers: {} },
    corpo_heat: { level: 0, decay: 0.1, sources: [] },
  }));
}

function readWorldState(): { character: StoredChar | null } {
  return JSON.parse(fs.readFileSync(worldStatePath(), 'utf8'));
}

function skillsOf(c: StoredChar): Array<{ name: string; level: number; stat: string }> {
  return c.skills as Array<{ name: string; level: number; stat: string }>;
}

function lastSpend(): { total_ip: number; skill_name: string | null } | undefined {
  return service.getHistory(campaignId).find(h => h.type === 'spend');
}

const spend = (input: IpSpendInput) => service.recordSpend(campaignId, input);
const skill = (name: string, from: number, cost: number, extra: Partial<IpSpendInput> = {}): Promise<void> =>
  spend({ skill_name: name, skill_level_from: from, skill_level_to: from + 1, cost, ...extra });

async function expect400(p: Promise<void>, message?: string): Promise<void> {
  const err = await p.then(() => null, (e: unknown) => e);
  expect(err).toBeInstanceOf(ValidationError);
  if (message) expect((err as Error).message).toBe(message);
}

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'ip-service-'));
  db = new DatabaseService(path.join(root, 'test.sqlite'));
  service = new IpService(db, { dataDir: root, resolveSkill });
  campaignId = randomUUID();
  db.getDatabase().prepare('INSERT INTO campaigns (id, name, tone, created_at) VALUES (?, ?, ?, ?)')
    .run(campaignId, 'IP Campaign', 'gritty', new Date().toISOString());
});

afterEach(() => {
  db.close();
  fs.rmSync(root, { recursive: true, force: true });
});

describe('IpService constructor', () => {
  it('fails closed without a resolveSkill function', () => {
    expect(() => new IpService(db, {} as unknown as { resolveSkill: typeof resolveSkill })).toThrow();
    expect(() => new IpService(db, undefined as unknown as { resolveSkill: typeof resolveSkill })).toThrow();
  });
});

describe('recordSpend: rule costs', () => {
  it('Brawling 4 -> 5 costs 100 and history total_ip is -100', async () => {
    insertCharacter({ ip: 500, skills: [{ name: 'Brawling', level: 4, stat: 'DEX' }] });
    await skill('Brawling', 4, 100);
    expect(readCharacter().ip).toBe(400);
    expect(skillsOf(readCharacter())[0].level).toBe(5);
    expect(lastSpend()!.total_ip).toBe(-100);
    expect(lastSpend()!.skill_name).toBe('Brawling');
  });

  it('Martial Arts (x2) 2 -> 3 costs 120', async () => {
    insertCharacter({ ip: 500, skills: [{ name: 'Martial Arts (Karate)', level: 2, stat: 'DEX' }] });
    await skill('Martial Arts (Karate)', 2, 120);
    expect(readCharacter().ip).toBe(380);
  });

  it('new skill 0 -> 1 costs 20', async () => {
    insertCharacter({ ip: 500, skills: [] });
    await skill('Handgun', 0, 20);
    expect(skillsOf(readCharacter())).toEqual([{ name: 'Handgun', level: 1, stat: 'REF' }]);
  });

  it('skipping 4 -> 6 is 400 and the balance is unchanged', async () => {
    insertCharacter({ ip: 500, skills: [{ name: 'Brawling', level: 4, stat: 'DEX' }] });
    await expect400(spend({ skill_name: 'Brawling', skill_level_from: 4, skill_level_to: 6, cost: 120 }));
    expect(readCharacter().ip).toBe(500);
    expect(lastSpend()).toBeUndefined();
  });

  it('from 3 while stored 4 is 400', async () => {
    insertCharacter({ ip: 500, skills: [{ name: 'Brawling', level: 4, stat: 'DEX' }] });
    await expect400(skill('Brawling', 3, 80));
  });

  it('cost 60 for 4 -> 5 is 400', async () => {
    insertCharacter({ ip: 500, skills: [{ name: 'Brawling', level: 4, stat: 'DEX' }] });
    await expect400(skill('Brawling', 4, 60), 'cost does not match the rule cost');
    expect(readCharacter().ip).toBe(500);
  });

  it('a stored skill the catalog does not list is refused at any price, and nothing changes (#629)', async () => {
    const character = { role: 'Solo', ip: 900, skills: [{ name: '[EXAMPLE] Homebrew', level: 4, stat: 'INT' }, { name: '[EXAMPLE] Mastered', level: 10, stat: 'INT' }] };
    insertCharacter(character);
    writeWorldState(character);
    for (const cost of [100, 200]) {
      const err = await skill('[EXAMPLE] Homebrew', 4, cost).then(() => null, (e: unknown) => e);
      expect(err).toBeInstanceOf(ConflictError);
      expect((err as Error).message).toBe(SKILL_PRICE_UNKNOWN);
    }
    await expect400(skill('[EXAMPLE] Mastered', 10, 220), 'Skill is at maximum level');
    expect(readCharacter()).toEqual(character);
    expect(readWorldState().character).toEqual(character);
    expect(service.getHistory(campaignId)).toEqual([]);
  });

  it('with an empty catalog no skill can be raised, while the Role Ability still can (#629)', async () => {
    service = new IpService(db, { dataDir: root, resolveSkill: () => undefined });
    insertCharacter({ ip: 900, role_ability_rank: 4, skills: [{ name: 'Martial Arts (Karate)', level: 2, stat: 'DEX' }] });
    await expect(skill('Martial Arts (Karate)', 2, 60)).rejects.toThrow(SKILL_PRICE_UNKNOWN);
    await spend({ role_ability_rank_from: 4, role_ability_rank_to: 5, cost: 300 });
    expect(readCharacter()).toMatchObject({ ip: 600, role_ability_rank: 5, skills: [{ level: 2 }] });
  });

  it('10 -> 11 is 400 "Skill is at maximum level"', async () => {
    insertCharacter({ ip: 5000, skills: [{ name: 'Brawling', level: 10, stat: 'DEX' }] });
    await expect400(skill('Brawling', 10, 220), 'Skill is at maximum level');
  });

  it('Brawling 6 -> 7 costs 140 and 9 -> 10 costs 200 (no creation cap)', async () => {
    insertCharacter({ ip: 5000, skills: [{ name: 'Brawling', level: 6, stat: 'DEX' }] });
    await skill('Brawling', 6, 140);
    expect(readCharacter().ip).toBe(4860);
    db.getDatabase().prepare('UPDATE characters SET data = json(?) WHERE campaign_id = ?')
      .run(JSON.stringify({ ip: 5000, skills: [{ name: 'Brawling', level: 9, stat: 'DEX' }] }), campaignId);
    await skill('Brawling', 9, 200);
    expect(skillsOf(readCharacter())[0].level).toBe(10);
    expect(readCharacter().ip).toBe(4800);
  });

  it('Martial Arts 6 -> 7 costs 280 and 9 -> 10 costs 400 (x2)', async () => {
    insertCharacter({ ip: 5000, skills: [{ name: 'Martial Arts (Karate)', level: 6, stat: 'DEX' }] });
    await skill('Martial Arts (Karate)', 6, 280);
    db.getDatabase().prepare('UPDATE characters SET data = json(?) WHERE campaign_id = ?')
      .run(JSON.stringify({ ip: 5000, skills: [{ name: 'Martial Arts (Karate)', level: 9, stat: 'DEX' }] }), campaignId);
    await skill('Martial Arts (Karate)', 9, 400);
    expect(readCharacter().ip).toBe(4600);
  });

  it('a stored Level 8 skill upgrades to 9 without any clamp', async () => {
    insertCharacter({ ip: 5000, skills: [{ name: 'Brawling', level: 8, stat: 'DEX' }] });
    await skill('Brawling', 8, 180);
    expect(skillsOf(readCharacter())[0].level).toBe(9);
  });

  it('insufficient balance is checked against the rule cost', async () => {
    insertCharacter({ ip: 99, skills: [{ name: 'Brawling', level: 4, stat: 'DEX' }] });
    await expect400(skill('Brawling', 4, 100), 'Insufficient IP balance');
    db.getDatabase().prepare('UPDATE characters SET data = json(?) WHERE campaign_id = ?')
      .run(JSON.stringify({ ip: 100, skills: [{ name: 'Brawling', level: 4, stat: 'DEX' }] }), campaignId);
    await skill('Brawling', 4, 100);
    expect(readCharacter().ip).toBe(0);
  });
});

describe('recordSpend: role ability', () => {
  it('a missing or impossible rank is never counted from 0 (#501)', async () => {
    for (const role_ability_rank of [undefined, 0, 11, 3.5]) {
      insertCharacter({ ip: 1000, role_ability_rank });
      await expect(spend({ role_ability_rank_to: 1, cost: 60 })).rejects.toMatchObject({ statusCode: 409, message: ROLE_RANK_ERRORS.NOT_SET });
      expect(readCharacter().ip).toBe(1000);
      db.getDatabase().prepare('DELETE FROM characters').run();
    }
  });

  it('role 1 -> 2 costs 120 and 3 -> 4 costs 240, one gain each', async () => {
    insertCharacter({ ip: 1000, role_ability_rank: 1, role_ranks: [{ role: 'Solo', gains: [{ picks: ['own'] }] }] });
    await spend({ role_ability_rank_to: 2, cost: 120 });
    expect(readCharacter()).toMatchObject({ ip: 880, role_ability_rank: 2, role_ranks: [{ role: 'Solo', gains: [{ picks: ['own'] }, {}] }] });
    db.getDatabase().prepare('UPDATE characters SET data = json(?) WHERE campaign_id = ?')
      .run(JSON.stringify({ role: 'Solo', ip: 1000, role_ability_rank: 3 }), campaignId);
    await spend({ role_ability_rank_to: 4, cost: 240 });
    expect(readCharacter().ip).toBe(760);
    expect(service.getHistory(campaignId).map(h => h.total_ip).sort((a, b) => a - b)).toEqual([-240, -120]);
  });

  it('role 3 -> 5 is 400', async () => {
    insertCharacter({ ip: 1000, role_ability_rank: 3 });
    await expect400(spend({ role_ability_rank_to: 5, cost: 300 }));
  });

  it('role 10 -> 11 is 400 "Role Ability is at maximum rank"', async () => {
    insertCharacter({ ip: 1000, role_ability_rank: 10 });
    await expect400(spend({ role_ability_rank_to: 11, cost: 660 }), 'Role Ability is at maximum rank');
  });

  it('a Rank-10 character still buys Brawling 4 -> 5', async () => {
    insertCharacter({ ip: 1000, role_ability_rank: 10, skills: [{ name: 'Brawling', level: 4, stat: 'DEX' }] });
    await skill('Brawling', 4, 100);
    expect(skillsOf(readCharacter())[0].level).toBe(5);
  });

  it('both skill and role, or neither, is 400', async () => {
    insertCharacter({ ip: 1000, skills: [{ name: 'Brawling', level: 4, stat: 'DEX' }] });
    await expect400(spend({ skill_name: 'Brawling', skill_level_from: 4, skill_level_to: 5, role_ability_rank_to: 1, cost: 100 }));
    await expect400(spend({ cost: 60 }));
  });
});

describe('recordSpend: malformed stored data', () => {
  it('skills [null, {name: 5}, Brawling 4] => Brawling spend works and the mirror does not throw', async () => {
    const skills = [null, { name: 5 }, { name: 'Brawling', level: 4, stat: 'DEX' }];
    insertCharacter({ ip: 500, skills });
    writeWorldState({ ip: 500, skills });
    await skill('Brawling', 4, 100);
    expect(skillsOf(readCharacter())[2].level).toBe(5);
    expect(skillsOf(readWorldState().character!)[2].level).toBe(5);
  });

  it('skills: "x" (non-array) => a new skill is stored cleanly, never a 500', async () => {
    insertCharacter({ ip: 500, skills: 'x' });
    writeWorldState({ ip: 500, skills: 'x' });
    await skill('Brawling', 0, 20);
    expect(skillsOf(readCharacter())).toEqual([{ name: 'Brawling', level: 1, stat: 'DEX' }]);
    expect(skillsOf(readWorldState().character!)).toEqual([{ name: 'Brawling', level: 1, stat: 'DEX' }]);
  });

  it.each([-1, 2.5, 10.5])('stored level %s => 400 "Stored level is invalid"', async (level) => {
    insertCharacter({ ip: 5000, skills: [{ name: 'Brawling', level, stat: 'DEX' }] });
    await expect400(skill('Brawling', Math.floor(level), 100), 'Stored level is invalid');
  });

  it('100 stored skills => a new skill is 400', async () => {
    const skills = Array.from({ length: 100 }, (_, i) => ({ name: `Custom ${i}`, level: 1, stat: 'INT' }));
    insertCharacter({ ip: 500, skills });
    await expect400(skill('Brawling', 0, 20));
  });
});

describe('recordSpend: skill naming rules', () => {
  it('Language (Streetslang) 2 -> 3 costs 60 and creates no bare Language', async () => {
    insertCharacter({ ip: 500, skills: [{ name: 'Language (Streetslang)', level: 2, stat: 'INT' }] });
    await skill('Language (Streetslang)', 2, 60);
    expect(skillsOf(readCharacter())).toEqual([{ name: 'Language (Streetslang)', level: 3, stat: 'INT' }]);
  });

  it('Language (Based on Cultural Origin) 4 -> 5 costs 100 (existing, x1)', async () => {
    insertCharacter({ ip: 500, skills: [{ name: 'Language (Based on Cultural Origin)', level: 4, stat: 'INT' }] });
    await skill('Language (Based on Cultural Origin)', 4, 100);
    expect(readCharacter().ip).toBe(400);
  });

  it('new Language (Japanese) 0 -> 1 costs 20 and is stored trimmed', async () => {
    insertCharacter({ ip: 500, skills: [] });
    await skill('  Language (Japanese) ', 0, 20);
    expect(skillsOf(readCharacter())).toEqual([{ name: 'Language (Japanese)', level: 1, stat: 'INT' }]);
  });

  it('stored Martial Arts (Karate) 3: lowercase spend at cost 80 => 400, at 160 => success, name kept', async () => {
    insertCharacter({ ip: 500, skills: [{ name: 'Martial Arts (Karate)', level: 3, stat: 'DEX' }] });
    await expect400(skill('martial arts (karate)', 3, 80));
    await skill('martial arts (karate)', 3, 160);
    expect(skillsOf(readCharacter())).toEqual([{ name: 'Martial Arts (Karate)', level: 4, stat: 'DEX' }]);
    expect(lastSpend()!.skill_name).toBe('Martial Arts (Karate)');
  });

  it('new "martial arts (judo)" is stored as "Martial Arts (judo)"', async () => {
    insertCharacter({ ip: 500, skills: [] });
    await skill('martial arts (judo)', 0, 40);
    expect(skillsOf(readCharacter())).toEqual([{ name: 'Martial Arts (judo)', level: 1, stat: 'DEX' }]);
  });

  it('" martial arts (judo)" (leading space) is stored as "Martial Arts (judo)"', async () => {
    insertCharacter({ ip: 500, skills: [] });
    await skill(' martial arts (judo)', 0, 40);
    expect(skillsOf(readCharacter())[0].name).toBe('Martial Arts (judo)');
  });

  it('Local Expert (Downtown) 0 -> 1 costs 20', async () => {
    insertCharacter({ ip: 500, skills: [] });
    await skill('Local Expert (Downtown)', 0, 20);
    expect(readCharacter().ip).toBe(480);
  });

  it('Martial Arts (Karate) 0 -> 1 costs 40 (x2)', async () => {
    insertCharacter({ ip: 500, skills: [] });
    await expect400(skill('Martial Arts (Karate)', 0, 20));
    await skill('Martial Arts (Karate)', 0, 40);
    expect(readCharacter().ip).toBe(460);
  });

  it('Handgun (Glock) is 400', async () => {
    insertCharacter({ ip: 500, skills: [] });
    await expect400(skill('Handgun (Glock)', 0, 20), 'Unknown skill');
  });

  it.each(['Language ()', 'Language (Ja(pa)n)', 'Language ( x)', `Language (${'a'.repeat(101)})`, 'Martial Arts  (judo)', 'Martial  Arts'])(
    'malformed new name %s => 400', async (name) => {
      insertCharacter({ ip: 500, skills: [] });
      await expect400(skill(name, 0, 20));
      expect(readCharacter().skills).toEqual([]);
    });

  it('stored bare Language 1 + Language (Streetslang) 2: spending Language is refused and changes neither', async () => {
    insertCharacter({ ip: 500, skills: [
      { name: 'Language', level: 1, stat: 'INT' },
      { name: 'Language (Streetslang)', level: 2, stat: 'INT' },
    ] });
    await expect400(skill('Language', 1, 40), SPECIALTY_ERRORS.NAME_FIRST);
    expect(skillsOf(readCharacter())).toEqual([
      { name: 'Language', level: 1, stat: 'INT' },
      { name: 'Language (Streetslang)', level: 2, stat: 'INT' },
    ]);
  });

  it('new "brawling" is stored as Brawling with the catalog stat DEX (client skill_stat ignored)', async () => {
    insertCharacter({ ip: 500, skills: [] });
    await skill('brawling', 0, 20, { skill_stat: 'BODY' });
    expect(skillsOf(readCharacter())).toEqual([{ name: 'Brawling', level: 1, stat: 'DEX' }]);
  });

  it.each(['Martial Arts', 'Language', 'Science'])('new bare %s 0 -> 1 => 400 "Choose a specialisation"', async (name) => {
    insertCharacter({ ip: 500, skills: [] });
    await expect400(skill(name, 0, name === 'Martial Arts' ? 40 : 20), 'Choose a specialisation');
  });

  it('a stored bare Martial Arts 2 -> 3 is refused until it is named; named, it goes on from its level (#496)', async () => {
    insertCharacter({ ip: 500, skills: [{ name: 'Martial Arts', level: 2, stat: 'DEX' }] });
    for (const name of ['Martial Arts', ' martial arts ']) await expect400(skill(name, 2, 120), SPECIALTY_ERRORS.NAME_FIRST);
    expect(readCharacter().ip).toBe(500);
    await service.nameSkill(campaignId, 'Martial Arts', 'Karate');
    await skill('martial arts (karate)', 2, 120);
    expect(skillsOf(readCharacter())).toEqual([{ name: 'Martial Arts (Karate)', level: 3, stat: 'DEX' }]);
    expect(readCharacter().ip).toBe(380);
  });

  it('a new skill without skill_stat succeeds with the catalog stat', async () => {
    insertCharacter({ ip: 500, skills: [] });
    await spend({ skill_name: 'Play Instrument (Guitar)', skill_level_from: 0, skill_level_to: 1, cost: 20 });
    expect(skillsOf(readCharacter())).toEqual([{ name: 'Play Instrument (Guitar)', level: 1, stat: 'TECH' }]);
  });
});

describe('recordSpend: world-state mirror', () => {
  it('is updated after success only', async () => {
    insertCharacter({ ip: 500, skills: [{ name: 'Brawling', level: 4, stat: 'DEX' }] });
    writeWorldState({ ip: 500, skills: [{ name: 'Brawling', level: 4, stat: 'DEX' }] });
    await expect400(skill('Brawling', 4, 60));
    expect(readWorldState().character!.ip).toBe(500);
    expect(skillsOf(readWorldState().character!)[0].level).toBe(4);
    await skill('brawling', 4, 100);
    expect(readWorldState().character!.ip).toBe(400);
    expect(skillsOf(readWorldState().character!)).toEqual([{ name: 'Brawling', level: 5, stat: 'DEX' }]);
  });

  it('mirrors a new canonical skill and role rank', async () => {
    insertCharacter({ ip: 500, skills: [], role_ability_rank: 1 });
    writeWorldState({ ip: 500, skills: [] });
    await skill('martial arts (judo)', 0, 40);
    await spend({ role_ability_rank_to: 2, cost: 120 });
    const ws = readWorldState().character!;
    expect(skillsOf(ws)).toEqual([{ name: 'Martial Arts (judo)', level: 1, stat: 'DEX' }]);
    expect(ws).toMatchObject({ role_ability_rank: 2, role_ranks: [{ role: 'Solo', gains: [{}, {}] }], ip: 340 });
  });
});

describe('nameSkill (#496)', () => {
  const name = (skillName: string, spec: string) => service.nameSkill(campaignId, skillName, spec);

  it('keeps level, STAT and IP, writes no history, and renames in the world state too', async () => {
    const skills = [{ name: 'Science', level: 4, stat: 'INT' }, { name: 'Handgun', level: 2, stat: 'REF' }];
    insertCharacter({ ip: 60, skills });
    writeWorldState({ ip: 60, skills });
    await name('science', ' Biology ');
    const named = [{ name: 'Science (Biology)', level: 4, stat: 'INT' }, skills[1]];
    expect(skillsOf(readCharacter())).toEqual(named);
    expect(skillsOf(readWorldState().character!)).toEqual(named);
    expect(readCharacter().ip).toBe(60);
    expect(service.getHistory(campaignId)).toEqual([]);
  });

  it.each([
    ['a skill that needs no specialty', 'Handgun', 'Glock', SPECIALTY_ERRORS.NOT_FOUND],
    ['a base the character does not have', 'Play Instrument', 'Guitar', SPECIALTY_ERRORS.NOT_FOUND],
    ['a skill that has its name', 'Language (Japanese)', 'French', SPECIALTY_ERRORS.NOT_FOUND],
    ['a specialty the character already has', 'Language', 'japanese', SPECIALTY_ERRORS.INVALID],
    ['characters a name cannot have', 'Language', 'a(b)', SPECIALTY_ERRORS.INVALID],
    ['only spaces', 'Language', '  ', SPECIALTY_ERRORS.INVALID],
  ])('refuses %s', async (_label, base, spec, error) => {
    const skills = [{ name: 'Language', level: 1, stat: 'INT' }, { name: 'Language (Japanese)', level: 3, stat: 'INT' }, { name: 'Handgun', level: 2, stat: 'REF' }];
    insertCharacter({ ip: 0, skills });
    await expect400(name(base, spec), error);
    expect(readCharacter().skills).toEqual(skills);
  });

  it('without a character is a NotFoundError', async () => {
    await expect(name('Science', 'Biology')).rejects.toThrow('Campaign character not found');
  });
});

describe('a rank bought while a month is being settled (#624)', () => {
  it('mirrors the Lifestyle as it is when the file is written, not as it was before', async () => {
    const living = (paid_through: string) => ({ lifestyle: { name: '[EXAMPLE] Tier', paid_through } });
    insertCharacter({ ip: 500, role: 'Exec', role_ability_rank: 4, living: living('2045-01') });
    writeWorldState({ role: 'Exec', role_ability_rank: 4, living: living('2045-01') });
    // The settlement holds the file, and its row is written after the rank's own transaction
    const settled = updateJson<ReturnType<typeof readWorldState>>(worldStatePath(), (state) => {
      const row = readCharacter();
      expect(row.role_ability_rank).toBe(5);
      db.getDatabase().prepare('UPDATE characters SET data = ? WHERE campaign_id = ?').run(JSON.stringify({ ...row, living: living('2045-02') }), campaignId);
      state.character!.living = living('2045-02');
      return state;
    }, { character: null }, root);
    await Promise.all([settled, spend({ role_ability_rank_to: 5, cost: 300 } as IpSpendInput)]);
    expect(readWorldState().character).toMatchObject({ role_ability_rank: 5, living: living('2045-02') });
  });
});
