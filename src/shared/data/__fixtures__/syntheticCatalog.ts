// #255: the synthetic Core catalog that tests use instead of the deleted RTG baseline JSONs.
// Every row is invented. The only real names are the 12 ICE_TYPES Black ICE names (the type enum needs them) and
// 'Cracked Skull' and 'Broken Leg' (CombatService finds both by name for Aimed Shots). Every row passes CATALOG_VALIDATORS
// (syntheticCatalog.test.ts). Test-only: excluded from both tsconfigs and the Docker build context.
import fs from 'fs';
import path from 'path';
import { CATALOG_CATEGORIES, INSTALL_VENUES, PRICE_CATEGORIES, VEHICLE_DAMAGE } from '../../types/gamedata.js';
import type { CatalogCategory, EconomyRow, EncounterRow, HazardRow, HustleRow, MedicalServiceRow, NpcStatBlockRow, RangeTableRow, RoleAbilityRow, SpecialMoveRow } from '../../types/gamedata.js';
import { CYBERPUNK_ROLES } from '../../types/character.js';
import type { CharacterStats } from '../../types/character.js';
import { NET_RATINGS } from '../../types/netrun.js';
import { CHARACTER_STATS } from '../catalogGuards.js';
import { BASIC_SKILLS } from '../creationRules.js';
import { ICE_TYPES } from '../../types/netrun.js';
import type { ICEType } from '../../types/netrun.js';

// ── weapons ──────────────────────────────────────────────────────────────────
export const SYN_WEAPON_MELEE_LIGHT = {
  name: 'Practice Baton', type: 'melee', damage: '1d6', rof: 2, cost: 40, skill: 'Melee Weapon', concealable: true,
  availability: 'costly', quality: 'average', description: 'A padded training baton.',
};
export const SYN_WEAPON_MELEE_MEDIUM = {
  name: 'Practice Cleaver', type: 'melee', damage: '2d6', rof: 2, cost: 60, skill: 'Melee Weapon', concealable: false,
  availability: 'costly', quality: 'average', description: 'A blunt training cleaver.',
};
export const SYN_WEAPON_PISTOL = {
  name: 'Training Sidearm', type: 'ranged', damage: '2d6', rof: 2, magazine: 12, cost: 80, skill: 'Handgun',
  concealable: true, availability: 'costly', quality: 'average', description: 'A low-power training pistol.',
  hands: 1, ammo_type: 'heavy_pistol',
};
/** #475: an invented exotic resolved to SYN_WEAPON_PISTOL. Not in SYNTHETIC_CORE; tests add it where they need it. */
export const SYN_WEAPON_EXOTIC = {
  name: '[EXAMPLE] Glow Repeater', type: 'exotic', damage: '2d6', skill: 'Handgun', rof: 2,
  counterpart: 'Training Sidearm', cost: 120, availability: 'premium', quality: 'average',
  description: 'An invented glowing sidearm that works like the training sidearm.',
};

// ── armor ────────────────────────────────────────────────────────────────────
export const SYN_BODY_ARMOR = {
  name: 'Padded Vest', sp: 7, penalty: 0, covers: ['body'], cost: 90, availability: 'premium', description: 'A quilted vest.',
};
export const SYN_HEAD_ARMOR = {
  name: 'Padded Cap', sp: 7, penalty: 0, covers: ['head'], cost: 90, availability: 'premium', description: 'A quilted cap.',
};
export const SYN_SHIELD = {
  name: 'Riot Board', hp: 10, penalty: 0, covers: ['body'], cost: 110, availability: 'premium', description: 'A plastic board.',
};

// ── cyberware ────────────────────────────────────────────────────────────────
export const SYN_CYBER_FOUNDATION = {
  name: 'Synapse Spine', type: 'neuralware', humanity_loss: '2d6', cost: 450, install: 'clinic', foundational: true,
  slots_provided: 4, description: 'Foundation for synthetic neural options.',
};
export const SYN_CYBER_OPTION = {
  name: 'Reflex Tap', type: 'neuralware', humanity_loss: '1d6', cost: 300, install: 'clinic',
  requires: SYN_CYBER_FOUNDATION.name, slot_cost: 1, description: 'An option for the Synapse Spine.',
};
/** A single-unit item (one install, not a shield or foundation). */
export const SYN_CYBER_SINGLE = {
  name: 'Vitals Tag', type: 'fashionware', humanity_loss: '0', cost: 70, install: 'mall', max_per_character: 1,
  description: 'Shows a vitals readout on the skin.',
};

// ── critical injuries (2d6 rolls 2-12 per location) ──────────────────────────
type Injury = {
  name: string; location: 'body' | 'head'; roll: number; effect: string;
  quick_fix: string; treatment: string; death_save_penalty: number;
};
const inj = (location: 'body' | 'head', roll: number, name: string, quick_fix: string, treatment: string, death_save_penalty: number): Injury =>
  ({ name, location, roll, effect: `Synthetic effect: ${name}.`, quick_fix, treatment, death_save_penalty });

export const SYN_INJURY_BODY_2 = inj('body', 2, 'Shorn Arm', 'N/A', 'Surgery DV17', 1);
export const SYN_INJURY_BODY_3 = inj('body', 3, 'Shorn Hand', 'N/A', 'Surgery DV17', 1);
export const SYN_INJURY_BODY_4 = inj('body', 4, 'Punctured Lung', 'Paramedic DV15', 'Surgery DV15', 1);
export const SYN_INJURY_BODY_5 = inj('body', 5, 'Cracked Ribcage', 'Paramedic DV13', 'Paramedic DV15 or Surgery DV13', 0);
export const SYN_INJURY_BODY_6 = inj('body', 6, 'Snapped Forearm', 'Paramedic DV13', 'Paramedic DV15 or Surgery DV13', 0);
export const SYN_INJURY_BODY_7 = inj('body', 7, 'Lodged Shrapnel', 'First Aid or Paramedic DV13', 'Quick Fix removes Injury Effect permanently', 0);
/** Real name on purpose: an Aimed Shot at a leg gives this injury by its name (#521). */
export const SYN_INJURY_BODY_8 = inj('body', 8, 'Broken Leg', 'Paramedic DV13', 'Paramedic DV15 or Surgery DV13', 0);
export const SYN_INJURY_BODY_9 = inj('body', 9, 'Ripped Tendon', 'First Aid DV10', 'Quick Fix removes Injury Effect permanently', 0);
export const SYN_INJURY_BODY_10 = inj('body', 10, 'Spine Trauma', 'Paramedic DV15', 'Surgery DV15', 1);
export const SYN_INJURY_BODY_11 = inj('body', 11, 'Mashed Knuckles', 'First Aid DV10', 'First Aid or Paramedic DV13', 0);
export const SYN_INJURY_BODY_12 = inj('body', 12, 'Shorn Leg', 'N/A', 'Surgery DV17', 1);

