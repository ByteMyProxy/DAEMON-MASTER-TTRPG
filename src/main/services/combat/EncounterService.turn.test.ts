// #469 Phase 2 (plan .omc/02_plans/resolved/issue-469.md): schema v43, Initiative and turns on the encounter.
// Invented [EXAMPLE] data only; every rng is a stub passed as a method parameter.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import fs from 'fs';
import path from 'path';
import { v4 as uuidv4 } from 'uuid';
import { DatabaseService } from '../database/sqlite.js';
import { EncounterService } from './EncounterService.js';
import { TURN_ERRORS } from '../../../shared/combat/combatants.js';
import { FIRE_ERRORS } from '../../../shared/combat/fireModes.js';
import { MODIFIER_PROVIDERS } from '../rolls/modifierPipeline.js';
import type { ModifierRegistry } from '../rolls/modifierPipeline.js';
import type { RngFn } from '../../../shared/dice/index.js';
import type { RollModifier } from '../../../shared/dice/modifiers.js';
import type { EncounterView } from '../../../shared/types/combat.js';

const ROOT = path.join(process.env.DATA_DIR as string, 'encounter-turns');
const DB_FILE = () => path.join(ROOT, 'test.sqlite');
let db: DatabaseService;
let svc: EncounterService;

beforeEach(() => {
  fs.rmSync(ROOT, { recursive: true, force: true });
  fs.mkdirSync(ROOT, { recursive: true });
  db = new DatabaseService(DB_FILE());
  svc = new EncounterService(db);
});

afterEach(() => {
  vi.restoreAllMocks();
  db.close();
  fs.rmSync(ROOT, { recursive: true, force: true });
});

const raw = () => db.getDatabase();

/** d10 stub: the values in order, then the last one repeated; counts calls. */
function seq(values: number[]): { rng: RngFn; calls: () => number } {
  let i = 0;
  return { rng: () => values[Math.min(i++, values.length - 1)], calls: () => i };
}

function addCampaign(): string {
  const id = uuidv4();
  raw().prepare("INSERT INTO campaigns (id, name, created_at, tone) VALUES (?, '[EXAMPLE] Campaign', ?, 'gritty')")
    .run(id, new Date().toISOString());
  return id;
}

function expectError(fn: () => unknown, status: number | undefined, message: string): void {
  let caught: unknown;
  try { fn(); } catch (e) { caught = e; }
  expect(caught).toBeInstanceOf(Error);
  expect((caught as { statusCode?: number }).statusCode).toBe(status);
  expect((caught as Error).message).toBe(message);
}

const npc = (name: string, ref?: number) => ({ name, ...(ref === undefined ? {} : { stats: { REF: ref } }), hp_current: 20, hp_max: 20 });
const roll = (c: string, playerRef: number | null, rng: RngFn, playerTerms: RollModifier[] = [], registry?: ModifierRegistry) =>
  svc.rollInitiative(c, { playerRef, playerTerms }, rng, registry);
const view = (c: string) => svc.getActive(c) as EncounterView;
const row = (c: string, id: string) => view(c).combatants.find((x) => x.id === id)!;
const next = (c: string) => { const v = view(c); return svc.nextTurn(c, { activeId: v.active_combatant_id, version: v.turn_version }); };
const tableSnapshot = () => ({
  encounters: raw().prepare('SELECT * FROM encounters ORDER BY id').all(),
  combatants: raw().prepare('SELECT * FROM encounter_combatants ORDER BY id').all(),
});

/** P 16 (REF 8 + 8), A 11 (REF 5 + 6), B 10 (REF 4 + 6); round 1, active P. */
function standard(): { c: string; p: string; a: string; b: string } {
  const c = addCampaign();
  const p = svc.start(c, '[EXAMPLE] Vee').encounter.combatants[0].id;
  const a = svc.addNpc(c, npc('[EXAMPLE] Ganger A', 5)).id;
  const b = svc.addNpc(c, npc('[EXAMPLE] Ganger B', 4)).id;
  roll(c, 8, seq([8, 6, 6]).rng);
  return { c, p, a, b };
}

