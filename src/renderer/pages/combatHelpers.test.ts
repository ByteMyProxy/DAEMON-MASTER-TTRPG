import { NO_DRUG_EFFECTS } from '@shared/rules/drugEffects';
import { fireModes } from '@/lib/fireModes';
import { describe, it, expect } from 'vitest';
import {
  attackStatName, bodyDamageDice, formatTreatmentOptions, getWoundBadge, aimEffect,
  injuryKey, injuryStatus, skillLevel, stabilizeDvFor, treatmentChoice, weaponAttackKind, weaponAttackKinds, woundLabel,
  armorSourceLabel, formatArmorRecovered, attackBody, poolBreakdown, defaultTarget, defenseLogText, parseNpcDialog,
  weaponChoices, weaponWays, effectiveStatLine, legacyWeaponFacts,
  rollInitiativeBlocker, npcAttackLine, replacedText, replacementBody, treatableChoices, treatableInjury, heldItems, aimedText, aimText,
} from './combatHelpers';
import type { LegacyWeaponFacts, NpcDialogFields } from './combatHelpers';
import { weaponAttackSkill } from './combatHelpers';
import { legacyCards, weaponCards } from '@/lib/actionCards';
import { weaponRowFacts } from '@shared/combat/derivedStats';
import { SYN_WEAPON_EXOTIC } from '@shared/data/__fixtures__/syntheticCatalog';
import type { CombatResult, CombatStatus, CombatantView, EncounterView, InventoryWeaponStatus } from '@shared/types/combat';
import type { ActiveCriticalInjury, CharacterWeapon, CyberpunkCharacter } from '@shared/types/character';
import type { CriticalInjuryRecord, Weapon } from '@shared/types/gamedata';

function char(partial: Partial<CyberpunkCharacter>): CyberpunkCharacter {
  return { name: 'V', role: 'Solo', ...partial } as CyberpunkCharacter;
}

function injury(partial: Partial<ActiveCriticalInjury>): ActiveCriticalInjury {
  return { name: 'Broken Ribs', effect: 'x', body_part: 'body', treated: false, ...partial };
}

const CATALOG: CriticalInjuryRecord[] = [
  {
    name: 'Broken Ribs', location: 'body', roll: 5, effect: 'x',
    quick_fix: 'Paramedic DV13', treatment: 'Paramedic DV15 or Surgery DV13', death_save_penalty: 0,
  },
];

describe('attack kind helpers', () => {
  it('weapon skill maps to the attack kind', () => {
    expect(weaponAttackKind('Melee Weapon')).toBe('melee');
    expect(weaponAttackKind('Brawling')).toBe('brawling');
    expect(weaponAttackKind('Handgun')).toBe('ranged');
    expect(weaponAttackKind(' handgun ')).toBe('ranged');
    expect(weaponAttackKind(undefined)).toBeUndefined();
    expect(weaponAttackKind('[EXAMPLE] Whip Skill')).toBeUndefined();
  });

  it('an unrecognised skill text leaves the kind to the weapon type, as on the server', () => {
    expect(weaponAttackKinds('[EXAMPLE] Whip Skill', 'melee')).toEqual(['melee']);
    expect(weaponAttackKinds('[EXAMPLE] Whip Skill', undefined)).toEqual(['ranged', 'melee']);
  });

  it('melee kinds use DEX, ranged uses REF', () => {
    expect(attackStatName('ranged')).toBe('REF');
    expect(attackStatName('melee')).toBe('DEX');
    expect(attackStatName('martial_arts')).toBe('DEX');
    expect(attackStatName('brawling')).toBe('DEX');
  });

  it('a gun only shoots; a melee weapon strikes or is thrown, unless it is built into an implant', () => {
    expect(weaponWays('Handgun', undefined)).toEqual(['ranged']);
    expect(weaponWays('Melee Weapon', undefined)).toEqual(['melee', 'thrown']);
    expect(weaponWays('Melee Weapon', 'melee', true)).toEqual(['melee']);
    expect(weaponWays('Brawling', undefined)).toEqual(['brawling']);
  });

  it('skillLevel matches case-insensitively', () => {
    const c = char({ skills: [{ name: 'Brawling', level: 4, stat: 'DEX' }] });
    expect(skillLevel(c, 'brawling ')).toBe(4);
    expect(skillLevel(c, 'Evasion')).toBeUndefined();
  });

  const body = (BODY: number) => ({ effective_stats: { INT: 5, REF: 5, DEX: 5, MOVE: 5, EMP: 5, BODY }, cyberarm: false });

  it('BODY damage: brawling with a Cyberarm at BODY 4 => 2d6, martial arts ignores it', () => {
    const c = char({ stats: { BODY: 4 } as CyberpunkCharacter['stats'], cyberware: ['Cyberarm'] });
    expect(bodyDamageDice('brawling', c)).toBe('2d6');
    expect(bodyDamageDice('martial_arts', c)).toBe('1d6');
    expect(bodyDamageDice('ranged', c)).toBeNull();
  });

  it('BODY damage: BODY 7 => 3d6, missing BODY => none (#520)', () => {
    expect(bodyDamageDice('brawling', char({ stats: { BODY: 7 } as CyberpunkCharacter['stats'] }))).toBe('3d6');
    expect(bodyDamageDice('martial_arts', char({}))).toBeNull();
    // #487: BODY raised by an implant comes from the combat status
    expect(bodyDamageDice('brawling', char({ stats: { BODY: 6 } as CyberpunkCharacter['stats'] }), body(12))).toBe('4d6');
  });

  it('(#317) the combat status decides about the Cyberarm, the stored list only until it is there', () => {
    const stored = char({ stats: { BODY: 4 } as CyberpunkCharacter['stats'], cyberware: ['Cyberarm'] });
    expect(bodyDamageDice('brawling', stored, null)).toBe('2d6');
    expect(bodyDamageDice('brawling', stored, body(4))).toBe('1d6');
    expect(bodyDamageDice('brawling', char({ stats: { BODY: 4 } as CyberpunkCharacter['stats'] }), { ...body(4), cyberarm: true })).toBe('2d6');
  });

  it('#532: an Aimed Shot at the head says what an injury makes of it', () => {
    const bike = { id: 'b', vehicle: { moving: true }, steered_by: { id: 'd', name: 'Bo' } } as unknown as CombatantView; // #595
    expect(['x', 'b'].map((aboard) => aimEffect('weak_point', bike, { id: 'a', aboard } as CombatantView).includes('the roll of Bo'))).toEqual([true, false]);
    const at = (critical_injuries: ActiveCriticalInjury[]) => aimEffect('head', { critical_injuries } as CombatantView);
    const effect = 'Aimed Shots to your head multiply the damage of this example by 3 instead of 2.';
    expect(at([injury({ name: '[EXAMPLE] Dent', body_part: 'head', effect })])).toContain('multiplied by 3');
    expect(at([injury({ name: '[EXAMPLE] Dent', body_part: 'head', effect, quick_fixed: true })])).toContain('doubled');
    expect(at([])).toContain('doubled');
  });
});