export const SYN_INJURY_HEAD_2 = inj('head', 2, 'Ruined Eye', 'N/A', 'Surgery DV17', 1);
export const SYN_INJURY_HEAD_3 = inj('head', 3, 'Brain Bruise', 'N/A', 'Surgery DV17', 1);
export const SYN_INJURY_HEAD_4 = inj('head', 4, 'Split Jaw', 'Paramedic DV13', 'Paramedic or Surgery DV13', 0);
export const SYN_INJURY_HEAD_5 = inj('head', 5, 'Rattled Brain', 'First Aid DV13', 'Quick Fix removes Injury Effect permanently', 0);
export const SYN_INJURY_HEAD_6 = inj('head', 6, 'Shattered Nose', 'Paramedic DV13', 'Paramedic or Surgery DV13', 0);
/** Same name as the body roll 7 row: the two locations are separate injuries. */
export const SYN_INJURY_HEAD_7 = inj('head', 7, 'Lodged Shrapnel', 'First Aid or Paramedic DV13', 'Quick Fix removes Injury Effect permanently', 0);
export const SYN_INJURY_HEAD_8 = inj('head', 8, 'Neck Strain', 'Paramedic DV13', 'Paramedic or Surgery DV13', 1);
/** Real name on purpose: CombatService's aimed-shot x3 rule matches 'cracked skull' (#259). */
// #532: the multiplier is read from the text, so this one is in the form the app reads
export const SYN_INJURY_CRACKED_SKULL: Injury = {
  ...inj('head', 9, 'Cracked Skull', 'Paramedic DV15', 'Paramedic or Surgery DV15', 1), effect: 'Aimed Shots to your head multiply the damage of this example by 3 instead of 2.',
};
export const SYN_INJURY_HEAD_10 = inj('head', 10, 'Damaged Eardrum', 'Paramedic DV13', 'Surgery DV13', 1);
export const SYN_INJURY_HEAD_11 = inj('head', 11, 'Torn Scalp', 'First Aid DV10', 'First Aid DV10', 0);
export const SYN_INJURY_HEAD_12 = inj('head', 12, 'Clipped Ear', 'N/A', 'Surgery DV17', 1);

/** Body rows in roll order (index 0 = roll 2). */
export const SYN_INJURIES_BODY: readonly Injury[] = [
  SYN_INJURY_BODY_2, SYN_INJURY_BODY_3, SYN_INJURY_BODY_4, SYN_INJURY_BODY_5, SYN_INJURY_BODY_6, SYN_INJURY_BODY_7,
  SYN_INJURY_BODY_8, SYN_INJURY_BODY_9, SYN_INJURY_BODY_10, SYN_INJURY_BODY_11, SYN_INJURY_BODY_12,
];
/** Head rows in roll order (index 0 = roll 2). */
export const SYN_INJURIES_HEAD: readonly Injury[] = [
  SYN_INJURY_HEAD_2, SYN_INJURY_HEAD_3, SYN_INJURY_HEAD_4, SYN_INJURY_HEAD_5, SYN_INJURY_HEAD_6, SYN_INJURY_HEAD_7,
  SYN_INJURY_HEAD_8, SYN_INJURY_CRACKED_SKULL, SYN_INJURY_HEAD_10, SYN_INJURY_HEAD_11, SYN_INJURY_HEAD_12,
];

/** The synthetic row at a location and 2d6 roll (2-12). */
export function synInjury(location: 'body' | 'head', roll: number): Injury {
  const row = (location === 'body' ? SYN_INJURIES_BODY : SYN_INJURIES_HEAD).find(r => r.roll === roll);
  if (!row) throw new Error(`no synthetic ${location} injury at roll ${roll}`);
  return row;
}

// ── programs ─────────────────────────────────────────────────────────────────
export const SYN_PROGRAM_BOOSTER = {
  name: 'Glimmerscan', type: 'booster', class: 'Booster', cost: 120, availability: 'premium', slot_cost: 1,
  stats: { atk: 0, def: 0, rez: 6 }, effect: 'Increases synthetic Pathfinder checks by +3.',
};
export const SYN_PROGRAM_DEFENDER = {
  name: 'Lattice Wall', type: 'defender', class: 'Defender', cost: 160, availability: 'premium', slot_cost: 1,
  stats: { atk: 0, def: 0, rez: 8 }, effect: 'Lowers all brain damage by 2. A synthetic copy works once per Netrun.',
};
export const SYN_PROGRAM_CYBERDECK = {
  name: 'Practice Deck', type: 'cyberdeck', class: 'Cyberdeck', cost: 400, availability: 'premium', slot_cost: 0,
  slots: 6, effect: 'A synthetic training deck.',
};
/** #473: a hardware row (slot_cost 2), for test overrides only (A5); not in SYNTHETIC_CORE. */
export const SYN_PROGRAM_HARDWARE = {
  name: '[EXAMPLE] Signal Booster', type: 'hardware', class: 'Hardware', cost: 100, availability: 'premium', slot_cost: 2,
  effect: 'A synthetic hardware module.',
};
const hardware = (name: string, effect: string, slot_cost = 1) =>
  ({ name: `[EXAMPLE] ${name}`, type: 'hardware', class: 'Hardware', cost: 100, availability: 'premium', slot_cost, effect });
/** #571: one invented piece per effect the app reads, for test overrides only; not in SYNTHETIC_CORE. */
export const SYN_HARDWARE = {
  drive: hardware('Attic', 'This box saves Non-Black ICE test Programs about to be destroyed.', 2),
  lock: hardware('Thumb Pad', 'Locked to one user. Others need a DV 14 Electronics/Security Tech Check.', 2),
  hardened: hardware('Lead Case', 'The deck cannot be disabled by any EMP.'),
  insulated: hardware('Foam Lining', 'The deck cannot catch fire.'),
  barrier: hardware('Anchor', 'Immune to whatever makes its user Jack Out.', 2),
  range: hardware('Long Cable', 'Reaches an access point 11m away.'),
};
/** Dual-damage attacker: 4d6 vs Black ICE, 2d6 vs other programs. */
export const SYN_PROGRAM_ATTACKER_DUAL = {
  name: 'Spikefork', type: 'attacker', class: 'Anti-Program Attacker', cost: 140, availability: 'premium', slot_cost: 1,
  stats: { atk: 1, def: 0, rez: 0 },
  effect: 'Deals 4d6 REZ to a Black ICE Program, or 2d6 REZ to a Non-Black ICE Program',
};
/** Simple-damage attacker: 3d6 to any program. */
export const SYN_PROGRAM_ATTACKER_SIMPLE = {
  name: 'Needlecast', type: 'attacker', class: 'Anti-Program Attacker', cost: 90, availability: 'costly', slot_cost: 1,
  stats: { atk: 1, def: 0, rez: 0 }, effect: 'Deals 3d6 damage to a Program',
};
/** Attacker whose effect has no damage dice. */
export const SYN_PROGRAM_ATTACKER_NODAMAGE = {
  name: 'Dullhex', type: 'attacker', class: 'Anti-Program Attacker', cost: 70, availability: 'costly', slot_cost: 1,
  stats: { atk: 0, def: 0, rez: 0 }, effect: 'Lowers target DEF by 1',
};

type IceStats = { per: number; spd: number; atk: number; def: number; rez: number };
// Invented stats (PER/SPD/ATK/DEF 0-20, REZ 1-100); only the type names are real.
const ICE_STATS: Record<ICEType, IceStats> = {
  raven: { per: 5, spd: 3, atk: 2, def: 3, rez: 12 },
  wisp: { per: 3, spd: 5, atk: 3, def: 1, rez: 13 },
  scorpion: { per: 2, spd: 7, atk: 4, def: 3, rez: 18 },
  asp: { per: 3, spd: 5, atk: 5, def: 2, rez: 16 },
  hellhound: { per: 5, spd: 5, atk: 7, def: 5, rez: 22 },
  skunk: { per: 3, spd: 3, atk: 2, def: 3, rez: 9 },
  liche: { per: 7, spd: 1, atk: 7, def: 4, rez: 26 },
  kraken: { per: 5, spd: 3, atk: 9, def: 7, rez: 31 },
  giant: { per: 1, spd: 3, atk: 9, def: 5, rez: 28 },
  sabertooth: { per: 7, spd: 5, atk: 7, def: 6, rez: 27 },
  killer: { per: 3, spd: 9, atk: 7, def: 8, rez: 21 },
  dragon: { per: 7, spd: 5, atk: 7, def: 9, rez: 32 },
};

