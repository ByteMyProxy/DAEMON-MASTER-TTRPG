/**
 * Pure CombatPage helpers (no React), so the page logic is testable without a component harness.
 * Rules come from `@shared/combat/rules` (shared with CombatService).
 */
import {
  brawlingDamageDice, hasCyberarm, injuryEffectActive, martialArtsDamageDice, parseTreatmentOptions,
  stabilizationDv, woundState,
} from '@shared/combat/rules';
import type { AttackKind, TreatmentKind, TreatmentOption } from '@shared/combat/rules';
import type { ActiveCriticalInjury, CharacterWeapon, CyberpunkCharacter } from '@shared/types/character';
import type { CriticalInjuryRecord } from '@shared/types/gamedata';
import type { ArmorSpChange, CombatStatus } from '@shared/types/combat';

export const ATTACK_KIND_LABELS: Readonly<Record<AttackKind, string>> = {
  ranged: 'Ranged',
  melee: 'Melee Weapon',
  martial_arts: 'Martial Arts',
  brawling: 'Brawling (unarmed)',
};

/** Attack kind implied by a catalog weapon `skill`. */
export function weaponAttackKind(skill: string | undefined): AttackKind {
  if (skill === 'Melee Weapon') return 'melee';
  if (skill === 'Brawling') return 'brawling';
  return 'ranged';
}

/**
 * Attack kinds a weapon allows. A known skill decides; without one the weapon type does (RAW: "Melee weapons use the
 * Melee Weapon Skill to attack"; "Exotic Weapons: Melee or Ranged"), and exotic or unknown offers both.
 */
export function weaponAttackKinds(skill: string | undefined, type: CharacterWeapon['type'] | undefined): AttackKind[] {
  if (skill !== undefined) return [weaponAttackKind(skill)];
  if (type === 'melee') return ['melee'];
  if (type === 'ranged') return ['ranged'];
  return ['ranged', 'melee'];
}

/** Skill for a weapon attack: the catalog skill, else Melee Weapon for melee; null when the player must choose. */
export function weaponAttackSkill(kind: AttackKind, catalogSkill: string | undefined): string | null {
  if (catalogSkill !== undefined) return catalogSkill;
  return kind === 'melee' ? 'Melee Weapon' : null;
}

/** RAW Weapon Skills of ranged weapons (Core Rulebook weapon tables); Autofire replaces them only for Autofire. */
export const RANGED_WEAPON_SKILLS = ['Archery', 'Handgun', 'Heavy Weapons', 'Shoulder Arms'] as const;

/** Each RAW ranged weapon skill with the character's level; 0 when the character lacks it (RAW: STAT + 1d10). */
export function rangedSkillChoices(character: CyberpunkCharacter): { name: string; level: number }[] {
  return RANGED_WEAPON_SKILLS.map((name) => ({ name, level: skillLevel(character, name) ?? 0 }));
}

export const WEAPON_SKILL_UNKNOWN_TEXT =
  'This weapon is not in the current catalog, so its skill is unknown. Choose the skill to attack with.';
export const WEAPON_SKILL_UNLISTED_TEXT = "This weapon's catalog entry lists no skill. Choose the skill to attack with.";

/** Fixed text shown when a weapon's skill is unknown: the catalog row lists none, or the weapon is not in the catalog. */
export function weaponSkillNotice(hasCatalogRow: boolean): string {
  return hasCatalogRow ? WEAPON_SKILL_UNLISTED_TEXT : WEAPON_SKILL_UNKNOWN_TEXT;
}

/** Melee Weapon, Brawling and Martial Arts are DEX skills; ranged attacks use REF. */
export function attackStatName(kind: AttackKind): 'DEX' | 'REF' {
  return kind === 'ranged' ? 'REF' : 'DEX';
}

/** Level of the character skill with this name (case-insensitive, trimmed), or undefined. */
export function skillLevel(character: CyberpunkCharacter, name: string): number | undefined {
  const wanted = name.trim().toLowerCase();
  const found = (character.skills ?? []).find(
    (s) => typeof s?.name === 'string' && s.name.trim().toLowerCase() === wanted,
  );
  return typeof found?.level === 'number' ? found.level : undefined;
}

/** Highest level among `Martial Arts` and `Martial Arts (<form>)` skills; 0 when none. */
export function martialArtsLevel(character: CyberpunkCharacter): number {
  let best = 0;
  for (const s of character.skills ?? []) {
    if (typeof s?.name !== 'string' || typeof s.level !== 'number') continue;
    const n = s.name.trim().toLowerCase();
    if ((n === 'martial arts' || n.startsWith('martial arts (')) && s.level > best) best = s.level;
  }
  return best;
}

/**
 * Selectable attack kinds: the selected weapon's own kind (none without a weapon), unarmed Brawling,
 * and Martial Arts only when the character has the skill. A ranged weapon cannot be used in melee, so
 * only possible combinations are offered.
 */
export function attackKindOptions(
  weaponSkill: string | undefined,
  hasWeapon: boolean,
  martialArts: number,
  weaponType?: CharacterWeapon['type'],
): AttackKind[] {
  const kinds: AttackKind[] = hasWeapon ? weaponAttackKinds(weaponSkill, weaponType) : [];
  if (!kinds.includes('brawling')) kinds.push('brawling');
  if (martialArts >= 1) kinds.push('martial_arts');
  return kinds;
}

