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
    },
    netrun_state: {
      type: 'object' as const,
      required: ['active', 'current_floor', 'max_floor', 'floors', 'programs', 'interface_skill', 'net_actions_remaining', 'encounter_log'] as const,
      properties: {
        active: { type: 'boolean' as const },
        architecture_name: { type: 'string' as const, maxLength: 200 },
        current_floor: { type: 'number' as const, minimum: 0, maximum: 20 },
        max_floor: { type: 'number' as const, minimum: 1, maximum: 20 },
        floors: {
          type: 'array' as const,
          maxItems: 20,
          items: {
            type: 'object' as const,
            required: ['level', 'ice'] as const,
            properties: {
              level: { type: 'number' as const, minimum: 0, maximum: 20 },
              description: { type: 'string' as const, maxLength: 500 },
              ice: {
                type: 'array' as const,
                maxItems: 10,
                items: {
                  type: 'object' as const,
                  required: ['name', 'type', 'status', 'per', 'spd', 'atk', 'def', 'hp'] as const,
                  properties: {
                    name: { type: 'string' as const, maxLength: 100 },
                    type: { type: 'string' as const, enum: ['password', 'file_lock', 'skunk', 'wisp', 'killer', 'hellhound', 'scorpion', 'dragon', 'giant', 'kraken'] },
                    status: { type: 'string' as const, enum: ['active', 'broken', 'derezzed'] },
                    per: { type: 'number' as const, minimum: 0, maximum: 20 },
                    spd: { type: 'number' as const, minimum: 0, maximum: 20 },
                    atk: { type: 'number' as const, minimum: 0, maximum: 20 },
                    def: { type: 'number' as const, minimum: 0, maximum: 20 },
                    hp: {
                      type: 'object' as const,
                      required: ['current', 'max'] as const,
                      properties: {
                        current: { type: 'number' as const, minimum: 0, maximum: 100 },
                        max: { type: 'number' as const, minimum: 1, maximum: 100 }
                      },
                      additionalProperties: false
                    },
                    effects: {
                      type: 'array' as const,
                      items: { type: 'string' as const, maxLength: 200 },
                      maxItems: 10
                    }
                  },
                  additionalProperties: false
                }
              },
              files: {
                type: 'array' as const,
                items: { type: 'string' as const, maxLength: 200 },
                maxItems: 20
              },
              controls: {
                type: 'array' as const,
                items: { type: 'string' as const, maxLength: 200 },
                maxItems: 10
              }
            },
            additionalProperties: false
          }
        },
        programs: {
          type: 'array' as const,
          maxItems: 20,
          items: {
            type: 'object' as const,
            required: ['name', 'type', 'active'] as const,
            properties: {
              name: { type: 'string' as const, maxLength: 100 },
              type: { type: 'string' as const, enum: ['booster', 'defender', 'attacker', 'anti_ice', 'anti_personnel'] },
              active: { type: 'boolean' as const },
              rez_cost: { type: 'number' as const, minimum: 0, maximum: 1000 }
            },
            additionalProperties: false
          }
        },
        interface_skill: { type: 'number' as const, minimum: 0, maximum: 20 },
        net_actions_remaining: { type: 'number' as const, minimum: 0, maximum: 10 },
        encounter_log: {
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