type IceRow = {
  name: string; type: 'black_ice'; class: string; cost: number; availability: string; slot_cost: number;
  stats: IceStats; effect: string;
};
const capitalise = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

/** Invented dice of the ICE that hunts programs. */
const PREY_DICE: Partial<Record<ICEType, string>> = { killer: '2d6', sabertooth: '3d6', dragon: '3d10' };

/** One Black ICE row per ICE_TYPES entry: name = capitalised type, slot_cost 2. */
export const SYN_ICE: Readonly<Record<ICEType, IceRow>> = Object.fromEntries(ICE_TYPES.map((t, i) => [t, {
  name: capitalise(t), type: 'black_ice', class: PREY_DICE[t] ? 'Anti-Program Black ICE' : 'Anti-Personnel Black ICE', cost: 500 + i * 50, availability: 'expensive',
  slot_cost: 2, stats: ICE_STATS[t], effect: PREY_DICE[t] ? `Deals ${PREY_DICE[t]} damage to a Program.` : `Synthetic ${capitalise(t)} effect.`,
}])) as Record<ICEType, IceRow>;

/** A Black ICE row's stats in world-state node form (`rez: { current, max }`). */
export function synIceNodeStats(t: ICEType): { per: number; spd: number; atk: number; def: number; rez: { current: number; max: number } } {
  const s = SYN_ICE[t].stats;
  return { per: s.per, spd: s.spd, atk: s.atk, def: s.def, rez: { current: s.rez, max: s.rez } };
}

// ── skills ───────────────────────────────────────────────────────────────────
export const SYN_SKILL_X2 = {
  name: 'Zero-G Grappling', stat: 'DEX', category: 'fighting', description: 'A synthetic (x2) skill.', cost_multiplier: 2,
};
export const SYN_SKILL_X1 = {
  name: 'Signal Reading', stat: 'INT', category: 'awareness', description: 'A synthetic ordinary skill. At a Base 10 it is new. At a Base 14 it is good. At a Base 18 it is a legend.',
};
/** #499: one more per category whose linked STAT differs from the ones above. */
export const SYN_SKILL_BODY = { name: 'Crate Hauling', stat: 'BODY', category: 'body', description: 'A synthetic body skill.' };
export const SYN_SKILL_EDUCATION = { name: 'Tide Tables', stat: 'INT', category: 'education', description: 'A synthetic education skill.' };
export const SYN_SKILL_SOCIAL = { name: 'Small Talk', stat: 'EMP', category: 'social', description: 'A synthetic social skill.' };

// ── the rest ─────────────────────────────────────────────────────────────────
export const SYN_GEAR = {
  name: 'Pocket Lamp', category: 'Tools', cost: 20, availability: 'everyday', description: 'A small synthetic lamp.',
};
export const SYN_GEAR_2 = {
  name: 'Fold Ladder', category: 'Tools', cost: 50, availability: 'costly', description: 'A synthetic folding ladder.',
};
export const SYN_FASHION = {
  name: 'Plain Weave Top', category: 'Top', style: 'Plain Weave', cost: 20, availability: 'everyday',
};
/** #473: for test overrides only (A5); not in SYNTHETIC_CORE. */
export const SYN_FASHION_JACKET = {
  name: 'Plain Weave Jacket', category: 'Jacket', style: 'Plain Weave', cost: 20, availability: 'everyday',
};
export const SYN_FASHION_2 = {
  name: 'Plain Weave Footwear', category: 'Footwear', style: 'Plain Weave', cost: 20, availability: 'everyday',
};
export const SYN_AMMO = {
  name: 'Practice Rounds', cost: 10, cost_unit: 'per_10_units', availability: 'cheap', compatible_ammo_types: ['bullet'],
  effect: 'Synthetic rounds with no special effect.',
};
/** #474: for test overrides only; not in SYNTHETIC_CORE. Invented rows. */
export const SYN_AMMO_MIXED = {
  name: '[EXAMPLE] Flash Canister', cost: 50, cost_unit: 'per_10_units', availability: 'costly',
  compatible_ammo_types: ['bullet', 'grenade'], effect: 'An invented mixed-type ammunition row.',
};
export const SYN_AMMO_GRENADE = {
  name: '[EXAMPLE] Smoke Shell', cost: 30, cost_unit: 'per_unit', availability: 'costly',
  compatible_ammo_types: ['grenade'], effect: 'An invented one-at-a-time ammunition row.',
};
export const SYN_AMMO_UNTYPED = {
  name: '[EXAMPLE] Blank Lot', cost: 5, cost_unit: 'per_10_units', availability: 'costly',
  compatible_ammo_types: [], effect: 'An invented ammunition row with no type.',
};
/** An `ammunition` override replaces the whole category, so it starts with SYN_AMMO (A8). */
export const SYN_AMMO_OVERRIDE = [SYN_AMMO, SYN_AMMO_MIXED, SYN_AMMO_GRENADE, SYN_AMMO_UNTYPED];
export const SYN_ATTACHMENT = {
  name: 'Rail Clip', cost: 100, availability: 'premium', slot_cost: 1, eligible_weapons: ['all_ranged'],
  prevents_concealment: false, effect: 'A synthetic attachment.',
};
export const SYN_VEHICLE = {
  name: 'Delivery Scooter', category: 'Bike', cost: 500, availability: 'luxury', seats: 1, description: 'A synthetic scooter.',
};
/** One complete d6 lifepath table (rolls 1-6). */
export const SYN_LIFEPATH = [1, 2, 3, 4, 5, 6].map(r => ({
  table: 'synthetic_origin', table_label: 'Synthetic Origin', die: 6, roll_min: r, roll_max: r, result: `Synthetic origin ${r}`,
}));

/** #468: invented situational roll-modifier rows (never the book's table). */
export const SYN_SITUATIONAL = [
  { name: '[EXAMPLE] Synthetic Haze', value: -1 },
  { name: '[EXAMPLE] Synthetic Glare', value: -2 },
  { name: '[EXAMPLE] Synthetic Tremor', value: -4, description: 'An invented condition.' },
];

/**
 * #484: an invented STAT template per role (never the book's numbers): a counter through 2-8, shifted per roll and role,
 * so two neighbouring rows never share a value in a column.
 */
