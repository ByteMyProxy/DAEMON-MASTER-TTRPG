// M-2: Tightened schema with type constraints and maxItems limits
export const WorldStateSchema = {
  type: 'object' as const,
  properties: {
    character: { type: ['object', 'null'] as const },
    npcs: { type: 'array' as const, maxItems: 10000 },
    locations: { type: 'array' as const, maxItems: 10000 },
    facts: { type: 'array' as const, maxItems: 50000 },
    reputation: { type: ['object', 'null'] as const },
    corpo_heat: { type: ['object', 'null'] as const }
  },
  required: ['character', 'npcs', 'locations', 'facts', 'reputation', 'corpo_heat'] as const,
  additionalProperties: false
};