describe('migration v43 (#469)', () => {
  it('adds the turn columns to a v42 DB, runs twice, and refuses a negative turn_version', () => {
    const c = addCampaign();
    const enc = svc.start(c, '[EXAMPLE] Vee').encounter;
    // back to v42: drop the v43 columns and version row
    raw().exec(`ALTER TABLE encounter_combatants DROP COLUMN initiative; ALTER TABLE encounter_combatants DROP COLUMN initiative_roll;
      ALTER TABLE encounters DROP COLUMN round; ALTER TABLE encounters DROP COLUMN active_combatant_id;
      ALTER TABLE encounters DROP COLUMN turn_version; DELETE FROM schema_version WHERE version >= 43;`);
    db.close();
    db = new DatabaseService(DB_FILE());
    svc = new EncounterService(db);
    const v = view(c);
    expect(v.id).toBe(enc.id);
    expect(v).toMatchObject({ round: null, active_combatant_id: null, turn_version: 0, order: [] });
    expect(v.combatants[0]).toMatchObject({ initiative: null, initiative_roll: null });

    // a second run over existing columns is a no-op
    raw().prepare('DELETE FROM schema_version WHERE version >= 43').run();
    db.close();
    db = new DatabaseService(DB_FILE());
    svc = new EncounterService(db);
    expect((raw().prepare('SELECT MAX(version) AS v FROM schema_version').get() as { v: number }).v).toBe(52);
    const cols = (raw().prepare('PRAGMA table_info(encounters)').all() as { name: string }[]).map((x) => x.name);
    expect(cols.filter((n) => n === 'turn_version')).toHaveLength(1);

    expect(() => raw().prepare('UPDATE encounters SET turn_version = -1 WHERE id = ?').run(enc.id)).toThrow(/CHECK/);
    expect(() => raw().prepare('UPDATE encounters SET round = 0 WHERE id = ?').run(enc.id)).toThrow(/CHECK/);
    expect(() => raw().prepare('UPDATE encounter_combatants SET initiative = 101 WHERE encounter_id = ?').run(enc.id)).toThrow(/CHECK/);
  });
});