describe('wound helpers', () => {
  it('max 40: 20 HP is not Seriously Wounded (less than half, rounded up)', () => {
    expect(getWoundBadge(20, 40)).toBeNull();
    expect(getWoundBadge(19, 40)?.label).toBe('SERIOUSLY WOUNDED');
    expect(getWoundBadge(0, 40)?.label).toBe('MORTALLY WOUNDED');
    expect(getWoundBadge(40, 40)).toBeNull();
  });

  it('max 35: 18 light, 17 serious', () => {
    expect(woundLabel(18, 35)).toBe('Lightly Wounded');
    expect(woundLabel(17, 35)).toBe('Seriously Wounded');
    expect(woundLabel(35, 35)).toBe('Full Health');
    expect(woundLabel(0, 35)).toBe('Mortally Wounded');
  });

  it('stabilization DV by wound state', () => {
    expect(stabilizeDvFor(40, 40)).toBeNull();
    expect(stabilizeDvFor(39, 40)).toBe(10);
    expect(stabilizeDvFor(19, 40)).toBe(13);
    expect(stabilizeDvFor(0, 40)).toBe(15);
  });
});

describe('injury helpers', () => {
  it('status: active / quick-fixed / treated', () => {
    expect(injuryStatus(injury({}))).toBe('active');
    expect(injuryStatus(injury({ quick_fixed: true }))).toBe('quick-fixed');
    expect(injuryStatus(injury({ treated: true }))).toBe('treated');
  });

  it('one for a minute is not the lasting one of that name (#584)', () => {
    const until = { encounter: 'e', round: 21 };
    expect(injuryKey(injury({ until }))).not.toBe(injuryKey(injury({})));
  });

  it('Broken Ribs offers Paramedic DV13 for a Quick Fix', () => {
    const c = treatmentChoice(injury({ quick_fix: 'Paramedic DV13' }), 'quick_fix', []);
    expect(c).toEqual({ ok: true, options: [{ skill: 'Paramedic', dv: 13 }] });
  });

  it('Broken Ribs Treatment offers Paramedic DV15 / Surgery DV13', () => {
    const c = treatmentChoice(injury({ treatment: 'Paramedic DV15 or Surgery DV13' }), 'treatment', []);
    expect(c.ok && formatTreatmentOptions(c.options)).toBe('Paramedic DV15 / Surgery DV13');
  });

  it('N/A Quick Fix is disabled with a reason', () => {
    const c = treatmentChoice(injury({ name: 'Dismembered Arm', quick_fix: 'N/A' }), 'quick_fix', []);
    expect(c).toEqual({ ok: false, reason: 'No Quick Fix for this injury' });
  });

  it('Treatment of a permanently quick-fixable injury is disabled', () => {
    const c = treatmentChoice(
      injury({ name: 'Foreign Object', treatment: 'Quick Fix removes Injury Effect permanently' }), 'treatment', [],
    );
    expect(c).toEqual({ ok: false, reason: 'A Quick Fix heals this injury permanently' });
  });

  it('unreadable text is disabled and the raw text is returned for display', () => {
    const c = treatmentChoice(injury({ quick_fix: 'Cybertech DV13' }), 'quick_fix', []);
    expect(c).toEqual({ ok: false, reason: 'Treatment text not machine-readable: use a manual roll', raw: 'Cybertech DV13' });
  });

  it('a quick-fixed injury cannot be quick-fixed again but can be treated', () => {
    const inj = injury({ quick_fixed: true, quick_fix: 'Paramedic DV13', treatment: 'Surgery DV15' });
    expect(treatmentChoice(inj, 'quick_fix', []).ok).toBe(false);
    expect(treatmentChoice(inj, 'treatment', [])).toEqual({ ok: true, options: [{ skill: 'Surgery', dv: 15 }] });
  });

  it('an old injury without stored text resolves from the catalog (same location + name)', () => {
    expect(treatmentChoice(injury({}), 'treatment', CATALOG)).toEqual({
      ok: true, options: [{ skill: 'Paramedic', dv: 15 }, { skill: 'Surgery', dv: 13 }],
    });
    expect(treatmentChoice(injury({ body_part: 'head' }), 'treatment', CATALOG).ok).toBe(false);
  });
});

