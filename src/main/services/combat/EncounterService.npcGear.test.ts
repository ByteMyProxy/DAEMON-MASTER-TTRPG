// #649 (plan .omc/02_plans/resolved/issue-649.md): NPC weapon quality, jam and armor penalty on the encounter row (v45).
// Invented [EXAMPLE] data only; every rng is a stub.
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'fs';
import path from 'path';
import { v4 as uuidv4 } from 'uuid';
import { DatabaseService } from '../database/sqlite.js';
import { EncounterService } from './EncounterService.js';

const STANDARD = { ranged: { quality: 'standard', jammed: false }, melee: { quality: 'standard', jammed: false } };

let dir: string;
let db: DatabaseService;
let svc: EncounterService;
let campaign: string;

const raw = () => db.getDatabase();

function addCampaign(): string {
  const id = uuidv4();
  raw().prepare("INSERT INTO campaigns (id, name, created_at, tone) VALUES (?, '[EXAMPLE] Campaign', ?, 'gritty')")
    .run(id, new Date().toISOString());
  return id;
}

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(process.env.DATA_DIR!, 'npc-gear-'));
  db = new DatabaseService(path.join(dir, 'test.sqlite'));
  svc = new EncounterService(db);
  campaign = addCampaign();
  svc.start(campaign, 'V');
});

