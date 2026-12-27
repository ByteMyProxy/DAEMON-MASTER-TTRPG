// #272 Phase 2 (plan .omc/02_plans/resolved/issue-272.md): encounter entity in SQLite (v42). Invented [EXAMPLE] data only.
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'fs';
import path from 'path';
import { v4 as uuidv4 } from 'uuid';
import { DatabaseService } from '../database/sqlite.js';
import { EncounterService } from './EncounterService.js';
import { ENCOUNTER_ERRORS } from '../../../shared/combat/combatants.js';

const ROOT = path.join(process.env.DATA_DIR as string, 'encounter-service');
let db: DatabaseService;
let svc: EncounterService;

beforeEach(() => {
  fs.rmSync(ROOT, { recursive: true, force: true });
  fs.mkdirSync(ROOT, { recursive: true });
  db = new DatabaseService(path.join(ROOT, 'test.sqlite'));
  svc = new EncounterService(db);
});

afterEach(() => {
  db.close();
  fs.rmSync(ROOT, { recursive: true, force: true });
});

const raw = () => db.getDatabase();

function addCampaign(): string {
  const id = uuidv4();
  raw().prepare("INSERT INTO campaigns (id, name, created_at, tone) VALUES (?, '[EXAMPLE] Campaign', ?, 'gritty')")
    .run(id, new Date().toISOString());
  return id;
}

function addNpcRow(campaignId: string): string {
  const id = uuidv4();
  const now = new Date().toISOString();
  raw().prepare(`INSERT INTO npcs (id, campaign_id, name, relationship, first_met, created_at, updated_at)
    VALUES (?, ?, '[EXAMPLE] Fixer', 'neutral', ?, ?, ?)`).run(id, campaignId, now, now, now);
  return id;
}

const GANGER = { name: '[EXAMPLE] Ganger', stats: { REF: 7, DEX: 6 }, skills: { Evasion: 4 }, hp_current: 20, hp_max: 20 };

/** Expect `fn` to throw an error with this status code and message. */
function expectError(fn: () => unknown, status: number, message: string): void {
  let caught: unknown;
  try { fn(); } catch (e) { caught = e; }
  expect(caught).toBeInstanceOf(Error);
  expect((caught as { statusCode?: number }).statusCode).toBe(status);
  expect((caught as Error).message).toBe(message);
}

const countEncounters = (campaignId: string, status: string): number =>
  (raw().prepare('SELECT COUNT(*) AS n FROM encounters WHERE campaign_id = ? AND status = ?').get(campaignId, status) as { n: number }).n;