describe('armor SP display (#270)', () => {
  it('names the source that sets the SP', () => {
    expect(armorSourceLabel({ current: 10, max: 11 }, { name: '[EXAMPLE] Vest', kind: 'worn' }, [])).toBe('[EXAMPLE] Vest');
  });
  it('shows "no armor" only for an empty inventory source list at SP 0', () => {
    expect(armorSourceLabel({ current: 0, max: 0 }, null, [])).toBe('no armor');
    expect(armorSourceLabel({ current: 0, max: 0 }, null, undefined)).toBeNull();
    expect(armorSourceLabel({ current: 7, max: 7 }, null, [])).toBeNull();
    expect(armorSourceLabel({ current: 7, max: 7 }, undefined, undefined)).toBeNull();
  });
  it('lists recovered SP as name before -> after', () => {
    expect(formatArmorRecovered([{ inventory_id: 'a', name: '[EXAMPLE] Mesh', location: 'head', sp_before: 3, sp_after: 4 }])).toBe('[EXAMPLE] Mesh (head) 3 → 4'); // #613
    expect(formatArmorRecovered([
      { inventory_id: 'a', name: '[EXAMPLE] Weave', sp_before: 6, sp_after: 7 },
      { inventory_id: 'b', name: '[EXAMPLE] Plate', sp_before: 3, sp_after: 4 },
    ])).toBe('[EXAMPLE] Weave 6 → 7, [EXAMPLE] Plate 3 → 4');
  });
});

// ── Encounters (#272) ───────────────────────────────────────────────────────

function combatant(id: string, kind: 'player' | 'npc', extra: Partial<CombatantView> = {}): CombatantView {
  return {
    id, kind, name: id, npc_id: null, sort: 0, hp: { current: 10, max: 10 },
    armor: { head: { current: 0, max: 0 }, body: { current: 0, max: 0 } },
    stats: {}, skills: {}, critical_injuries: [], death_save_penalty: 0, defeated: false, can_dodge: false, ...extra,
  };
}

function encounterOf(...combatants: CombatantView[]): EncounterView {
  return { id: 'e', campaign_id: 'c', combatants };
}

describe('defaultTarget', () => {
  const view = encounterOf(
    combatant('me', 'player'), combatant('down', 'npc', { defeated: true }), combatant('goon', 'npc'), combatant('boss', 'npc'),
  );

  it('a player attacker targets the first non-defeated NPC', () => {
    expect(defaultTarget(view, 'me')?.id).toBe('goon');
  });

  it('an NPC attacker targets the player', () => {
    expect(defaultTarget(view, 'boss')?.id).toBe('me');
  });

  it('null without an encounter, an unknown attacker, or no live target', () => {
    expect(defaultTarget(null, 'me')).toBeNull();
    expect(defaultTarget(view, 'nobody')).toBeNull();
    expect(defaultTarget(encounterOf(combatant('me', 'player'), combatant('down', 'npc', { defeated: true })), 'me')).toBeNull();
    expect(defaultTarget(encounterOf(combatant('me', 'player', { defeated: true }), combatant('goon', 'npc')), 'goon')).toBeNull();
  });
});

describe('attackBody', () => {
  const base = {
    campaignId: 'c', encounterId: 'e', attackerId: 'a', targetId: 't', damage: '3d6', location: 'body' as const,
  };

  it('ranged sends the weapon skill, the distance and dodge; never an attacker STAT or skill, never a DV (#519)', () => {
    const body = attackBody({ ...base, kind: 'ranged', weaponSkill: 'Handgun', distance: 13, dodge: true });
    expect(body).toEqual({
      campaign_id: 'c', encounter_id: 'e', attacker_id: 'a', target_id: 't', weapon_damage: '3d6',
      location: 'body', attack_kind: 'ranged', weapon_skill: 'Handgun', distance: 13, dodge: true,
    });
    expect(body).not.toHaveProperty('attacker_stat');
    expect(body).not.toHaveProperty('attacker_skill');
  });

  it('melee kinds send no distance, weapon type, weapon skill or dodge', () => {
    const body = attackBody({ ...base, kind: 'melee', weaponSkill: 'Handgun', distance: 13, weaponType: 'Pistol', dodge: true });
    expect(body).not.toHaveProperty('distance');
    expect(body).not.toHaveProperty('weapon_type');
    expect(body).not.toHaveProperty('weapon_skill');
    expect(body).not.toHaveProperty('dodge');
  });

  it('modifiers (#468): no key without terms, passed through with terms', () => {
    expect(attackBody({ ...base, kind: 'melee' })).not.toHaveProperty('modifiers');
    expect(attackBody({ ...base, kind: 'melee', luck: 0 })).not.toHaveProperty('luck_spent');
    expect(attackBody({ ...base, kind: 'melee', luck: 3 })).toMatchObject({ luck_spent: 3 }); // #494
    expect(attackBody({ ...base, kind: 'melee', modifiers: [] })).not.toHaveProperty('modifiers');
    const terms = [{ source: 'situational' as const, name: '[EXAMPLE] Smoke' }];
    expect(attackBody({ ...base, kind: 'melee', modifiers: terms }).modifiers).toEqual(terms);
  });

  it('#470: weapon_inventory_id only for ranged/melee; the kind is always sent', () => {
    expect(attackBody({ ...base, kind: 'ranged', weaponSkill: 'Handgun', distance: 13, weaponInventoryId: 'w' }))
      .toMatchObject({ weapon_inventory_id: 'w', attack_kind: 'ranged' });
    expect(attackBody({ ...base, kind: 'melee', weaponInventoryId: 'w' })).toMatchObject({ weapon_inventory_id: 'w', attack_kind: 'melee' });
    expect(attackBody({ ...base, kind: 'brawling', weaponInventoryId: 'w' })).not.toHaveProperty('weapon_inventory_id');
    expect(attackBody({ ...base, kind: 'martial_arts', weaponInventoryId: 'w' })).not.toHaveProperty('weapon_inventory_id');
    expect(attackBody({ ...base, kind: 'melee' })).not.toHaveProperty('weapon_inventory_id');
  });

  it('#519: the weapon type and the catalog name go only when they are said, the name never for an unarmed attack', () => {
    const shot = attackBody({ ...base, kind: 'ranged', distance: 3, weaponType: 'Pistol', weaponName: '[EXAMPLE] Gun' });
    expect(shot).toMatchObject({ weapon_type: 'Pistol', weapon_name: '[EXAMPLE] Gun' });
    expect(attackBody({ ...base, kind: 'melee', weaponName: '[EXAMPLE] Knife' })).toMatchObject({ weapon_name: '[EXAMPLE] Knife' });
    expect(attackBody({ ...base, kind: 'brawling', weaponName: '[EXAMPLE] Knife' })).not.toHaveProperty('weapon_name');
    expect(attackBody({ ...base, kind: 'ranged', distance: 3 })).not.toHaveProperty('weapon_type');
  });
});