describe('rollInitiative (#469)', () => {
  it('rolls REF + 1d10 for everyone and settles ties with full re-rolls', () => {
    const c = addCampaign();
    const p = svc.start(c, '[EXAMPLE] Vee').encounter.combatants[0].id;
    const a = svc.addNpc(c, npc('[EXAMPLE] Ganger A', 5)).id;
    const b = svc.addNpc(c, npc('[EXAMPLE] Ganger B', 8)).id;
    const r = seq([4, 6, 2, 9, 3]);
    const v = roll(c, 7, r.rng);
    expect(r.calls()).toBe(5);
    expect(row(c, p).initiative).toBe(11);
    expect(row(c, a).initiative).toBe(11);
    expect(row(c, b).initiative).toBe(10);
    expect(row(c, p).initiative_roll).toEqual({ ref: 7, d10: 4, applied_modifiers: [], tie_breaks: [16] });
    expect(row(c, a).initiative_roll?.tie_breaks).toEqual([8]);
    expect(row(c, b).initiative_roll?.tie_breaks).toEqual([]);
    expect(v.order).toEqual([p, a, b]);
    expect(v.round).toBe(1);
    expect(v.active_combatant_id).toBe(p);
    expect(v.turn_version).toBeGreaterThanOrEqual(1);
  }, 5000);

  it('applies the FAQ p.2 criticals through rollPool', () => {
    const c1 = addCampaign();
    const p1 = svc.start(c1, '[EXAMPLE] Vee').encounter.combatants[0].id;
    roll(c1, 6, seq([10, 7]).rng);
    expect(row(c1, p1).initiative).toBe(23);
    expect(row(c1, p1).initiative_roll).toMatchObject({ d10: 10, exploding_d10: 7 });

    const c2 = addCampaign();
    const p2 = svc.start(c2, '[EXAMPLE] Vee').encounter.combatants[0].id;
    roll(c2, 6, seq([1, 4]).rng);
    expect(row(c2, p2).initiative).toBe(3);
    expect(row(c2, p2).initiative_roll).toMatchObject({ d10: 1, penalty_d10: 4 });
  });

  it('request terms lower only the player; a registry provider reaches every roll and re-roll', () => {
    const c = addCampaign();
    const p = svc.start(c, '[EXAMPLE] Vee').encounter.combatants[0].id;
    const a = svc.addNpc(c, npc('[EXAMPLE] Ganger A', 5)).id;
    const ambushed: RollModifier = { source: 'manual', label: '[EXAMPLE] Ambushed', value: -2 };
    roll(c, 5, seq([4, 2]).rng, [ambushed]);
    expect(row(c, p).initiative).toBe(7);
    expect(row(c, p).initiative_roll?.applied_modifiers).toEqual([ambushed]);
    expect(row(c, a).initiative).toBe(7);
    expect(row(c, a).initiative_roll?.applied_modifiers).toEqual([]);

    const edge: RollModifier = { source: 'situational', label: '[EXAMPLE] Edge', value: 2 };
    const registry: ModifierRegistry = { ...MODIFIER_PROVIDERS, initiative: [() => [edge]] };
    const c2 = addCampaign();
    const p2 = svc.start(c2, '[EXAMPLE] Vee').encounter.combatants[0].id;
    const a2 = svc.addNpc(c2, npc('[EXAMPLE] Ganger A', 5)).id;
    roll(c2, 5, seq([4, 4, 6, 3]).rng, [], registry);
    expect(row(c2, p2).initiative).toBe(11);
    expect(row(c2, a2).initiative).toBe(11);
    expect(row(c2, p2).initiative_roll?.applied_modifiers).toEqual([edge]);
    expect(row(c2, a2).initiative_roll?.applied_modifiers).toEqual([edge]);
    expect(row(c2, p2).initiative_roll?.tie_breaks).toEqual([13]);
    expect(row(c2, a2).initiative_roll?.tie_breaks).toEqual([10]);

    // addNpc mid-round: the provider reaches the newcomer's roll and its re-roll
    const m = svc.addNpc(c2, npc('[EXAMPLE] Merc', 5), seq([4, 5]).rng, registry);
    expect(m.initiative).toBe(11);
    expect(m.initiative_roll?.applied_modifiers).toEqual([edge]);
    expect(m.initiative_roll?.tie_breaks).toEqual([12]);
    expect(view(c2).order).toEqual([p2, m.id, a2]);
  }, 5000);

  it('tie re-rolls use the REF stored with the roll (A2); a corrupted player record in an add tie refuses', () => {
    const c = addCampaign();
    const p = svc.start(c, '[EXAMPLE] Vee').encounter.combatants[0].id;
    roll(c, 7, seq([5]).rng);
    expect(row(c, p).initiative).toBe(12);
    // the player's world-state REF may have dropped since; addNpc takes no player input and re-rolls with REF 7
    const m = svc.addNpc(c, npc('[EXAMPLE] Merc', 9), seq([3, 6, 2]).rng);
    expect(m.initiative).toBe(12);
    expect(row(c, p).initiative_roll?.tie_breaks).toEqual([13]);
    expect(m.initiative_roll?.tie_breaks).toEqual([11]);
    expect(view(c).order).toEqual([p, m.id]);

    const c2 = addCampaign();
    const p2 = svc.start(c2, '[EXAMPLE] Vee').encounter.combatants[0].id;
    roll(c2, 7, seq([5]).rng);
    raw().prepare("UPDATE encounter_combatants SET initiative_roll = 'not json' WHERE id = ?").run(p2);
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const before = tableSnapshot();
    expectError(() => svc.addNpc(c2, npc('[EXAMPLE] Merc', 9), seq([3, 6, 2]).rng), 409, 'Combatant has no REF for Initiative');
    expect(tableSnapshot()).toEqual(before);
  }, 5000);

  it('a row without REF refuses 409 and nothing is written (never a default)', () => {
    const c = addCampaign();
    svc.start(c, '[EXAMPLE] Vee');
    svc.addNpc(c, npc('[EXAMPLE] Drone'));
    const before = tableSnapshot();
    expectError(() => roll(c, 7, seq([5]).rng), 409, TURN_ERRORS.INITIATIVE_REF_MISSING);
    expect(tableSnapshot()).toEqual(before);

    const c2 = addCampaign();
    svc.start(c2, '[EXAMPLE] Vee');
    svc.addNpc(c2, npc('[EXAMPLE] Ganger A', 5));
    const before2 = tableSnapshot();
    expectError(() => roll(c2, null, seq([5]).rng), 409, 'Combatant has no REF for Initiative');
    expect(tableSnapshot()).toEqual(before2);
  });

  it('an NPC without REF can be added after the roll and stays unrolled', () => {
    const { c } = standard();
    const d = svc.addNpc(c, npc('[EXAMPLE] Drone'));
    expect(d.initiative).toBeNull();
    expect(view(c).order).not.toContain(d.id);
  });
});