/** BODY-based damage for Brawling / Martial Arts (null for weapon attacks). */
export function bodyDamageDice(kind: AttackKind, character: CyberpunkCharacter): string | null {
  const body = typeof character.stats?.BODY === 'number' ? character.stats.BODY : Number.NaN;
  if (kind === 'brawling') return brawlingDamageDice(body, hasCyberarm(character));
  if (kind === 'martial_arts') return martialArtsDamageDice(body);
  return null;
}

export function hasActiveCrackedSkull(injuries: readonly ActiveCriticalInjury[]): boolean {
  return injuries.some(
    (i) => i.body_part === 'head' && typeof i.name === 'string' && i.name.toLowerCase() === 'cracked skull' && injuryEffectActive(i),
  );
}

// ── Wounds ──────────────────────────────────────────────────────────────────

const WOUND_LABELS = {
  full: 'Full Health',
  light: 'Lightly Wounded',
  serious: 'Seriously Wounded',
  mortal: 'Mortally Wounded',
} as const;

export function woundLabel(current: number, max: number): (typeof WOUND_LABELS)[keyof typeof WOUND_LABELS] {
  return WOUND_LABELS[woundState(current, max)];
}

/** Badge for Seriously (less than half HP, rounded up) and Mortally Wounded; null otherwise. */
export function getWoundBadge(current: number, max: number): { label: string; cls: string } | null {
  const ws = woundState(current, max);
  if (ws === 'mortal') return { label: 'MORTALLY WOUNDED', cls: 'border-danger text-danger' };
  if (ws === 'serious') return { label: 'SERIOUSLY WOUNDED', cls: 'border-warning text-warning' };
  return null;
}

/** Stabilization DV for the current wound state; null at full HP (nothing to stabilize). */
export function stabilizeDvFor(current: number, max: number): number | null {
  const ws = woundState(current, max);
  return ws === 'full' ? null : stabilizationDv[ws];
}

// ── Critical injuries ───────────────────────────────────────────────────────

export type InjuryStatus = 'active' | 'quick-fixed' | 'treated';

export function injuryStatus(injury: ActiveCriticalInjury): InjuryStatus {
  if (injury.treated) return 'treated';
  if (!injuryEffectActive(injury)) return 'quick-fixed';
  return 'active';
}

export function injuryKey(injury: Pick<ActiveCriticalInjury, 'name' | 'body_part'>): string {
  return `${injury.body_part}:${injury.name}`;
}

/** Stored table text for the kind; old saves without it fall back to the catalog row (same location + name). */
export function treatmentText(
  injury: ActiveCriticalInjury,
  kind: TreatmentKind,
  catalog: readonly CriticalInjuryRecord[],
): string | undefined {
  const stored = injury[kind];
  if (typeof stored === 'string') return stored;
  const row = catalog.find((r) => r.location === injury.body_part && r.name === injury.name);
  return typeof row?.[kind] === 'string' ? row[kind] : undefined;
}

export type TreatChoice =
  | { ok: true; options: TreatmentOption[] }
  | { ok: false; reason: string; raw?: string };

/** What the Treat form may offer for this injury and kind, or why it is disabled. */
export function treatmentChoice(
  injury: ActiveCriticalInjury,
  kind: TreatmentKind,
  catalog: readonly CriticalInjuryRecord[],
): TreatChoice {
  if (injury.treated) return { ok: false, reason: 'Already treated' };
  if (kind === 'quick_fix' && injury.quick_fixed) {
    return { ok: false, reason: 'Already quick-fixed: the effect returns after a Rest' };
  }
  const text = treatmentText(injury, kind, catalog);
  const parsed = parseTreatmentOptions(text);
  if (parsed === 'N/A') {
    return { ok: false, reason: kind === 'quick_fix' ? 'No Quick Fix for this injury' : 'No Treatment for this injury' };
  }
  if (parsed === 'permanent' && kind === 'treatment') {
    return { ok: false, reason: 'A Quick Fix heals this injury permanently' };
  }
  if (parsed === null || parsed === 'permanent') {
    return { ok: false, reason: 'Treatment text not machine-readable: use a manual roll', raw: text };
  }
  return { ok: true, options: parsed };
}

export function formatTreatmentOptions(options: readonly TreatmentOption[]): string {
  return options.map((o) => `${o.skill} DV${o.dv}`).join(' / ');
}

/**
 * Text after a location's SP (#270): the source name, "no armor" when the inventory has no armor source and the SP is
 * 0, else null (world-state mode with no source: SP only).
 */
export function armorSourceLabel(
  sp: { current: number; max: number },
  source: CombatStatus['armor']['head_source'],
  sources: CombatStatus['armor']['sources'],
): string | null {
  if (source) return source.name;
  if (Array.isArray(sources) && sources.length === 0 && sp.current === 0 && sp.max === 0) return 'no armor';
  return null;
}

/** "Name before → after" per row that recovered SP on a rest (#270). */
export function formatArmorRecovered(changes: readonly ArmorSpChange[]): string {
  return changes.map((c) => `${c.name} ${c.sp_before} → ${c.sp_after}`).join(', ');
}

/** Largest repair-armor amount the server accepts (#270: integer 1-50). */
export const MAX_REPAIR_AMOUNT = 50;

/** Repair amount input: blank -> undefined (full repair), an integer 1-50 -> it, anything else -> null (refused). */
export function parseRepairAmount(text: string): number | undefined | null {
  const trimmed = text.trim();
  if (trimmed === '') return undefined;
  const n = Number(trimmed);
  return Number.isInteger(n) && n >= 1 && n <= MAX_REPAIR_AMOUNT ? n : null;
}
