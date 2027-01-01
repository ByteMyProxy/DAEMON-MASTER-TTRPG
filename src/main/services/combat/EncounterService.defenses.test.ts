// #581: the row of a Defense in the Initiative queue (Core FAQ p.4). Invented [EXAMPLE] data only.
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'fs';
import path from 'path';
import { v4 as uuidv4 } from 'uuid';
import { DatabaseService } from '../database/sqlite.js';
import { EncounterService } from './EncounterService.js';
import type { EncounterView } from '../../../shared/types/combat.js';

const ROOT = path.join(process.env.DATA_DIR as string, 'encounter-defenses');
let db: DatabaseService;
let svc: EncounterService;
beforeEach(() => { fs.mkdirSync(ROOT, { recursive: true }); db = new DatabaseService(path.join(ROOT, 'test.sqlite')); svc = new EncounterService(db); });
afterEach(() => { db.close(); fs.rmSync(ROOT, { recursive: true, force: true }); });

const raw = () => db.getDatabase();
const seq = (...values: number[]) => () => { const v = values.shift(); if (v === undefined) throw new Error('rng exhausted'); return v; };
const view = (c: string) => svc.getActive(c) as EncounterView;
const names = (c: string) => view(c).order.map((id) => view(c).combatants.find((x) => x.id === id)!.name);
const active = (c: string) => view(c).combatants.find((x) => x.id === view(c).active_combatant_id)?.name;
const next = (c: string) => { const v = view(c); svc.nextTurn(c, { activeId: v.active_combatant_id, version: v.turn_version }); return active(c); };

/** Vee 16, Ganger 11, Guard 10 in Round 1, and a Turret with HP but no REF. */
function fight(rolled = true) {
  const c = uuidv4();
  raw().prepare("INSERT INTO campaigns (id, name, created_at, tone) VALUES (?, '[EXAMPLE] Campaign', ?, 'gritty')").run(c, new Date().toISOString());
  const vee = svc.start(c, 'Vee').encounter.combatants[0].id;
  const add = (name: string, ref?: number) => svc.addNpc(c, { name, ...(ref ? { stats: { REF: ref } } : {}), hp_max: 20 }).id;
  const ganger = add('Ganger', 5);
  const guard = add('Guard', 4);
  const turret = add('Turret');
  svc.setDefenseSpot(c, turret, '');
  if (rolled) svc.rollInitiative(c, { playerRef: 8, playerTerms: [] }, seq(8, 6, 6));
  return { c, vee, ganger, guard, turret };
}

