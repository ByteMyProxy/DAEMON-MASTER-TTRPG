import Ajv from 'ajv';
import { ATTACK_KINDS } from '../combat/rules.js';

const ajv = new Ajv({ allowUnionTypes: true });

export const mechanicsBlockSchema = {
  type: 'object',
  additionalProperties: false,
  properties: {
    roll: {
      type: 'object',
      additionalProperties: false,
      properties: {
        skill:  { type: 'string' },
        base:   { type: 'number' },
        dv:     { type: 'number' },
        result: { type: 'string', enum: ['HIT', 'MISS', 'CRITICAL'] },
      },
      required: ['skill', 'base', 'dv', 'result'],
    },
    damage: {
      type: 'object',
      additionalProperties: false,
      properties: {
        amount:          { type: 'number' },
        location:        { type: 'string' },
        armor_remaining: { type: 'number' },
        attack_kind:     { type: 'string', enum: [...ATTACK_KINDS] },   // epic #478 review: optional, exact strings
      },
      required: ['amount', 'location'],   // #472: armor_remaining is optional
    },
    state_mutations: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        properties: {
          field: { type: 'string' },
          // Advisory 1 (milestone): value constrained to primitives only.
          // Eliminates need for recursive prototype-pollution checks.
          value: { oneOf: [
            { type: 'string' },
            { type: 'number' },
            { type: 'boolean' },
            { type: 'null' },
          ] },
          delta: { type: 'number' },
          category: { type: ['string', 'null'] },    // #498: inventory.add only
          ammo_type: { type: ['string', 'null'] },
          level: { type: ['number', 'null'] },       // #625: reputation.award only
          deed: { type: ['string', 'null'] },
          negative: { type: ['boolean', 'null'] },
          replace: { type: ['boolean', 'null'] },
          threat_rating: { type: ['string', 'null'] }, // #636: location.current only
        },
        required: ['field'],
      },
    },
  },
};

export const validateMechanicsBlock = ajv.compile(mechanicsBlockSchema);

/** Returns true if the object (or any nested object) contains prototype-poisoning keys. */
export function hasDangerousKeys(obj: unknown): boolean {
  if (typeof obj !== 'object' || obj === null) return false;
  const keys = Object.keys(obj);
  if (keys.includes('__proto__') || keys.includes('constructor') || keys.includes('prototype')) return true;
  return Object.values(obj as Record<string, unknown>).some(v => hasDangerousKeys(v));
}