describe('nextTurn (#469)', () => {
  it('skips defeated rows, wraps to round 2; HP 0 is not defeated', () => {
    const { c, p, a, b } = standard();
    expect(view(c).order).toEqual([p, a, b]);
    svc.patch(c, a, { defeated: true });
    svc.patch(c, b, { hp_current: 0 });
    expect(next(c).active_combatant_id).toBe(b);
    const v = next(c);
    expect(v.active_combatant_id).toBe(p);
    expect(v.round).toBe(2);
  });

  it('mid-round add after the active row acts next round, before it acts this round', () => {
    const s1 = standard();
    expect(next(s1.c).active_combatant_id).toBe(s1.a);
    const merc = svc.addNpc(s1.c, npc('[EXAMPLE] Merc', 6), seq([8]).rng);
    expect(merc.initiative).toBe(14);
    expect(view(s1.c).active_combatant_id).toBe(s1.a);
    expect(next(s1.c).active_combatant_id).toBe(s1.b);
    expect(next(s1.c)).toMatchObject({ active_combatant_id: s1.p, round: 2 });
    expect(next(s1.c).active_combatant_id).toBe(merc.id);
    expect(next(s1.c).active_combatant_id).toBe(s1.a);

    const s2 = standard();
    next(s2.c);
    const merc2 = svc.addNpc(s2.c, npc('[EXAMPLE] Merc2', 1), seq([4]).rng);
    expect(merc2.initiative).toBe(5);
    expect(view(s2.c).active_combatant_id).toBe(s2.a);
    expect(next(s2.c).active_combatant_id).toBe(s2.b);
    expect(next(s2.c)).toMatchObject({ active_combatant_id: merc2.id, round: 1 });
    expect(next(s2.c)).toMatchObject({ active_combatant_id: s2.p, round: 2 });
  });

  it('before Initiative -> 409 INITIATIVE_NOT_ROLLED', () => {
    const c = addCampaign();
    svc.start(c, '[EXAMPLE] Vee');
    expectError(() => svc.nextTurn(c, { activeId: null, version: 0 }), 409, 'Initiative has not been rolled');
  });

  it('compare-and-swap: a repeated or stale expectation is refused', () => {
    const { c, p } = standard();
    const v = view(c);
    svc.nextTurn(c, { activeId: p, version: v.turn_version });
    expectError(() => svc.nextTurn(c, { activeId: p, version: v.turn_version }), 409, 'The turn has already changed');
    expectError(() => svc.nextTurn(c, { activeId: null, version: view(c).turn_version }), 409, TURN_ERRORS.TURN_CHANGED);

    const c2 = addCampaign();
    const p2 = svc.start(c2, '[EXAMPLE] Vee').encounter.combatants[0].id;
    roll(c2, 7, seq([5]).rng);
    const v2 = view(c2);
    expect(svc.nextTurn(c2, { activeId: p2, version: v2.turn_version })).toMatchObject({ active_combatant_id: p2, round: 2 });
    expectError(() => svc.nextTurn(c2, { activeId: p2, version: v2.turn_version }), 409, TURN_ERRORS.TURN_CHANGED);
  });

  it('no eligible combatant -> 409 NO_ELIGIBLE_COMBATANT', () => {
    const c = addCampaign();
    const p = svc.start(c, '[EXAMPLE] Vee').encounter.combatants[0].id;
    roll(c, 7, seq([5]).rng);
    svc.patch(c, p, { defeated: true });
    expectError(() => svc.nextTurn(c, { activeId: null, version: view(c).turn_version }), 409, 'No combatant can take a turn');
  });

  it('turn_version at 2^31-1 -> 409 TURN_LIMIT', () => {
    const { c, p } = standard();
    raw().prepare('UPDATE encounters SET turn_version = 2147483647 WHERE campaign_id = ?').run(c);
    expectError(() => svc.nextTurn(c, { activeId: p, version: 2147483647 }), 409, 'This encounter has reached its turn limit');
  });
});

