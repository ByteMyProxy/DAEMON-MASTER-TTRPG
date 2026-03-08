export const SnapshotEnvelopeSchema = {
  type: 'object',
  required: ['snapshot_version', 'captured_at', 'world_state', 'messages'],
  properties: {
    snapshot_version: { type: 'number', const: 2 },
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
              equipped: { type: 'integer', enum: [0, 1] }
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
              type: { type: 'string', enum: ['purchase', 'sell', 'adjustment', 'seed'] },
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
    }
  },
  additionalProperties: false
} as const;
