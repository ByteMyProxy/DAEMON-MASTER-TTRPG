import { CATALOG_CATEGORIES } from '../types/gamedata.js';
import type { EconomyRow, EncounterRow, RoleAbilityRow, HazardRow, NpcStatBlockRow, Weapon, Armor, Cyberware, CyberwareCategory, CriticalInjuryRecord, Skill, NetrunnerProgram, Gear, Fashion, Ammunition, WeaponAttachment, LifepathEntry, SituationalModifier, NetArchitectureRow, ItemRepairRow, MedicalServiceRow, RangeTableRow, SpecialMoveRow, RoleTemplate, Vehicle, CatalogCategory, CatalogItemMap } from '../types/gamedata.js';

import { CATALOG_VALIDATORS } from './catalogGuards.js';
import { normalizeCriticalInjuries } from './criticalInjuries.js';
import { buildSkillCatalogMap, skillMultiplier } from '../rules/improvement.js';
import type { SkillCatalogMap } from '../rules/improvement.js';

type Snapshot = { [K in CatalogCategory]: CatalogItemMap[K][] };

export type CatalogLoadReport = {
  dropped: Partial<Record<CatalogCategory, number>>;
  hydrated: boolean;
};

/** Keep items that pass the validator; count the rest. Never throws. */
function filterValid<T>(data: unknown, v: (i: unknown) => i is T): { valid: T[]; dropped: number } {
  if (!Array.isArray(data)) {
    console.warn('[GameDataLoader] catalog category is not an array; treating it as empty');
    return { valid: [], dropped: 0 };
  }
  const valid: T[] = [];
  for (const item of data) {
    if (v(item)) valid.push(item);
  }
  return { valid, dropped: data.length - valid.length };
}

function emptySnapshot(): Snapshot {
  return {
    weapons: [], armor: [], cyberware: [], gear: [], fashion: [], programs: [], vehicles: [],
    skills: [], 'critical-injuries': [], ammunition: [], 'weapon-attachments': [], lifepath: [],
    'situational-modifiers': [], 'role-templates': [],
    'net-architecture': [], 'item-repair': [], 'medical-services': [], 'range-table': [], 'special-moves': [], economy: [], hazards: [], 'npc-stat-blocks': [], encounters: [], 'role-abilities': [],
  };
}

function setCategory<K extends CatalogCategory>(next: Snapshot, category: K, raw: unknown): number {
  const input = category === 'critical-injuries' ? normalizeCriticalInjuries(raw) : raw;
  const { valid, dropped } = filterValid(input, CATALOG_VALIDATORS[category]);
  (next as { [P in K]: CatalogItemMap[P][] })[category] = valid;
  return dropped;
}

/** Build a fresh snapshot from own CATALOG_CATEGORIES keys only; unknown/prototype keys are ignored. */
function buildSnapshot(categories: Partial<Record<CatalogCategory, unknown>>): { next: Snapshot; dropped: CatalogLoadReport['dropped'] } {
  const next = emptySnapshot();
  const dropped: CatalogLoadReport['dropped'] = {};
  for (const category of CATALOG_CATEGORIES) {
    if (!Object.prototype.hasOwnProperty.call(categories, category)) continue;
    const count = setCategory(next, category, categories[category]);
    dropped[category] = count;
    // Security: log counts only, never raw items
    if (count > 0) console.warn(`[GameDataLoader] dropped ${count} invalid ${category} item(s)`);
  }
  return { next, dropped };
}

// Starts empty; setCatalogSnapshot() (catalogStore hydration) fills it and sets hydrated.
let snapshot: Snapshot = emptySnapshot();
let report: CatalogLoadReport = { dropped: {}, hydrated: false };
const warnedEmpty = new Set<CatalogCategory>();
// Built lazily from snapshot.skills; reset whenever the snapshot is replaced.
let skillCatalogMap: SkillCatalogMap | null = null;

/** Read a category; an empty read before hydration warns once per category. */
function read<K extends CatalogCategory>(category: K): Snapshot[K] {
  const list = snapshot[category];
  if (list.length === 0 && !report.hydrated && !warnedEmpty.has(category)) {
    warnedEmpty.add(category);
    console.warn(`[GameDataLoader] ${category} read before the catalog was hydrated; returning []`);
  }
  return list;
}

/** Replace (not merge) the catalog snapshot. Invalid items are dropped and counted, never thrown. */
export function setCatalogSnapshot(categories: Partial<Record<CatalogCategory, unknown>>): CatalogLoadReport {
  const { next, dropped } = buildSnapshot(categories);
  snapshot = next;
  skillCatalogMap = null;
  report = { dropped, hydrated: true };
  return report;
}

export function getCatalogReport(): CatalogLoadReport {
  return report;
}

export function getWeapons(): Weapon[] {
  return read('weapons');
}

export function getArmor(): Armor[] {
  return read('armor');
}

export function getCyberware(): Cyberware[] {
  return read('cyberware');
}

export function getCriticalInjuries(): CriticalInjuryRecord[] {
  return read('critical-injuries');
}

export function getSkills(): Skill[] {
  return read('skills');
}

/** Creation cost multiplier from the catalog (`cost_multiplier: 2` => 2, incl. specialisation variants); 1 when unresolved or empty. */
export function getSkillCostMultiplier(name: string): 1 | 2 {
  if (!skillCatalogMap) skillCatalogMap = buildSkillCatalogMap(snapshot.skills);
  return skillMultiplier(skillCatalogMap, name);
}