describe('inventory weapons and derived STATs (#470)', () => {
  const row = (over: Partial<InventoryWeaponStatus>): InventoryWeaponStatus => ({
    inventory_id: 'i', name: '[EXAMPLE] Pistol', damage: '2d6', skill: 'Handgun', kind: 'ranged',
    quality: 'standard', jammed: false, equipped: true, quantity: 1, ...over,
  });

  it('weaponChoices: equipped rows only, jam passed through; null only without an inventory character', () => {
    const a = row({ inventory_id: 'a', jammed: true });
    const b = row({ inventory_id: 'b', equipped: false });
    expect(weaponChoices({ inventory_character_id: 'c', weapons: [a, b] })).toEqual([a]);
    expect(weaponChoices({ inventory_character_id: 'c', weapons: [b] })).toEqual([]);
    expect(weaponChoices({ inventory_character_id: null, weapons: [] })).toBeNull();
  });

  it('a weapon card names quality, rounds and what keeps it from shooting (#785)', () => {
    const card = (over: Partial<InventoryWeaponStatus>, round: number | null = null, turn_action: CombatantView['turn_action'] = null) => {
      const [{ info, problem, left }] = weaponCards([row(over)], { turn_action }, round);
      return { info, problem, left };
    };
    expect(card({})).toEqual({ info: '2d6', problem: undefined, left: null });
    expect(card({ quality: 'poor', jammed: true })).toMatchObject({ info: '2d6 · Poor', problem: 'Jammed' });
    expect(card({ quality: 'excellent', damage: undefined })).toMatchObject({ info: 'Damage not known · Excellent', problem: undefined });
    // #662: the catalog lists the weapon without damage dice
    expect(card({ jammed: true, damage: undefined, damage_missing: true }).problem).toBe('No damage');
    expect(card({ rounds: { count: 0, size: 8 }, empty: true })).toMatchObject({ info: '2d6 · 0/8 rounds', problem: 'Empty' });
    expect(card({ rounds: { count: 5, size: 8 }, loaded: 'Plain' }).info).toBe('2d6 · 5/8 rounds · Plain');
    expect(card({ arrows: [] })).toMatchObject({ info: '2d6 · 0 arrows', problem: 'No arrows' });
    expect(card({ hands_problem: 'It needs two free hands' }).problem).toBe('It needs two free hands');
    // What is left of the Action, once Rounds are counted
    expect(card({ rof: 2 }, 3).left).toBe(2);
    expect(card({ rof: 2 }, 3, { round: 3, attacks: 1, more: true }).left).toBe(1);
    expect(card({ rof: 2 }, 3, { round: 3, attacks: 2, more: false }).left).toBe(0);
    expect(card({ rof: 2 }, 3, { round: 2, attacks: 2, more: false }).left).toBe(2);
  });

  it('effectiveStatLine says when the wound costs nothing (#550, #612), and names a drug, INT too', () => {
    expect(effectiveStatLine({ effective_stats: { INT: 5, REF: 8, DEX: 6, MOVE: 4, EMP: 5, BODY: 6 }, armor_penalty: 0, wound_state: 'serious', wound_penalty: 0, wound_ignored: true },
      { REF: 8, DEX: 6, MOVE: 4 } as never)).toBe('REF 8 · DEX 6 · MOVE 4 · Seriously Wounded, no penalty');
    const drug_effects = { ...NO_DRUG_EFFECTS, stats: [{ stat: 'INT' as const, value: 2, drug: '[EXAMPLE] Spark' }, { stat: 'REF' as const, value: -3, drug: '[EXAMPLE] Veil', addicted: true as const }] };
    expect(effectiveStatLine({ effective_stats: { INT: 7, REF: 5, DEX: 6, MOVE: 4, EMP: 5, BODY: 6 }, armor_penalty: 0, wound_state: 'full', wound_penalty: 0, drug_effects }, { INT: 5, REF: 8, DEX: 6, MOVE: 4 }))
      .toBe('INT 7 (5, [EXAMPLE] Spark +2) · REF 5 (8, addicted to [EXAMPLE] Veil -3) · DEX 6 · MOVE 4');
  });

  it('effectiveStatLine names the vehicle that is driven, and nothing that lowers the driver (#589)', () => {
    expect(effectiveStatLine({ effective_stats: { INT: 5, REF: 4, DEX: 6, MOVE: 20, EMP: 5, BODY: 6 }, armor_penalty: -2, wound_state: 'mortal', wound_penalty: 0 }, { REF: 6, DEX: 6, MOVE: 5 }, { name: 'Cart' }))
      .toBe('REF 4 (6, armor -2) · DEX 6 · MOVE 20 (Cart)');
  });

  it('effectiveStatLine names the base, the armor penalty and the wound', () => {
    const status: Pick<CombatStatus, 'effective_stats' | 'armor_penalty' | 'wound_state' | 'wound_penalty'> = {
      effective_stats: { INT: 5, REF: 4, DEX: 2, MOVE: 3, EMP: 5, BODY: 6 }, armor_penalty: -4, wound_state: 'serious', wound_penalty: -2,
    };
    expect(effectiveStatLine(status, { REF: 8, DEX: 6, MOVE: 7 }))
      .toBe('REF 4 (8, armor -4) · DEX 2 (6, armor -4) · MOVE 3 (7, armor -4) · Seriously Wounded -2 to Actions');
    expect(effectiveStatLine({ effective_stats: { INT: 5, REF: 8, DEX: 6, MOVE: null, EMP: 5, BODY: 6 }, armor_penalty: 0, wound_state: 'full', wound_penalty: 0 },
      { REF: 8, DEX: 6 })).toBe('REF 8 · DEX 6');
    // #570: only the STAT it lowered names the Black ICE
    const p = { value: 3, source: 'net/ice-0-0' };
    expect(effectiveStatLine({ effective_stats: { INT: 5, REF: 8, DEX: 6, MOVE: 4, EMP: 5, BODY: 6 }, armor_penalty: 0, wound_state: 'full', wound_penalty: 0,
      timed_penalties: [{ ...p, stat: 'MOVE', label: '[EXAMPLE] Scorpion' }] }, { REF: 8, DEX: 6, MOVE: 7 })).toBe('REF 8 · DEX 6 · MOVE 4 (7, [EXAMPLE] Scorpion -3)');
    expect(effectiveStatLine({ effective_stats: { INT: 5, REF: 3, DEX: 6, MOVE: null, EMP: 5, BODY: 6 }, armor_penalty: -2, wound_state: 'full', wound_penalty: 0,
      timed_penalties: [{ ...p, stat: 'REF', label: '[EXAMPLE] Liche' }] }, { REF: 8, DEX: 8 })).toBe('REF 3 (8, [EXAMPLE] Liche -3, armor -2) · DEX 6 (8, armor -2)');
    expect(effectiveStatLine({ effective_stats: { INT: 5, REF: 8, DEX: 6, MOVE: 1, EMP: 5, BODY: 6 }, armor_penalty: 0, wound_state: 'mortal', wound_penalty: -4 },
      { REF: 8, DEX: 6, MOVE: 4 })).toBe('REF 8 · DEX 6 · MOVE 1 (4, Mortally Wounded) · Mortally Wounded -4 to Actions');
  });
});