describe('turn pointer on remove / defeat / revive (A1, A8)', () => {
  it('remove of the active row passes the turn on; of the last row wraps; of a non-active row changes nothing', () => {
    const s1 = standard();
    next(s1.c);
    svc.remove(s1.c, s1.a);
    expect(view(s1.c)).toMatchObject({ active_combatant_id: s1.b, round: 1 });

    const s2 = standard();
    next(s2.c); next(s2.c);
    svc.remove(s2.c, s2.b);
    expect(view(s2.c)).toMatchObject({ active_combatant_id: s2.p, round: 2 });

    const s3 = standard();
    next(s3.c);
    const v = view(s3.c);
    svc.remove(s3.c, s3.b);
    expect(view(s3.c)).toMatchObject({ active_combatant_id: s3.a, round: 1, turn_version: v.turn_version });
  });

  it('defeat of the active row moves the turn (NPC and player branches)', () => {
    const s1 = standard();
    next(s1.c);
    svc.patch(s1.c, s1.a, { defeated: true });
    expect(view(s1.c)).toMatchObject({ active_combatant_id: s1.b, round: 1 });

    const s2 = standard();
    svc.patch(s2.c, s2.p, { defeated: true });
    expect(view(s2.c)).toMatchObject({ active_combatant_id: s2.a, round: 1 });
  });

  it('removing or defeating the only eligible row -> active NULL, round unchanged; revive and add restore it', () => {
    const c = addCampaign();
    const p = svc.start(c, '[EXAMPLE] Vee').encounter.combatants[0].id;
    const a = svc.addNpc(c, npc('[EXAMPLE] Ganger A', 5)).id;
    roll(c, 8, seq([8, 6]).rng);
    svc.patch(c, a, { defeated: true });
    svc.patch(c, p, { defeated: true });
    expect(view(c)).toMatchObject({ active_combatant_id: null, round: 1 });
    // revive -> ensureActive
    svc.patch(c, p, { defeated: false });
    expect(view(c)).toMatchObject({ active_combatant_id: p, round: 1 });

    svc.remove(c, a);
    svc.patch(c, p, { defeated: true });
    expect(view(c)).toMatchObject({ active_combatant_id: null, round: 1 });
    // adding a rolled NPC -> ensureActive
    const m = svc.addNpc(c, npc('[EXAMPLE] Merc', 6), seq([3]).rng);
    expect(view(c)).toMatchObject({ active_combatant_id: m.id, round: 1 });

    // remove the only eligible row
    svc.patch(c, p, { defeated: false });
    svc.patch(c, p, { defeated: true });
    expect(view(c).active_combatant_id).toBe(m.id);
    svc.remove(c, m.id);
    expect(view(c)).toMatchObject({ active_combatant_id: null, round: 1 });
  });

  it('rollInitiative and nextTurn over a NULL active pick the first eligible; a dangling id reads null', () => {
    const { c, p, a } = standard();
    const d = svc.addNpc(c, npc('[EXAMPLE] Drone')).id;
    svc.patch(c, d, { stats: { REF: 9 } });
    raw().prepare('UPDATE encounters SET active_combatant_id = NULL WHERE campaign_id = ?').run(c);
    const rolled = roll(c, 8, seq([9]).rng);
    expect(row(c, d).initiative).toBe(18);
    expect(rolled.order[0]).toBe(d);
    expect(rolled.active_combatant_id).toBe(d);
    expect(rolled.round).toBe(1);

    raw().prepare('UPDATE encounters SET active_combatant_id = NULL WHERE campaign_id = ?').run(c);
    expect(svc.nextTurn(c, { activeId: null, version: view(c).turn_version }).active_combatant_id).toBe(d);

    raw().prepare('UPDATE encounters SET active_combatant_id = ? WHERE campaign_id = ?').run(uuidv4(), c);
    expect(view(c).active_combatant_id).toBeNull();
    expect(svc.activeCombatant(c)).toBeNull();
    expect(view(c).order).toEqual([d, p, a, expect.any(String)]);
  });
});