export function getWeaponByName(name: string): Weapon | undefined {
  return read('weapons').find(w => w.name === name);
}

export function getCyberwareByName(name: string): Cyberware | undefined {
  return read('cyberware').find(c => c.name === name);
}

export function getCyberwareByCategory(category: CyberwareCategory): Cyberware[] {
  return read('cyberware').filter(c => c.type === category);
}

/** Critical injury for a location and 2d6 roll (clamped 2-12). Throws when the table has no such row. */
export function getCriticalInjury(location: 'body' | 'head', roll: number): CriticalInjuryRecord {
  const clamped = Math.max(2, Math.min(12, roll));
  const injury = read('critical-injuries').find(r => r.location === location && r.roll === clamped);
  if (!injury) {
    throw new Error(`No critical injury found for ${location} roll ${roll}`);
  }
  return injury;
}

export function getNetrunnerPrograms(): NetrunnerProgram[] {
  return read('programs');
}

export function getGear(): Gear[] {
  return read('gear');
}

export function getFashion(): Fashion[] {
  return read('fashion');
}

export function getVehicles(): Vehicle[] {
  return read('vehicles');
}

export function getAmmunition(): Ammunition[] {
  return read('ammunition');
}

/** Lifepath rows extracted from the player's Core Rulebook (#260); [] until it is imported. */
export function getLifepath(): LifepathEntry[] {
  return read('lifepath');
}

/**
 * #468: situational roll-modifier rows extracted from the player's Core Rulebook; [] until it is imported. Hand-made
 * template rows (`source === 'template'`, #258) never drive mechanics.
 */
export function getSituationalModifiers(): SituationalModifier[] {
  return read('situational-modifiers').filter(r => r.source !== 'template');
}

/** #484: role templates of the guided creation methods, from the player's Core Rulebook; [] until it is imported. */
export function getRoleTemplates(): RoleTemplate[] {
  return read('role-templates').filter(r => r.source !== 'template');
}

/** #573: difficulty, Lobby and Body rows of NET Architectures, from the player's Core Rulebook; [] until it is imported. */
export function getNetArchitecture(): NetArchitectureRow[] {
  return read('net-architecture').filter(r => r.source !== 'template');
}

/** #556: therapy, install surgery, bodysculpting and mental trauma, from the player's Core Rulebook; [] until it is imported. */
export function getMedicalServices(): MedicalServiceRow[] {
  return read('medical-services').filter(r => r.source !== 'template');
}

/** #519: DV by weapon type and range, from the player's Core Rulebook; [] until it is imported. */
export function getRangeTables(): RangeTableRow[] {
  return read('range-table').filter(r => r.source !== 'template');
}

/** #527: the Martial Arts Special Moves, from the player's Core Rulebook; [] until it is imported. */
export function getSpecialMoves(): SpecialMoveRow[] {
  return read('special-moves').filter(r => r.source !== 'template');
}

/** #616: Lifestyles, housing and what a new character starts with, from the player's Core Rulebook; [] until it is imported. */
export function getEconomy(): EconomyRow[] {
  return read('economy').filter(r => r.source !== 'template');
}

/** #537: what fire, vacuum, electricity, radiation and the like do, from the player's Core Rulebook; [] until it is imported. */
export function getHazards(): HazardRow[] {
  return read('hazards').filter(r => r.source !== 'template');
}

/** #634: the stock opponents, from the player's Core Rulebook; [] until it is imported. */
export function getNpcStatBlocks(): NpcStatBlockRow[] {
  return read('npc-stat-blocks').filter(r => r.source !== 'template');
}

/** #637: the street encounter tables (Core Rulebook PDF p.418-426). */
export function getEncounters(): EncounterRow[] {
  return read('encounters').filter(r => r.source !== 'template');
}

/** #502: Team Members, Backup and the Operator ranks (Core Rulebook PDF p.156-162). */
export function getRoleAbilities(): RoleAbilityRow[] {
  return read('role-abilities').filter(r => r.source !== 'template');
}

/** #495: DV and time of an Item Repair per Price Category, from the player's Core Rulebook; [] until it is imported. */
export function getItemRepair(): ItemRepairRow[] {
  return read('item-repair').filter((r): r is ItemRepairRow => r.source !== 'template' && 'category' in r);
}

export function getWeaponAttachments(): WeaponAttachment[] {
  return read('weapon-attachments');
}

export function getProgramsByType(type: 'booster' | 'defender' | 'attacker' | 'black_ice' | 'cyberdeck' | 'hardware'): NetrunnerProgram[] {
  return read('programs').filter(p => p.type === type);
}

export function getBlackICE(): NetrunnerProgram[] {
  return read('programs').filter(p => p.type === 'black_ice');
}

/** Look up canonical Black ICE stats by ICE type name (case-insensitive). */
export function getBlackICEByType(type: string): NetrunnerProgram | undefined {
  return read('programs').find(
    p => p.type === 'black_ice' && p.name.toLowerCase() === type.toLowerCase()
  );
}

export function getProgramByName(name: string): NetrunnerProgram | undefined {
  return read('programs').find(p => p.name === name);
}
