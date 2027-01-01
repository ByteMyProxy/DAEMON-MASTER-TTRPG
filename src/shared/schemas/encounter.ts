/**
 * #272: request bodies that add or edit an encounter NPC combatant. The accepted fields are listed explicitly
 * (`additionalProperties: false`): `critical_injuries`, `death_save_penalty`, `kind`, `sort`, `encounter_id` and `id`
 * are never accepted, nor is a weapon jam (#649: only an attack sets it), and `npc_id` only when adding. Cross-field checks (hp_current <= hp_max, armor current <= max)
 * run in EncounterService on the merged row. Ajv error text is never shown to the client.
 */
import Ajv from 'ajv';
import { COMBATANT_LIMITS, CPR_STATS, PROTO_NAMES, SKILL_NAME_PATTERN } from '../combat/combatants.js';
import { ARMOR_PENALTY_RANGE, WEAPON_QUALITIES } from '../combat/derivedStats.js';
import type { WeaponQuality } from '../combat/derivedStats.js';
import { FACEDOWN_LIMITS } from '../combat/facedown.js';
import { VEHICLE_LIMITS } from '../data/catalogGuards.js';
import { NPC_SHIELD_HP } from '../combat/shield.js';

const UUID_PATTERN = '^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$';

const int = (range: readonly [number, number]) => ({ type: 'integer' as const, minimum: range[0], maximum: range[1] });

const STATS_SCHEMA = {
  type: 'object' as const,
  properties: Object.fromEntries(CPR_STATS.map((s) => [s, int(COMBATANT_LIMITS.stat)])),
  additionalProperties: false,
};

const SKILLS_SCHEMA = {
  type: 'object' as const,
  maxProperties: COMBATANT_LIMITS.skills,
  propertyNames: { type: 'string' as const, pattern: SKILL_NAME_PATTERN, not: { enum: [...PROTO_NAMES] } },
  additionalProperties: int(COMBATANT_LIMITS.skill),
};

const SP_SCHEMA = {
  type: 'object' as const,
  required: ['current', 'max'],
  properties: { current: int(COMBATANT_LIMITS.sp), max: int(COMBATANT_LIMITS.sp) },
  additionalProperties: false,
};

const ARMOR_SCHEMA = {
  type: 'object' as const,
  properties: { head: SP_SCHEMA, body: SP_SCHEMA },
  additionalProperties: false,
};

const QUALITY_SCHEMA = { type: 'string' as const, enum: [...WEAPON_QUALITIES] };

const WEAPON_QUALITY_SCHEMA = {
  type: 'object' as const,
  minProperties: 1,
  properties: { ranged: QUALITY_SCHEMA, melee: QUALITY_SCHEMA },
  additionalProperties: false,
};

const COMMON = {
  name: { type: 'string' as const, minLength: 1, maxLength: COMBATANT_LIMITS.name },
  stats: STATS_SCHEMA,
  skills: SKILLS_SCHEMA,
  // #590: up to what a vehicle can have; EncounterService holds everybody else to COMBATANT_LIMITS
  hp_current: int([0, VEHICLE_LIMITS.sdp.max]),
  hp_max: int([COMBATANT_LIMITS.hpMax[0], VEHICLE_LIMITS.sdp.max]),
  armor: ARMOR_SCHEMA,
  weapon_quality: WEAPON_QUALITY_SCHEMA,
  armor_penalty: int(ARMOR_PENALTY_RANGE),
  reputation: { ...int(FACEDOWN_LIMITS.reputation), nullable: true },
  shield: {
    type: 'object' as const,
    nullable: true,
    required: ['current', 'max'],
    properties: { current: int([0, NPC_SHIELD_HP[1]]), max: int(NPC_SHIELD_HP) },
    additionalProperties: false,
  },
};

export const NEW_COMBATANT_SCHEMA = {
  type: 'object' as const,
  required: ['name'],
  properties: { ...COMMON, npc_id: { type: 'string' as const, pattern: UUID_PATTERN } },
  additionalProperties: false,
};

export const PATCH_COMBATANT_SCHEMA = {
  type: 'object' as const,
  minProperties: 1,
  properties: { ...COMMON, defeated: { type: 'boolean' as const } },
  additionalProperties: false,
};

export interface CombatantInput {
  name?: string;
  stats?: Record<string, number>;
  skills?: Record<string, number>;
  hp_current?: number;
  hp_max?: number;
  armor?: { head?: { current: number; max: number }; body?: { current: number; max: number } };
  /** #649: quality of the NPC's ranged and melee weapon; an absent kind keeps its stored value (standard when new). */
  weapon_quality?: { ranged?: WeaponQuality; melee?: WeaponQuality };
  /** #649: the worst worn-armor penalty (-10..0), when the NPC's STATs do not already include it. */
  armor_penalty?: number;
  /** #525: the HP of the NPC's shield; null: none. Whether it is in hand is a matter of Actions (`setShield`). */
  shield?: { current: number; max: number } | null;
  /** #626: signed, a Reputation for cowardice is negative; null: nobody entered one, which counts as 0. */
  reputation?: number | null;
  npc_id?: string;
  defeated?: boolean;
}

const ajv = new Ajv();
export const validateNewCombatant = ajv.compile<CombatantInput>(NEW_COMBATANT_SCHEMA);
export const validatePatchCombatant = ajv.compile<CombatantInput>(PATCH_COMBATANT_SCHEMA);