describe('poolBreakdown (#468)', () => {
  it('prints each applied term when present', () => {
    expect(poolBreakdown({
      d10Roll: 9, stat: 8, skill: 6, modifier: -10,
      applied_modifiers: [
        { source: 'aimed', label: 'Aimed Shot', value: -8 },
        { source: 'situational', label: '[EXAMPLE] Smoke', value: -2 },
      ],
    }, 13)).toBe('1d10(9) + 8 + 6 + Aimed Shot(-8) + [EXAMPLE] Smoke(-2) = 13');
  });

  it('a result without terms keeps the summed modifier', () => {
    expect(poolBreakdown({ d10Roll: 9, stat: 8, skill: 6, modifier: -8 }, 15)).toBe('1d10(9) + 8 + 6 -8 = 15');
    expect(poolBreakdown({ d10Roll: 9, stat: 8, skill: 6, modifier: 0, applied_modifiers: [] }, 23)).toBe('1d10(9) + 8 + 6 = 23');
  });
});

describe('defenseLogText', () => {
  const attack = { hit: false, rollResult: 14, dv: 15, critical: false };

  it('DV defense', () => {
    expect(defenseLogText({ attack, defense: { mode: 'dv', dv: 15 } })).toBe('Defense: DV 15');
  });

  it('dodge and opposed rolls show the pool', () => {
    expect(defenseLogText({ attack, defense: { mode: 'dodge', d10Roll: 4, stat: 8, skill: 3, total: 15 } }))
      .toBe('Dodge: 1d10(4) + 8 + 3 = 15 (DEX + Evasion)');
    expect(defenseLogText({ attack, defense: { mode: 'opposed', d10Roll: 10, explodingD10: 2, stat: 6, skill: 0, total: 18 } }))
      .toBe('Defense: 1d10(10)+crit(2) + 6 + 0 = 18 (DEX + Evasion)');
  });

  it('null without a defense', () => {
    expect(defenseLogText({ attack } as Pick<CombatResult, 'attack' | 'defense'>)).toBeNull();
  });
});

