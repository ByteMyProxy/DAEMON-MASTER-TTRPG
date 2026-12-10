/**
 * #272: request bodies that add or edit an encounter NPC combatant. The accepted fields are listed explicitly
 * (`additionalProperties: false`): `critical_injuries`, `death_save_penalty`, `kind`, `sort`, `encounter_id` and `id`
 * are never accepted, and `npc_id` only when adding. Cross-field checks (hp_current <= hp_max, armor current <= max)
 * run in EncounterService on the merged row. Ajv error text is never shown to the client.
 */
import Ajv from 'ajv';
import { COMBATANT_LIMITS, CPR_STATS, PROTO_NAMES, SKILL_NAME_PATTERN } from '../combat/combatants.js';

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

const COMMON = {
  name: { type: 'string' as const, minLength: 1, maxLength: COMBATANT_LIMITS.name },
  stats: STATS_SCHEMA,
  skills: SKILLS_SCHEMA,
  hp_current: int([0, COMBATANT_LIMITS.hpMax[1]]),
  hp_max: int(COMBATANT_LIMITS.hpMax),
  armor: ARMOR_SCHEMA,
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
  npc_id?: string;
  defeated?: boolean;
}

const ajv = new Ajv();
export const validateNewCombatant = ajv.compile<CombatantInput>(NEW_COMBATANT_SCHEMA);
export const validatePatchCombatant = ajv.compile<CombatantInput>(PATCH_COMBATANT_SCHEMA);