describe('EncounterService (#272)', () => {
  it('start creates one active encounter per campaign with one player combatant', () => {
    const c = addCampaign();
    const first = svc.start(c, '[EXAMPLE] Vee');
    expect(first.created).toBe(true);
    const again = svc.start(c, 'Someone else');
    expect(again.created).toBe(false);
    expect(again.encounter.id).toBe(first.encounter.id);
    const players = again.encounter.combatants.filter((x) => x.kind === 'player');
    expect(players).toHaveLength(1);
    expect(players[0]).toMatchObject({ name: '[EXAMPLE] Vee', sort: 0, hp: null, defeated: false, npc_id: null });
    expect(svc.getActive(c)?.id).toBe(first.encounter.id);

    // the partial unique index refuses a second active encounter for the campaign
    const now = new Date().toISOString();
    expect(() => raw().prepare("INSERT INTO encounters (id, campaign_id, status, created_at, updated_at) VALUES (?, ?, 'active', ?, ?)")
      .run(uuidv4(), c, now, now)).toThrow(/UNIQUE/);
    // and a second player row in the same encounter
    expect(() => raw().prepare(`INSERT INTO encounter_combatants (id, encounter_id, kind, name, sort, created_at)
      VALUES (?, ?, 'player', 'P2', 9, ?)`).run(uuidv4(), first.encounter.id, now)).toThrow(/UNIQUE/);

    expectError(() => svc.start(uuidv4(), 'x'), 404, 'Campaign not found');
  });

  it('player name: cleaned, capped at 100 code points, invisible-only -> Player', () => {
    const a = addCampaign();
    const long = '\u{1F600}'.repeat(150);
    const name = svc.start(a, long).encounter.combatants[0].name;
    expect(Array.from(name)).toHaveLength(100);
    const b = addCampaign();
    expect(svc.start(b, '\u200B\u202E\u2060 ').encounter.combatants[0].name).toBe('Player');
    const d = addCampaign();
    expect(svc.start(d, 42).encounter.combatants[0].name).toBe('Player');
  });

  it('adds, edits and removes NPC combatants; the player row cannot be removed', () => {
    const c = addCampaign();
    const enc = svc.start(c, 'P').encounter;
    const player = enc.combatants[0];
    const npcRow = addNpcRow(c);
    const npc = svc.addNpc(c, { ...GANGER, armor: { head: { current: 4, max: 7 }, body: { current: 11, max: 11 } }, npc_id: npcRow });
    expect(npc).toMatchObject({ kind: 'npc', name: '[EXAMPLE] Ganger', npc_id: npcRow, sort: 1, hp: { current: 20, max: 20 },
      armor: { head: { current: 4, max: 7 }, body: { current: 11, max: 11 } }, death_save_penalty: 0, defeated: false });
    expect({ ...npc.stats }).toEqual({ REF: 7, DEX: 6 });
    expect({ ...npc.skills }).toEqual({ Evasion: 4 });
    // hp_current defaults to hp_max; armor defaults to 0/0
    const second = svc.addNpc(c, { name: '[EXAMPLE] Drone', hp_max: 15 });
    expect(second).toMatchObject({ sort: 2, hp: { current: 15, max: 15 }, armor: { head: { current: 0, max: 0 }, body: { current: 0, max: 0 } } });

    const patched = svc.patch(c, npc.id, { hp_current: 12, stats: { REF: 9 } });
    expect(patched.hp).toEqual({ current: 12, max: 20 });
    expect({ ...patched.stats }).toEqual({ REF: 9 });
    expect(svc.patch(c, npc.id, { armor: { head: { current: 3, max: 7 } } }).armor).toEqual({ head: { current: 3, max: 7 }, body: { current: 11, max: 11 } });

    // invalid add inputs: all 400 Invalid combatant
    const bad: unknown[] = [
      { name: 'A', skills: JSON.parse('{"__proto__": 3}') },
      { name: 'A', stats: { REF: 21 } },
      { name: 'A', hp_current: 31, hp_max: 30 },
      { name: 'A', hp_current: 5 },
      { name: 'A', armor: { body: { current: 8, max: 7 } } },
      { name: 'A', critical_injuries: [{ name: 'x', body_part: 'head', effect: 'x', treated: false }] },
      { name: 'A', death_save_penalty: 5 },
      { name: 'A', kind: 'player' },
      { name: 'A', sort: 0 },
      { name: 'A', encounter_id: enc.id },
      { name: 'A', id: uuidv4() },
      { name: '\u200B' },
      { name: 'A', skills: { 'Bad<Name>': 2 } },
      null,
      'npc',
    ];
    for (const input of bad) expectError(() => svc.addNpc(c, input), 400, 'Invalid combatant');

    // invalid patches: 400, merged-row checks
    expectError(() => svc.patch(c, npc.id, { npc_id: npcRow }), 400, 'Invalid combatant');
    expectError(() => svc.patch(c, npc.id, { critical_injuries: [] }), 400, 'Invalid combatant');
    expectError(() => svc.patch(c, npc.id, { death_save_penalty: 5 }), 400, 'Invalid combatant');
    expectError(() => svc.patch(c, npc.id, { hp_current: 25 }), 400, 'Invalid combatant');
    expectError(() => svc.patch(c, npc.id, { hp_max: 10 }), 400, 'Invalid combatant');
    expectError(() => svc.patch(c, npc.id, { armor: { body: { current: 12 , max: 11 } } }), 400, 'Invalid combatant');
    expectError(() => svc.patch(c, npc.id, {}), 400, 'Invalid combatant');
    expect(svc.getCombatant(c, enc.id, npc.id).hp).toEqual({ current: 12, max: 20 });

    // the player row: only `defeated`
    expectError(() => svc.patch(c, player.id, { name: 'X' }), 409, ENCOUNTER_ERRORS.PLAYER_LOCKED);
    expectError(() => svc.patch(c, player.id, { hp_current: 1 }), 409, ENCOUNTER_ERRORS.PLAYER_LOCKED);
    expect(svc.patch(c, player.id, { defeated: true }).defeated).toBe(true);
    expect(svc.patch(c, npc.id, { defeated: true }).defeated).toBe(true);
    expectError(() => svc.remove(c, player.id), 409, ENCOUNTER_ERRORS.PLAYER_LOCKED);

    svc.remove(c, second.id);
    expect(svc.getActive(c)?.combatants.map((x) => x.id)).toEqual([player.id, npc.id]);
    expectError(() => svc.remove(c, second.id), 404, 'Combatant not found');
  });

  it('caps an encounter at 30 combatants (the player counts)', () => {
    const c = addCampaign();
    svc.start(c, 'P');
    for (let i = 0; i < 29; i++) svc.addNpc(c, { name: `[EXAMPLE] Ganger ${i}` });
    expectError(() => svc.addNpc(c, { name: '[EXAMPLE] One too many' }), 409, ENCOUNTER_ERRORS.ENCOUNTER_FULL);
    expect(svc.getActive(c)?.combatants).toHaveLength(30);
  });

  it('every lookup is scoped by campaign: another campaign\'s encounter, combatant or npc_id is not found', () => {
    const a = addCampaign();
    const b = addCampaign();
    svc.start(a, 'A');
    const encB = svc.start(b, 'B').encounter;
    const npcB = svc.addNpc(b, GANGER);
    const npcRowB = addNpcRow(b);

    expectError(() => svc.addNpc(a, { ...GANGER, npc_id: npcRowB }), 404, 'NPC not found');
    expectError(() => svc.getCombatant(a, encB.id, npcB.id), 404, 'Combatant not found');
    expectError(() => svc.patch(a, npcB.id, { hp_current: 1 }), 404, 'Combatant not found');
    expectError(() => svc.remove(a, npcB.id), 404, 'Combatant not found');
    expect(svc.getCombatant(b, encB.id, npcB.id).id).toBe(npcB.id);
    // no active encounter
    const c = addCampaign();
    expectError(() => svc.addNpc(c, GANGER), 404, 'Encounter not found');
    expectError(() => svc.end(c), 404, 'Encounter not found');
  });

  it('end marks the encounter ended and a new one can start; ended encounters are pruned to the newest 20', () => {
    const c = addCampaign();
    const first = svc.start(c, 'P').encounter;
    const npc = svc.addNpc(c, GANGER);
    svc.end(c);
    // ends in a tight loop can share one millisecond; date the first one back so the prune order is deterministic
    raw().prepare("UPDATE encounters SET updated_at = '2000-01-01T00:00:00.000Z' WHERE id = ?").run(first.id);
    expect(svc.getActive(c)).toBeNull();
    expectError(() => svc.getCombatant(c, first.id, npc.id), 404, 'Combatant not found');
    const next = svc.start(c, 'P').encounter;
    expect(next.id).not.toBe(first.id);
    expect(next.combatants).toHaveLength(1);
    svc.end(c);

    // each start prunes to the newest 20 ended before inserting, so 22 cycles leave 21 ended (the last end is not pruned yet)
    for (let i = 0; i < 20; i++) { svc.start(c, 'P'); svc.end(c); }
    expect(countEncounters(c, 'ended')).toBe(21);
    svc.start(c, 'P');
    expect(countEncounters(c, 'ended')).toBe(20);
    expect(countEncounters(c, 'active')).toBe(1);
    // pruned encounters took their combatants with them
    expect((raw().prepare('SELECT COUNT(*) AS n FROM encounter_combatants WHERE encounter_id = ?').get(first.id) as { n: number }).n).toBe(0);
  });

  it('prune keeps the newest 20 by updated_at, then id, and leaves other campaigns alone', () => {
    const c = addCampaign();
    const other = addCampaign();
    svc.start(other, 'O'); svc.end(other);
    const insert = raw().prepare("INSERT INTO encounters (id, campaign_id, status, created_at, updated_at) VALUES (?, ?, 'ended', ?, ?)");
    const ids: string[] = [];
    for (let i = 0; i < 25; i++) {
      const id = `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`;
      ids.push(id);
      insert.run(id, c, '2026-01-01T00:00:00.000Z', i < 10 ? '2026-01-01T00:00:00.000Z' : `2026-01-${String(i).padStart(2, '0')}T00:00:00.000Z`);
    }
    svc.start(c, 'P');
    const kept = (raw().prepare("SELECT id FROM encounters WHERE campaign_id = ? AND status = 'ended' ORDER BY id").all(c) as { id: string }[]).map((r) => r.id);
    // 15 dated rows (10-24) + the 5 highest ids among the 10 rows sharing the oldest timestamp (5-9)
    expect(kept).toEqual(ids.slice(5));
    expect(countEncounters(other, 'ended')).toBe(1);
  });

  it('campaign delete cascades both tables; deleting the linked npc sets npc_id NULL', () => {
    const c = addCampaign();
    const npcRow = addNpcRow(c);
    const enc = svc.start(c, 'P').encounter;
    const npc = svc.addNpc(c, { ...GANGER, npc_id: npcRow });
    raw().prepare('DELETE FROM npcs WHERE id = ?').run(npcRow);
    expect(svc.getCombatant(c, enc.id, npc.id).npc_id).toBeNull();
    raw().prepare('DELETE FROM campaigns WHERE id = ?').run(c);
    expect((raw().prepare('SELECT COUNT(*) AS n FROM encounters').get() as { n: number }).n).toBe(0);
    expect((raw().prepare('SELECT COUNT(*) AS n FROM encounter_combatants').get() as { n: number }).n).toBe(0);
  });

  it('stored rows are re-checked on read: HP clamped, bad hp_max missing, bad JSON dropped', () => {
    const c = addCampaign();
    const enc = svc.start(c, 'P').encounter;
    const npc = svc.addNpc(c, GANGER);
    const set = (sql: string, ...args: unknown[]) => raw().prepare(`UPDATE encounter_combatants SET ${sql} WHERE id = ?`).run(...args, npc.id);
    set('hp_current = 99, hp_max = 30');
    expect(svc.getCombatant(c, enc.id, npc.id).hp).toEqual({ current: 30, max: 30 });
    set('hp_max = 0');
    expect(svc.getCombatant(c, enc.id, npc.id).hp).toBeNull();
    set("stats = ?, skills = ?, armor = ?, critical_injuries = ?, death_save_penalty = 999",
      '{"REF": 25, "DEX": 5, "constructor": 3}', '[1]', '{"head": {"current": 9, "max": 7}, "body": {"current": 2, "max": 4}}',
      JSON.stringify([...Array.from({ length: 30 }, () => ({ name: 'x', body_part: 'body', effect: 'x', treated: false })), 5, null]));
    const read = svc.getCombatant(c, enc.id, npc.id);
    expect({ ...read.stats }).toEqual({ DEX: 5 });
    expect({ ...read.skills }).toEqual({});
    expect(read.armor).toEqual({ head: { current: 0, max: 0 }, body: { current: 2, max: 4 } });
    expect(read.critical_injuries).toHaveLength(22);
    expect(read.death_save_penalty).toBe(50);
    set("stats = '{', critical_injuries = 'nope'");
    const broken = svc.getCombatant(c, enc.id, npc.id);
    expect({ ...broken.stats }).toEqual({});
    expect(broken.critical_injuries).toEqual([]);
  });

  it('withNpcTarget re-reads the row in one transaction, writes the hit columns, and refuses an ended encounter', () => {
    const c = addCampaign();
    const enc = svc.start(c, 'P').encounter;
    const player = enc.combatants[0];
    const npc = svc.addNpc(c, { ...GANGER, armor: { head: { current: 0, max: 0 }, body: { current: 7, max: 7 } } });
    const out = svc.withNpcTarget(c, enc.id, npc.id, (t) => ({
      result: t.hp?.current,
      update: { hp_current: 18, armor: { head: { current: 0, max: 0 }, body: { current: 6, max: 7 } }, critical_injuries: [], death_save_penalty: 1 },
    }));
    expect(out).toBe(20);
    expect(svc.getCombatant(c, enc.id, npc.id)).toMatchObject({ hp: { current: 18, max: 20 }, armor: { body: { current: 6, max: 7 } }, death_save_penalty: 1 });
    // a throw inside fn rolls back
    expect(() => svc.withNpcTarget(c, enc.id, npc.id, () => { throw new Error('boom'); })).toThrow('boom');
    // a miss: no update
    expect(svc.withNpcTarget(c, enc.id, npc.id, () => ({ result: 'miss' }))).toBe('miss');
    expect(svc.getCombatant(c, enc.id, npc.id).hp).toEqual({ current: 18, max: 20 });
    // the player row is not an NPC target
    expectError(() => svc.withNpcTarget(c, enc.id, player.id, () => ({ result: 0 })), 404, 'Combatant not found');
    svc.end(c);
    expectError(() => svc.withNpcTarget(c, enc.id, npc.id, () => ({ result: 0 })), 404, 'Encounter not found');
  });

  it('migration v42 creates the tables and indexes and is idempotent', () => {
    const names = (type: string) => (raw().prepare('SELECT name FROM sqlite_master WHERE type = ? ORDER BY name').all(type) as { name: string }[]).map((r) => r.name);
    expect(names('table')).toEqual(expect.arrayContaining(['encounters', 'encounter_combatants']));
    expect(names('index')).toEqual(expect.arrayContaining(['idx_encounters_one_active', 'idx_combatants_one_player', 'idx_combatants_encounter']));
    // reopening runs the migrations again: a no-op that keeps existing rows
    const c = addCampaign();
    const enc = svc.start(c, 'P').encounter;
    db.close();
    db = new DatabaseService(path.join(ROOT, 'test.sqlite'));
    svc = new EncounterService(db);
    expect((raw().prepare('SELECT MAX(version) AS v FROM schema_version').get() as { v: number }).v).toBe(58);
    expect(svc.getActive(c)?.id).toBe(enc.id);
  });

  it('migration v50 adds turn_action to stored combatants, unused, and runs twice without harm (#519)', () => {
    const c = addCampaign();
    const enc = svc.start(c, 'P').encounter;
    raw().exec('ALTER TABLE encounter_combatants DROP COLUMN turn_action');
    for (let run = 0; run < 2; run++) {
      raw().prepare('DELETE FROM schema_version WHERE version >= 50').run();
      db.close();
      db = new DatabaseService(path.join(ROOT, 'test.sqlite'));
      svc = new EncounterService(db);
      expect(svc.getActive(c)).toMatchObject({ id: enc.id, combatants: [{ kind: 'player', turn_action: null }] });
    }
  });

  it('migration v51 adds take_cover to stored combatants, off, and runs twice without harm (#523)', () => {
    const c = addCampaign();
    const enc = svc.start(c, 'P').encounter;
    raw().exec('ALTER TABLE encounter_combatants DROP COLUMN take_cover');
    for (let run = 0; run < 2; run++) {
      raw().prepare('DELETE FROM schema_version WHERE version >= 51').run();
      db.close();
      db = new DatabaseService(path.join(ROOT, 'test.sqlite'));
      svc = new EncounterService(db);
      expect(svc.getActive(c)).toMatchObject({ id: enc.id, combatants: [{ kind: 'player', must_take_cover: false }] });
    }
  });

  it('migration v53 adds the shield to stored combatants, none, and runs twice without harm (#525)', () => {
    const c = addCampaign();
    const enc = svc.start(c, 'P').encounter;
    raw().exec('ALTER TABLE encounter_combatants DROP COLUMN shield');
    for (let run = 0; run < 2; run++) {
      raw().prepare('DELETE FROM schema_version WHERE version >= 53').run();
      db.close();
      db = new DatabaseService(path.join(ROOT, 'test.sqlite'));
      svc = new EncounterService(db);
      expect(svc.getActive(c)).toMatchObject({ id: enc.id, combatants: [{ shield: null }] });
    }
  });

  it('migration v54 adds Grapples and conditions to stored encounters, none, and runs twice without harm (#526)', () => {
    const c = addCampaign();
    const enc = svc.start(c, 'P').encounter;
    raw().exec('ALTER TABLE encounters DROP COLUMN grapples; ALTER TABLE encounter_combatants DROP COLUMN conditions');
    for (let run = 0; run < 2; run++) {
      raw().prepare('DELETE FROM schema_version WHERE version >= 54').run();
      db.close();
      db = new DatabaseService(path.join(ROOT, 'test.sqlite'));
      svc = new EncounterService(db);
      expect(svc.getActive(c)).toMatchObject({ id: enc.id, combatants: [{ grapple: null, prone: false, unconscious: false, can_move: true }] });
    }
  });

  it('a stored shield that cannot be read is none (#525)', () => {
    const c = addCampaign();
    svc.start(c, 'P');
    const { id } = svc.addNpc(c, { name: '[EXAMPLE] Guard', hp_max: 10, shield: { current: 4, max: 5 } });
    const stored = (shield: string) => { raw().prepare('UPDATE encounter_combatants SET shield = ? WHERE id = ?').run(shield, id); return svc.getActive(c)!.combatants.find((x) => x.id === id)!.shield; };
    expect(stored('{"current":4,"max":5,"in_hand":true}')).toEqual({ name: 'Shield', current: 4, max: 5, in_hand: true });
    for (const bad of ['x', '[]', '{"current":6,"max":5}', '{"current":1,"max":999}', '{"max":5}']) expect(stored(bad), bad).toBeNull();
  });

  it('migration v52 adds the blast to stored encounters, none, and runs twice without harm (#524)', () => {
    const c = addCampaign();
    const enc = svc.start(c, 'P').encounter;
    raw().exec('ALTER TABLE encounters DROP COLUMN blast');
    for (let run = 0; run < 2; run++) {
      raw().prepare('DELETE FROM schema_version WHERE version >= 52').run();
      db.close();
      db = new DatabaseService(path.join(ROOT, 'test.sqlite'));
      svc = new EncounterService(db);
      expect(svc.getActive(c)).toMatchObject({ id: enc.id, blast: null });
    }
  });
});