describe('parseNpcDialog', () => {
  const fields: NpcDialogFields = {
    name: ' [EXAMPLE] Goon ', hp: '30', headSp: '7', bodySp: '11', ref: '8', dex: '', body: '6',
    evasion: '4', will: '', move: '', concentration: '', autofire: '', weaponSkill: 'Handgun', weaponSkillLevel: '5', armorPenalty: '', rangedQuality: '', meleeQuality: '', shieldHp: '', cool: '', reputation: '',
  };

  it('COOL and a Reputation for a Facedown (#626); 0 is what nobody entered anyway', () => {
    expect(parseNpcDialog({ ...fields, cool: '6', reputation: ' -4 ' })).toMatchObject({ ok: true, input: { stats: { COOL: 6 }, reputation: -4 } });
    for (const reputation of ['', '0', '-0']) expect(parseNpcDialog({ ...fields, reputation })).toMatchObject({ ok: true, input: expect.not.objectContaining({ reputation: expect.anything() }) });
    for (const reputation of ['11', '-11', '1.5', 'x']) expect(parseNpcDialog({ ...fields, reputation })).toEqual({ ok: false, error: 'Reputation must be a whole number between -10 and 10' });
  });

  it('a shield with its HP (#525); blank is none', () => {
    expect(parseNpcDialog({ ...fields, shieldHp: ' 10 ' })).toMatchObject({ ok: true, input: { shield: { current: 10, max: 10 } } });
    expect((parseNpcDialog(fields) as { input: object }).input).not.toHaveProperty('shield');
    for (const shieldHp of ['0', '101', '-1', 'x']) expect(parseNpcDialog({ ...fields, shieldHp })).toEqual({ ok: false, error: 'Shield HP must be a whole number between 1 and 100' });
  });

  it('WILL, Concentration and Autofire for Suppressive Fire (#523); blank is absent, out of range is refused', () => {
    const r = parseNpcDialog({ ...fields, will: '4', concentration: '0', autofire: '3', move: '' });
    expect(parseNpcDialog({ ...fields, move: '6', weaponSkill: 'Martial Arts (Judo)', weaponSkillLevel: '3' })).toMatchObject({ ok: true, input: { stats: { MOVE: 6 }, skills: { 'Martial Arts (Judo)': 3 } } });
    expect(parseNpcDialog({ ...fields, move: '21' }).ok).toBe(false);
    expect(r).toMatchObject({ ok: true, input: { stats: { WILL: 4 }, skills: { Concentration: 0, Autofire: 3 } } });
    const plain = parseNpcDialog(fields) as { input: { stats: object; skills: object } };
    expect(plain.input.stats).not.toHaveProperty('WILL');
    expect(Object.keys(plain.input.skills)).toEqual(['Evasion', 'Handgun']);
    for (const bad of [{ will: '0' }, { will: '21' }, { concentration: '11' }, { autofire: 'x' }]) expect(parseNpcDialog({ ...fields, ...bad }).ok).toBe(false);
  });

  it('valid fields give the request body (no initiative: the server rolls it); a blank DEX is absent', () => {
    const r = parseNpcDialog(fields);
    expect(r).toEqual({
      ok: true,
      input: {
        name: '[EXAMPLE] Goon', hp_max: 30, stats: { REF: 8, BODY: 6 }, skills: { Evasion: 4, Handgun: 5 },
        armor: { head: { current: 7, max: 7 }, body: { current: 11, max: 11 } },
      },
    });
    if (r.ok) expect(r.input.stats).not.toHaveProperty('DEX');
    expect(r).not.toHaveProperty('initiative');
  });

  it('rejects out-of-bounds values with fixed text', () => {
    expect(parseNpcDialog({ ...fields, ref: '21' })).toEqual({ ok: false, error: 'REF must be a whole number between 1 and 20' });
    expect(parseNpcDialog({ ...fields, bodySp: '51' })).toEqual({ ok: false, error: 'Body SP must be a whole number between 0 and 50' });
    expect(parseNpcDialog({ ...fields, evasion: '11' })).toEqual({ ok: false, error: 'Evasion must be a whole number between 0 and 10' });
    expect(parseNpcDialog({ ...fields, hp: '201' })).toEqual({ ok: false, error: 'Max HP must be a whole number between 1 and 200' });
    expect(parseNpcDialog({ ...fields, name: '  ' })).toEqual({ ok: false, error: 'Name is required' });
    expect(parseNpcDialog({ ...fields, dex: '7.5' })).toEqual({ ok: false, error: 'DEX must be a whole number between 1 and 20' });
    expect(parseNpcDialog({ ...fields, weaponSkillLevel: '' }))
      .toEqual({ ok: false, error: 'Weapon skill level must be a whole number between 0 and 10' });
    expect(parseNpcDialog({ ...fields, weaponSkill: 'Bow' })).toEqual({ ok: false, error: 'Choose a weapon skill from the list' });
  });

  it('#649: armor penalty and weapon qualities are sent only when set', () => {
    const r = parseNpcDialog({ ...fields, armorPenalty: ' -2 ', rangedQuality: 'poor', meleeQuality: 'standard' });
    expect(r.ok && r.input).toMatchObject({ armor_penalty: -2, weapon_quality: { ranged: 'poor' } });
    expect(r.ok && r.input.weapon_quality).not.toHaveProperty('melee');
    const plain = parseNpcDialog({ ...fields, armorPenalty: '0' });
    expect(plain.ok && plain.input).not.toHaveProperty('armor_penalty');
    expect(plain.ok && plain.input).not.toHaveProperty('weapon_quality');
    for (const armorPenalty of ['1', '-11', '-1.5', '--2', '2', 'x', '-']) {
      expect(parseNpcDialog({ ...fields, armorPenalty }))
        .toEqual({ ok: false, error: 'Armor penalty must be a whole number between -10 and 0' });
    }
    expect(parseNpcDialog({ ...fields, meleeQuality: 'legendary' })).toEqual({ ok: false, error: 'Choose a weapon quality from the list' });
  });

  it('no weapon skill and no Evasion give no skills', () => {
    const r = parseNpcDialog({ ...fields, evasion: '', weaponSkill: '', weaponSkillLevel: '99' });
    expect(r.ok && r.input.skills).toEqual({});
  });
});