describe('scope and NET hooks (S5, A4)', () => {
  it('another campaign never reaches this encounter', () => {
    const { c, p } = standard();
    const other = addCampaign();
    const before = tableSnapshot();
    expectError(() => svc.nextTurn(other, { activeId: p, version: view(c).turn_version }), 404, 'Encounter not found');
    expectError(() => roll(other, 7, seq([5]).rng), 404, 'Encounter not found');
    expect(svc.isActiveCombatant(other, p)).toBe(false);
    expect(svc.endTurnIfActive(other, p)).toBeNull();
    expect(svc.activeCombatant(other)).toBeNull();
    expect(tableSnapshot()).toEqual(before);
  });

  it('isActiveCombatant / endTurnIfActive follow the active row only', () => {
    const { c, p, a, b } = standard();
    expect(svc.isActiveCombatant(c, p)).toBe(true);
    expect(svc.isActiveCombatant(c, a)).toBe(false);
    expect(svc.activeCombatant(c)?.id).toBe(p);
    const before = tableSnapshot();
    expect(svc.endTurnIfActive(c, b)).toBeNull();
    expect(tableSnapshot()).toEqual(before);
    const v = view(c);
    const after = svc.endTurnIfActive(c, p);
    expect(after).toMatchObject({ active_combatant_id: a, turn_version: v.turn_version + 1 });
    expect(svc.isActiveCombatant(c, a)).toBe(true);
  });
});

describe('invalid records and the tie fail-safe (S1, S2)', () => {
  it('an oversize, over-cap or foreign-key record reads null and orders by sort, id; one log line each', () => {
    const c = addCampaign();
    svc.start(c, '[EXAMPLE] Vee');
    const ids = ['[EXAMPLE] One', '[EXAMPLE] Two', '[EXAMPLE] Three'].map((n) => svc.addNpc(c, npc(n, 5)).id);
    const base = { ref: 5, d10: 5, applied_modifiers: [] };
    const records = [
      JSON.stringify({ ...base, tie_breaks: Array(300).fill(3) }),
      JSON.stringify({ ...base, tie_breaks: [], pad: 'x'.repeat(17 * 1024) }),
      `{"ref":5,"d10":5,"applied_modifiers":[],"tie_breaks":[9],"__proto__":{"x":1}}`,
    ];
    // reverse tie-break values would order Three first if records were trusted
    ids.forEach((id, i) => raw().prepare('UPDATE encounter_combatants SET initiative = 10, initiative_roll = ? WHERE id = ?').run(records[i], id));
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const v = view(c);
    for (const id of ids) expect(v.combatants.find((x) => x.id === id)?.initiative_roll).toBeNull();
    expect(v.order).toEqual(ids);
    expect(warn).toHaveBeenCalledTimes(3);
    for (const call of warn.mock.calls) expect(call).toEqual(['[encounter] initiative record invalid']);
  });

  it('#470: ref 0 with an armor_penalty reads valid; an armor_penalty outside -10..-1 reads null', () => {
    const c = addCampaign();
    svc.start(c, '[EXAMPLE] Vee');
    const [a, b, d] = ['[EXAMPLE] One', '[EXAMPLE] Two', '[EXAMPLE] Three'].map((n) => svc.addNpc(c, npc(n, 5)).id);
    const base = { d10: 5, applied_modifiers: [], tie_breaks: [] };
    const set = (id: string, rec: unknown) =>
      raw().prepare('UPDATE encounter_combatants SET initiative = 5, initiative_roll = ? WHERE id = ?').run(JSON.stringify(rec), id);
    set(a, { ...base, ref: 0, armor_penalty: -4 });
    set(b, { ...base, ref: 5, armor_penalty: 0 });
    set(d, { ...base, ref: 5, armor_penalty: -11 });
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const v = view(c);
    expect(v.combatants.find((x) => x.id === a)?.initiative_roll).toEqual({ ...base, ref: 0, armor_penalty: -4 });
    expect(v.combatants.find((x) => x.id === b)?.initiative_roll).toBeNull();
    expect(v.combatants.find((x) => x.id === d)?.initiative_roll).toBeNull();
    expect(warn).toHaveBeenCalledTimes(2);
  });

  it('a settle that would write a 257th tie-break throws (500), logs once, writes nothing', () => {
    const c = addCampaign();
    svc.start(c, '[EXAMPLE] Vee');
    svc.addNpc(c, npc('[EXAMPLE] Twin A', 5));
    svc.addNpc(c, npc('[EXAMPLE] Twin B', 5));
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const before = tableSnapshot();
    const r = seq([5]);
    expectError(() => roll(c, 7, r.rng), undefined, '[encounter] initiative tie fail-safe');
    // 3 Initiative rolls, then 256 tie-breaks for each twin (512 re-rolls); the 257th is refused before rolling
    expect(r.calls()).toBe(3 + 512);
    expect(error).toHaveBeenCalledTimes(1);
    expect(error).toHaveBeenCalledWith('[encounter] initiative tie fail-safe');
    expect(tableSnapshot()).toEqual(before);
  }, 5000);
});