describe('EncounterService: Defenses in the queue', () => {
  it('needs no REF to roll, and has no Turn without a spot', () => {
    const { c, turret } = fight();
    expect(names(c)).toEqual(['Vee', 'Ganger', 'Guard']);
    expect(view(c).combatants.find((x) => x.id === turret)).toMatchObject({ initiative: null, defense_spot: '' });
    expect([next(c), next(c), next(c)]).toEqual(['Ganger', 'Guard', 'Vee']);
  });

  it('acts right after the row it hangs from, every Round, and on top of the queue', () => {
    const { c, ganger, turret } = fight();
    svc.setDefenseSpot(c, turret, ganger);
    expect(names(c)).toEqual(['Vee', 'Ganger', 'Turret', 'Guard']);
    expect([next(c), next(c), next(c), next(c)]).toEqual(['Ganger', 'Turret', 'Guard', 'Vee']);
    svc.setDefenseSpot(c, turret, 'top');
    expect(names(c)).toEqual(['Turret', 'Vee', 'Ganger', 'Guard']);
    expect(active(c)).toBe('Vee');
    expect([next(c), next(c), next(c)]).toEqual(['Ganger', 'Guard', 'Turret']);
    expect(view(c).round).toBe(3);
  });

  it('goes along with whoever is placed on top; nobody acts twice or is left out when the last one goes at the end of the Round (#589)', () => {
    const { c, vee, ganger, guard, turret } = fight();
    svc.setDefenseSpot(c, turret, guard);
    svc.startVehicle(c, guard, { item: 'i', name: 'Cart', move: 9 });
    expect([next(c), next(c), next(c)]).toEqual(['Ganger', 'Guard', 'Turret']);
    expect(next(c)).toBe('Guard');
    expect(names(c)).toEqual(['Guard', 'Turret', 'Vee', 'Ganger']);
    expect([next(c), next(c)]).toEqual(['Turret', 'Vee']);
    svc.startVehicle(c, vee, { item: 'j', name: 'Cart', move: 9 });
    expect(next(c)).toBe('Ganger');
    svc.patch(c, ganger, { defeated: true }); // the last of Round 2
    expect([view(c).round, active(c)]).toEqual([3, 'Vee']);
    expect([next(c), next(c), next(c)]).toEqual(['Guard', 'Turret', 'Vee']);
    // whoever was on top leaves: what hangs from them goes after the one before
    svc.setDefenseSpot(c, guard, '');
    expect(names(c)).toEqual(['Vee', 'Turret', 'Ganger']);
  });

  it('gives the Turn on when it loses its place, and takes no Turn at 0 HP', () => {
    const { c, vee, turret } = fight();
    svc.setDefenseSpot(c, turret, vee);
    expect(next(c)).toBe('Turret');
    svc.setDefenseSpot(c, turret, '');
    expect(active(c)).toBe('Ganger');
    svc.setDefenseSpot(c, turret, vee);
    svc.patch(c, turret, { hp_current: 0 });
    expect([next(c), next(c), next(c)]).toEqual(['Guard', 'Vee', 'Ganger']);
  });

  it('comes after the row before it once its own is removed, and on top without one', () => {
    const { c, ganger, guard, turret } = fight();
    svc.setDefenseSpot(c, turret, guard);
    expect([next(c), next(c)]).toEqual(['Ganger', 'Guard']);
    svc.remove(c, guard);
    expect(names(c)).toEqual(['Vee', 'Ganger', 'Turret']);
    expect(active(c)).toBe('Turret');
    svc.remove(c, ganger);
    expect(names(c)).toEqual(['Vee', 'Turret']);
    raw().prepare('UPDATE encounter_combatants SET defense_spot = ? WHERE id = ?').run('gone', turret);
    expect(names(c)).toEqual(['Turret', 'Vee']);
  });

  it('starts the fight on top when it was there before Initiative was rolled', () => {
    const { c, turret } = fight(false);
    svc.setDefenseSpot(c, turret, 'top');
    svc.rollInitiative(c, { playerRef: 8, playerTerms: [] }, seq(8, 6, 6));
    expect(active(c)).toBe('Turret');
  });

  it('a rolled NPC that turns out to be a Defense loses its Initiative; null makes it an ordinary row again', () => {
    const { c, vee, ganger } = fight();
    svc.setDefenseSpot(c, ganger, '');
    expect(names(c)).toEqual(['Vee', 'Guard']);
    svc.setDefenseSpot(c, ganger, null);
    expect(view(c).combatants.find((x) => x.id === ganger)).toMatchObject({ initiative: null, defense_spot: null });
    expect(() => svc.setDefenseSpot(c, vee, '')).toThrow(expect.objectContaining({ statusCode: 409 }));
  });

  it('a row that has the Turn and turns out to be a Defense passes it on, and hands over what hung from it', () => {
    const { c, ganger, turret } = fight();
    svc.setDefenseSpot(c, turret, ganger);
    expect(next(c)).toBe('Ganger');
    svc.setDefenseSpot(c, ganger, 'top');
    expect(names(c)).toEqual(['Ganger', 'Vee', 'Turret', 'Guard']);
    expect([active(c), view(c).round]).toEqual(['Turret', 1]); // Vee does not act twice
  });

  it('adds the column to a v48 database, and running it again changes nothing', () => {
    const { c } = fight();
    raw().exec('ALTER TABLE encounter_combatants DROP COLUMN defense_spot; DELETE FROM schema_version WHERE version >= 49');
    for (let i = 0; i < 2; i++) {
      db.close();
      db = new DatabaseService(path.join(ROOT, 'test.sqlite'));
      svc = new EncounterService(db);
      expect(view(c).combatants.every((x) => x.defense_spot === null)).toBe(true);
      raw().prepare('DELETE FROM schema_version WHERE version >= 49').run();
    }
  });
});
