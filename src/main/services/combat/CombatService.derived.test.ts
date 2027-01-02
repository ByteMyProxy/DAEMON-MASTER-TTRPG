// #470 Phase 3 (plan .omc/02_plans/resolved/issue-470.md): server-derived roll inputs in combat. Wound terms (Core PDF
// p.187, p.221; never on Initiative, FAQ p.2), the worst worn-armor penalty on REF/DEX (p.97, p.185), EMP from Humanity,
// inventory weapon facts, Excellent +1 and the Poor jam (p.343, FAQ p.2). Every row and stat block is invented
// [EXAMPLE] data (RTG policy); rolls come from a strict `seq` rng (attacker d10 -> defender d10 -> damage dice).
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'fs';
import path from 'path';
import { v4 as uuidv4 } from 'uuid';
import { CombatService } from './CombatService.js';
import type { AttackRequest, CombatServiceOptions } from './CombatService.js';
import { EncounterService } from './EncounterService.js';
import { CampaignManager } from '../campaign/CampaignManager.js';
import { DatabaseService } from '../database/sqlite.js';
import { GameDataService } from '../GameDataService.js';
import { InventoryService } from '../inventory/InventoryService.js';
import { writeJsonAtomic } from '../../utils/json.js';
import { ConflictError, NotFoundError, ValidationError } from '../../../shared/errors.js';
import { ENCOUNTER_ERRORS, WEAPON_ERRORS } from '../../../shared/combat/combatants.js';
import { SYNTHETIC_CORE, SYN_WEAPON_EXOTIC, writeSyntheticCore } from '../../../shared/data/__fixtures__/syntheticCatalog.js';
import { atRange } from './__fixtures__/encounter.js';
import { isValidUUID } from '../../../shared/utils/uuid.js';
import type { RngFn } from '../../../shared/dice/index.js';
import type { WorldState } from '../../../shared/types/session.js';
import type { CyberpunkCharacter } from '../../../shared/types/character.js';
import type { CombatantView } from '../../../shared/types/combat.js';
import { helped } from './__fixtures__/helperNpc.js';

const STD_PISTOL = {
  name: '[EXAMPLE] Plain Pistol', type: 'ranged', damage: '2d6', rof: 2, magazine: 8, cost: 50, skill: 'Handgun',
  availability: 'costly', quality: 'average', description: '[EXAMPLE] invented weapon.',
};
const JUNK_PISTOL = {
  name: '[EXAMPLE] Junk Pistol', type: 'ranged', damage: '2d6', rof: 2, magazine: 8, cost: 20, skill: 'Handgun',
  availability: 'cheap', quality: 'poor', description: '[EXAMPLE] invented weapon.',
};
const FINE_RIFLE = {
  name: '[EXAMPLE] Fine Rifle', type: 'ranged', damage: '5d6', rof: 1, magazine: 4, cost: 900, skill: 'Shoulder Arms',
  availability: 'expensive', quality: 'excellent', description: '[EXAMPLE] invented weapon.',
};
const JUNK_KNIFE = {
  name: '[EXAMPLE] Junk Knife', type: 'melee', damage: '1d6', rof: 2, cost: 10, skill: 'Melee Weapon',
  availability: 'cheap', quality: 'poor', description: '[EXAMPLE] invented weapon.',
};
const HEAVY_VEST = {
  name: '[EXAMPLE] Heavy Vest', sp: 12, penalty: -2, covers: ['body'], cost: 500, availability: 'expensive',
  description: '[EXAMPLE] invented armor.',
};
const STEEL_HELM = {
  name: '[EXAMPLE] Steel Helm', sp: 12, penalty: -4, covers: ['head'], cost: 500, availability: 'expensive',
  description: '[EXAMPLE] invented armor.',
};
// The names combat asks for; the numbers are invented.
const ARM = { name: 'Cyberarm', type: 'cyberlimbs', install: 'hospital', humanity_loss: '0', cost: 10, foundational: true, slots_provided: 2, max_per_character: 2, description: '[EXAMPLE] arm.' };
const ANTIBODIES = { name: 'Enhanced Antibodies', type: 'internal', install: 'mall', humanity_loss: '0', cost: 10, description: '[EXAMPLE] implant.' };

let dir: string;
let db: DatabaseService;
let campaignManager: CampaignManager;
let gameData: GameDataService;
let inventory: InventoryService;
let encounters: EncounterService;
let service: CombatService;

function seq(values: number[]): RngFn {
  let i = 0;
  return () => {
    if (i >= values.length) throw new Error(`rng exhausted after ${values.length} rolls`);
    return values[i++];
  };
}

function makeService(options: CombatServiceOptions = {}): CombatService {
  return new CombatService(db, campaignManager, gameData, dir, inventory, encounters, options);
}

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(process.env.DATA_DIR!, 'combat-derived-'));
  const expansionsDir = path.join(dir, 'expansions');
  writeSyntheticCore(expansionsDir, {
    weapons: [...SYNTHETIC_CORE.weapons, STD_PISTOL, JUNK_PISTOL, FINE_RIFLE, JUNK_KNIFE],
    armor: [...SYNTHETIC_CORE.armor, HEAVY_VEST, STEEL_HELM],
    cyberware: [...SYNTHETIC_CORE.cyberware, ARM, ANTIBODIES],
  });
  db = new DatabaseService(path.join(dir, 'test.sqlite'));
  campaignManager = new CampaignManager(db, dir);
  gameData = new GameDataService(undefined, { expansionsDir });
  gameData.init();
  inventory = new InventoryService(db, gameData);
  encounters = new EncounterService(db);
  service = makeService();
});