describe('who has to get to cover (#523)', () => {
  const must = (c: string) => view(c).combatants.filter((x) => x.must_take_cover).map((x) => x.id);
  const turns = (id: string) => (raw().prepare('SELECT take_cover AS n FROM encounter_combatants WHERE id = ?').get(id) as { n: number }).n;

  it('until the end of their next Turn', () => {
    const { c, a, b } = standard();
    svc.setCover(c, a, true);
    svc.setCover(c, b, true);
    expect(must(c)).toEqual([a, b]);
    next(c); // P is done, A's Turn
    expect(must(c)).toEqual([a, b]);
    next(c);
    expect(must(c)).toEqual([b]);
    svc.endTurnIfActive(c, b);
    expect(must(c)).toEqual([]);
    next(c);
    expect([turns(a), turns(b)]).toEqual([0, 0]);
  });

  it('set in their own Turn it lasts through the next one; it never adds up and never gets shorter', () => {
    const { c, p, a } = standard();
    svc.setCover(c, p, true);
    svc.setCover(c, p, true);
    expect(turns(p)).toBe(2);
    svc.setCover(c, a, true);
    svc.setCover(c, a, true);
    expect(turns(a)).toBe(1);
    next(c); // P's own Turn ends
    svc.setCover(c, p, true);
    expect(turns(p)).toBe(1);
    next(c); next(c); // Round 2, P again
    expect(must(c)).toEqual([p]);
    next(c);
    expect(must(c)).toEqual([]);
  });

  it('the first Initiative leaves it alone, and alone in the fight the Turn still ends', () => {
    const c = addCampaign();
    const p = svc.start(c, 'P').encounter.combatants[0].id;
    svc.setCover(c, p, true);
    roll(c, 8, seq([5]).rng);
    expect(must(c)).toEqual([p]);
    next(c);
    expect([view(c).round, must(c)]).toEqual([2, []]);
  });

  it('a Turn that ends because its combatant goes down counts too; a removed one harms nobody', () => {
    const { c, p, a, b } = standard();
    svc.setCover(c, p, true);
    svc.setCover(c, a, true);
    next(c);
    svc.patch(c, a, { defeated: true });
    expect(turns(a)).toBe(0);
    svc.patch(c, a, { defeated: false });
    expect(must(c)).toEqual([p]);
    svc.setCover(c, b, true);
    svc.remove(c, b);
    expect(must(c)).toEqual([p]);
  });

  it('is taken off by hand at any time, moves no Turn, and is not for a Defense', () => {
    const { c, a } = standard();
    const before = view(c);
    expect(svc.setCover(c, a, true).must_take_cover).toBe(true);
    expect(svc.setCover(c, a, false).must_take_cover).toBe(false);
    expect(svc.setCover(c, a, false).must_take_cover).toBe(false);
    expect(view(c)).toEqual(before);
    const turret = svc.addNpc(c, npc('[EXAMPLE] Turret')).id;
    svc.setCover(c, turret, true);
    svc.setDefenseSpot(c, turret, ''); // a Defense does not take cover
    expect(must(c)).toEqual([]);
    expectError(() => svc.setCover(c, turret, true), 409, FIRE_ERRORS.NOT_ON_FOOT);
    expect(svc.setCover(c, turret, false).must_take_cover).toBe(false);
    const other = addCampaign();
    svc.start(other, 'P');
    expect(() => svc.setCover(other, a, true)).toThrow();
    svc.end(c);
    expect(() => svc.setCover(c, a, true)).toThrow();
  });
});
