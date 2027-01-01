// #598: exotic weapons follow their own text, through the real app and SQLite (Core Rulebook PDF p.343, p.348-350).
// Invented [EXAMPLE] data; 'Basic' ammunition is named as the rule names it.
import { beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import path from 'path';
import { app, campaignManager, combatService, gameDataService, inventoryService } from '../server.js';
import { getDataDir } from '../utils/dataDir.js';
import { atDv, SYNTHETIC_CORE, writeSyntheticCore } from '../../shared/data/__fixtures__/syntheticCatalog.js';
import { FIRE_ERRORS } from '../../shared/combat/fireModes.js';
import { MAGAZINE_ERRORS } from '../../shared/data/magazine.js';
import { enemyWeapons } from '../../shared/combat/enemyTurn.js';
import { ammoText } from '../../renderer/pages/combatHelpers.js';
import type { AreaAttackResult, CombatResult, CombatStatus, EncounterView } from '../../shared/types/combat.js';
import type { Weapon } from '../../shared/types/gamedata.js';

const exotic = (name: string, exotic_rules: object | undefined, more: object = {}) => ({
  name, type: 'exotic', damage: '3d6', rof: 1, magazine: 6, cost: 90, skill: 'Handgun', hands: 1, ammo_type: 'rifle', availability: 'premium', description: '[EXAMPLE]', ...(exotic_rules ? { exotic_rules } : {}), ...more,
});
const WEAPONS = [
  exotic('Plain Oddity', {}), exotic('Mute Oddity', undefined), exotic('Fussy Oddity', { magazine: 3, loads: { type: 'arrow', only: 'non_basic' } }, { ammo_type: 'arrow', magazine: 3 }),
  exotic('Torch', {}, { burns: 4, no_critical_injury: true }), exotic('Tickler', { no_damage: true }), exotic('Dry Tickler', { no_damage: true }, { damage: undefined }),
  exotic('Shell Tube', { loads: { type: 'shell', only: 'named', named: 'glowing' } }, { ammo_type: 'shell', skill: 'Shoulder Arms' }), exotic('Humming Oddity', { battery: { shots: 5 } }, { magazine: undefined, ammo_type: undefined }),
  exotic('Hot Stick', {}, { skill: 'Melee Weapon', melee_class: 'medium', magazine: undefined, ammo_type: undefined, burns: 3 }),
];
const ammo = (name: string, effect: string) => ({ name: `${name} Ammunition`, cost: 20, availability: 'premium', compatible_ammo_types: ['bullet', 'arrow', 'slug', 'shell'], cost_unit: 'per_10_units', effect });
beforeAll(() => {
  writeSyntheticCore(path.join(getDataDir(), 'expansions'), {
    weapons: WEAPONS,
    ammunition: [...SYNTHETIC_CORE.ammunition, ammo('Basic', 'It has no special features.'), ammo('Biting', 'With it you ablate armor by 3 instead of 1.'), ammo('Glowing', 'It has no special features.')],
  } as never);
  gameDataService.reloadGameData();
});

const post = (url: string, body: object = {}) => request(app).post(url).send(body);
const ok = <T extends { status: number; body: unknown }>(res: T, status = 200): T => { expect(res.status, JSON.stringify(res.body)).toBe(status); return res; };
const seq = (...dice: number[]) => ({ next: () => { const d = dice.shift(); if (d === undefined) throw new Error('rng exhausted'); return d; }, left: dice });

async function scene() {
  const id = ok(await post('/api/campaigns', { name: '[EXAMPLE] Oddities', tone: 'gritty' }), 201).body.id as string;
  await campaignManager.assignCharacter(id, {
    name: '[EXAMPLE] V', role: 'Solo', role_ability_rank: 4,
    stats: { INT: 5, REF: 8, DEX: 8, TECH: 5, COOL: 5, WILL: 5, LUCK: 5, MOVE: 5, BODY: 6, EMP: 5 },
    hp: { current: 40, max: 40 }, armor: { head_sp: { current: 0, max: 0 }, body_sp: { current: 0, max: 0 } },
    skills: [{ name: 'Handgun', level: 4 }, { name: 'Shoulder Arms', level: 4 }, { name: 'Melee Weapon', level: 4 }], death_save: 6, critical_injuries: [],
  } as never);
  const c = campaignManager.getCampaignCharacterId(id)!;
  inventoryService.adjustBalance(c, 5000, 'test funds');
  const buy = (itemKey: string, more: object = {}) => inventoryService.checkout(c, [{ itemKey, quantity: 1, ...more }] as never, 'street').items[0].id;
  const own = (name: string) => { const row = buy(`weapons:${name.toLowerCase()}`); inventoryService.setEquipped(c, row, true); return row; };
  const lot = (name: string, ammoType = 'rifle') => buy(`ammunition:${name.toLowerCase()} ammunition`, { ammoType });
  const seen = async (row: string) => (ok(await request(app).get(`/api/game/combat-status/${id}`)).body as CombatStatus).weapons.find((w) => w.inventory_id === row)!;
  ok(await post('/api/game/encounter', { campaign_id: id }), 201);
  ok(await post(`/api/game/encounter/${id}/combatants`, { name: '[EXAMPLE] Ganger', stats: { REF: 6, DEX: 3, BODY: 6 }, skills: { Handgun: 4, 'Melee Weapon': 4 }, hp_max: 80, armor: { body: { current: 5, max: 5 } } }), 201);
  const view = async () => ok(await request(app).get(`/api/game/encounter/${id}`)).body.encounter as EncounterView;
  const e = await view();
  const [player, npc] = ['player', 'npc'].map((kind) => e.combatants.find((x) => x.kind === kind)!.id);
  const attack = async (more: object, ...dice: number[]): Promise<CombatResult> => {
    const rng = seq(...dice);
    const r = await combatService.resolveAttack(id, { encounterId: e.id, attackerId: player, targetId: npc, attackKind: 'ranged', location: 'body', distance: atDv(13), weaponType: 'Pistol', ...more } as never, rng.next);
    expect(rng.left).toEqual([]);
    return r;
  };
  const shell = async (more: object, ...dice: number[]) => combatService.areaAttack(id, { encounterId: e.id, attackerId: player, mode: 'shell', targets: [{ id: npc, dodge: false }], modifiers: [], ...more } as never, seq(...dice).next) as Promise<AreaAttackResult>;
  const burning = async (who: string) => (await view()).combatants.find((x) => x.id === who)!.burning;
  return { id, c, own, lot, seen, attack, shell, player, npc, burning };
}

describe('what goes into an exotic (Core PDF p.343)', () => {
  it('Basic Ammunition only, into its own magazine', async () => {
    const s = await scene();
    const item = s.own('Plain Oddity');
    expect(() => inventoryService.reloadWeapon(s.c, item, s.lot('Biting'))).toThrow(MAGAZINE_ERRORS.WRONG_ITEM);
    inventoryService.reloadWeapon(s.c, item, s.lot('Basic'));
    expect(await s.seen(item)).toMatchObject({ rounds: { count: 6, size: 6 }, loads: [{ rounds: 4 }] });
    expect((await s.attack({ weaponInventoryId: item }, 9, 3, 4, 5)).ammo).toMatchObject({ left: 5 });
  });
  it('what its text allows instead', async () => {
    const s = await scene();
    const item = s.own('Fussy Oddity');
    expect(() => inventoryService.reloadWeapon(s.c, item, s.lot('Basic', 'arrow'))).toThrow(MAGAZINE_ERRORS.WRONG_ITEM);
    inventoryService.reloadWeapon(s.c, item, s.lot('Biting', 'arrow'));
    expect((await s.seen(item)).rounds).toEqual({ count: 3, size: 3 });
  });
  it('nobody counts for one whose text was not read, and one that runs on a battery fires no rounds', async () => {
    const s = await scene();
    for (const [name, seen, left] of [['Mute Oddity', { untracked: true }, undefined], ['Humming Oddity', { battery: true, rounds: { count: 5, size: 5 } }, { name: 'Battery pack', left: 4 }]] as const) { // #603
      const item = s.own(name);
      expect(await s.seen(item)).toMatchObject(seen);
      expect((await s.attack({ weaponInventoryId: item }, 9, 3, 4, 5)).ammo).toEqual(left);
      inventoryService.setEquipped(s.c, item, false);
    }
  });
  it('one that fires only shells hits everybody in front', async () => {
    const s = await scene();
    const item = s.own('Shell Tube');
    expect(await s.seen(item)).toMatchObject({ shell_only: true, empty: true });
    expect(() => inventoryService.reloadWeapon(s.c, item, s.lot('Basic', 'shell'))).toThrow(MAGAZINE_ERRORS.WRONG_ITEM);
    inventoryService.reloadWeapon(s.c, item, s.lot('Glowing', 'shell'));
    await expect(s.attack({ weaponInventoryId: item })).rejects.toThrow(FIRE_ERRORS.SHELL_LOADED);
    expect(await s.shell({ weaponInventoryId: item }, 9, 4, 4, 5)).toMatchObject({ area: 'shell', attack: { hit: true }, ammo: { left: 5 } });
    // and by its name, where nobody counts
    await expect(s.attack({ attackerId: s.npc, targetId: s.player, weaponName: 'Shell Tube' })).rejects.toThrow(FIRE_ERRORS.SHELL_LOADED);
  });
});

describe('what its damage does (Core PDF p.348-350)', () => {
  it('its own fire, and no Critical Injury on two 6s or a leg', async () => {
    const s = await scene();
    const item = s.own('Torch');
    inventoryService.reloadWeapon(s.c, item, s.lot('Basic'));
    const r = await s.attack({ weaponInventoryId: item }, 9, 6, 6, 1);
    expect(r).toMatchObject({ damage: { penetrating_damage: 8 }, ignited: 4 });
    expect(r).not.toHaveProperty('critical_injuries');
    expect(await s.burning(s.npc)).toBe(4);
    const leg = await s.attack({ weaponInventoryId: item, location: 'leg', modifiers: [{ source: 'manual', label: 'x', value: 10 }] }, 9, 5, 5, 5);
    expect(leg.damage!.penetrating_damage).toBeGreaterThan(0);
    expect(leg).not.toHaveProperty('aimed_injury');
  });
  it('the same for an NPC who shoots the player', async () => {
    const s = await scene();
    const r = await s.attack({ attackerId: s.npc, targetId: s.player, weaponName: 'Torch' }, 9, 6, 6, 1);
    expect(r).toMatchObject({ hp_after: 27, ignited: 4 });
    expect(r).not.toHaveProperty('critical_injuries');
    expect(await s.burning(s.player)).toBe(4);
  });
  it('a melee exotic burns too', async () => {
    const s = await scene();
    const r = await s.attack({ weaponInventoryId: s.own('Hot Stick'), attackKind: 'melee', distance: undefined, weaponType: undefined }, 2, 9, 6, 5, 5);
    expect(r).toMatchObject({ attack: { hit: true }, ignited: 3 });
  });
  it.each(['Tickler', 'Dry Tickler'])('%s deals no damage: no dice, the GM says what a hit does', async (name) => {
    const s = await scene();
    const item = s.own(name);
    const seen = await s.seen(item);
    expect(seen).toMatchObject({ no_damage: true });
    for (const key of ['damage', 'damage_missing']) expect(seen).not.toHaveProperty(key);
    inventoryService.reloadWeapon(s.c, item, s.lot('Basic'));
    const r = await s.attack({ weaponInventoryId: item }, 9);
    expect(r).toMatchObject({ attack: { hit: true }, gm_effect: true, hp_after: 80 });
    expect(r).not.toHaveProperty('damage');
    expect(ammoText(r)).toMatch(/5 left\. This weapon deals no damage: the GM says what the hit does$/);
    const miss = await s.attack({ weaponInventoryId: item, modifiers: [{ source: 'manual', label: 'x', value: -9 }] }, 2);
    expect(miss).not.toHaveProperty('gm_effect');
    expect(ammoText(miss)).toBe('Fired: Basic Ammunition (rifle); 4 left');
    const back = await s.attack({ attackerId: s.npc, targetId: s.player, weaponName: name }, 9);
    expect(back).toMatchObject({ gm_effect: true, hp_after: 40 });
    expect(ammoText(back)).toBe('This weapon deals no damage: the GM says what the hit does');
  });
});

it('the GM is not offered an enemy weapon that hits an area or deals no damage', () => {
  const names = enemyWeapons(WEAPONS.map((w) => ({ ...w, counterpart: 'Medium Pistol' })) as unknown as Weapon[], gameDataService.getRangeTables()).map((w) => w.name);
  expect(names).toContain('Hot Stick');
  for (const name of ['Shell Tube', 'Tickler', 'Dry Tickler']) expect(names).not.toContain(name);
});