const SYN_ROLE_STATS = CYBERPUNK_ROLES.map((role, r) => ({
  name: `${role} STAT template`, role, kind: 'stats' as const,
  rows: Array.from({ length: 10 }, (_, n) =>
    Object.fromEntries(CHARACTER_STATS.map((s, i) => [s, 2 + ((n + r + i) % 7)])) as unknown as CharacterStats),
}));
/** #485: an invented skill list per role: the Basic Skills at 3 and seven [EXAMPLE] skills at 5. */
const SYN_ROLE_SKILLS = CYBERPUNK_ROLES.map((role) => ({
  name: `${role} skill template`, role, kind: 'skills' as const,
  skills: [
    ...BASIC_SKILLS.map((s) => ({ name: s.name, level: 3 })),
    ...Array.from({ length: 7 }, (_, n) => ({ name: `[EXAMPLE] Drill ${n + 1}`, level: 5 })),
  ],
}));
/** #486: preset Humanity Loss of SYN_CYBER_FOUNDATION and SYN_CYBER_OPTION together. */
export const SYN_KIT_LOSS = 7 + 3;
/** #486: an invented starting kit per role from the synthetic rows: one pick-one weapon, and one outfit item no row lists. */
const SYN_ROLE_KITS = CYBERPUNK_ROLES.flatMap((role) => [
  { name: `${role} starting weapons`, role, kind: 'kit-weapons' as const, text: 'Training Sidearm or Practice Cleaver Padded Vest Body Armor (SP7) Padded Cap Head Armor (SP7)' },
  { name: `${role} starting outfit`, role, kind: 'kit-outfit' as const, text: 'Pocket Lamp x2 Lucky Coin Fold Ladder Plain Weave: Top x2, Footwear' },
  { name: `${role} starting cyberware`, role, kind: 'kit-cyberware' as const, text: 'Reflex Tap Synapse Spine', humanity_loss: SYN_KIT_LOSS },
]);
export const SYN_ROLE_TEMPLATES = [...SYN_ROLE_STATS, ...SYN_ROLE_SKILLS, ...SYN_ROLE_KITS];
/** The kit choices of every synthetic role: the sidearm. */
export const SYN_KIT_CHOICES = { weapons: [0], outfit: [], cyberware: [] };

/**
 * #573: invented NET Architecture tables (never the book's): the DVs are odd, the texts name synthetic things only in the
 * printed form (`Password DVn`, `File DVn`, `Control Node DVn`, Black ICE with an optional `xN`).
 */
export const SYN_NET_DV = { basic: 5, standard: 9, uncommon: 13, advanced: 17 } as const;
const SYN_NET_BODY = ['Skunk x2', 'Raven, Killer', 'File', 'Password', 'Wisp', 'Control Node', 'Asp', 'File'];
/** #582: invented Defenses in the printed form of the three tables; their weapons are synthetic catalog rows. */
export const SYN_DEFENSES = [
  {
    name: '[EXAMPLE] Walker', kind: 'active' as const, trigger: 'Somebody enters the example hall', data: '5 MOVE•18HP',
    description: 'An invented walker. Equipped with 2 of the following: • Training Sidearm with 3 Practice Rounds • Practice Cleaver • Observation camera DV11 Electronics/Security Tech to counter in 1 minute',
  },
  {
    name: '[EXAMPLE] Swarm', kind: 'active' as const, trigger: 'Somebody enters the example hall', data: '7 MOVE•12HP',
    description: 'An invented swarm that works as if wielding a Practice Cleaver. DV7 Electronics/Security Tech to counter in 1 minute',
  },
  {
    name: '[EXAMPLE] Fixed Gun', kind: 'emplaced' as const, trigger: 'Somebody enters the example hall', data: 'Combat Number 11•21HP',
    description: 'An invented gun. Equipped with 1 of the following: • Training Sidearm with 6 Practice Rounds DV11 Electronics/Security Tech to counter in 1 minute',
  },
  {
    name: '[EXAMPLE] Sticky Floor', kind: 'environmental' as const, data: '9HP•Perception DV13 to spot',
    description: 'An invented floor that holds whoever steps on it. DV7 Electronics/Security Tech to counter in 1 minute',
  },
];
/** #585: invented prices. A Defense at DV11 or DV7 can be bought; the bands cover 2 to 13 floors. */
export const SYN_NET_PRICES = [
  { name: '[EXAMPLE] 2 to 5 floors', kind: 'price-floors' as const, min_floors: 2, max_floors: 5, portable: true, cost: 70, max_control_nodes: 1 },
  { name: '[EXAMPLE] 6 to 13 floors', kind: 'price-floors' as const, min_floors: 6, max_floors: 13, portable: false, cost: 90 },
  ...[[5, 20], [9, 40], [13, 60]].map(([dv, cost]) => ({ name: `[EXAMPLE] feature DV${dv}`, kind: 'price-feature' as const, dv, cost })),
  ...[[7, 110], [11, 220]].map(([dv, cost]) => ({ name: `[EXAMPLE] defense DV${dv}`, kind: 'price-defense' as const, dv, cost })),
];
export const SYN_NET_ARCHITECTURE = [
  ...NET_RATINGS.map((rating, i) => ({
    name: `${rating} NET Architecture`, kind: 'difficulty' as const, rating, dv: SYN_NET_DV[rating], rank: 2 * i + 1,
    ...(i > 0 ? { risky_rank: i } : {}),
  })),
  ...['File DV3', 'Password DV5', 'Control Node DV3', 'Raven', 'Asp', 'Skunk'].map((text, i) => ({
    name: `Lobby floor, roll ${i + 1}`, kind: 'lobby' as const, roll: i + 1, text,
  })),
  ...NET_RATINGS.flatMap((rating) => Array.from({ length: 16 }, (_, i) => {
    const text = SYN_NET_BODY[i % SYN_NET_BODY.length];
    return {
      name: `${rating} floor, roll ${i + 3}`, kind: 'body' as const, rating, roll: i + 3,
      text: /^(File|Password|Control Node)$/.test(text) ? `${text} DV${SYN_NET_DV[rating]}` : text,
    };
  })),
  ...SYN_DEFENSES,
  ...SYN_NET_PRICES,
];

/** #495: invented DVs and hours; the last one grows with the price. */
export const SYN_ITEM_REPAIR = PRICE_CATEGORIES.map((category, i) => ({
  name: `[EXAMPLE] ${category} repair`, category, dv: 8 + i, hours: 2 + 2 * i, ...(category === 'super_luxury' ? { per_eb: 5000 } : {}),
}));

/** #588: invented DVs and hours. */
export const SYN_VEHICLE_REPAIR = VEHICLE_DAMAGE.map((damage, i) => ({ name: `[EXAMPLE] ${damage} vehicle repair`, damage, dv: 10 + 2 * i, hours: 4 + 30 * i }));

/** #556: invented prices, DVs and dice. */
export const SYN_MEDICAL: readonly MedicalServiceRow[] = [
  ...([['addiction', 910, 11, 410], ['standard', 420, 12, 90, '3d6'], ['extreme', 930, 14, 430, '5d6']] as const).map(([therapy, cost, dv, materials, dice]): MedicalServiceRow => ({
    name: `[EXAMPLE] ${therapy} therapy`, kind: 'therapy', therapy, cost, dv, materials, ...(dice ? { dice } : {}),
  })),
  ...INSTALL_VENUES.map((venue, i): MedicalServiceRow => ({ name: `[EXAMPLE] ${venue} installation`, kind: 'install', venue, cost: 70 + 300 * i, dv: 9 + 3 * i })),
  { name: '[EXAMPLE] standard bodysculpting', kind: 'bodysculpt', sculpt: 'standard', venue: 'clinic', cost: 440, dv: 12, materials: 80 },
  { name: '[EXAMPLE] exotic bodysculpting', kind: 'bodysculpt', sculpt: 'exotic', venue: 'hospital', cost: 940, dv: 14, materials: 440, humanity_loss: '3d6' },
  ...[1, 2, 3, 4].map((n): MedicalServiceRow => ({ name: `[EXAMPLE] trauma ${n}`, kind: 'trauma', description: '[EXAMPLE] a bad day', humanity_loss: `${n}d6` })),
  // #542
  { name: '[EXAMPLE] Team Doctor', kind: 'team', count: 1, combat_number: 9, sp: 6, hp: 17, move: 3, body: 3, medtech: true, carries: ['Cryopump', 'Riot Board'], skills: ['First Aid', 'Paramedic'] },
  { name: '[EXAMPLE] Team Guard', kind: 'team', count: 2, combat_number: 12, sp: 9, hp: 27, move: 5, body: 5, carries: ['Training Sidearm'], skills: [] },
  { name: '[EXAMPLE] arrival', kind: 'team-call', sides: 6 },
];