afterEach(() => {
  db.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

const wsPath = (campaignId: string) => {
  if (!isValidUUID(campaignId)) throw new Error('campaign id must be a UUID');
  return path.join(dir, 'campaigns', campaignId, 'world-state.json'); // nosemgrep: javascript.lang.security.audit.path-traversal.path-join-resolve-traversal.path-join-resolve-traversal -- campaignId checked by isValidUUID on the line above
};

const skill = (name: string, level: number) => ({ name, level, stat: 'REF' }) as unknown as CyberpunkCharacter['skills'][number];

/** A campaign whose world-state player has the given STATs/skills/HP (legacy armor 0). */
async function setup(
  stats: Record<string, number> = {}, skills: CyberpunkCharacter['skills'] = [], hp = { current: 40, max: 40 },
): Promise<string> {
  const campaign = await campaignManager.create({ name: '[EXAMPLE] Derived', tone: 'gritty' });
  const state: WorldState = {
    character: {
      name: 'V', role: 'Media', role_ability_rank: 6,
      stats: { INT: 5, REF: 8, DEX: 6, TECH: 5, COOL: 5, WILL: 5, LUCK: 5, MOVE: 5, BODY: 6, EMP: 5, ...stats },
      hp, armor: { head_sp: { current: 0, max: 0 }, body_sp: { current: 0, max: 0 } },
      skills, death_save: 6, critical_injuries: [],
    },
    npcs: [], locations: [], facts: [],
    reputation: { base: 0, faction_modifiers: {} },
    corpo_heat: { level: 0, decay: 0.1, sources: [] },
  };
  await writeJsonAtomic(wsPath(campaign.id), state, dir);
  return campaign.id;
}

function link(campaignId: string, data: Record<string, unknown> = {}): string {
  const id = uuidv4();
  const now = new Date().toISOString();
  db.getDatabase().prepare(
    'INSERT INTO characters (id, name, role, data, origin, campaign_id, created_at, updated_at) VALUES (?, ?, ?, ?, NULL, ?, ?, ?)',
  ).run(id, 'V', 'Solo', JSON.stringify({ name: 'V', role: 'Solo', ...data }), campaignId, now, now);
  return id;
}

let n = 0;
function insertRow(characterId: string, category: string, row: { name: string }, opts: {
  equipped?: 0 | 1; slot?: string | null; data?: Record<string, unknown>; key?: string; quantity?: number;
} = {}): string {
  const id = uuidv4();
  const acquiredAt = new Date(Date.UTC(2026, 0, 1, 0, 0, n++)).toISOString();
  db.getDatabase().prepare(`INSERT INTO character_inventory (id, character_id, item_key, item_name, item_category, item_data,
    quantity, purchase_price, acquired_at, equipped, slot) VALUES (?, ?, ?, ?, ?, ?, ?, 50, ?, ?, ?)`).run(
    id, characterId, opts.key ?? `${category}:${row.name}`, row.name, category, JSON.stringify(opts.data ?? { ...row }),
    opts.quantity ?? 1, acquiredAt, opts.equipped ?? 1, opts.slot ?? null);
  return id;
}
const weaponRow = (c: string, row: { name: string }, opts: Parameters<typeof insertRow>[3] = {}) => insertRow(c, 'weapons', row, opts);
const armorRow = (c: string, row: { name: string }, slot: 'head' | 'body') => insertRow(c, 'armor', row, { slot });

const itemData = (id: string): Record<string, unknown> =>
  JSON.parse((db.getDatabase().prepare('SELECT item_data FROM character_inventory WHERE id = ?').get(id) as { item_data: string }).item_data);
const npcHp = (id: string): number =>
  (db.getDatabase().prepare('SELECT hp_current FROM encounter_combatants WHERE id = ?').get(id) as { hp_current: number }).hp_current;

function encounterOf(campaignId: string): { id: string; player: CombatantView } {
  const view = encounters.start(campaignId, 'V').encounter;
  return { id: view.id, player: view.combatants.find(c => c.kind === 'player')! };
}
const ganger = (campaignId: string, input: Record<string, unknown> = {}): CombatantView =>
  encounters.addNpc(campaignId, { name: '[EXAMPLE] Ganger', hp_max: 30, ...input });

function req(encounterId: string, attackerId: string, targetId: string, extra: Partial<AttackRequest> = {}): AttackRequest {
  return {
    encounterId, attackerId, targetId, weaponSkill: 'Handgun', ...atRange(15), location: 'body', attackKind: 'ranged', dodge: false, ...extra,
  };
}

async function rejection(p: Promise<unknown>): Promise<Error> {
  try { await p; } catch (e) { return e as Error; }
  throw new Error('expected a rejection');
}

/** Linked campaign: player REF 8 / Handgun 4 / Shoulder Arms 5 / Melee Weapon 4, NPC target, weapon rows by name. */
async function armed(opts: { stats?: Record<string, number>; hp?: { current: number; max: number } } = {}) {
  const campaignId = await setup(opts.stats ?? {}, [skill('Handgun', 4), skill('Shoulder Arms', 5), skill('Melee Weapon', 4)], opts.hp);
  const characterId = link(campaignId);
  const { id: enc, player } = encounterOf(campaignId);
  const npc = ganger(campaignId, { stats: { REF: 5, DEX: 5 } });
  return { campaignId, characterId, enc, player, npc };
}

describe('wound terms (#470)', () => {
  it('Seriously Wounded attacker: -2; Mortally Wounded: -4; Initiative and the Death Save take none', async () => {
    const a = await armed({ hp: { current: 10, max: 40 } });
    const pistol = weaponRow(a.characterId, STD_PISTOL);
    // 8 + 4 + 6 - 2 = 16 > 15; 2d6 = 3 + 3
    const r = await service.resolveAttack(a.campaignId, req(a.enc, a.player.id, a.npc.id, { weaponInventoryId: pistol }), seq([6, 3, 3]));
    expect(r.attack).toMatchObject({ hit: true, rollResult: 16, stat: 8, skill: 4, modifier: -2, armor_penalty: 0 });
    expect(r.attack.applied_modifiers).toEqual([{ source: 'wound', label: 'Seriously Wounded', value: -2 }]);

    const b = await armed({ hp: { current: 0, max: 40 } });
    const pistolB = weaponRow(b.characterId, STD_PISTOL);
    const rb = await service.resolveAttack(b.campaignId, req(b.enc, b.player.id, b.npc.id, { weaponInventoryId: pistolB }), seq([6]));
    expect(rb.attack).toMatchObject({ hit: false, rollResult: 14, modifier: -4 });
    expect(rb.attack.applied_modifiers).toEqual([{ source: 'wound', label: 'Mortally Wounded', value: -4 }]);

    // Before Initiative, by hand (#531)
    expect(await service.deathSave(b.campaignId, seq([2]))).toEqual({ roll: 2, target: 6, survived: true });
    const view = await service.rollInitiative(b.campaignId, []);
    const player = view!.combatants.find(c => c.kind === 'player')!;
    expect(player.initiative_roll!.applied_modifiers).toEqual([]);
    expect(player.initiative_roll!.ref).toBe(8);
  });

  it('NPC defender wound: DEX 6 + Evasion 4 + 7 - 2 = 15', async () => {
    const campaignId = await setup({ DEX: 7 }, [skill('Melee Weapon', 4)]);
    const { id: enc, player } = encounterOf(campaignId);
    const npc = ganger(campaignId, { stats: { DEX: 6 }, skills: { Evasion: 4 }, hp_current: 5, hp_max: 30 });
    const r = await service.resolveAttack(campaignId, req(enc, player.id, npc.id, {
      attackKind: 'melee', weaponSkill: undefined, dv: undefined, weaponDamage: '1d6',
    }), seq([7, 5, 3]));
    expect(r.defense).toMatchObject({ mode: 'opposed', total: 15, stat: 6, skill: 4 });
    expect(r.defense!.applied_modifiers).toEqual([{ source: 'wound', label: 'Seriously Wounded', value: -2 }]);
    expect(r.defense!.armor_penalty).toBeUndefined();
    expect(r.attack).toMatchObject({ hit: true, rollResult: 16 });
  });

  it('Stabilization: self-performed takes the wound term, with a treater none', async () => {
    const id = await setup({ TECH: 5 }, [{ name: 'First Aid', level: 4 }], { current: 10, max: 40 });
    const self = await service.stabilize(id, { skill: 'First Aid', skillLevel: 4 }, seq([5]));
    expect(self).toMatchObject({ roll: 12, modifier: -2, wound_state: 'serious' });
    expect(self.applied_modifiers).toEqual([{ source: 'wound', label: 'Seriously Wounded', value: -2 }]);
    const id2 = await setup({ TECH: 5 }, [], { current: 10, max: 40 });
    const other = await service.stabilize(id2, helped(db, id2, { skill: 'First Aid', skillLevel: 4, actorTech: 5 }), seq([5]));
    expect(other).toMatchObject({ roll: 14, modifier: 0, applied_modifiers: [] });
  });
});

describe('armor penalty (#470)', () => {
  it('REF roll: only the worst penalty (-4), once', async () => {
    const campaignId = await setup({ REF: 8 });
    const c = link(campaignId);
    armorRow(c, HEAVY_VEST, 'body');
    armorRow(c, STEEL_HELM, 'head');
    const r = await service.characterRoll(campaignId, { statName: 'REF', skill: 3, dv: 10, terms: [] }, seq([5]));
    expect(r).toMatchObject({ stat: 4, base_stat: 8, armor_penalty: -4, stat_name: 'REF', total: 12, success: true });
    expect(r.applied_modifiers).toEqual([]);
  });

  it('EMP comes from Humanity; armor does not touch it', async () => {
    const campaignId = await setup({ EMP: 8 });
    const c = link(campaignId, { humanity: 44 });
    armorRow(c, STEEL_HELM, 'head');
    const r = await service.characterRoll(campaignId, { statName: 'EMP', skill: 2, dv: 10, terms: [] }, seq([5]));
    expect(r).toMatchObject({ stat: 4, base_stat: 8, total: 11 });
  });

  it('#471: EMP never reads above the base (loweredEmp): EMP 4 at Humanity 80 rolls stat 4', async () => {
    const campaignId = await setup({ EMP: 4 });
    link(campaignId, { humanity: 80 });
    const r = await service.characterRoll(campaignId, { statName: 'EMP', skill: 2, dv: 10, terms: [] }, seq([5]));
    expect(r).toMatchObject({ stat: 4, base_stat: 4, total: 11 });
  });

  it('#471: no DV -> the wound term still applies and the answer has no success', async () => {
    const campaignId = await setup({ REF: 8 }, [], { current: 10, max: 40 });
    const r = await service.characterRoll(campaignId, { statName: 'REF', skill: 4, terms: [] }, seq([5]));
    // 8 + 4 + 5 - 2 (Seriously Wounded)
    expect(r).toMatchObject({ stat: 8, total: 15, modifier: -2 });
    expect(r.applied_modifiers).toEqual([{ source: 'wound', label: 'Seriously Wounded', value: -2 }]);
    expect(Object.hasOwn(r, 'success')).toBe(false);
  });

  it('a missing named STAT answers 409; no character 400; an unknown campaign 404', async () => {
    const campaignId = await setup();
    const ws = JSON.parse(fs.readFileSync(wsPath(campaignId), 'utf-8')) as WorldState;
    delete (ws.character!.stats as Partial<Record<string, number>>).COOL;
    await writeJsonAtomic(wsPath(campaignId), ws, dir);
    const e = await rejection(service.characterRoll(campaignId, { statName: 'COOL', skill: 2, dv: 10, terms: [] }, seq([5])));
    expect(e).toBeInstanceOf(ConflictError);
    expect(e.message).toBe(ENCOUNTER_ERRORS.COMBATANT_STAT_MISSING);
    expect(await rejection(service.characterRoll(uuidv4(), { statName: 'REF', skill: 2, dv: 10, terms: [] }))).toBeInstanceOf(NotFoundError);
  });

  it('dodge needs effective REF >= 8: REF 9 with Steel Helm -4 cannot dodge; can_dodge follows', async () => {
    const campaignId = await setup({ REF: 9 }, [skill('Evasion', 3)]);
    const c = link(campaignId);
    const helm = armorRow(c, STEEL_HELM, 'head');
    const { id: enc, player } = encounterOf(campaignId);
    const npc = ganger(campaignId, { stats: { REF: 6, DEX: 6 }, skills: { Handgun: 3 } });
    let view = await service.getEncounterView(campaignId);
    expect(view!.combatants.find(x => x.kind === 'player')!.can_dodge).toBe(false);
    const e = await rejection(service.resolveAttack(campaignId, req(enc, npc.id, player.id, { weaponDamage: '2d6', dodge: true }), seq([5, 5])));
    expect(e).toBeInstanceOf(ConflictError);
    expect(e.message).toBe(ENCOUNTER_ERRORS.DEFENDER_CANNOT_DODGE);

    db.getDatabase().prepare('UPDATE character_inventory SET equipped = 0, slot = NULL WHERE id = ?').run(helm);
    view = await service.getEncounterView(campaignId);
    expect(view!.combatants.find(x => x.kind === 'player')!.can_dodge).toBe(true);
    // NPC 6 + 3 + 5 = 14; player DEX 6 + Evasion 3 + 9 = 18 (no penalty now)
    const r = await service.resolveAttack(campaignId, req(enc, npc.id, player.id, { weaponDamage: '2d6', dodge: true }), seq([9, 5]));
    expect(r.defense).toMatchObject({ mode: 'dodge', total: 18, stat: 6, armor_penalty: 0 });
  });

  it('/attack: REF 8 + Steel Helm with the Fine Rifle -> stat 4, armor_penalty -4, no armor term', async () => {
    const a = await armed();
    armorRow(a.characterId, STEEL_HELM, 'head');
    const rifle = weaponRow(a.characterId, FINE_RIFLE);
    const r = await service.resolveAttack(a.campaignId, req(a.enc, a.player.id, a.npc.id, {
      weaponInventoryId: rifle, weaponType: undefined, weaponSkill: undefined,
    }), seq([3]));
    expect(r.attack).toMatchObject({ stat: 4, skill: 5, armor_penalty: -4, rollResult: 13 });
    expect(r.attack.applied_modifiers).toEqual([{ source: 'quality', label: 'Excellent Quality', value: 1 }]);
  });
});

describe('inventory weapons (#470)', () => {
  it('Excellent: 7 + 5 + 4 + 1 = 17; with an aimed shot and a wound the provider order is aimed, wound, quality', async () => {
    const a = await armed({ stats: { REF: 7 } });
    const rifle = weaponRow(a.characterId, FINE_RIFLE);
    const r = await service.resolveAttack(a.campaignId, req(a.enc, a.player.id, a.npc.id, {
      weaponInventoryId: rifle, weaponType: undefined, weaponSkill: undefined,
    }), seq([4, 1, 1, 1, 1, 1]));
    expect(r.attack).toMatchObject({ hit: true, rollResult: 17, modifier: 1 });

    const b = await armed({ stats: { REF: 7 }, hp: { current: 10, max: 40 } });
    const rifleB = weaponRow(b.characterId, FINE_RIFLE);
    const rb = await service.resolveAttack(b.campaignId, req(b.enc, b.player.id, b.npc.id, {
      weaponInventoryId: rifleB, weaponType: undefined, weaponSkill: undefined, location: 'head',
    }), seq([4]));
    expect(rb.attack.applied_modifiers!.map(t => t.source)).toEqual(['aimed', 'wound', 'quality']);
    expect(rb.attack).toMatchObject({ rollResult: 7, modifier: -9 });
  });

  it('Poor jam: a miss with a natural 1 stores the jam; the next attack is refused; clear-jam restores it', async () => {
    const a = await armed();
    const junk = weaponRow(a.characterId, JUNK_PISTOL);
    // 8 + 4 + 1 - 3 = 10, miss vs DV 15
    const r = await service.resolveAttack(a.campaignId, req(a.enc, a.player.id, a.npc.id, { weaponInventoryId: junk }), seq([1, 3]));
    expect(r.attack).toMatchObject({ hit: false, fumble: true, weapon_jammed: true });
    expect(r).toMatchObject({ weapon_jammed: true, jammed_inventory_id: junk, hp_after: 30 });
    expect(itemData(junk).jammed).toBe(true);

    const e = await rejection(service.resolveAttack(a.campaignId, req(a.enc, a.player.id, a.npc.id, { weaponInventoryId: junk }), seq([])));
    expect(e).toBeInstanceOf(ConflictError);
    expect(e.message).toBe(WEAPON_ERRORS.JAMMED);
    expect(npcHp(a.npc.id)).toBe(30);

    expect(await service.clearJam(a.campaignId, junk)).toEqual({ inventory_id: junk, name: JUNK_PISTOL.name, was_jammed: true });
    // 8 + 4 + 6 = 18 > 15; 2d6 = 2 + 2
    const ok = await service.resolveAttack(a.campaignId, req(a.enc, a.player.id, a.npc.id, { weaponInventoryId: junk }), seq([6, 2, 2]));
    expect(ok.attack.hit).toBe(true);
    expect(ok.weapon_jammed).toBeUndefined();
    expect(npcHp(a.npc.id)).toBe(26);
  });

  it('a hit with a natural 1 also jams; the Junk Knife jams on melee; a natural 2 sets nothing', async () => {
    const a = await armed();
    const junk = weaponRow(a.characterId, JUNK_PISTOL);
    // 8 + 4 + 1 - 1 = 12 > DV 5: hit, 2d6 = 1 + 1
    const hit = await service.resolveAttack(a.campaignId, req(a.enc, a.player.id, a.npc.id, { weaponInventoryId: junk, ...atRange(5) }), seq([1, 1, 1, 1]));
    expect(hit).toMatchObject({ weapon_jammed: true, hp_after: 28 });
    expect(itemData(junk).jammed).toBe(true);

    const knife = weaponRow(a.characterId, JUNK_KNIFE);
    const melee = await service.resolveAttack(a.campaignId, req(a.enc, a.player.id, a.npc.id, {
      weaponInventoryId: knife, attackKind: 'melee', weaponSkill: undefined, dv: undefined,
    }), seq([5, 1, 2]));
    expect(melee).toMatchObject({ weapon_jammed: true, jammed_inventory_id: knife });

    const b = await armed();
    const junkB = weaponRow(b.characterId, JUNK_PISTOL);
    const two = await service.resolveAttack(b.campaignId, req(b.enc, b.player.id, b.npc.id, { weaponInventoryId: junkB }), seq([2]));
    expect(two.weapon_jammed).toBeUndefined();
    expect(itemData(junkB).jammed).toBeUndefined();
  });

  it('a jam on a stack splits one jammed unit off', async () => {
    const a = await armed();
    const junk = weaponRow(a.characterId, JUNK_PISTOL, { quantity: 3 });
    const r = await service.resolveAttack(a.campaignId, req(a.enc, a.player.id, a.npc.id, { weaponInventoryId: junk }), seq([1, 3]));
    expect(r.jammed_inventory_id).not.toBe(junk);
    expect(itemData(r.jammed_inventory_id!).jammed).toBe(true);
    expect(itemData(junk).jammed).toBeUndefined();
  });

  it('row facts win: a contradicting kind, damage or skill is 400; matching values pass; refusals', async () => {
    const a = await armed();
    const junk = weaponRow(a.characterId, JUNK_PISTOL);
    const mismatch = async (extra: Partial<AttackRequest>) => {
      const e = await rejection(service.resolveAttack(a.campaignId, req(a.enc, a.player.id, a.npc.id, { weaponInventoryId: junk, ...extra }), seq([])));
      expect(e).toBeInstanceOf(ValidationError);
      expect(e.message).toBe(WEAPON_ERRORS.MISMATCH);
    };
    await mismatch({ attackKind: 'melee', weaponSkill: undefined, dv: undefined });
    await mismatch({ weaponDamage: '6d6' });
    await mismatch({ weaponSkill: 'Archery' });
    const ok = await service.resolveAttack(a.campaignId, req(a.enc, a.player.id, a.npc.id, {
      weaponInventoryId: junk, weaponDamage: '2d6', weaponSkill: 'Handgun',
    }), seq([5, 1, 1]));
    expect(ok.attack).toMatchObject({ hit: true, rollResult: 17 });

    const need = await rejection(service.resolveAttack(a.campaignId, req(a.enc, a.player.id, a.npc.id, { weaponDamage: '2d6' }), seq([])));
    expect(need.message).toBe(WEAPON_ERRORS.REQUIRED);
    const unarmed = await rejection(service.resolveAttack(a.campaignId, req(a.enc, a.player.id, a.npc.id, {
      weaponInventoryId: junk, attackKind: 'brawling', weaponSkill: undefined, dv: undefined, weaponDamage: undefined,
    }), seq([])));
    expect(unarmed.message).toBe(WEAPON_ERRORS.UNARMED);
    const npcWeapon = await rejection(service.resolveAttack(a.campaignId, req(a.enc, a.npc.id, a.player.id, {
      weaponInventoryId: junk,
    }), seq([])));
    expect(npcWeapon.message).toBe(WEAPON_ERRORS.NPC_ATTACKER);
    const other = await armed();
    const foreign = weaponRow(other.characterId, JUNK_PISTOL);
    expect(await rejection(service.resolveAttack(a.campaignId, req(a.enc, a.player.id, a.npc.id, { weaponInventoryId: foreign }), seq([]))))
      .toBeInstanceOf(NotFoundError);
    const legacy = await setup({}, [skill('Handgun', 4)]);
    const le = encounterOf(legacy);
    const ln = ganger(legacy);
    expect(await rejection(service.resolveAttack(legacy, req(le.id, le.player.id, ln.id, { weaponInventoryId: junk }), seq([]))))
      .toBeInstanceOf(NotFoundError);
    const unequipped = weaponRow(a.characterId, STD_PISTOL, { equipped: 0 });
    expect((await rejection(service.resolveAttack(a.campaignId, req(a.enc, a.player.id, a.npc.id, { weaponInventoryId: unequipped }), seq([])))).message)
      .toBe(WEAPON_ERRORS.NOT_EQUIPPED);
  });
});

describe('in-unit authority (#470 A4)', () => {
  const CATALOGLESS = { name: '[EXAMPLE] Homemade Pistol', type: 'ranged', damage: '2d6', skill: 'Handgun', quality: 'standard' };

  it('a jam set inside the unit refuses with 409 and rolls nothing', async () => {
    const a = await armed();
    const pistol = weaponRow(a.characterId, STD_PISTOL);
    service = makeService({
      beforeUnit: () => {
        db.getDatabase().prepare('UPDATE character_inventory SET item_data = ? WHERE id = ?').run(JSON.stringify({ ...STD_PISTOL, jammed: true }), pistol);
      },
    });
    const e = await rejection(service.resolveAttack(a.campaignId, req(a.enc, a.player.id, a.npc.id, { weaponInventoryId: pistol }), seq([])));
    expect(e.message).toBe(WEAPON_ERRORS.JAMMED);
    expect(npcHp(a.npc.id)).toBe(30);
  });

  it('#662: a catalog row that loses its damage inside the unit refuses with 409 and rolls nothing', async () => {
    const a = await armed();
    const pistol = weaponRow(a.characterId, STD_PISTOL);
    const { damage: _damage, ...noDamage } = SYN_WEAPON_EXOTIC;
    service = makeService({
      beforeUnit: () => {
        writeSyntheticCore(path.join(dir, 'expansions'), { weapons: [...SYNTHETIC_CORE.weapons, { ...noDamage, name: STD_PISTOL.name }] });
        gameData.reloadGameData();
      },
    });
    const e = await rejection(service.resolveAttack(a.campaignId, req(a.enc, a.player.id, a.npc.id, {
      weaponInventoryId: pistol, weaponDamage: '2d6',
    }), seq([])));
    expect(e).toBeInstanceOf(ConflictError);
    expect(e.message).toBe(WEAPON_ERRORS.NO_DAMAGE);
    expect(npcHp(a.npc.id)).toBe(30);
  });

  it('the in-unit quality decides the jam', async () => {
    const a = await armed();
    const home = weaponRow(a.characterId, CATALOGLESS, { key: 'weapons:[example] not in catalog' });
    service = makeService({
      beforeUnit: () => {
        db.getDatabase().prepare('UPDATE character_inventory SET item_data = ? WHERE id = ?').run(JSON.stringify({ ...CATALOGLESS, quality: 'poor' }), home);
      },
    });
    const r = await service.resolveAttack(a.campaignId, req(a.enc, a.player.id, a.npc.id, { weaponInventoryId: home }), seq([1, 3]));
    expect(r.weapon_jammed).toBe(true);
    expect(itemData(home)).toMatchObject({ quality: 'poor', jammed: true });
  });

  it('a heavier armor equipped inside the unit sets the attacker STAT and the echoed armor_penalty', async () => {
    const a = await armed();
    armorRow(a.characterId, HEAVY_VEST, 'body');
    const rifle = weaponRow(a.characterId, FINE_RIFLE);
    service = makeService({ beforeUnit: () => { armorRow(a.characterId, STEEL_HELM, 'head'); } });
    const r = await service.resolveAttack(a.campaignId, req(a.enc, a.player.id, a.npc.id, {
      weaponInventoryId: rifle, weaponType: undefined, weaponSkill: undefined,
    }), seq([3]));
    // REF 8 - 4 (helm, the worst worn penalty) = 4, not 8 - 2 (vest, read before the unit)
    expect(r.attack).toMatchObject({ stat: 4, skill: 5, armor_penalty: -4, rollResult: 13 });
  });

  it('an encounter ended inside the unit is 404 and stores no jam', async () => {
    const a = await armed();
    const junk = weaponRow(a.characterId, JUNK_PISTOL);
    service = makeService({ beforeUnit: () => { encounters.end(a.campaignId); } });
    const e = await rejection(service.resolveAttack(a.campaignId, req(a.enc, a.player.id, a.npc.id, { weaponInventoryId: junk }), seq([1, 3])));
    expect(e).toBeInstanceOf(NotFoundError);
    expect(itemData(junk).jammed).toBeUndefined();
  });

  it('item_data grown near the 4 KB cap inside the unit is 409; the transaction rolls back', async () => {
    const a = await armed();
    const junk = weaponRow(a.characterId, JUNK_PISTOL);
    const base = JSON.stringify({ ...JUNK_PISTOL, pad: '' });
    const big = JSON.stringify({ ...JUNK_PISTOL, pad: 'x'.repeat(4090 - base.length) });
    expect(Buffer.byteLength(big)).toBe(4090);
    service = makeService({
      beforeUnit: () => { db.getDatabase().prepare('UPDATE character_inventory SET item_data = ? WHERE id = ?').run(big, junk); },
    });
    const e = await rejection(service.resolveAttack(a.campaignId, req(a.enc, a.player.id, a.npc.id, { weaponInventoryId: junk, ...atRange(5) }), seq([1, 1, 1, 1])));
    expect(e).toBeInstanceOf(ConflictError);
    expect(e.message).toBe(WEAPON_ERRORS.JAM_TOO_LARGE);
    expect(npcHp(a.npc.id)).toBe(30);
    expect(itemData(junk).pad).toBeUndefined();
  });
});

describe('Initiative REF (#470)', () => {
  it('Steel Helm -4: record.ref 4 with armor_penalty -4; REF 3 stores ref 0 that reads back valid', async () => {
    const campaignId = await setup({ REF: 8 }, [], { current: 1, max: 40 });
    const c = link(campaignId);
    armorRow(c, STEEL_HELM, 'head');
    encounterOf(campaignId);
    const view = await service.rollInitiative(campaignId, []);
    const rec = view!.combatants.find(x => x.kind === 'player')!.initiative_roll!;
    expect(rec).toMatchObject({ ref: 4, armor_penalty: -4, applied_modifiers: [] });

    const low = await setup({ REF: 3 });
    armorRow(link(low), STEEL_HELM, 'head');
    encounterOf(low);
    await service.rollInitiative(low, []);
    const back = encounters.getActive(low)!.combatants.find(x => x.kind === 'player')!;
    expect(back.initiative_roll).toMatchObject({ ref: 0, armor_penalty: -4 });
    expect(back.initiative).toBe(back.initiative_roll!.d10 + (back.initiative_roll!.exploding_d10 ?? 0) - (back.initiative_roll!.penalty_d10 ?? 0));
  });
});

describe('combat-status (#470)', () => {
  it('reports armor_penalty, wound, effective_stats and weapons', async () => {
    const campaignId = await setup({ REF: 8, DEX: 6, MOVE: 4, EMP: 8 }, [], { current: 0, max: 40 });
    const c = link(campaignId, { humanity: 52 });
    armorRow(c, STEEL_HELM, 'head');
    const rifle = weaponRow(c, FINE_RIFLE);
    const status = await service.getStatus(campaignId);
    expect(status).toMatchObject({
      armor_penalty: -4, wound_state: 'mortal', wound_penalty: -4,
      effective_stats: { REF: 4, DEX: 2, MOVE: 0, EMP: 5 },
    });
    expect(status.weapons).toEqual([{
      inventory_id: rifle, name: FINE_RIFLE.name, damage: '5d6', skill: 'Shoulder Arms', kind: 'ranged',
      quality: 'excellent', jammed: false, equipped: true, quantity: 1, rof: 1, range_names: [FINE_RIFLE.name], untracked: true,
    }]);
    const legacy = await service.getStatus(await setup());
    expect(legacy).toMatchObject({ armor_penalty: 0, wound_state: 'full', wound_penalty: 0, weapons: [] });
  });
});

describe('role-ability rolls (#652)', () => {
  const role = (campaignId: string, dice: number[]) =>
    service.characterRoll(campaignId, { roleAbility: true, skill: 0, terms: [] }, seq(dice));

  it.each([
    ['unwounded', 40, 11, []],
    ['Seriously Wounded', 10, 9, [{ source: 'wound', label: 'Seriously Wounded', value: -2 }]],
    ['Mortally Wounded', 0, 7, [{ source: 'wound', label: 'Mortally Wounded', value: -4 }]],
  ])('rank 6, d10 5, %s: rank + d10 + wound, no STAT', async (_name, current, total, terms) => {
    const id = await setup({}, [], { current, max: 40 });
    const r = await role(id, [5]);
    expect(r).toMatchObject({ stat: 0, skill: 6, total, applied_modifiers: terms });
    expect(Object.hasOwn(r, 'stat_name')).toBe(false);
    expect(Object.hasOwn(r, 'success')).toBe(false);
  });

  it('a check has criticals (FAQ p.2): 10 then 4 gives 20, 1 then 3 gives 4', async () => {
    const id = await setup();
    expect(await role(id, [10, 4])).toMatchObject({ total: 20, critical: true });
    expect(await role(id, [1, 3])).toMatchObject({ total: 4, fumble: true });
  });

  it('request terms follow the wound term; a DV gives success', async () => {
    const id = await setup({}, [], { current: 10, max: 40 });
    const program = { source: 'program' as const, label: '[EXAMPLE] Booster', value: 2 };
    const r = await service.characterRoll(id, { roleAbility: true, skill: 6, dv: 10, terms: [program] }, seq([5]));
    expect(r).toMatchObject({ total: 11, modifier: 0, success: true });
    expect(r.applied_modifiers.map(t => t.source)).toEqual(['wound', 'program']);
  });

  it('without any character neither a role roll nor a STAT roll is possible (#504)', async () => {
    const id = await setup();
    const ws = JSON.parse(fs.readFileSync(wsPath(id), 'utf-8')) as WorldState;
    delete ws.character;
    await writeJsonAtomic(wsPath(id), ws, dir);
    expect((await rejection(role(id, [5]))).message).toBe(ENCOUNTER_ERRORS.NO_CHARACTER);
    expect((await rejection(service.characterRoll(id, { statName: 'REF', skill: 6, terms: [] }))).message)
      .toBe(ENCOUNTER_ERRORS.NO_CHARACTER);
  });
});

describe('opposed checks (#493, Core PDF p.130)', () => {
  const npcRecord = (campaignId: string, name: string, stats: unknown, skills: unknown): string => {
    const id = uuidv4();
    db.getDatabase().prepare(`INSERT INTO npcs (id, campaign_id, name, relationship, first_met, created_at, updated_at, stats, skills)
      VALUES (?, ?, ?, 'neutral', '2026-01-01', '2026-01-01', '2026-01-01', ?, ?)`).run(id, campaignId, name, JSON.stringify(stats), JSON.stringify(skills));
    return id;
  };
  /** The player: COOL 5 + 4 (or the named STAT), against someone the GM gave 5 + 4. */
  const roll = (campaignId: string, opposed: Record<string, unknown>, dice: number[], extra: { statName?: 'COOL' | 'INT' | 'DEX'; skill?: number } = {}) =>
    service.characterRoll(campaignId, {
      statName: 'COOL', skill: 4, terms: [], ...extra, opposed: { skill: 'Human Perception', stat: 'EMP', stat_value: 5, skill_value: 4, ...opposed },
    }, seq(dice));

  it.each([
    ['Science (Biology)', { 'Science (Biology)': 6, Science: 2 }, 6],
    ['Science (Biology)', { science: 5 }, 5],
    ['Science', { 'Science (Biology)': 6 }, 6],
    ['Science', { 'Science (Biology)': 6, 'Science (Physics)': 3 }, 4], // which one? the GM's number
    ['Martial Arts', { 'Martial Arts (Judo)': 2, 'Martial Arts (Karate)': 5 }, 5],
    ['Science (Physics)', { 'Science (Biology)': 6 }, 4],
    ['Perception', { 'Science (Biology)': 6 }, 4],
  ])('#742: an opponent asked for %s with %j uses level %i', async (skill, skills, level) => {
    const campaignId = await setup();
    const opponent_id = npcRecord(campaignId, '[EXAMPLE] Doorman', { EMP: 5 }, skills);
    expect((await roll(campaignId, { opponent_id, skill }, [5, 5])).opposed?.opponent.skill).toBe(level);
  });

  it('player as Attacker: a tie fails, one more wins', async () => {
    const campaignId = await setup();
    const tie = await roll(campaignId, { opponent: '[EXAMPLE] Doorman' }, [5, 5]);
    expect(tie).toMatchObject({ total: 14, success: false, opposed: { side: 'attacker', opponent: { total: 14, stat: 5, skill: 4, stat_name: 'EMP', skill_name: 'Human Perception' } } });
    expect((await roll(campaignId, {}, [6, 5])).success).toBe(true);
  });

  it('player as Defender: a tie holds, one less loses', async () => {
    const campaignId = await setup();
    expect(await roll(campaignId, { side: 'defender' }, [5, 5])).toMatchObject({ success: true, opposed: { side: 'defender' } });
    expect((await roll(campaignId, { side: 'defender' }, [4, 5])).success).toBe(false);
  });

  it('Stealth against Perception both ways: the one looking out wins the tie', async () => {
    const campaignId = await setup();
    const sneaks = await roll(campaignId, { side: 'defender', player_skill: 'Stealth', skill: 'Perception', stat: 'INT' }, [5, 5]);
    expect(sneaks).toMatchObject({ success: false, opposed: { side: 'attacker' } });
    const watches = await roll(campaignId, { side: 'attacker', player_skill: 'Perception', skill: 'Stealth', stat: 'DEX' }, [5, 5]);
    expect(watches).toMatchObject({ success: true, opposed: { side: 'defender' } });
  });

  it('criticals count on both sides: a 10 adds one die, a 1 takes one off', async () => {
    const campaignId = await setup();
    expect(await roll(campaignId, {}, [10, 3, 10, 8])).toMatchObject({ total: 22, explodingD10: 3, success: false, opposed: { opponent: { total: 27, critical: true, explodingD10: 8 } } });
    expect(await roll(campaignId, {}, [1, 2, 1, 9])).toMatchObject({ total: 8, penaltyD10: 2, success: true, opposed: { opponent: { total: 1, fumble: true, penaltyD10: 9 } } });
  });

  it('an NPC in the fight rolls its own STAT and Skill, armor, wounds and all, not the GM\'s numbers', async () => {
    const campaignId = await setup();
    encounterOf(campaignId);
    ganger(campaignId, { stats: { DEX: 8 }, skills: { Evasion: 6 }, armor_penalty: -2, hp_max: 30, hp_current: 10 });
    const r = await roll(campaignId, { opponent: ' [example]  ganger', skill: 'Evasion', stat: 'DEX' }, [5, 5]);
    expect(r.opposed!.opponent).toMatchObject({ stat: 6, skill: 6, modifier: -2, total: 15, applied_modifiers: [{ source: 'wound', label: 'Seriously Wounded', value: -2 }] });
  });

  it('an NPC record counts by name or id, the catalog names the STAT, and only sound numbers in it do', async () => {
    const campaignId = await setup();
    const id = npcRecord(campaignId, '[EXAMPLE] Fixer', { INT: 7, EMP: 99 }, { 'Signal Reading': 6, 'Human Perception': 'high' });
    const known = await roll(campaignId, { opponent: '[EXAMPLE] Fixer', skill: 'Signal Reading' }, [5, 5]);
    expect(known.opposed!.opponent).toMatchObject({ stat: 7, skill: 6, stat_name: 'INT', total: 18 });
    const loose = await roll(campaignId, { opponent_id: id }, [5, 5]);
    expect(loose.opposed!.opponent).toMatchObject({ stat: 5, skill: 4 });
  });

  it('a fighter without the STAT falls back to its own NPC record', async () => {
    const campaignId = await setup();
    const id = npcRecord(campaignId, '[EXAMPLE] Boss', { EMP: 8, DEX: 6 }, { 'Human Perception': 7 });
    encounterOf(campaignId);
    ganger(campaignId, { npc_id: id, armor_penalty: -2 });
    // DEX 6 of the record, lowered by the armor of the fight
    expect((await roll(campaignId, { opponent: '[EXAMPLE] Ganger', skill: 'Evasion', stat: 'DEX' }, [5, 5])).opposed!.opponent.stat).toBe(4);
    expect((await roll(campaignId, { opponent: '[EXAMPLE] Ganger' }, [5, 5])).opposed!.opponent).toMatchObject({ stat: 8, skill: 7 });
    expect((await roll(campaignId, { opponent_id: id }, [5, 5])).opposed!.opponent.stat).toBe(8);
  });

  it('nobody knows the STAT: 409 before any die; no level: 0; an id of another campaign: 404', async () => {
    const campaignId = await setup();
    const other = npcRecord(await setup(), '[EXAMPLE] Stranger', { EMP: 5 }, {});
    expect(await rejection(roll(campaignId, { stat_value: undefined }, []))).toBeInstanceOf(ConflictError);
    expect((await roll(campaignId, { skill_value: undefined }, [5, 5])).opposed!.opponent.skill).toBe(0);
    expect(await rejection(roll(campaignId, { opponent_id: other }, []))).toBeInstanceOf(NotFoundError);
  });
});

describe('combat reads working cyberware from the inventory (#317)', () => {
  /** A stabilized character whose creation list (world-state) says it has both pieces. */
  async function wounded(linked = true): Promise<{ campaignId: string; characterId: string }> {
    const campaignId = await setup({}, [], { current: 10, max: 40 });
    const state = JSON.parse(fs.readFileSync(wsPath(campaignId), 'utf8')) as WorldState;
    state.character!.stabilized = true;
    state.character!.cyberware = ['Cyberarm', 'Enhanced Antibodies'];
    await writeJsonAtomic(wsPath(campaignId), state, dir);
    return { campaignId, characterId: linked ? link(campaignId) : '' };
  }
  const cyber = (c: string, row: { name: string }, opts: Parameters<typeof insertRow>[3] = {}) => insertRow(c, 'cyberware', row, opts);

  it.each([
    ['nothing owned', null, false],
    ['owned, not installed', { equipped: 0 as const }, false],
    ['installed', { slot: 'left' }, true],
    ['destroyed', { slot: 'left', data: { ...ARM, destroyed: true } }, false],
    ['medical-grade', { slot: 'left', data: { ...ARM, medical_grade: true } }, false],
  ])('Cyberarm %s', async (_label, opts, expected) => {
    const { campaignId, characterId } = await wounded();
    if (opts) cyber(characterId, ARM, opts);
    expect((await service.getStatus(campaignId)).cyberarm).toBe(expected);
  });

  it.each([
    ['installed', {}, 12],
    ['not installed', { equipped: 0 as const }, 6],
    ['destroyed', { data: { ...ANTIBODIES, destroyed: true } }, 6],
  ])('a rest with Enhanced Antibodies %s', async (_label, opts, healed) => {
    const { campaignId, characterId } = await wounded();
    cyber(characterId, ANTIBODIES, opts);
    expect(await service.rest(campaignId)).toMatchObject({ healed });
  });

  it('without a character row the stored list still counts', async () => {
    const { campaignId } = await wounded(false);
    expect((await service.getStatus(campaignId)).cyberarm).toBe(true);
    expect(await service.rest(campaignId)).toMatchObject({ healed: 12 });
  });
});
