import { SIDES } from '../data/cyberwareMounts.js';
import { TRANSACTION_TYPES } from '../types/ledger.js';

const IP_ROWS = { type: 'array', items: { type: 'object', additionalProperties: { anyOf: [{ type: 'string' }, { type: 'number' }, { type: 'null' }] } } };

export const SnapshotEnvelopeSchema = {
  type: 'object',
  required: ['snapshot_version', 'captured_at', 'world_state', 'messages'],
  properties: {
    snapshot_version: { type: 'number', enum: [2, 3, 4, 5, 6] },
    captured_at: { type: 'string' },
    world_state: { type: 'object' },
    session: { type: ['object', 'null'] },
    messages: {
      type: 'array',
      items: {
        type: 'object',
        required: ['id', 'role', 'content', 'created_at'],
        properties: {
          id: { type: 'string' },
          role: { type: 'string', enum: ['player', 'assistant'] },
          content: { type: 'string' },
          metadata_json: { type: ['string', 'null'] },
          feedback_json: { type: ['string', 'null'] },
          created_at: { type: 'string' }
        },
        additionalProperties: false
      }
    },
    inventory: {
      type: ['object', 'null'],
      properties: {
        character_id: { type: 'string' },
        balance: { type: 'number' },
        items: {
          type: 'array',
          items: {
            type: 'object',
            required: ['id', 'character_id', 'item_key', 'item_name', 'item_category', 'item_data', 'quantity', 'acquired_at', 'equipped'],
            properties: {
              id: { type: 'string' },
              character_id: { type: 'string' },
              item_key: { type: 'string' },
              item_name: { type: 'string' },
              item_category: { type: 'string' },
              item_data: { type: 'string' },
              quantity: { type: 'integer', minimum: 1 },
              purchase_price: { type: ['integer', 'null'] },
              acquired_at: { type: 'string' },
              equipped: { type: 'integer', enum: [0, 1] },
              // v4 (#288); not required, v2/v3 files have no slot
              slot: { type: ['string', 'null'], enum: ['head', 'body', 'set', 'shield', ...SIDES, null] }
            },
            additionalProperties: false
          }
        },
        transactions: {
          type: 'array',
          items: {
            type: 'object',
            required: ['id', 'character_id', 'type', 'amount', 'balance_after', 'description', 'created_at'],
            properties: {
              id: { type: 'string' },
              character_id: { type: 'string' },
              type: { type: 'string', enum: [...TRANSACTION_TYPES] },
              amount: { type: 'integer' },
              balance_after: { type: 'integer' },
              description: { type: 'string' },
              item_ids: { type: ['string', 'null'] },
              created_at: { type: 'string' }
            },
            additionalProperties: false
          }
        },
        wishlist: {
          type: 'array',
          items: {
            type: 'object',
            required: ['id', 'character_id', 'item_key', 'item_name', 'item_data', 'added_at'],
            properties: {
              id: { type: 'string' },
              character_id: { type: 'string' },
              item_key: { type: 'string' },
              item_name: { type: 'string' },
              item_data: { type: 'string' },
              added_at: { type: 'string' }
            },
            additionalProperties: false
          }
        }
      },
      required: ['character_id', 'balance', 'items', 'transactions', 'wishlist'],
      additionalProperties: false
    },
    ip_state: { // #628
      type: 'object',
      properties: { ip_history: IP_ROWS, ip_session_moments: IP_ROWS, session_beats: IP_ROWS },
      required: ['ip_history', 'ip_session_moments', 'session_beats'],
      additionalProperties: false
    },
    game_time: { type: 'string', maxLength: 20 },
    facedown: { type: 'string', nullable: true, maxLength: 65536 },
    netrun_state: {
      type: ['object', 'null'],
      properties: {
        active: { type: 'boolean' },
        architecture_name: { type: 'string' },
        current_floor: { type: 'number' },
        floor_count: { type: 'number' },
        terminal_floor_levels: { type: 'array' },
        floors: { type: 'array' },
        programs: { type: 'array' },
        interface_skill: { type: 'number' },
        net_actions_remaining: { type: 'number' },
        encounter_log: { type: 'array' },
        brain_damage: { type: 'number' },
        pursuing_ice: { type: 'array' },
        scouted_floors: { type: 'array' },
        visited_floors: { type: 'array' },
        net_actions_per_turn: { type: 'number' },
        turn_number: { type: 'number' },
        status_effects: { type: 'array' },
        interface_rank: { type: 'number' }
      }
    },
    npc_state: {
      type: ['object', 'null'],
      properties: {
        npcs:             { type: 'array', items: { type: 'object' } },
        npc_relations:    { type: 'array', items: { type: 'object' } },
        npc_interactions: { type: 'array', items: { type: 'object' } },
        campaign_intel:   { type: 'array', items: { type: 'object' } }
      },
      required: ['npcs', 'npc_relations', 'npc_interactions', 'campaign_intel'],
      additionalProperties: false
    }
  },
  additionalProperties: false
} as const;