/** #519: invented DVs, one band of 10 m/yds each, starting at 0; two bands out of reach at the end. */
export const SYN_RANGE_DVS = [1, 2, 5, 7, 9, 10, 11, 12, 13, 14, 15, 16, 17, 20, 27, 29, 40] as const;
const SYN_BANDS = [...SYN_RANGE_DVS, null, null].map((dv, i) => ({ from: 10 * i, to: 10 * i + 9, dv }));
export const SYN_RANGE_TABLE: readonly RangeTableRow[] = [
  ...['Sidearm', 'Pistol', 'Rifle', 'Launching Tube'].map((weapon): RangeTableRow => ({ name: `[EXAMPLE] ${weapon} range`, mode: 'single', weapon, bands: SYN_BANDS })),
  { name: '[EXAMPLE] Rifle autofire range', mode: 'autofire', weapon: 'Rifle', bands: SYN_BANDS.slice(8, 12).map((b, i) => ({ ...b, from: 10 * i, to: 10 * i + 9 })) },
];
/** #527: invented numbers; the injuries are the synthetic ones. */
/** #537: invented numbers. */
export const SYN_HAZARDS: readonly HazardRow[] = [
  { name: 'Fire (Mild)', kind: 'fire', intensity: 'mild', damage: 3 },
  { name: 'Fire (Strong)', kind: 'fire', intensity: 'strong', damage: 5 },
  { name: 'Fire (Deadly)', kind: 'fire', intensity: 'deadly', damage: 7 },
  { name: 'Vacuum', kind: 'vacuum', dice: '1d4' },
  { name: 'Electrocution', kind: 'electrocution', dice: '4d4' },
  { name: 'Radiation (Hot Zone)', kind: 'radiation', zone: 'hot', as: 'mild' },
  { name: 'Radiation (Extremely Hot Zone)', kind: 'radiation', zone: 'extreme', as: 'deadly' },
  { name: 'Exposure', kind: 'exposure', dice: '1d4' },
  { name: 'Falling', kind: 'fall', edge_dv: 11, from: 8, per: 8, dice: '1d4', landing_dv: 12, cyberleg_limit: 24 },
  { name: 'Poison (Mild)', kind: 'poison', intensity: 'mild', dv: 9, dice: '1d4' },
  { name: 'Poison (Strong)', kind: 'poison', intensity: 'strong', dv: 12, dice: '2d4' },
  { name: 'Poison (Deadly)', kind: 'poison', intensity: 'deadly', dv: 14, dice: '3d4' },
  { name: 'Drug (Mild)', kind: 'drug', intensity: 'mild', dv: 9, effect: '[EXAMPLE] Giggles' },
  { name: 'Drug (Strong)', kind: 'drug', intensity: 'strong', dv: 12, effect: '[EXAMPLE] Tells secrets' },
  { name: 'Drug (Deadly)', kind: 'drug', intensity: 'deadly', dv: 14, effect: '[EXAMPLE] Sees colors' },
  { name: 'Ramming', kind: 'ram', dice: '5d4', dodge_dv: 11, injury: SYN_INJURIES_HEAD[6].name }, // #591
];

