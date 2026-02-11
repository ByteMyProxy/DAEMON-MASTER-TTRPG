export const WorldStateSchema = {
  type: 'object' as const,
  properties: {
    character: { type: ['object', 'null'] as const, maxProperties: 100, additionalProperties: true },
    npcs: {
      type: 'array' as const,
      maxItems: 10000,
      items: {
        type: 'object' as const,
        required: ['name'] as const,
        properties: {
          name: { type: 'string' as const }
        },
        additionalProperties: true,
        maxProperties: 50
      }
    },
    locations: {
      type: 'array' as const,
      maxItems: 10000,
      items: {
        type: 'object' as const,
        required: ['name'] as const,
        properties: {
          name: { type: 'string' as const }
        },
        additionalProperties: true,
        maxProperties: 50
      }
    },
    facts: {
      type: 'array' as const,
      maxItems: 50000,
      items: {
        type: 'object' as const,
        required: ['content'] as const,
        properties: {
          content: { type: 'string' as const }
        },
        additionalProperties: true,
        maxProperties: 50
      }
    },
    reputation: {
      type: 'object' as const,
      required: ['base'] as const,
      properties: {
        base: { type: 'number' as const },
        faction_modifiers: {
          type: 'object' as const,
          additionalProperties: { type: 'number' as const },
          maxProperties: 50
        }
      },
      additionalProperties: false
    },
    corpo_heat: {
      type: 'object' as const,
      required: ['level', 'decay'] as const,
      properties: {
        level: { type: 'number' as const },
        decay: { type: 'number' as const },
        sources: {
          type: 'array' as const,
          items: { type: 'string' as const, maxLength: 500 },
          maxItems: 100
        }
      },
      additionalProperties: false
    }
  },
  required: ['character', 'npcs', 'locations', 'facts', 'reputation', 'corpo_heat'] as const,
  additionalProperties: false
};
