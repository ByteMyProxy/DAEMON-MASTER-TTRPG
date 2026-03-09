export const WorldStateSchema = {
  type: 'object' as const,
  properties: {
    character: { type: ['object', 'null'] as const, maxProperties: 100, additionalProperties: true },
    library_character_id: { type: 'string' as const, maxLength: 36, pattern: '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' },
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
        max_floor: { type: 'number' as const, minimum: 0, maximum: 20 },
        floors: {
          type: 'array' as const,
          maxItems: 20,
          items: {
            type: 'object' as const,
            required: ['level', 'floor_type', 'ice'] as const,
            properties: {
              level: { type: 'string' as const, maxLength: 10 },
              floor_type: { type: 'string' as const, enum: ['password', 'file', 'control_node', 'black_ice', 'demon', 'empty'] },
              description: { type: 'string' as const, maxLength: 500 },
              ice: {
                type: 'array' as const,
                maxItems: 10,
                items: {
                  type: 'object' as const,
                  required: ['name', 'type', 'status', 'per', 'spd', 'atk', 'def', 'rez'] as const,
                  properties: {
                    name: { type: 'string' as const, maxLength: 100 },
                    type: { type: 'string' as const, enum: ['raven', 'wisp', 'scorpion', 'asp', 'hellhound', 'skunk', 'liche', 'kraken', 'giant', 'sabertooth', 'killer', 'dragon'] },
                    status: { type: 'string' as const, enum: ['active', 'derezzed', 'destroyed'] },
                    per: { type: 'number' as const, minimum: 0, maximum: 20 },
                    spd: { type: 'number' as const, minimum: 0, maximum: 20 },
                    atk: { type: 'number' as const, minimum: 0, maximum: 20 },
                    def: { type: 'number' as const, minimum: 0, maximum: 20 },
                    rez: {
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
              type: { type: 'string' as const, enum: ['booster', 'defender', 'attacker', 'anti_program', 'anti_personnel', 'hardware'] },
              active: { type: 'boolean' as const },
              rez_cost: { type: 'number' as const, minimum: 0, maximum: 1000 },
              rez: {
                type: ['object', 'null'] as const,
                properties: {
                  current: { type: 'number' as const, minimum: 0, maximum: 100 },
                  max: { type: 'number' as const, minimum: 1, maximum: 100 }
                },
                additionalProperties: false
              },
              slots: { type: 'number' as const, minimum: 0, maximum: 20 },
              status: { type: 'string' as const, enum: ['ready', 'rezzed', 'derezzed', 'destroyed'] }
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
        },
        brain_damage: { type: 'number' as const, minimum: 0, maximum: 1000 },
        pursuing_ice: { type: 'array' as const, items: { type: 'string' as const, maxLength: 100 }, maxItems: 20 },
        scouted_floors: { type: 'array' as const, items: { type: 'string' as const, maxLength: 10 }, maxItems: 20 },
        net_actions_per_turn: { type: 'number' as const, minimum: 1, maximum: 10 },
        turn_number: { type: 'number' as const, minimum: 0, maximum: 10000 }
      },
      additionalProperties: false
    },
    mission_state: {
      type: 'object' as const,
      required: ['active_missions', 'available_gigs', 'completed'] as const,
      properties: {
        active_missions: {
          type: 'array' as const,
          maxItems: 50,
          items: {
            type: 'object' as const,
            required: ['id', 'name', 'type', 'status', 'fixer', 'objectives', 'npcs', 'complications', 'rewards', 'revealed_info', 'created_at'] as const,
            properties: {
              id: { type: 'string' as const, maxLength: 100 },
              name: { type: 'string' as const, maxLength: 200 },
              type: { type: 'string' as const, enum: ['datasteal', 'extraction', 'sabotage'] },
              status: { type: 'string' as const, enum: ['available', 'active', 'completed', 'failed'] },
              fixer: { type: 'string' as const, maxLength: 200 },
              objectives: {
                type: 'array' as const,
                maxItems: 20,
                items: {
                  type: 'object' as const,
                  required: ['id', 'description', 'status', 'revealed'] as const,
                  properties: {
                    id: { type: 'string' as const, maxLength: 100 },
                    description: { type: 'string' as const, maxLength: 500 },
                    status: { type: 'string' as const, enum: ['pending', 'completed', 'failed'] },
                    revealed: { type: 'boolean' as const }
                  },
                  additionalProperties: false
                }
              },
              npcs: {
                type: 'array' as const,
                maxItems: 20,
                items: {
                  type: 'object' as const,
                  required: ['name', 'role', 'known_info', 'hidden_info'] as const,
                  properties: {
                    name: { type: 'string' as const, maxLength: 200 },
                    role: { type: 'string' as const, maxLength: 200 },
                    known_info: {
                      type: 'array' as const,
                      items: { type: 'string' as const, maxLength: 500 },
                      maxItems: 50
                    },
                    hidden_info: {
                      type: 'array' as const,
                      items: { type: 'string' as const, maxLength: 500 },
                      maxItems: 50
                    }
                  },
                  additionalProperties: false
                }
              },
              complications: {
                type: 'array' as const,
                maxItems: 10,
                items: {
                  type: 'object' as const,
                  required: ['description', 'probability', 'triggered'] as const,
                  properties: {
                    description: { type: 'string' as const, maxLength: 500 },
                    probability: { type: 'number' as const, minimum: 0, maximum: 1 },
                    triggered: { type: 'boolean' as const }
                  },
                  additionalProperties: false
                }
              },
              rewards: {
                type: 'array' as const,
                maxItems: 10,
                items: {
                  type: 'object' as const,
                  required: ['type', 'amount', 'description'] as const,
                  properties: {
                    type: { type: 'string' as const, maxLength: 100 },
                    amount: { type: 'number' as const, minimum: 0 },
                    description: { type: 'string' as const, maxLength: 500 }
                  },
                  additionalProperties: false
                }
              },
              revealed_info: {
                type: 'array' as const,
                items: { type: 'string' as const, maxLength: 500 },
                maxItems: 100
              },
              created_at: { type: 'string' as const, maxLength: 50 }
            },
            additionalProperties: false
          }
        },
        available_gigs: {
          type: 'array' as const,
          maxItems: 50,
          items: {
            type: 'object' as const,
            required: ['id', 'name', 'type', 'status', 'fixer', 'objectives', 'npcs', 'complications', 'rewards', 'revealed_info', 'created_at'] as const,
            properties: {
              id: { type: 'string' as const, maxLength: 100 },
              name: { type: 'string' as const, maxLength: 200 },
              type: { type: 'string' as const, enum: ['datasteal', 'extraction', 'sabotage'] },
              status: { type: 'string' as const, enum: ['available', 'active', 'completed', 'failed'] },
              fixer: { type: 'string' as const, maxLength: 200 },
              objectives: {
                type: 'array' as const,
                maxItems: 20,
                items: {
                  type: 'object' as const,
                  required: ['id', 'description', 'status', 'revealed'] as const,
                  properties: {
                    id: { type: 'string' as const, maxLength: 100 },
                    description: { type: 'string' as const, maxLength: 500 },
                    status: { type: 'string' as const, enum: ['pending', 'completed', 'failed'] },
                    revealed: { type: 'boolean' as const }
                  },
                  additionalProperties: false
                }
              },
              npcs: {
                type: 'array' as const,
                maxItems: 20,
                items: {
                  type: 'object' as const,
                  required: ['name', 'role', 'known_info', 'hidden_info'] as const,
                  properties: {
                    name: { type: 'string' as const, maxLength: 200 },
                    role: { type: 'string' as const, maxLength: 200 },
                    known_info: {
                      type: 'array' as const,
                      items: { type: 'string' as const, maxLength: 500 },
                      maxItems: 50
                    },
                    hidden_info: {
                      type: 'array' as const,
                      items: { type: 'string' as const, maxLength: 500 },
                      maxItems: 50
                    }
                  },
                  additionalProperties: false
                }
              },
              complications: {
                type: 'array' as const,
                maxItems: 10,
                items: {
                  type: 'object' as const,
                  required: ['description', 'probability', 'triggered'] as const,
                  properties: {
                    description: { type: 'string' as const, maxLength: 500 },
                    probability: { type: 'number' as const, minimum: 0, maximum: 1 },
                    triggered: { type: 'boolean' as const }
                  },
                  additionalProperties: false
                }
              },
              rewards: {
                type: 'array' as const,
                maxItems: 10,
                items: {
                  type: 'object' as const,
                  required: ['type', 'amount', 'description'] as const,
                  properties: {
                    type: { type: 'string' as const, maxLength: 100 },
                    amount: { type: 'number' as const, minimum: 0 },
                    description: { type: 'string' as const, maxLength: 500 }
                  },
                  additionalProperties: false
                }
              },
              revealed_info: {
                type: 'array' as const,
                items: { type: 'string' as const, maxLength: 500 },
                maxItems: 100
              },
              created_at: { type: 'string' as const, maxLength: 50 }
            },
            additionalProperties: false
          }
        },
        completed: {
          type: 'array' as const,
          maxItems: 200,
          items: {
            type: 'object' as const,
            required: ['id', 'name', 'type', 'status', 'fixer', 'objectives', 'npcs', 'complications', 'rewards', 'revealed_info', 'created_at'] as const,
            properties: {
              id: { type: 'string' as const, maxLength: 100 },
              name: { type: 'string' as const, maxLength: 200 },
              type: { type: 'string' as const, enum: ['datasteal', 'extraction', 'sabotage'] },
              status: { type: 'string' as const, enum: ['available', 'active', 'completed', 'failed'] },
              fixer: { type: 'string' as const, maxLength: 200 },
              objectives: {
                type: 'array' as const,
                maxItems: 20,
                items: {
                  type: 'object' as const,
                  required: ['id', 'description', 'status', 'revealed'] as const,
                  properties: {
                    id: { type: 'string' as const, maxLength: 100 },
                    description: { type: 'string' as const, maxLength: 500 },
                    status: { type: 'string' as const, enum: ['pending', 'completed', 'failed'] },
                    revealed: { type: 'boolean' as const }
                  },
                  additionalProperties: false
                }
              },
              npcs: {
                type: 'array' as const,
                maxItems: 20,
                items: {
                  type: 'object' as const,
                  required: ['name', 'role', 'known_info', 'hidden_info'] as const,
                  properties: {
                    name: { type: 'string' as const, maxLength: 200 },
                    role: { type: 'string' as const, maxLength: 200 },
                    known_info: {
                      type: 'array' as const,
                      items: { type: 'string' as const, maxLength: 500 },
                      maxItems: 50
                    },
                    hidden_info: {
                      type: 'array' as const,
                      items: { type: 'string' as const, maxLength: 500 },
                      maxItems: 50
                    }
                  },
                  additionalProperties: false
                }
              },
              complications: {
                type: 'array' as const,
                maxItems: 10,
                items: {
                  type: 'object' as const,
                  required: ['description', 'probability', 'triggered'] as const,
                  properties: {
                    description: { type: 'string' as const, maxLength: 500 },
                    probability: { type: 'number' as const, minimum: 0, maximum: 1 },
                    triggered: { type: 'boolean' as const }
                  },
                  additionalProperties: false
                }
              },
              rewards: {
                type: 'array' as const,
                maxItems: 10,
                items: {
                  type: 'object' as const,
                  required: ['type', 'amount', 'description'] as const,
                  properties: {
                    type: { type: 'string' as const, maxLength: 100 },
                    amount: { type: 'number' as const, minimum: 0 },
                    description: { type: 'string' as const, maxLength: 500 }
                  },
                  additionalProperties: false
                }
              },
              revealed_info: {
                type: 'array' as const,
                items: { type: 'string' as const, maxLength: 500 },
                maxItems: 100
              },
              created_at: { type: 'string' as const, maxLength: 50 }
            },
            additionalProperties: false
          }
        }
      },
      additionalProperties: false
    },
    consequence_state: {
      type: 'object' as const,
      required: ['active', 'triggered_history'] as const,
      properties: {
        active: {
          type: 'array' as const,
          maxItems: 100,
          items: {
            type: 'object' as const,
            required: ['id', 'name', 'description', 'trigger_type', 'effects', 'status', 'created_at'] as const,
            properties: {
              id: { type: 'string' as const, maxLength: 100 },
              name: { type: 'string' as const, maxLength: 200 },
              description: { type: 'string' as const, maxLength: 1000 },
              trigger_type: { type: 'string' as const, enum: ['reactive', 'time_based'] },
              reactive_conditions: {
                type: 'array' as const,
                maxItems: 10,
                items: {
                  type: 'object' as const,
                  required: ['field', 'operator', 'value'] as const,
                  properties: {
                    field: { type: 'string' as const, maxLength: 100 },
                    operator: { type: 'string' as const, enum: ['gt', 'lt', 'eq', 'gte', 'lte', 'changed'] },
                    value: { oneOf: [{ type: 'number' as const }, { type: 'string' as const, maxLength: 200 }] }
                  },
                  additionalProperties: false
                }
              },
              time_trigger: {
                type: 'object' as const,
                required: ['type'] as const,
                properties: {
                  type: { type: 'string' as const, enum: ['sessions_delay', 'in_game_time'] },
                  delay_sessions: { type: 'number' as const, minimum: 0, maximum: 1000 },
                  trigger_time: { type: 'string' as const, maxLength: 50 }
                },
                additionalProperties: false
              },
              effects: {
                type: 'array' as const,
                items: { type: 'string' as const, maxLength: 500 },
                maxItems: 20
              },
              status: { type: 'string' as const, enum: ['pending', 'triggered', 'resolved', 'expired'] },
              created_at: { type: 'string' as const, maxLength: 50 },
              triggered_at: { type: 'string' as const, maxLength: 50 },
              resolved_at: { type: 'string' as const, maxLength: 50 }
            },
            additionalProperties: false
          }
        },
        triggered_history: {
          type: 'array' as const,
          maxItems: 500,
          items: {
            type: 'object' as const,
            required: ['id', 'name', 'description', 'trigger_type', 'effects', 'status', 'created_at'] as const,
            properties: {
              id: { type: 'string' as const, maxLength: 100 },
              name: { type: 'string' as const, maxLength: 200 },
              description: { type: 'string' as const, maxLength: 1000 },
              trigger_type: { type: 'string' as const, enum: ['reactive', 'time_based'] },
              reactive_conditions: {
                type: 'array' as const,
                maxItems: 10,
                items: {
                  type: 'object' as const,
                  required: ['field', 'operator', 'value'] as const,
                  properties: {
                    field: { type: 'string' as const, maxLength: 100 },
                    operator: { type: 'string' as const, enum: ['gt', 'lt', 'eq', 'gte', 'lte', 'changed'] },
                    value: { oneOf: [{ type: 'number' as const }, { type: 'string' as const, maxLength: 200 }] }
                  },
                  additionalProperties: false
                }
              },
              time_trigger: {
                type: 'object' as const,
                required: ['type'] as const,
                properties: {
                  type: { type: 'string' as const, enum: ['sessions_delay', 'in_game_time'] },
                  delay_sessions: { type: 'number' as const, minimum: 0, maximum: 1000 },
                  trigger_time: { type: 'string' as const, maxLength: 50 }
                },
                additionalProperties: false
              },
              effects: {
                type: 'array' as const,
                items: { type: 'string' as const, maxLength: 500 },
                maxItems: 20
              },
              status: { type: 'string' as const, enum: ['pending', 'triggered', 'resolved', 'expired'] },
              created_at: { type: 'string' as const, maxLength: 50 },
              triggered_at: { type: 'string' as const, maxLength: 50 },
              resolved_at: { type: 'string' as const, maxLength: 50 }
            },
            additionalProperties: false
          }
        }
      },
      additionalProperties: false
    },
    rendering_context: {
      type: 'object' as const,
      required: ['player_location', 'known_locations', 'detail_overrides'] as const,
      properties: {
        player_location: { type: 'string' as const, maxLength: 200 },
        known_locations: {
          type: 'array' as const,
          items: { type: 'string' as const, maxLength: 200 },
          maxItems: 500
        },
        detail_overrides: {
          type: 'object' as const,
          additionalProperties: {
            type: 'string' as const,
            enum: ['immediate', 'adjacent', 'distant', 'rumored']
          },
          maxProperties: 100
        }
      },
      additionalProperties: false
    }
  },
  required: ['character', 'npcs', 'locations', 'facts', 'reputation', 'corpo_heat'] as const,
  additionalProperties: false
};