export const SYN_SPECIAL_MOVES: readonly SpecialMoveRow[] = [
  { name: 'Armor Breaking Combination', move: 'armor_breaking', form: 'Karate', dv: 12, ablate: 3 },
  { name: 'Bone Breaking Strike', move: 'bone_breaking', form: 'Karate', requires: { stat: 'WILL', min: 4 }, injury: SYN_INJURIES_BODY[0].name, head_injury: 'Cracked Skull' },
  { name: 'Counter Throw', move: 'counter_throw', form: 'Judo', dv: 11 },
  { name: 'Grab Escape', move: 'grab_escape', form: 'Judo', dv: 13, injury: SYN_INJURIES_BODY[1].name },
  { name: 'Pressure Point Strike', move: 'pressure_point', form: 'Taekwondo', requires: { stat: 'WILL', min: 5 }, injury: SYN_INJURIES_BODY[2].name, head_injury: SYN_INJURIES_HEAD[0].name },
  { name: 'Flying Kick', move: 'flying_kick', form: 'Taekwondo', requires: { stat: 'MOVE', min: 4 }, moved: 3, reach: 2 },
];
/** #622: the only Role with a hustle table here. */
export const SYN_HUSTLE_SOLO: HustleRow = {
  name: 'Hustle (Solo)', kind: 'hustle', role: 'Solo', bands: [{ from: 1, to: 3 }, { from: 4, to: 8 }, { from: 9, to: 10 }],
  results: Array.from({ length: 6 }, (_, i) => ({ text: `[EXAMPLE] Guarded ${i + 1} crates.`, pay: i === 1 ? [0, 0, 9] : [6 * i + 6, 6 * i + 36, 6 * i + 66] })),
};
/** #616: invented tiers, homes and prices. */
export const SYN_ECONOMY: readonly EconomyRow[] = [
  { name: '[EXAMPLE] Dry Rations', kind: 'lifestyle', description: '[EXAMPLE] One film a month.', cost: 70 },
  { name: '[EXAMPLE] Canteen', kind: 'lifestyle', description: '[EXAMPLE] A bar at the weekend.', cost: 210 },
  { name: '[EXAMPLE] Bistro', kind: 'lifestyle', description: '[EXAMPLE] A concert a month.', cost: 440 },
  { name: '[EXAMPLE] Doorway', kind: 'housing', rent: null, price: null },
  { name: '[EXAMPLE] Bunk', kind: 'housing', rent: 330, price: null },
  { name: '[EXAMPLE] Shed', kind: 'housing', rent: 660, price: 9100 },
  { name: '[EXAMPLE] Loft', kind: 'housing', rent: 4200 },
  { name: '[EXAMPLE] Company Flat', kind: 'housing', rent: null, price: null, corporate: true },
  { name: '[EXAMPLE] Company House', kind: 'housing', rent: null, price: 77_000, corporate: true },
  { name: '[EXAMPLE] everyone else starts', kind: 'start', who: 'everyone', housing: '[EXAMPLE] Shed', lifestyle: '[EXAMPLE] Dry Rations' },
  { name: '[EXAMPLE] an Exec starts', kind: 'start', who: 'exec', housing: '[EXAMPLE] Company Flat', lifestyle: '[EXAMPLE] Bistro' },
  { name: '[EXAMPLE] corporate home, rank 3', kind: 'corporate-home', rank: 3, homes: ['[EXAMPLE] Company Flat'] },
  { name: '[EXAMPLE] corporate home, rank 6', kind: 'corporate-home', rank: 6, homes: ['[EXAMPLE] Company House', '[EXAMPLE] Loft'] },
  { name: '[EXAMPLE] Operator 1-3', kind: 'operator', from: 1, to: 3, reach: 'costly', haggle_percent: 7 },
  { name: '[EXAMPLE] Operator 4-5', kind: 'operator', from: 4, to: 5, reach: 'expensive' },
  { name: '[EXAMPLE] Operator 6-8', kind: 'operator', from: 6, to: 8, night_market: true },
  { name: '[EXAMPLE] Operator 9-10', kind: 'operator', from: 9, to: 10, reach: 'super_luxury', haggle_percent: 23 },
  // #620: goods 1-6; the shelves hold rows of the synthetic catalog only where a test puts them there
  ...['Lamps', 'Books', 'Blades', 'Chrome', 'Hats', 'Tents'].flatMap((goods, i): EconomyRow[] => [
    { name: `[EXAMPLE] ${goods}`, kind: 'market-type', roll: i + 1, description: `[EXAMPLE] About ${goods.toLowerCase()}.` },
    { name: `[EXAMPLE] shelf: ${goods}`, kind: 'market-stock', goods: `[EXAMPLE] ${goods}`, entries: Array.from({ length: 20 }, (_, k) => ({ from: 5 * k + 1, to: 5 * k + 5, text: `[EXAMPLE] ${goods} ${k + 1} 35eb (Costly)` })) },
  ]),
  { name: '[EXAMPLE] Easy crates', kind: 'job-pay', danger: 'easy', description: '[EXAMPLE] A dog.', pay: 310 },
  { name: '[EXAMPLE] Typical crates', kind: 'job-pay', danger: 'typical', description: '[EXAMPLE] Two dogs.', pay: 620 },
  { name: '[EXAMPLE] Dangerous crates', kind: 'job-pay', danger: 'dangerous', description: '[EXAMPLE] Ten dogs.', pay: 1430 },
  SYN_HUSTLE_SOLO,
  // #607: the standard prices of the practice weapons above
  { name: '[EXAMPLE] quality at 40', kind: 'weapon-quality', cost: 40, poor: 15, excellent: 90 },
  { name: '[EXAMPLE] quality at 80', kind: 'weapon-quality', cost: 80, poor: 25, excellent: 620 },
  // #592: bands and upgrades over the practice vehicles below
  { name: '[EXAMPLE] motorpool 1-3', kind: 'motorpool', from: 1, to: 3, vehicles: ['Delivery Scooter', 'Pedal Groundcar'] },
  { name: '[EXAMPLE] motorpool 4-10', kind: 'motorpool', from: 4, to: 10, vehicles: ['Barge'] },
  { name: 'Brass Horn', kind: 'vehicle-upgrade', rank: 1, fits: ['all'], cost: 1000, availability: 'very_expensive', description: '[EXAMPLE] A loud horn.', repeat: {} },
  { name: 'Strong Frame', kind: 'vehicle-upgrade', rank: 1, fits: ['all'], except: ['bike'], cost: 1000, availability: 'very_expensive', description: '[EXAMPLE] A heavy frame.' },
  { name: 'Roof Crane', kind: 'vehicle-upgrade', rank: 6, fits: ['land', 'sea'], except: ['bike'], requires: { upgrade: 'Strong Frame' }, cost: 5000, availability: 'luxury', description: '[EXAMPLE] A crane.' },
  { name: '[EXAMPLE] Rickshaw', kind: 'service', cost: 25 },
  { name: '[EXAMPLE] Guide, Per Hour', kind: 'service', cost: 130, per: 'hour' },
  { name: 'Therapy ([EXAMPLE])', kind: 'service', cost: 410 },
  { name: 'Trauma Team (Silver), [EXAMPLE]', kind: 'service', cost: 85, per: 'month' },
  { name: 'Trauma Team (Executive), [EXAMPLE]', kind: 'service', cost: 145, per: 'month' },
  { name: '[EXAMPLE] Ward DV12', kind: 'service', cost: 60, treatment_dv: 12 },
  { name: '[EXAMPLE] Ward DV16', kind: 'service', cost: 240, treatment_dv: 16 },
  { name: '[EXAMPLE] Cot, Per Night', kind: 'service', cost: 90, per: 'night', bed: true },
];
/** A distance at which every synthetic weapon type has this DV. */
export function atDv(dv: number): number {
  const i = (SYN_RANGE_DVS as readonly number[]).indexOf(dv);
  if (i < 0) throw new Error(`no synthetic band has DV${dv}`);
  return 10 * i + 3;
}

/** #634: invented opponents, one per tier plus a Netrunner; the last has EMP 0, the second prints what armor leaves of its STATs. */
export const SYN_STAT_BLOCKS: readonly NpcStatBlockRow[] = [
  {
    name: 'Dock Rowdy', tier: 'mook', stats: { INT: 3, REF: 5, DEX: 4, TECH: 2, COOL: 5, WILL: 3, MOVE: 6, BODY: 7, EMP: 2 }, hp: 26,
    armor: { name: 'Padded Vest', head: 0, body: 7 }, weapons: [{ name: 'Poor Quality Training Sidearm', damage: '2d6' }, { name: 'Practice Baton', damage: '1d6' }],
    skill_bases: [{ name: 'Zero-G Grappling', base: 9 }, { name: 'Signal Reading', base: 6 }, { name: 'Small Talk', base: 2 }, { name: 'Crate Hauling', base: 11 }],
    gear: 'Practice Rounds x20, Pocket Lamp',
  },
  {
    name: 'Rust Captain', tier: 'lieutenant', stats: { INT: 4, REF: 8, DEX: 7, TECH: 3, COOL: 6, WILL: 5, MOVE: 5, BODY: 6, EMP: 4 }, armor_penalty: -2, hp: 41,
    armor: { name: 'Padded Vest', head: 12, body: 11 }, weapons: [{ name: 'Practice Cleaver', damage: '2d6' }, { name: 'Training Sidearm', damage: '2d6' }],
    skill_bases: [{ name: 'Zero-G Grappling', base: 12 }, { name: 'Tide Tables (Your Home)', base: 9 }], shield_hp: 12,
    gear: 'Practice Rounds x30, Riot Shield (12 HP) Fold Ladder, Pocket Lamp',
  },
  {
    name: 'Wire Ghost', tier: 'lieutenant', stats: { INT: 7, REF: 4, DEX: 5, TECH: 6, COOL: 4, WILL: 4, MOVE: 5, BODY: 3, EMP: 5 }, hp: 25,
    armor: { name: 'Padded Vest', head: 7, body: 7 }, weapons: [{ name: 'Training Sidearm', damage: '2d6' }],
    skill_bases: [{ name: 'Signal Reading', base: 13 }, { name: 'Tide Tables', base: 9 }], role: 'Netrunner', role_ability_rank: 5,
    programs: ['Spikefork', 'Lattice Wall'], gear: 'Practice Rounds x10, Practice Deck, Pocket Lamp',
  },
  {
    name: 'Glass Twin', tier: 'mini_boss', stats: { INT: 5, REF: 8, DEX: 8, TECH: 4, COOL: 6, WILL: 6, MOVE: 7, BODY: 5, EMP: 6 }, hp: 38,
    armor: { name: 'Padded Vest', head: 9, body: 9 }, weapons: [{ name: 'Practice Cleaver', damage: '2d6' }],
    skill_bases: [{ name: 'Zero-G Grappling', base: 14 }, { name: 'Signal Reading', base: 11 }], role: 'Nomad', role_ability_rank: 3,
    gear: 'Practice Rounds x40, Incendiary Lamp x2, Fold Ladder',
  },
  {
    name: 'Tall Order', tier: 'boss', stats: { INT: 4, REF: 7, DEX: 8, TECH: 5, COOL: 5, WILL: 8, MOVE: 6, BODY: 11, EMP: 0 }, hp: 57,
    armor: { name: 'Hidden Plating', head: 13, body: 13 }, weapons: [{ name: 'Claw Arm', damage: '4d6' }, { name: 'Practice Cleaver', damage: '2d6' }],
    skill_bases: [{ name: 'Zero-G Grappling', base: 17 }, { name: 'Small Talk', base: 1 }, { name: 'Tide Tables', base: 3 }],
    gear: 'Practice Rounds x90, Fold Ladder',
  },
];