describe('npcAttackLine (#649)', () => {
  const npc = (extra: Partial<CombatantView>): CombatantView => ({
    stats: { REF: 6, DEX: 7 }, armor_penalty: 0, timed_penalties: [],
    weapons: { ranged: { quality: 'poor', jammed: true }, melee: { quality: 'excellent', jammed: false } }, ...extra,
  }) as CombatantView;

  it('shows the lowered STAT, the quality of the attack kind and its jam', () => {
    expect(npcAttackLine(npc({ armor_penalty: -2 }), 'ranged')).toBe('REF 4 (6, armor -2) · Poor weapon · Jammed');
    expect(npcAttackLine(npc({}), 'melee')).toBe('Excellent weapon');
  });
  it('unarmed attacks show no weapon; nothing to say is an empty line', () => {
    expect(npcAttackLine(npc({ armor_penalty: -2 }), 'brawling')).toBe('DEX 5 (7, armor -2)');
    expect(npcAttackLine(npc({}), 'brawling')).toBe('');
  });
  it('a STAT lowered for an hour is shown with its cause, alone or with the armor (#580)', () => {
    const timed_penalties = [{ stat: 'REF' as const, value: 3, source: 'net/p1', label: '[EXAMPLE] Wither' }];
    expect(npcAttackLine(npc({ timed_penalties }), 'ranged')).toBe('REF 3 (6, [EXAMPLE] Wither -3) · Poor weapon · Jammed');
    expect(npcAttackLine(npc({ timed_penalties, armor_penalty: -2 }), 'ranged')).toContain('REF 1 (6, [EXAMPLE] Wither -3, armor -2)');
    expect(npcAttackLine(npc({ timed_penalties }), 'brawling')).toBe('');
  });
});

describe('rollInitiativeBlocker (#469, A12)', () => {
  it('disabled with a reason without an encounter, when everyone rolled, or when an unrolled row needs REF', () => {
    expect(rollInitiativeBlocker(false, [])).toBe('Start a combat first');
    expect(rollInitiativeBlocker(true, [{ initiative: 12, refMissing: false }])).toBe('Everyone has rolled Initiative');
    expect(rollInitiativeBlocker(true, [{ initiative: null, refMissing: false }, { initiative: null, refMissing: true }]))
      .toBe('REF needed: give every combatant a REF first');
  });
  it('enabled while a row is unrolled and none lacks REF', () => {
    expect(rollInitiativeBlocker(true, [{ initiative: 12, refMissing: false }, { initiative: null, refMissing: false }])).toBeNull();
    // #581: a Defense never rolls
    expect(rollInitiativeBlocker(true, [{ initiative: 12, refMissing: false }, { initiative: null, refMissing: false, defense: true }])).toBe('Everyone has rolled Initiative');
  });
});

describe('Attack form with a resolved exotic (#475)', () => {
  it('a catalog exotic with counterpart damage/skill offers only its kind, its skill and no free damage', () => {
    const facts = weaponRowFacts({ name: SYN_WEAPON_EXOTIC.name }, SYN_WEAPON_EXOTIC);
    expect(facts).toEqual({ quality: 'standard', own: {}, damage: '2d6', skill: 'Handgun', kind: 'ranged', rof: 2 });
    expect(weaponWays(facts.skill, facts.kind)).toEqual(['ranged']);
    expect(weaponAttackSkill('ranged', facts.skill)).toBe('Handgun');
    // CombatPage.tsx: rowDamageMissing = invWeapon.damage === undefined (the free damage input)
    expect(facts.damage === undefined).toBe(false);
  });

  it('a melee exotic (melee_class, no skill) offers melee with Melee Weapon', () => {
    const facts = weaponRowFacts(null, { name: '[EXAMPLE] Glow Knife', type: 'exotic', damage: '1d6', melee_class: 'light' });
    expect(weaponWays(facts.skill, facts.kind)).toEqual(['melee', 'thrown']);
    expect(weaponAttackSkill('melee', facts.skill)).toBe('Melee Weapon');
  });
});

