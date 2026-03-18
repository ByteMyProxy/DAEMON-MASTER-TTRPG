import Ajv from 'ajv';

export const intelCreateSchema = {
  type: 'object',
  required: ['description', 'acquired_at'],
  additionalProperties: false,
  properties: {
    description:     { type: 'string', minLength: 1, maxLength: 2000 },
    source:          { type: 'string', enum: ['netrun', 'mission', 'manual'] },
    source_ref:      { type: 'string', maxLength: 200 },
    estimated_value: { type: 'string', maxLength: 100 },
    loot_type:       { type: 'string', maxLength: 100 },
    hot:             { type: 'boolean' },
    acquired_at:     { type: 'string', pattern: '^\\d{4}-\\d{2}-\\d{2}$', maxLength: 10 },
  },
} as const;

const ajv = new Ajv();
export const validateIntelCreate = ajv.compile(intelCreateSchema);

export function formatIntelValidationErrors(errors: typeof validateIntelCreate.errors): string {
  if (!errors || errors.length === 0) return 'Unknown validation error';
  return errors
    .map(e => `${e.instancePath || '/'} ${e.message}`)
    .join('; ');
}