/** #637: three whole tables of invented entries: with and without a roll, two sides, somebody else from the table, a fixed number and shares. */
export const SYN_ENCOUNTERS: readonly EncounterRow[] = [
  {
    name: 'Daytime 1-60: [EXAMPLE] Kite Sellers', table: 'daytime', from: 1, to: 60, title: '[EXAMPLE] Kite Sellers', text: '[EXAMPLE] A number of kite sellers equal to the Players. Roll 1d10. 1-4, they sell. 5-10, a porter shouts at them.',
    groups: [{ block: 'Dock Rowdys', name: 'Kite Sellers', size: { per_player: 1 }, changes: [{ kind: 'remove', item: 'Practice Baton' }] }, { block: 'Rust Captain', name: 'Porter', size: { count: 1 }, on: 5 }],
    follow_up: { outcomes: [{ from: 1, to: 4, text: 'they sell.' }, { from: 5, to: 10, text: 'a porter shouts at them.' }] },
  },
  { name: 'Daytime 61-100: [EXAMPLE] Fog', table: 'daytime', from: 61, to: 100, title: '[EXAMPLE] Fog', text: '[EXAMPLE] Fog, and nobody in it.' },
  {
    name: 'Evening 1-100: [EXAMPLE] Boat Race', table: 'evening', from: 1, to: 100, title: '[EXAMPLE] Boat Race', text: '[EXAMPLE] Each side has a number of rowers equal to half the Players (Minimum 2).',
    sides: 2, groups: [{ block: 'Dock Rowdys', name: 'Rowers', size: { per_player: 0.5, at_least: 2 } }],
  },
  {
    name: 'Midnight 1-99: [EXAMPLE] Lantern Walk', table: 'midnight', from: 1, to: 99, title: '[EXAMPLE] Lantern Walk', text: '[EXAMPLE] 6 walkers, and whoever they meet.',
    groups: [{ block: 'Glass Twins', name: 'Walkers', size: { count: 6 } }, { reroll: true, name: 'Whoever' }],
  },
  { name: 'Midnight 100: [EXAMPLE] Moonrise', table: 'midnight', from: 100, to: 100, title: '[EXAMPLE] Moonrise', text: '[EXAMPLE] A tall figure.', groups: [{ block: 'Tall Order', size: { count: 1 } }] },
];

const mate = (n: number): Extract<RoleAbilityRow, { kind: 'team-member' }>['stats'][number] => ({ INT: n, REF: 9 - n, DEX: 4, TECH: 5, COOL: n, WILL: 3, MOVE: 6, BODY: 7, EMP: 2 });
/** #502: two classes of Team Members (one with a Role Ability), and all ten ranks of Backup and of Operator, with every kind of deal. */
export const SYN_ROLE_ABILITIES: readonly RoleAbilityRow[] = [
  { name: 'Company Gardener', kind: 'team-member', job: '[EXAMPLE] Waters the roof.', cover: '[EXAMPLE] Florist', stats: [1, 2, 3, 4, 5, 6].map(mate), skills: [{ name: 'Tide Tables', level: 3 }, { name: 'Small Talk', level: 5 }], cyberware: ['Example Eye'], gear: ['Practice Baton', 'Fold Ladder'] },
  { name: 'Company Lamplighter', kind: 'team-member', job: '[EXAMPLE] Keeps the lamps lit.', stats: [6, 5, 4, 3, 2, 1].map(mate), skills: [{ name: 'Small Talk', level: 3 }], cyberware: ['Example Eye'], gear: ['Practice Cleaver'], role: 'Tech', role_ability_rank: 3 },
  { name: '[EXAMPLE] Harbor Wardens', kind: 'backup', from: 1, to: 6, count: 3, combat_number: 7, sp: 4, hp: 22, move: 3, body: 3, text: '[EXAMPLE] Three wardens in a rowing boat. They carry Practice Batons.' },
  { name: '[EXAMPLE] Night Ferry', kind: 'backup', from: 7, to: 10, count: 2, combat_number: 12, sp: 9, hp: 33, move: 5, body: 5, text: '[EXAMPLE] They come in pairs, with Training Sidearms.', skills: ['Small Talk', 'Tide Tables'] },
  { name: 'Operator Rank 1-2', kind: 'operator', from: 1, to: 2, contacts: '[EXAMPLE] The harbor master', haggle: '[EXAMPLE] A little cheaper.', deal: { type: 'percent', percent: 7 }, grease: '[EXAMPLE] You know the docks.' },
  { name: 'Operator Rank 3-5', kind: 'operator', from: 3, to: 5, contacts: '[EXAMPLE] The ferry guild', haggle: '[EXAMPLE] One more for free.', deal: { type: 'extra_item', per: 8 }, grease: '[EXAMPLE] You know other docks.', grease_gain: { cultures: 2, language_level: 3 } },
  { name: 'Operator Rank 6', kind: 'operator', from: 6, to: 6, contacts: '[EXAMPLE] The lighthouse', haggle: '[EXAMPLE] More pay.', deal: { type: 'job_pay', percent: 15 }, grease: '[EXAMPLE] You know the ships.' },
  { name: 'Operator Rank 7-9', kind: 'operator', from: 7, to: 9, contacts: '[EXAMPLE] The admiral', haggle: '[EXAMPLE] Pay later.', deal: { type: 'half_later', categories: ['luxury'], months: 2 }, grease: '[EXAMPLE] You know the sea.' },
  { name: 'Operator Rank 10', kind: 'operator', from: 10, to: 10, contacts: '[EXAMPLE] The tide', haggle: '[EXAMPLE] Much more pay.', deal: { type: 'job_pay', percent: 90, dangerous: true }, grease: '[EXAMPLE] You know everybody.' },
  { name: 'Single Passenger', kind: 'impact', audience: 'single', dv: 7 },
  { name: 'Small Boatload', kind: 'impact', audience: 'small', dv: 11, up_to: 4 },
  { name: 'Huge Harbor', kind: 'impact', audience: 'huge', dv: 16 },
  // invented costs; Precision 2 a step, not the book's
  { name: 'Hard Shell', kind: 'awareness', ability: 'deflection', cost: 5, max: 2 },
  { name: 'Steady Wings', kind: 'awareness', ability: 'fumble', cost: 3, max: 1 },
  { name: 'Early Bird', kind: 'awareness', ability: 'initiative', cost: 1 },
  { name: 'Sharp Beak', kind: 'awareness', ability: 'precision', cost: 2, max: 4 },
  { name: 'Soft Spot', kind: 'awareness', ability: 'weakness', cost: 1 },
  { name: 'Owl Eyes', kind: 'awareness', ability: 'detection', cost: 1 },
];