afterEach(() => {
  db.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

const add = (extra: Record<string, unknown> = {}) =>
  svc.addNpc(campaign, { name: '[EXAMPLE] Ganger', hp_max: 20, stats: { REF: 6, DEX: 6 }, ...extra });
const encId = () => svc.getActive(campaign)!.id;
const view = (id: string) => svc.getCombatant(campaign, encId(), id);

function thrown(fn: () => unknown): { statusCode?: number; message: string } {
  try { fn(); } catch (e) { return e as { statusCode?: number; message: string }; }
  throw new Error('expected a throw');
}

describe('NPC weapon quality and armor penalty fields (#649)', () => {
  it('defaults: standard weapons, no jam, penalty 0', () => {
    expect(add()).toMatchObject({ weapons: STANDARD, armor_penalty: 0 });
  });

  it('add and PATCH store both fields; PATCH merges per kind', () => {
    const npc = add({ weapon_quality: { ranged: 'poor' }, armor_penalty: -2 });
    expect(npc).toMatchObject({
      weapons: { ranged: { quality: 'poor', jammed: false }, melee: { quality: 'standard', jammed: false } }, armor_penalty: -2,
    });
    expect(svc.patch(campaign, npc.id, { weapon_quality: { melee: 'excellent' }, armor_penalty: 0 })).toMatchObject({
      weapons: { ranged: { quality: 'poor' }, melee: { quality: 'excellent' } }, armor_penalty: 0,
    });
  });

  it.each([
    [{ armor_penalty: 1 }], [{ armor_penalty: -11 }], [{ armor_penalty: -1.5 }], [{ armor_penalty: '-2' }],
    [{ weapon_quality: 'poor' }], [{ weapon_quality: {} }], [{ weapon_quality: { ranged: 'average' } }],
    [{ weapon_quality: { brawling: 'poor' } }], [{ weapon_jammed: true }], [{ weapons: { ranged: { quality: 'poor', jammed: true } } }],
  ])('refuses %j with 400 Invalid combatant on add and PATCH', (extra) => {
    expect(thrown(() => add(extra))).toMatchObject({ statusCode: 400, message: 'Invalid combatant' });
    const npc = add();
    expect(thrown(() => svc.patch(campaign, npc.id, extra))).toMatchObject({ statusCode: 400, message: 'Invalid combatant' });
  });

  it('the player row refuses both fields and reports no weapons', () => {
    const player = svc.getActive(campaign)!.combatants.find((c) => c.kind === 'player')!;
    expect(player.weapons).toBeNull();
    expect(thrown(() => svc.patch(campaign, player.id, { armor_penalty: -2 }))).toMatchObject({ statusCode: 409 });
  });

  it('unusable stored values read as standard, not jammed, penalty 0; a jam counts only on a Poor weapon', () => {
    const npc = add();
    const set = raw().prepare('UPDATE encounter_combatants SET weapons = ? WHERE id = ?');
    for (const bad of [null, 'x', '[]', '{"ranged":5}', '{"ranged":{"quality":"legendary","jammed":true}}', '{"ranged":{"quality":"standard","jammed":true}}']) {
      set.run(bad, npc.id);
      expect(view(npc.id).weapons).toEqual(STANDARD);
    }
    set.run('{"melee":{"quality":"poor","jammed":true}}', npc.id);
    expect(view(npc.id).weapons).toEqual({ ...STANDARD, melee: { quality: 'poor', jammed: true } });
  });

  it('can_dodge uses the lowered REF: 9 - 2 cannot, 10 - 2 can', () => {
    expect(add({ stats: { REF: 9 }, armor_penalty: -2 }).can_dodge).toBe(false);
    expect(add({ stats: { REF: 10 }, armor_penalty: -2 }).can_dodge).toBe(true);
  });
});

describe('NPC jams (#649)', () => {
  it('markNpcJammed stores the jam per kind; clearNpcJam clears it once', () => {
    const npc = add({ weapon_quality: { ranged: 'poor', melee: 'poor' } });
    svc.markNpcJammed(campaign, encId(), npc.id, 'ranged');
    expect(view(npc.id).weapons).toEqual({ ranged: { quality: 'poor', jammed: true }, melee: { quality: 'poor', jammed: false } });
    expect(svc.clearNpcJam(campaign, npc.id, 'melee').was_jammed).toBe(false);
    const cleared = svc.clearNpcJam(campaign, npc.id, 'ranged');
    expect(cleared.was_jammed).toBe(true);
    expect(cleared.combatant.weapons!.ranged).toEqual({ quality: 'poor', jammed: false });
  });

  it('changing the quality of a kind clears its jam; the same quality keeps it', () => {
    const npc = add({ weapon_quality: { ranged: 'poor' } });
    svc.markNpcJammed(campaign, encId(), npc.id, 'ranged');
    expect(svc.patch(campaign, npc.id, { weapon_quality: { ranged: 'poor' } }).weapons!.ranged.jammed).toBe(true);
    svc.patch(campaign, npc.id, { weapon_quality: { ranged: 'standard' } });
    expect(svc.patch(campaign, npc.id, { weapon_quality: { ranged: 'poor' } }).weapons!.ranged.jammed).toBe(false);
  });

  it('clearNpcJam: player row 409, foreign campaign 404', () => {
    const npc = add();
    const player = svc.getActive(campaign)!.combatants.find((c) => c.kind === 'player')!;
    expect(thrown(() => svc.clearNpcJam(campaign, player.id, 'ranged'))).toMatchObject({ statusCode: 409 });
    const other = addCampaign();
    svc.start(other, 'W');
    expect(thrown(() => svc.clearNpcJam(other, npc.id, 'ranged'))).toMatchObject({ statusCode: 404 });
  });
});

describe('NPC Initiative REF after the armor penalty (#649)', () => {
  it('a rolled NPC: REF 6, penalty -4, d10 5 -> Initiative 7, record ref 2 and armor_penalty -4', () => {
    const npc = add({ armor_penalty: -4 });
    svc.rollInitiative(campaign, { playerRef: 8, playerTerms: [] }, () => 5);
    expect(view(npc.id)).toMatchObject({ initiative: 7, initiative_roll: { ref: 2, armor_penalty: -4 } });
  });

  it('a mid-round add rolls with the lowered REF; without a penalty the record has none', () => {
    svc.rollInitiative(campaign, { playerRef: 8, playerTerms: [] }, () => 9);
    const late = svc.addNpc(campaign, { name: '[EXAMPLE] Late', stats: { REF: 6 }, armor_penalty: -4 }, () => 5);
    expect(late).toMatchObject({ initiative: 7, initiative_roll: { ref: 2, armor_penalty: -4 } });
    const plain = svc.addNpc(campaign, { name: '[EXAMPLE] Plain', stats: { REF: 6 } }, () => 5);
    expect(plain.initiative).toBe(11);
    expect(plain.initiative_roll).not.toHaveProperty('armor_penalty');
  });

  it('a penalty larger than REF floors at 0 and still rolls', () => {
    const npc = add({ stats: { REF: 2 }, armor_penalty: -4 });
    svc.rollInitiative(campaign, { playerRef: 8, playerTerms: [] }, () => 5);
    expect(view(npc.id)).toMatchObject({ initiative: 5, initiative_roll: { ref: 0 } });
  });
});
