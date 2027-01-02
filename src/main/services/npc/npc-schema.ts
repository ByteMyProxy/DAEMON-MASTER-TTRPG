import Ajv from 'ajv';
import { CYBERPUNK_ROLES } from '../../../shared/types/character.js';
import { NPC_BLOCK_LIMITS } from '../../../shared/data/catalogGuards.js';
import { NPC_RANK_MAX, NPC_RANK_MIN } from '../../../shared/data/npcRole.js';

export const npcCreateSchema = {
  type: 'object',
  required: ['name', 'relationship', 'first_met'],
  additionalProperties: false,
  properties: {
    name:               { type: 'string', minLength: 1, maxLength: 100 },
    relationship:       { type: 'string', enum: ['friendly','neutral','hostile','allied','enemy'] },
    attitude_score:     { type: 'integer', minimum: -10, maximum: 10 },
    organization:       { type: ['string', 'null'], maxLength: 100 },
    position:           { type: ['string', 'null'], maxLength: 100 },
    role:               { type: ['string', 'null'], enum: [...CYBERPUNK_ROLES, null] },
    role_ability_rank:  { type: ['integer', 'null'], minimum: NPC_RANK_MIN, maximum: NPC_RANK_MAX },
    first_met:          { type: 'string', minLength: 1, maxLength: 100 },
    last_interaction:   { type: ['string', 'null'] },
    backstory:          { type: ['string', 'null'], maxLength: 2000 },
    personality_traits: { type: ['array', 'null'], items: { type: 'string', maxLength: 50 }, maxItems: 10 },
    plot_hooks:         { type: ['array', 'null'], items: { type: 'string', maxLength: 200 }, maxItems: 20 },
    favors_owed:        { type: 'integer', minimum: -99, maximum: 99 },
    notes:              { type: ['string', 'null'], maxLength: 2000 },
    stats:              { type: ['object', 'null'], additionalProperties: { type: 'number' }, maxProperties: 20 },
    skills:             { type: ['object', 'null'], additionalProperties: { type: 'number' }, maxProperties: 40 },
    created_by:         { type: 'string', enum: ['ai','player','manual'] },
    tags:               { type: ['array', 'null'], items: { type: 'string', maxLength: 50 }, maxItems: 20 },
    pinned:             { type: 'boolean' },
    fan:                { type: 'boolean' },
  },
} as const;

/** #634: a stat block by name, only when the NPC is made; the server looks the numbers up. */
const npcFromBlockSchema = { ...npcCreateSchema, properties: { ...npcCreateSchema.properties, from_block: { type: 'string', minLength: 1, maxLength: NPC_BLOCK_LIMITS.name } } } as const;

// All fields optional on PATCH
export const npcUpdateSchema = { ...npcCreateSchema, required: [] as const } as const;

export const npcRelationSchema = {
  type: 'object',
  required: ['relation_type'],
  additionalProperties: false,
  properties: {
    target_npc_id:  { type: 'string', pattern: '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' },
    target_label:   { type: 'string', maxLength: 100 },
    relation_type:  { type: 'string', minLength: 1, maxLength: 50 },
    attitude_score: { type: 'integer', minimum: -10, maximum: 10 },
    description:    { type: ['string', 'null'], maxLength: 500 },
    visibility:     { type: 'string', enum: ['public', 'private'] },
    pinned:         { type: 'boolean' },
  },
} as const;

export const npcRelationUpdateSchema = { ...npcRelationSchema, required: [] as const } as const;

const ajv = new Ajv();
export const validateNpcCreate = ajv.compile(npcFromBlockSchema);
export const validateNpcUpdate = ajv.compile(npcUpdateSchema);
export const validateNpcRelation = ajv.compile(npcRelationSchema);
export const validateNpcRelationUpdate = ajv.compile(npcRelationUpdateSchema);

export function formatNpcValidationErrors(errors: typeof validateNpcCreate.errors): string {
  if (!errors || errors.length === 0) return 'Unknown validation error';
  return errors
    .map(e => `${e.instancePath || '/'} ${e.message}`)
    .join('; ');
}