/** The whole synthetic Core catalog. No category is empty. */
export const SYNTHETIC_CORE: Readonly<Record<CatalogCategory, readonly unknown[]>> = {
  weapons: [SYN_WEAPON_MELEE_LIGHT, SYN_WEAPON_MELEE_MEDIUM, SYN_WEAPON_PISTOL],
  armor: [SYN_BODY_ARMOR, SYN_HEAD_ARMOR, SYN_SHIELD],
  cyberware: [SYN_CYBER_FOUNDATION, SYN_CYBER_OPTION, SYN_CYBER_SINGLE],
  gear: [SYN_GEAR, SYN_GEAR_2],
  fashion: [SYN_FASHION, SYN_FASHION_2],
  programs: [
    SYN_PROGRAM_BOOSTER, SYN_PROGRAM_DEFENDER, SYN_PROGRAM_CYBERDECK,
    SYN_PROGRAM_ATTACKER_DUAL, SYN_PROGRAM_ATTACKER_SIMPLE, SYN_PROGRAM_ATTACKER_NODAMAGE,
    ...ICE_TYPES.map(t => SYN_ICE[t]),
  ],
  vehicles: [SYN_VEHICLE],
  skills: [SYN_SKILL_X2, SYN_SKILL_X1, SYN_SKILL_BODY, SYN_SKILL_EDUCATION, SYN_SKILL_SOCIAL],
  'critical-injuries': [...SYN_INJURIES_BODY, ...SYN_INJURIES_HEAD],
  ammunition: [SYN_AMMO],
  'weapon-attachments': [SYN_ATTACHMENT],
  lifepath: SYN_LIFEPATH,
  'situational-modifiers': SYN_SITUATIONAL,
  'role-templates': SYN_ROLE_TEMPLATES,
  'net-architecture': SYN_NET_ARCHITECTURE,
  'item-repair': [...SYN_ITEM_REPAIR, ...SYN_VEHICLE_REPAIR],
  'medical-services': SYN_MEDICAL,
  'range-table': SYN_RANGE_TABLE,
  'special-moves': SYN_SPECIAL_MOVES,
  economy: SYN_ECONOMY,
  hazards: SYN_HAZARDS,
  'npc-stat-blocks': SYN_STAT_BLOCKS,
  encounters: SYN_ENCOUNTERS,
  'role-abilities': SYN_ROLE_ABILITIES,
};

/** Catalog item key (`<category>:<lowercase name>`) of a synthetic row, as GameDataService.getItemByKey reads it. */
export function synKey(category: CatalogCategory, row: { name: string }): string {
  return `${category}:${row.name.toLowerCase()}`;
}

const CORE_FILE = 'cyberpunk-red.json';

function inside(root: string, p: string): boolean {
  return p === root || p.startsWith(root + path.sep);
}

/** Nearest existing entry at or above p (lstat: symlinks count as existing, dangling ones too). */
function nearestExisting(p: string): string {
  let cur = p;
  for (;;) {
    try {
      fs.lstatSync(cur);
      return cur;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
    }
    const parent = path.dirname(cur);
    if (parent === cur) throw new Error('writeSyntheticCore: no existing ancestor');
    cur = parent;
  }
}

/**
 * Write `<expansionsDir>/cyberpunk-red.json` holding SYNTHETIC_CORE; an override replaces that one category.
 * SEC (#255 S3): only ever writes inside realpath(DAEMON_TEST_ROOT), checked lexically and through the nearest
 * existing ancestor before any mkdir; a symlinked (or dangling) target file is refused and the write is `wx`.
 * Returns the written file path.
 */
export function writeSyntheticCore(expansionsDir: string, overrides: Partial<Record<CatalogCategory, readonly unknown[]>> = {}): string {
  const data: Record<string, unknown> = {};
  const meta: Record<string, { status: 'success'; count: number }> = {};
  for (const cat of CATALOG_CATEGORIES) {
    const rows = overrides[cat] ?? SYNTHETIC_CORE[cat];
    if (rows.length === 0) throw new Error(`writeSyntheticCore: override for ${cat} is empty`);
    data[cat] = rows;
    meta[cat] = { status: 'success', count: rows.length };
  }
  // 1. The only accepted root: never cwd or os.tmpdir().
  const rootEnv = process.env.DAEMON_TEST_ROOT;
  if (!rootEnv) throw new Error('writeSyntheticCore: DAEMON_TEST_ROOT is unset');
  const root = fs.realpathSync(rootEnv);
  // 2. Lexical containment.
  const target = path.resolve(expansionsDir); // nosemgrep: path-join-resolve-traversal -- test-only helper; contained by the inside(root, ...) checks below (lexical, nearest existing ancestor, post-mkdir) before any fs change (#255 S3)
  if (!inside(root, target)) throw new Error('writeSyntheticCore: target is outside the test root');
  // 3. Real containment of the nearest existing ancestor (realpathSync throws on a dangling link).
  const existing = nearestExisting(target);
  let realExisting: string;
  try {
    realExisting = fs.realpathSync(existing);
  } catch {
    throw new Error('writeSyntheticCore: an ancestor of the target does not resolve');
  }
  if (!inside(root, realExisting)) throw new Error('writeSyntheticCore: target resolves outside the test root');
  // 4. Create, then re-check where it resolves.
  fs.mkdirSync(target, { recursive: true });
  if (!inside(root, fs.realpathSync(target))) throw new Error('writeSyntheticCore: target resolves outside the test root');
  // 5. Never follow a link at the file itself.
  const file = path.join(target, CORE_FILE); // nosemgrep: path-join-resolve-traversal -- target was verified inside DAEMON_TEST_ROOT above; CORE_FILE is a constant and the leaf is lstat-checked and written with 'wx' (#255 S3)
  try {
    const st = fs.lstatSync(file);
    if (st.isSymbolicLink() || !st.isFile()) throw new Error('writeSyntheticCore: refusing a non-regular cyberpunk-red.json');
    fs.unlinkSync(file);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
  }

  fs.writeFileSync(file, JSON.stringify({ extraction_metadata: meta, ...data }), { flag: 'wx' });
  return file;
}
/** #540: for test overrides only. Invented numbers in the shape of the printed texts. */
export const SYN_PUMP = {
  name: 'Chill Case', category: 'Medical', cost: 900, availability: 'very_expensive',
  description: '[EXAMPLE] Targets no longer roll any Death Saves for up to a day. Whoever is in it is considered to be behind a piece of cover that has 9 HP. It has only 2 charges. Refueling a Chill Case costs 40eb (Example) per charge. Somebody who is not a Medtech cannot operate it.',
};
export const SYN_TANK = {
  name: 'Chill Vat', category: 'Medical', cost: 900, availability: 'very_expensive',
  description: '[EXAMPLE] With a DV12 Medical Tech Check it holds one person. They heal at double the normal rate. Whoever is in it is considered to be behind a piece of cover that has 20 HP. Somebody who is not a Medtech cannot operate it.',
};