describe('legacyWeaponFacts (#663)', () => {
  const stored = (over: Partial<CharacterWeapon> = {}): CharacterWeapon =>
    ({ name: '[EXAMPLE] Glow Thing', type: 'exotic', damage: '6d6', equipped: true, ...over });
  const row = (over: Partial<Weapon> = {}): Weapon =>
    ({ name: '[EXAMPLE] Glow Thing', type: 'exotic', cost: 60, availability: 'premium', ...over });

  it('an exotic with a melee class and no skill is a melee weapon', () => {
    const facts = legacyWeaponFacts(stored(), row({ damage: '1d6', melee_class: 'light' }));
    expect(facts).toEqual({ type: 'melee', damage: '1d6', rof: 2, range_names: ['[EXAMPLE] Glow Thing'] });
    expect(weaponWays(facts.skill, facts.type)).toEqual(['melee', 'thrown']);
    expect(weaponAttackSkill('melee', facts.skill)).toBe('Melee Weapon');
  });

  it('the damage and skill of the catalog row win over the stored weapon', () => {
    expect(legacyWeaponFacts(stored({ type: 'melee' }), row({ damage: '2d6', skill: 'Handgun' })))
      .toEqual({ type: 'ranged', damage: '2d6', skill: 'Handgun', range_names: ['[EXAMPLE] Glow Thing'] });
  });

  it('without a catalog row the stored damage and type count', () => {
    expect(legacyWeaponFacts(stored({ type: 'ranged' }), undefined)).toEqual({ type: 'ranged', damage: '6d6', range_names: [] });
    expect(legacyWeaponFacts(stored(), undefined)).toEqual({ type: 'exotic', damage: '6d6', range_names: [] });
    expect(legacyWeaponFacts(stored({ damage: '' }), undefined)).toEqual({ type: 'exotic', range_names: [] });
  });

  it('a catalog row without damage is flagged; the stored dice never rescue it', () => {
    expect(legacyWeaponFacts(stored(), row())).toEqual({ type: 'exotic', damage_missing: true, range_names: ['[EXAMPLE] Glow Thing'] });
  });

  it('one that fires only shells can do nothing else (#598)', () => {
    expect(fireModes({ shells: true, shell_only: true })).toEqual(['shell']);
    expect(fireModes({ shells: true })).toEqual(['single', 'shell']);
  });

  it('its card shows the damage, that there is none, or that nobody knows it', () => {
    const card = (facts: LegacyWeaponFacts) => legacyCards([{ name: '[EXAMPLE] A', facts }], { turn_action: null }, null)[0];
    expect(card({ damage: '2d6' })).toMatchObject({ name: '[EXAMPLE] A', info: '2d6', problem: undefined });
    expect(card({ damage_missing: true }).problem).toBe('No damage');
    expect(card({ no_damage: true })).toMatchObject({ info: 'Deals no damage', problem: undefined }); // #598
    expect(card({}).info).toBe('Damage not known');
  });
});

describe('replacement part of a Treatment (#316)', () => {
  it('is sent only for a lost natural part, with a side only where there is one', () => {
    const value = { part: 'medical_grade', side: 'left', bought: true } as const;
    expect(replacementBody({ name: 'Lost Eye' }, 'treatment', false, value)).toEqual(value);
    expect(replacementBody({ name: 'Lost Ear' }, 'treatment', false, value)).toEqual({ part: 'medical_grade', bought: true });
    expect(replacementBody({ name: 'Lost Eye' }, 'quick_fix', false, value)).toBeUndefined();
    expect(replacementBody({ name: 'Lost Eye' }, 'treatment', true, value)).toBeUndefined();
    expect(replacementBody({ name: 'Broken Arm' }, 'treatment', false, value)).toBeUndefined();
    expect(replacementBody({ name: 'Lost Eye', side: 'right' }, 'treatment', false, { part: 'cloned', bought: false })).toEqual({ part: 'cloned', bought: false, side: 'right' }); // #533
  });
  it('says what replaced the part', () => {
    const inj = { name: 'Lost Eye', effect: 'x', body_part: 'head', treated: true } as const;
    expect(replacedText(inj)).toBe('');
    expect(replacedText({ ...inj, replaced_by: 'cloned' })).toBe('; replaced by a cloned part');
    expect(replacedText({ ...inj, replaced_by: 'medical_grade', side: 'left' })).toBe('; replaced by medical-grade cyberware (left)');
  });
});

describe('Aimed Shots (#521)', () => {
  const leg = (more: Partial<ActiveCriticalInjury> = {}) => injury({ name: 'Broken Leg', ...more });

  it('two broken legs are one choice with a count; each treatment finds its own record', () => {
    const open = leg();
    const fixed = leg({ quick_fixed: true });
    const list = [fixed, open, injury({}), leg({ treated: true })];
    expect(treatableChoices(list).map((c) => c.label)).toEqual(['Broken Leg x2 (body, 1 quick-fixed)', 'Broken Ribs (body)']);
    expect(treatableInjury(list, injuryKey(open), 'quick_fix')).toBe(open);
    expect(treatableInjury(list, injuryKey(open), 'treatment')).toBe(fixed);
    expect(treatableChoices([fixed])[0].label).toBe('Broken Leg (body, quick-fixed)');
  });

  it('injuries of two sides are two choices (#533)', () => {
    const list = [leg({ side: 'left' }), leg({ side: 'right' })];
    expect(treatableChoices(list).map((c) => c.label)).toEqual(['Broken Leg (left) (body)', 'Broken Leg (right) (body)']);
    expect(treatableInjury(list, injuryKey(list[1]), 'treatment')).toBe(list[1]);
  });

  it('nothing that is part of an arm, and no grenade, is a held item', () => {
    const you = { kind: 'player', defense_spot: null } as CombatantView;
    const w = { equipped: true, inventory_id: 'a', name: 'Blade' };
    const own = { weapons: [w, { ...w, name: 'Claw', cyberweapon: true }, { ...w, name: 'Bayonet (Rifle)', attached: true }, { ...w, name: 'Bomb', grenade: true }, { ...w, name: 'Spare', equipped: false }], shields: [{ inventory_id: 's', name: 'Popup', equipped: true, held_in: 'Arm' }] };
    expect(heldItems(you, own as unknown as CombatStatus)).toEqual([{ value: 'a', name: 'Blade' }]);
    expect(heldItems({ ...you, defense_spot: 'top' }, own as unknown as CombatStatus)).toEqual([]);
  });

  it('the log says the area, the injury and what fell', () => {
    expect([aimText('body'), aimText('held_item')]).toEqual(['', ' (Aimed Shot, held item)']);
    expect(aimedText({})).toBe('');
    expect(aimedText({ aimed_injury: leg(), dropped: { name: 'Blade' } })).toBe('Critical Injury: Broken Leg (Aimed Shot); Dropped: Blade. Picking it up takes an Action');
    expect(aimedText({ dropped_by_injury: ['Gun', 'Shield'] })).toBe('Drops: Gun, Shield');
  });
});
